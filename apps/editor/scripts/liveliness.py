"""Do the people in a shot look alive? How often each person holds still, how much the body moves inside itself, and
how often the head turns, in a condition bundle and in a clip generated from it.

People nobody directed (no motion span, no take, not named in the prompt) stood in the bind pose, and the generator
copied them. These numbers say whether the bundle gives them a life and whether the clip keeps it.

Each person's body points (limbs, nose, eyes, ears) are taken from the torso centre, the mean of the shoulders and
hips, and divided by the body's size in that frame (pose_metrics.body_scale) times the median torso length, shoulder
to hip. Walking, and a camera that pans, shakes or moves in, then do not count; only the body moving inside itself
does. A speed is how far the mean pose of 0.5 s moves in the next 0.5 s, so a detector's frame-to-frame jitter mostly
averages out.

- `still`: motion_naturalness's criterion, the share of steps whose mean point speed is under its 5 mm/s, here taken in
  lengths of the person's torso in the bundle. `still_thirds` is the same over the first, middle and last third.
- `energy`: the mean point speed, in torso lengths per second.
- `head_turns`: swings of the head's yaw larger than 10 degrees in the 0.5 s means. A turn there and back is two. The
  bundle's yaw is the ear line in the ground plane; the clip's comes from where the nose sits between the ears. None
  when under half of the 0.5 s windows have a yaw (the detector missed the nose or an ear).
- `direction`: the manifest's people[].direction (directed, ambient or still), None when the bundle has none.

The bundle numbers read the manifest's world joints and need no detector. --video adds the same numbers from the
clip's 2D keypoints (pose_metrics's detector, each frame's detections matched to the bundle's people). They carry the
detector's jitter, so a frozen person reads a little above zero. --paired detects a second clip of the same shot and
seed, from a sibling bundle (without the ambient layer, say), matches it to this bundle's people too, and gives each
person's `energy_gain`: this clip's energy over that one's, and `head_turns_over_paired`: the turns of this clip's head
yaw minus that one's, frame by frame. A clip's yaw is seen from the camera, so a camera move alone turns a frozen head
on screen; both clips share the camera path, and the difference leaves the head. `groups` sums the people up per
direction.

    python liveliness.py --bundle B.tar --out live.json
    python liveliness.py --bundle B.tar --video ambient.mp4 --paired frozen.mp4 --out live.json   # estimator env
"""
from __future__ import annotations

import argparse
import json
import time
import warnings
from collections import Counter
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames
from motion_naturalness import STILL_SPEED, actor_joints
from pose_metrics import HEAD, LIMBS, TORSO, body_scale, detect, detection_as_truth_order, match, truth

WINDOW_SECONDS = 0.5
TURN_DEGREES = 10.0
# The nose tip sits about 1.5 ear half-widths in front of the line through the ears.
NOSE_OVER_EAR = 1.5
# OpenPose COCO-18 points whose motion counts: the limbs, nose, eyes and ears. The neck is the shoulders' midpoint.
JOINTS = sorted(LIMBS | HEAD)
NOSE, RIGHT_EAR, LEFT_EAR = 0, 16, 17


