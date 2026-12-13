"""Does each actor's expression show up in a clip when the face track says it should?

The truth is the actor's face track in the bundle (`people[].face` in the manifest, else the track in `scene.json`).
The clip's expression is read by MediaPipe's face landmarker, in Chrome, from a head crop of each frame. Three steps:

- `crops`: the head of every actor with a face track, cut from each clip frame around the bundle's projected head
  joints, sized by their depth, and scaled to 256 px. Writes the crops and `index.json` with the true weights.
- `expression_landmarker.mjs DIR` runs the landmarker on the crops and writes `detected.json`.
- `score`: per actor and named expression (`h3_prompt.EXPRESSIONS`), the share of frames with a face found, the
  correlation of the true and detected levels, the lag that best lines them up (positive: the clip is late), and the
  span contrast (detected level inside the true spans minus outside).

Run `crops` on the bundle's own `rgb` (`--video rgb`) for the floor: what the landmarker reads from the previz render.

`score --take ACTOR=TRACK` scores that actor against a performer's take instead of the bundle's track. TRACK is the face
track that `performance_mask.py render` writes beside a mask (`faceTrack.ts`): the same landmarker read it from the take.
Its `startFrame` places it on the shot clock, and `render` writes 0, the instant `run_h3_ref2va.py --performance` starts
the mask at. Frames of the actor outside the take are left out. ACTOR is the actor's persistent id, as in the crops' names.

    python expression_timing.py crops --bundle B.tar --video clip.mp4 --out DIR
    node expression_landmarker.mjs DIR
    python expression_timing.py score DIR --label R3s1 --out expression.json
    python expression_timing.py score DIR --label F1a --take inst_fixture_actor_a=mask-face-track.json --out expression-take.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
from h3_prompt import EXPRESSIONS, expression_spans  # noqa: E402

HEAD_POINTS = (0, 14, 15, 16, 17)  # nose, eyes, ears in OpenPose COCO-18
HEAD_METERS = 0.5  # crop side in the scene: the head and a margin
CROP_PX = 256
MAX_LAG_S = 1.0


def sample_track(track: dict, shot_frame: float, shot_fps: float) -> dict[str, float] | None:
    """`sampleFaceTrack` of the editor (domain/performance/faceTrack.ts)."""
    position = (shot_frame - track["startFrame"]) / shot_fps * track["fps"]
    last = len(track["samples"]) - 1
    if position < 0 or position > last:
        return None
    index = min(int(position), last)
    following = min(index + 1, last)
    t = position - index
    return {channel: track["samples"][index][column] + (track["samples"][following][column] - track["samples"][index][column]) * t
            for column, channel in enumerate(track["channels"])}


def head_box(person: dict, fx: float, width: int, height: int) -> tuple[int, int, int] | None:
    """(center x, center y, side) of a square around the projected head, or None when no head joint is in front of the camera."""
    points = [person["body"][index] for index in HEAD_POINTS if person["body"][index]]
    points = [point for point in points if point["depth"] > 0]
    if not points:
        return None
    u, v = np.mean([point["pixel"] for point in points], axis=0)
    side = int(round(fx * HEAD_METERS / np.mean([point["depth"] for point in points])))
    if not (0 <= u < width and 0 <= v < height):
        return None
    return int(round(u)), int(round(v)), max(side, 16)


def crop(frame: np.ndarray, box: tuple[int, int, int]) -> np.ndarray:
    """The square around `box`, padded with black where it leaves the frame, scaled to CROP_PX."""
    from PIL import Image

    u, v, side = box
    half = side // 2
    padded = np.pad(frame, ((half, half), (half, half), (0, 0)))
    square = padded[v:v + 2 * half, u:u + 2 * half]
    return np.asarray(Image.fromarray(square).resize((CROP_PX, CROP_PX), Image.LANCZOS))


def lag_frames(truth: np.ndarray, detected: np.ndarray, max_lag: int) -> int:
    """The shift of `detected` against `truth` with the highest correlation; positive when `detected` comes later."""
    best, best_score = 0, -np.inf
    for lag in range(-max_lag, max_lag + 1):
        a, b = (truth[: len(truth) - lag], detected[lag:]) if lag >= 0 else (truth[-lag:], detected[: len(detected) + lag])
        keep = ~np.isnan(b)
        if keep.sum() < 3 or a[keep].std() == 0 or b[keep].std() == 0:
            continue
        score = np.corrcoef(a[keep], b[keep])[0, 1]
        if score > best_score:
            best, best_score = lag, score
    return best


def score_actor(frames: list[dict], fps: float, track: dict, shot_fps: float) -> dict:
    """Numbers of one actor from its frames ({"truth": weights, "detected": weights or None})."""
    found = np.array([frame["detected"] is not None for frame in frames])
    result = {"frames": len(frames), "detected_share": float(found.mean()), "expressions": {}}
    spans = expression_spans(track, shot_fps)
    for words, channels, _ in EXPRESSIONS:
        truth = np.array([np.mean([frame["truth"].get(channel, 0.0) for channel in channels]) if frame["truth"] else 0.0 for frame in frames])
        if truth.std() == 0:
            continue
        detected = np.array([np.mean([frame["detected"].get(channel, 0.0) for channel in channels]) if frame["detected"] else np.nan
                             for frame in frames])
        keep = ~np.isnan(detected)
        seconds = np.array([frame["seconds"] for frame in frames])
        inside = np.zeros(len(frames), dtype=bool)
        for span_words, start, end in spans:
            if span_words == words:
                inside |= (seconds >= start) & (seconds < end)
        result["expressions"][words] = {
            "corr": float(np.corrcoef(truth[keep], detected[keep])[0, 1]) if keep.sum() >= 3 and detected[keep].std() > 0 else None,
            "lag_s": lag_frames(truth, detected, int(MAX_LAG_S * fps)) / fps,
            "span_contrast": float(np.nanmean(detected[inside]) - np.nanmean(detected[~inside]))
            if (inside & keep).any() and (~inside & keep).any() else None,
        }
    return result


def score_index(index: dict, detected: dict) -> dict:
    """Numbers per actor of a crops folder: its `index.json` and the landmarker's `detected.json`."""
    actors = {}
    for entry in index["crops"]:
        weights = detected.get(entry["file"]) if entry["file"] else None
        actors.setdefault(entry["actor"], []).append({**entry, "detected": weights})
    return {actor: score_actor(frames, index["fps"], index["tracks"][actor], index["shotFps"]) for actor, frames in actors.items()}


