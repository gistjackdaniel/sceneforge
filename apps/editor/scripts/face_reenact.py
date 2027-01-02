"""Re-enact one actor's face in a generated clip from a performance take, after generation. (H3 adapter plan, F1b)

LivePortrait (code and weights MIT) moves the generated face by the take's change of expression and keeps the clip's
own head pose, then pastes the face back. Faces are found by the 68 face points of rtmlib Wholebody, the detector the
pose measures use, and not by LivePortrait's InsightFace detector, whose weights are for non-commercial research.

The scene state decides who and when. In the clip, the actor's face is the detection nearest the actor's nose in the
bundle. The paste is cut to the actor's `instance` region and to the take's span; every other pixel is the clip's.

Shapes: the clip is (F, 768, 1344, 3) at 24 fps. The take's stretch is resampled to the span's S frames on the shot
clock; its first frame is the reference the expression is measured from, so it should be a still face. Faces are
cropped to 512 and fed to LivePortrait at 256; an expression is (21, 3).

`--region` picks what the take moves: `exp` the whole expression, `lip` the mouth, `eyes` the eyes. The report gives,
per frame of the span, how open the mouth and the eyes are on the take, the clip and the result, read with the same
68 points, and the correlation of the result with the take.

Runs with the Python of a LivePortrait checkout's venv with rtmlib, av and Pillow:
    python face_reenact.py --clip clip.mp4 --bundle shot.tar --actor inst_fixture_actor_a --take take.mp4 \
        --take-start 1.0 --span 64,192 --liveportrait ~/liveportrait --out f1b.mp4 --report f1b.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402

FPS = 24
FACE = slice(23, 91)  # COCO-WholeBody's 68 face points
# LivePortrait's expression rows each region moves, with the partial rows of `exp`, as its pipeline has them.
REGIONS = {"exp": [1, 2, 6, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20], "lip": [6, 12, 14, 17, 19, 20], "eyes": [11, 13, 15, 16, 18]}


def read_video(path: Path) -> tuple[list[np.ndarray], list[float]]:
    import av

    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        frames = [(frame.to_ndarray(format="rgb24"), float(frame.pts * stream.time_base)) for frame in container.decode(stream)]
    return [image for image, _ in frames], [time for _, time in frames]


def write_video(path: Path, frames: list[np.ndarray]) -> None:
    import av

    with av.open(str(path), "w") as container:
        stream = container.add_stream("libx264", rate=FPS)
        stream.width, stream.height, stream.pix_fmt = frames[0].shape[1], frames[0].shape[0], "yuv420p"
        stream.options = {"crf": "16"}
        for image in frames:
            for packet in stream.encode(av.VideoFrame.from_ndarray(image, format="rgb24")):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


def on_shot_clock(times: list[float], start: float, count: int) -> list[int]:
    """Indices of the take frames shown at each shot frame of the span: the latest frame not after that moment."""
    wanted = start + np.arange(count) / FPS
    return [int(max(0, np.searchsorted(times, moment, side="right") - 1)) for moment in wanted]


def smooth_track(points: np.ndarray, sigma: float = 1.5) -> np.ndarray:
    """(T, 68, 2) with NaN rows filled from their neighbours in time and smoothed with a Gaussian of `sigma` frames."""
    from scipy.ndimage import gaussian_filter1d

    filled = points.copy()
    seen = np.isfinite(filled).all((1, 2))
    if not seen.any():
        raise SystemExit("No face was found in any frame.")
    frames = np.arange(len(filled))
    for joint in range(filled.shape[1]):
        for axis in range(2):
            filled[:, joint, axis] = np.interp(frames, frames[seen], filled[seen, joint, axis])
    return gaussian_filter1d(filled, sigma, axis=0, mode="nearest")


def openness(face: np.ndarray) -> tuple[float, float]:
    """Mouth and eye opening of 68 points, each over the face width: inner lips 62-66, eyelids 37/38 to 41/40."""
    width = np.linalg.norm(face[16] - face[0]) or np.nan
    mouth = np.linalg.norm(face[66] - face[62]) / width
    eyes = np.mean([np.linalg.norm(face[a] - face[b]) for a, b in ((37, 41), (38, 40), (43, 47), (44, 46))]) / width
    return float(mouth), float(eyes)


def faces(detector, frames: list[np.ndarray], near: list[np.ndarray] | None) -> np.ndarray:
    """(T, 68, 2) face points per frame: the person nearest `near[t]` (a nose pixel), or the largest, NaN when none."""
    out = np.full((len(frames), 68, 2), np.nan)
    for index, frame in enumerate(frames):
        keypoints, scores = detector(frame[..., ::-1].copy())
        if len(keypoints) == 0:
            continue
        if near is not None and np.isfinite(near[index]).all():
            pick = int(np.argmin(np.linalg.norm(keypoints[:, 0] - near[index], axis=1)))
        else:
            pick = int(np.argmax([np.ptp(k[:17, 0]) * np.ptp(k[:17, 1]) for k in keypoints]))
        if scores[pick][FACE].mean() > 0.3:
            out[index] = keypoints[pick][FACE]
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--clip", type=Path, required=True)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--actor", required=True, help="persistentId of the actor whose face changes.")
    parser.add_argument("--take", type=Path, required=True, help="Video of a person performing the face.")
    parser.add_argument("--take-start", type=float, default=0.0, help="Seconds into the take shown at the span's first frame.")
    parser.add_argument("--span", required=True, help="START,END shot frames to re-enact, end exclusive.")
    parser.add_argument("--region", choices=sorted(REGIONS), default="exp")
    parser.add_argument("--liveportrait", type=Path, required=True, help="A LivePortrait checkout with its pretrained weights.")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--cpu", action="store_true", help="Run LivePortrait on the CPU, for a check while the GPU is busy.")
    args = parser.parse_args()

    import torch
    from rtmlib import Wholebody
    from scipy.ndimage import binary_dilation, gaussian_filter

    sys.path.insert(0, str(args.liveportrait.expanduser()))
    from src.config.inference_config import InferenceConfig
    from src.live_portrait_wrapper import LivePortraitWrapper
    from src.utils.camera import get_rotation_matrix
    from src.utils.crop import crop_image, paste_back, prepare_paste_back

    bundle = Bundle(args.bundle)
    cameras = bundle.manifest["cameras"]
    clip, _ = read_video(args.clip)
    if len(clip) != len(cameras):
        raise SystemExit(f"The clip has {len(clip)} frames; the bundle has {len(cameras)}.")
    start, end = (int(value) for value in args.span.split(","))
    span = list(range(start, min(end, len(clip))))
    take_all, take_times = read_video(args.take)
    take = [take_all[i] for i in on_shot_clock(take_times, args.take_start, len(span))]
    color = np.array(next(i["color"] for i in bundle.manifest["instances"] if i["persistentId"] == args.actor))
    people = [next(p for p in cameras[i]["people"] if p["persistentId"] == args.actor) for i in span]
    nose = [np.array(person["body"][0]["pixel"], float) if person["body"][0] else np.full(2, np.nan) for person in people]

    detector = Wholebody(mode="performance", backend="onnxruntime", device="cpu", to_openpose=False)
    clip_faces = faces(detector, [clip[i] for i in span], nose)
    take_faces = faces(detector, take, None)
    clip_track, take_track = smooth_track(clip_faces), smooth_track(take_faces)

    config = InferenceConfig(flag_force_cpu=args.cpu, flag_use_half_precision=not args.cpu)
    wrapper = LivePortraitWrapper(inference_cfg=config)

    def motion(image: np.ndarray, points: np.ndarray, scale: float, vy: float):
        crop = crop_image(image, points, dsize=512, scale=scale, vy_ratio=vy, flag_do_rot=True)
        source = wrapper.prepare_source(crop["img_crop"])
        info = wrapper.get_kp_info(source)
        info["R"] = get_rotation_matrix(info["pitch"], info["yaw"], info["roll"])
        return crop, source, info

    with torch.no_grad():
        driving = [motion(image, points, 2.2, -0.1)[2]["exp"] for image, points in zip(take, take_track)]
        reference = driving[0]
        rows = REGIONS[args.region]
        result = [frame.copy() for frame in clip]
        for k, index in enumerate(span):
            crop, source, info = motion(clip[index], clip_track[k], 2.3, -0.125)
            features = wrapper.extract_feature_3d(source)
            x_s = wrapper.transform_keypoint(info)
            moved = info["exp"] + driving[k] - reference
            delta = info["exp"].clone()
            delta[:, rows, :] = moved[:, rows, :]
            if args.region == "exp":
                delta[:, 3:5, 1], delta[:, 5, 2], delta[:, 8, 2], delta[:, 9, 1:] = moved[:, 3:5, 1], moved[:, 5, 2], moved[:, 8, 2], moved[:, 9, 1:]
            t = info["t"].clone()
            t[..., 2] = 0
            x_d = wrapper.stitching(x_s, info["scale"] * (info["kp"] @ info["R"] + delta) + t)
            face = wrapper.parse_output(wrapper.warp_decode(features, x_s, x_d)["out"])[0]
            mask = prepare_paste_back(config.mask_crop, crop["M_c2o"], dsize=(clip[index].shape[1], clip[index].shape[0]))
            region = binary_dilation((np.abs(bundle.image("instance", index).astype(int) - color).max(-1) < 4), iterations=6)
            mask = mask * gaussian_filter(region.astype(np.float32), 2)[..., None]
            result[index] = paste_back(face, crop["M_c2o"], clip[index], mask)

    out_faces = smooth_track(faces(detector, [result[i] for i in span], nose), sigma=0.01)
    series = {name: np.array([openness(f) for f in track]) for name, track in
              (("take", take_track), ("clip", clip_track), ("result", out_faces))}

    def r(a: np.ndarray, b: np.ndarray) -> float | None:
        return float(np.corrcoef(a, b)[0, 1]) if a.std() > 0 and b.std() > 0 else None

    report = {
        "clip": str(args.clip), "bundle": str(args.bundle), "actor": args.actor, "take": str(args.take), "take_start": args.take_start,
        "span": [start, end], "region": args.region, "detector": "rtmlib Wholebody performance, 68 face points",
        "faces_found": {"clip": int(np.isfinite(clip_faces).all((1, 2)).sum()), "take": int(np.isfinite(take_faces).all((1, 2)).sum()), "frames": len(span)},
        "mouth_r": {"result_vs_take": r(series["result"][:, 0], series["take"][:, 0]), "clip_vs_take": r(series["clip"][:, 0], series["take"][:, 0])},
        "eyes_r": {"result_vs_take": r(series["result"][:, 1], series["take"][:, 1]), "clip_vs_take": r(series["clip"][:, 1], series["take"][:, 1])},
        "series": {name: np.round(values, 4).tolist() for name, values in series.items()},
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    write_video(args.out, result)
    args.report.write_text(json.dumps(report, indent=1))
    print(json.dumps({k: report[k] for k in ("faces_found", "mouth_r", "eyes_r")}))


if __name__ == "__main__":
    main()