def torso_length(points: np.ndarray) -> float:
    """Median over the shot of the mean shoulder-to-hip length of (F, 18, D) points. NaN when never found."""
    sides = np.linalg.norm(points[:, [2, 5]] - points[:, [8, 11]], axis=-1).mean(1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return float(np.nanmedian(sides))


def body_relative(points: np.ndarray) -> np.ndarray:
    """(F, len(JOINTS), D) body points from the torso centre, in torso lengths at each frame's size. NaN without a torso."""
    centre = points[:, TORSO].mean(1)
    size = body_scale(points) * torso_length(points)
    return (points[:, JOINTS] - centre[:, None]) / size[:, None, None]


def window_means(values: np.ndarray, frames: int) -> np.ndarray:
    """(F - frames + 1, ...) mean of every run of `frames` frames of (F, ...) values. NaN where half the run or more lacks it."""
    found = np.isfinite(values)
    start = np.zeros((1,) + values.shape[1:])
    sums = np.cumsum(np.concatenate([start, np.where(found, values, 0.0)]), 0)
    counts = np.cumsum(np.concatenate([start, found]), 0)
    total, count = sums[frames:] - sums[:-frames], counts[frames:] - counts[:-frames]
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(count > frames / 2, total / count, np.nan)


def world_yaw(world: np.ndarray) -> np.ndarray:
    """(F, 2) unit direction of the ear line in the ground plane, from (F, 18, 3) world points with y up."""
    across = world[:, LEFT_EAR][:, [0, 2]] - world[:, RIGHT_EAR][:, [0, 2]]
    with np.errstate(invalid="ignore", divide="ignore"):
        return across / np.linalg.norm(across, axis=1, keepdims=True)


def image_yaw(points: np.ndarray) -> np.ndarray:
    """(F, 2) cosine and sine of the head's yaw from the camera, from (F, 18, 2) pixels.

    Seen from the front the ears lie apart by twice the head's half-width times the cosine, and the nose sits off their
    midpoint by NOSE_OVER_EAR half-widths times the sine. NaN where the nose or an ear is missing.
    """
    left, right, nose = points[:, LEFT_EAR, 0], points[:, RIGHT_EAR, 0], points[:, NOSE, 0]
    direction = np.stack([(left - right) / 2, (nose - (left + right) / 2) / NOSE_OVER_EAR], 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return direction / np.linalg.norm(direction, axis=1, keepdims=True)


def relative_yaw(directions: np.ndarray, reference: np.ndarray) -> np.ndarray:
    """(F, 2) cosine and sine of each frame's yaw minus the reference's, from two (F, 2) series of unit yaw directions."""
    return np.stack([directions[:, 0] * reference[:, 0] + directions[:, 1] * reference[:, 1],
                     directions[:, 1] * reference[:, 0] - directions[:, 0] * reference[:, 1]], 1)


def head_turns(directions: np.ndarray) -> int:
    """Swings larger than TURN_DEGREES in a series of (N, 2) yaw directions, missing ones skipped. There and back is two."""
    found = np.isfinite(directions).all(1)
    angles = np.degrees(np.unwrap(np.arctan2(directions[found, 1], directions[found, 0])))
    turns, heading = 0, 0
    low = high = angles[0] if len(angles) else 0.0
    for angle in angles[1:]:
        low, high = min(low, angle), max(high, angle)
        if heading <= 0 and angle - low > TURN_DEGREES:
            turns, heading, high = turns + 1, 1, angle
        elif heading >= 0 and high - angle > TURN_DEGREES:
            turns, heading, low = turns + 1, -1, angle
    return turns


def measures(points: np.ndarray, yaw: np.ndarray, fps: float, torso_m: float) -> dict:
    """still, still_thirds, energy, head_turns and steps of one person's (F, 18, D) points and (F, 2) head yaw.

    `torso_m` is the person's torso in meters, which turns motion_naturalness's still speed into torso lengths.
    """
    window = max(1, round(WINDOW_SECONDS * fps))
    means = window_means(body_relative(points), window)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # a step with no point found
        speed = np.nanmean(np.linalg.norm(means[window:] - means[:-window], axis=-1), 1) * fps / window

    def still(steps: np.ndarray) -> float | None:
        steps = steps[np.isfinite(steps)]
        return float(np.mean(steps < STILL_SPEED / torso_m)) if steps.size else None

    counted = np.isfinite(speed)
    return {"still": still(speed), "still_thirds": [still(part) for part in np.array_split(speed, 3)],
            "energy": float(speed[counted].mean()) if counted.any() else None,
            "head_turns": measured_turns(window_means(yaw, window)), "steps": int(counted.sum())}


def measured_turns(windows: np.ndarray) -> int | None:
    """head_turns of (N, 2) windowed yaw, or None when under half the windows have a yaw: a head the detector does not
    see is not a head that holds still."""
    return head_turns(windows) if np.isfinite(windows).all(1).sum() * 2 >= len(windows) > 0 else None


def directions(manifest: dict) -> dict[str, str | None]:
    """Each person's most frequent people[].direction over the shot, None when the manifest has none."""
    labels: dict[str, Counter] = {}
    for camera in manifest["cameras"]:
        for person in camera["people"]:
            labels.setdefault(person["persistentId"], Counter()).update([person["direction"]] if "direction" in person else [])
    return {actor: counts.most_common(1)[0][0] if counts else None for actor, counts in labels.items()}


def clip_points(manifest: dict, detections: list[list[tuple[np.ndarray, np.ndarray]]]) -> dict[str, np.ndarray]:
    """(F, 18, 2) detected pixels per person, each frame's detections matched to the manifest's people."""
    found: dict[str, list[np.ndarray]] = {}
    for camera, detected in zip(manifest["cameras"], detections):
        people = camera["people"]
        matched = match([truth(person)[0] for person in people], [detection_as_truth_order(k, s) for k, s in detected])
        for person, points in zip(people, matched):
            found.setdefault(person["persistentId"], []).append(points[:18])
    return {actor: np.stack(points) for actor, points in found.items()}


def score(manifest: dict, clip: list | None = None, paired: list | None = None) -> dict:
    """`people` and `groups` of a bundle, and of the clips whose per-frame detections (pose_metrics.detect) are given."""
    fps, labels = manifest["fps"], directions(manifest)
    clips = {key: clip_points(manifest, detections) for key, detections in (("clip", clip), ("paired", paired)) if detections is not None}
    people = {}
    for actor, world in actor_joints(manifest).items():
        torso_m = torso_length(world)
        record = {"direction": labels[actor], "torso_m": torso_m, "bundle": measures(world, world_yaw(world), fps, torso_m)}
        for key, found in clips.items():
            points = found[actor]
            record[key] = measures(points, image_yaw(points), fps, torso_m) | {
                "detected_frames": int(np.isfinite(points[:, JOINTS]).any((1, 2)).sum())}
        if "paired" in clips:
            record["energy_gain"] = ratio(record["clip"]["energy"], record["paired"]["energy"])
            # The paired clip shares the camera path and the person's place, so its image yaw carries the camera's share.
            window = max(1, round(WINDOW_SECONDS * fps))
            record["head_turns_over_paired"] = measured_turns(window_means(
                relative_yaw(image_yaw(clips["clip"][actor]), image_yaw(clips["paired"][actor])), window))
        people[actor] = record
    groups: dict[str, dict] = {}
    for actor, record in people.items():
        groups.setdefault(record["direction"] or "unlabeled", {"people": []})["people"].append(actor)
    for group in groups.values():
        records = [people[actor] for actor in group["people"]]
        for key in ("bundle", *clips):
            group[key] = {}
            for name in ("still", "energy", "head_turns"):
                values = [record[key][name] for record in records if record[key][name] is not None]
                group[key][name] = float(np.mean(values)) if values else None
        if "paired" in clips:
            group["energy_gain"] = ratio(group["clip"]["energy"], group["paired"]["energy"])
    return {"people": people, "groups": groups}


def ratio(numerator: float | None, denominator: float | None) -> float | None:
    return numerator / denominator if numerator is not None and denominator else None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--video", type=Path, help="Clip generated from the bundle. Omit for the bundle alone, which needs no detector.")
    parser.add_argument("--paired", type=Path, help="Clip of the same shot and seed to divide the energy by. Needs --video.")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.paired and not args.video:
        parser.error("--paired needs --video.")
    for path in (args.video, args.paired):
        if path and not path.is_file():
            raise SystemExit(f"{path} is not a file.")

    bundle = Bundle(args.bundle)
    cameras = bundle.manifest["cameras"]
    if "people" not in cameras[0]:
        raise SystemExit("The bundle has no pose truth. Export it again with the pose channels.")
    started = time.perf_counter()
    detected = {}
    for key, path in (("clip", args.video), ("paired", args.paired)):
        if path:
            frames = video_frames(path)
            if len(frames) != len(cameras):
                raise SystemExit(f"{path} has {len(frames)} frames; the bundle has {len(cameras)} cameras.")
            detected[key] = detect(frames, args.device)
    result = {"bundle": str(args.bundle), "shot": bundle.manifest.get("shotId"), "video": str(args.video) if args.video else None,
              "paired": str(args.paired) if args.paired else None, "fps": bundle.manifest["fps"], "frames": len(cameras),
              **score(bundle.manifest, detected.get("clip"), detected.get("paired"))}
    if detected:
        result["detector_seconds"] = time.perf_counter() - started
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=1))
    for actor, record in result["people"].items():
        summary = {key: {name: record[key][name] for name in ("still", "energy", "head_turns")} for key in ("bundle", "clip", "paired") if key in record}
        print(json.dumps({"actor": actor, "direction": record["direction"], **summary, "energy_gain": record.get("energy_gain")}))


if __name__ == "__main__":
    main()