def take_spec(value: str) -> tuple[str, Path]:
    """One `--take` value, `ACTOR=TRACK`."""
    actor, _, file = value.partition("=")
    if not actor or not Path(file).is_file():
        raise argparse.ArgumentTypeError(f"{value!r} is not ACTOR=TRACK with an existing face track file.")
    return actor, Path(file)


def load_take(path: Path) -> dict:
    """A face track file in the `faceTrack.ts` format."""
    track = json.loads(path.read_text())
    if not isinstance(track, dict) or not {"fps", "startFrame", "channels", "samples"} <= track.keys():
        raise SystemExit(f"{path} is not a face track: it needs fps, startFrame, channels and samples (faceTrack.ts).")
    return track


def with_take(index: dict, actor: str, track: dict) -> dict:
    """`index` with `actor`'s truth read from `track` on the shot clock. The actor's crops outside the track drop out."""
    if actor not in index["tracks"]:
        raise SystemExit(f"The crops have no actor {actor!r}. They have {', '.join(sorted(index['tracks']))}.")
    crops = []
    for entry in index["crops"]:
        if entry["actor"] == actor:
            # `seconds` is on the shot clock: frame / fps of the bundle, which spans the shot.
            truth = sample_track(track, entry["seconds"] * index["shotFps"], index["shotFps"])
            if truth is None:
                continue
            entry = {**entry, "truth": truth}
        crops.append(entry)
    return {**index, "tracks": {**index["tracks"], actor: track}, "crops": crops}


def main() -> None:
    from edit_locality import read_video
    from PIL import Image

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    crops_command = commands.add_parser("crops")
    crops_command.add_argument("--bundle", type=Path, required=True)
    crops_command.add_argument("--video", required=True, help="A clip, or `rgb` for the bundle's own previz render.")
    crops_command.add_argument("--out", type=Path, required=True)
    score_command = commands.add_parser("score")
    score_command.add_argument("folder", type=Path)
    score_command.add_argument("--label", required=True)
    score_command.add_argument("--take", action="append", default=[], type=take_spec, metavar="ACTOR=TRACK",
                               help="Score ACTOR against TRACK, a take's face track from performance_mask.py render, in place "
                                    "of the bundle's track.")
    score_command.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    if args.command == "crops":
        bundle = Bundle(args.bundle)
        manifest, scene = bundle.manifest, json.loads(bundle.read("scene.json"))
        # The manifest names each person by the subject id.
        tracks = {subject["id"]: subject["face"] for subject in scene["subjects"] if subject.get("face")}
        if not tracks:
            raise SystemExit(f"{args.bundle} has no face track.")
        cameras = manifest["cameras"]
        video = None if args.video == "rgb" else read_video(Path(args.video))
        if video is not None and len(video) != len(cameras):
            raise SystemExit(f"The clip has {len(video)} frames and the bundle {len(cameras)}.")
        args.out.mkdir(parents=True, exist_ok=True)
        index = {"bundle": str(args.bundle), "video": args.video, "fps": manifest["fps"], "shotFps": manifest["shotFps"],
                 "tracks": tracks, "crops": []}
        for number, camera in enumerate(cameras):
            frame = bundle.image("rgb", number) if video is None else video[number]
            for person in camera.get("people", []):
                actor = person["persistentId"]
                if actor not in tracks:
                    continue
                truth = person.get("face") or sample_track(tracks[actor], camera["shotFrame"], manifest["shotFps"])
                box = head_box(person, camera["K"][0][0], manifest["width"], manifest["height"])
                name = f"{actor}-{number:04d}.png" if box else None
                if box:
                    Image.fromarray(crop(frame, box)).save(args.out / name)
                index["crops"].append({"actor": actor, "frame": number, "seconds": camera["seconds"], "file": name, "box": box, "truth": truth})
        (args.out / "index.json").write_text(json.dumps(index))
        print(json.dumps({"crops": sum(1 for entry in index["crops"] if entry["file"]), "frames": len(cameras), "actors": sorted(tracks)}))
    else:
        index = json.loads((args.folder / "index.json").read_text())
        detected = json.loads((args.folder / "detected.json").read_text())
        for actor, path in args.take:
            index = with_take(index, actor, load_take(path))
        record = {"label": args.label, "bundle": index["bundle"], "video": index["video"]}
        if args.take:
            record["takes"] = {actor: str(path) for actor, path in args.take}
        record["actors"] = score_index(index, detected)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(record, indent=1))
        print(json.dumps(record))


if __name__ == "__main__":
    main()
