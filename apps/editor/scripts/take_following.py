"""Did a generated clip follow a performance take, or the shot's own motion? (H3 adapter plan, units T1 and I1)

Give two condition bundles of one shot that differ only by a take applied to one actor: `--take` with it, `--without`
without it. In each frame of the take's span, the take's own movement is every limb joint whose projection moves more
than 2.5% of the frame diagonal between the two bundles. The clip followed the take at that joint when the detected
joint is nearer the take's point than the other bundle's point. A clip generated from `--without` is the control: it
scores the same way and should stay low.

The wrist track inside the span also gets the lag and correlation of pose_metrics.py, against the take.
Runs with the estimator environment (setup_estimators.sh), as pose_metrics.py does:

    python take_following.py --take take.tar --without baseline.tar --actor inst_fixture_actor_a --span 64,128 \
        --video clip.mp4 --out following.json
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames
from pose_metrics import LIMBS, TRACKS, best_lag, body_scale, detect, detection_as_truth_order, match, relative_track, truth

MOVE_FRACTION = 0.025
WRISTS = {"right_wrist": TRACKS["right_wrist"], "left_wrist": TRACKS["left_wrist"]}


def follow_take(take: np.ndarray, without: np.ndarray, found: np.ndarray, threshold: float) -> tuple[float | None, int]:
    """Share of the take's own movement the clip followed, and how many joint samples that is.

    Each array is (F, J, 2) pixels. A sample counts where the take and the shot's own motion are more than
    `threshold` apart and the clip has the joint.
    """
    with np.errstate(invalid="ignore"):
        moved = np.linalg.norm(take - without, axis=-1) > threshold
        seen = moved & np.isfinite(found).all(-1)
        followed = np.linalg.norm(found - take, axis=-1) < np.linalg.norm(found - without, axis=-1)
    count = int(seen.sum())
    return (float(followed[seen].mean()) if count else None), count


def actor_points(bundle: Bundle, actor: str, frames: range) -> list[np.ndarray]:
    return [truth(next(p for p in bundle.manifest["cameras"][i]["people"] if p["persistentId"] == actor))[0] for i in frames]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--take", type=Path, required=True, help="Bundle with the take applied.")
    parser.add_argument("--without", type=Path, required=True, help="The same shot's bundle without the take.")
    parser.add_argument("--actor", required=True, help="persistentId of the actor the take moves.")
    parser.add_argument("--span", required=True, help="START,END bundle frames of the take, end exclusive.")
    parser.add_argument("--video", type=Path, required=True)
    parser.add_argument("--label", default="")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    take, without = Bundle(args.take), Bundle(args.without)
    width, height = take.manifest["width"], take.manifest["height"]
    start, end = (int(value) for value in args.span.split(","))
    frames = range(start, min(end, len(take.manifest["cameras"])))
    clip = video_frames(args.video)
    if len(clip) != len(take.manifest["cameras"]):
        raise SystemExit(f"The video has {len(clip)} frames; the bundle has {len(take.manifest['cameras'])} cameras.")
    started = time.perf_counter()
    detections = detect([clip[i] for i in frames], args.device)
    found, truths_take = [], []
    for index, detected in zip(frames, detections):
        people = take.manifest["cameras"][index]["people"]
        matched = match([truth(person)[0] for person in people], [detection_as_truth_order(k, s) for k, s in detected])
        position = [person["persistentId"] for person in people].index(args.actor)
        found.append(matched[position])
    found = np.stack(found)
    with_take, own = np.stack(actor_points(take, args.actor, frames)), np.stack(actor_points(without, args.actor, frames))
    limbs = list(LIMBS)
    threshold = MOVE_FRACTION * float(np.hypot(width, height))
    share, samples = follow_take(with_take[:, limbs], own[:, limbs], found[:, limbs], threshold)
    lag, r = best_lag([relative_track(with_take, j, anchor, body_scale(with_take)) for j, anchor in WRISTS.values()],
                      [relative_track(found, j, anchor, body_scale(found)) for j, anchor in WRISTS.values()])
    result = {
        "label": args.label, "video": str(args.video), "take": str(args.take), "without": str(args.without), "actor": args.actor,
        "span": [start, end], "take_followed": share, "take_samples": samples, "move_threshold_px": threshold,
        "wrist_lag_frames": lag, "wrist_lag_r": r,
        "detected_frames": int(np.isfinite(found[:, limbs]).any((1, 2)).sum()), "frames": len(frames),
        "detector": "rtmlib Wholebody performance (RTMW, COCO-WholeBody 133)", "detector_seconds": time.perf_counter() - started,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps({k: result[k] for k in ("label", "take_followed", "take_samples", "wrist_lag_frames", "wrist_lag_r")}))


if __name__ == "__main__":
    main()
