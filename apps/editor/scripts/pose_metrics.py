"""Pose family numbers of a clip against its condition bundle: 2D PCK and gesture lag (H3 adapter plan A4).

The truth is the manifest's per-camera `people`: OpenPose COCO-18 body and 21-point hands projected from the rig's
joints, with a visibility flag. The clip's people come from a whole-body 2D detector (rtmlib Wholebody, the DWPose
family, COCO-WholeBody 133 points), run once with fixed weights for every clip.

- PCK: a visible truth keypoint is right when the detection of the matched person lies within 0.05 of the image
  diagonal (protocol §3). Body uses the 12 limb joints. Hands are reported apart.
- Gesture lag: the frame shift that best aligns the detected and true trajectories of the wrists (relative to the
  shoulder center) and ankles (relative to the hip center). Relative positions keep camera motion out. A positive lag
  means the clip moves later than the shot.
- Facing agreement: the share of frames where the clip's person faces the same way as the shot's, toward the camera
  or away from it. A person who faces the camera has the left shoulder and hip on the right of the image. A clip that
  draws the front of an actor who shows the back scores near 0.

Run in the WSL estimator env (`pip install rtmlib onnxruntime`):

    python pose_metrics.py --bundle B.tar --video clip.mp4 --label R3 --seed 0 --out pose.json
    python pose_metrics.py --bundle B.tar --label floor --out floor-pose.json   # the bundle's rgb channel
"""
from __future__ import annotations

import argparse
import json
import time
from itertools import permutations
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames
from h3_prompt import FACING_MIN_WIDTH, FACING_PAIRS

PCK_FRACTION = 0.05
SCORE_MIN = 0.3
MAX_LAG = 12
# OpenPose COCO-18 indices of the 12 limb joints, and the COCO-17 index the detector gives for each.
LIMBS = {2: 6, 3: 8, 4: 10, 5: 5, 6: 7, 7: 9, 8: 12, 9: 14, 10: 16, 11: 11, 12: 13, 13: 15}
LEFT_HAND, RIGHT_HAND = range(91, 112), range(112, 133)
# Trajectories for the lag: (OpenPose index, the two OpenPose indices whose midpoint is the anchor).
TRACKS = {"right_wrist": (4, (2, 5)), "left_wrist": (7, (2, 5)), "right_ankle": (10, (8, 11)), "left_ankle": (13, (8, 11))}


def truth(person: dict) -> tuple[np.ndarray, np.ndarray]:
    """(60, 2) pixels and (60,) visibility: 18 body points, then left and right hand. NaN where the rig lacks a joint."""
    points = np.full((60, 2), np.nan)
    visible = np.zeros(60, bool)
    for index, keypoint in enumerate(person["body"] + person["leftHand"] + person["rightHand"]):
        if keypoint:
            points[index] = keypoint["pixel"]
            visible[index] = keypoint["visible"]
    return points, visible


def detection_as_truth_order(keypoints: np.ndarray, scores: np.ndarray) -> np.ndarray:
    """(60, 2) detected pixels in the truth order, NaN where the detector is unsure or has no such point."""
    out = np.full((60, 2), np.nan)
    for openpose, coco in LIMBS.items():
        if scores[coco] >= SCORE_MIN:
            out[openpose] = keypoints[coco]
    for offset, hand in ((18, LEFT_HAND), (39, RIGHT_HAND)):
        for index, coco in enumerate(hand):
            if scores[coco] >= SCORE_MIN:
                out[offset + index] = keypoints[coco]
    return out


def match(truths: list[np.ndarray], detections: list[np.ndarray]) -> list[np.ndarray]:
    """Each truth person's detection (all-NaN when none), by the assignment with the smallest mean limb distance."""
    missing = np.full((60, 2), np.nan)
    limbs = list(LIMBS)

    def cost(t: np.ndarray, d: np.ndarray) -> float:
        distance = np.linalg.norm(t[limbs] - d[limbs], axis=1)
        return float(np.nanmean(distance)) if np.isfinite(distance).any() else 1e9

    padded = detections + [missing] * len(truths)
    best = min(permutations(range(len(padded)), len(truths)), key=lambda order: sum(cost(t, padded[i]) for t, i in zip(truths, order)))
    return [padded[i] for i in best]


def pck(truth_points: np.ndarray, visible: np.ndarray, detected: np.ndarray, indices, threshold: float) -> tuple[int, int]:
    """(correct, total) over the visible truth keypoints at `indices`."""
    indices = [index for index in indices if visible[index] and np.isfinite(truth_points[index]).all()]
    distance = np.linalg.norm(detected[indices] - truth_points[indices], axis=1)
    return int(np.sum(distance <= threshold)), len(indices)


def relative_track(points: np.ndarray, joint: int, anchor: tuple[int, int]) -> np.ndarray:
    """(F, 2) joint position minus the anchor midpoint, NaN where any of them is missing."""
    return points[:, joint] - (points[:, anchor[0]] + points[:, anchor[1]]) / 2


def best_lag(truth_tracks: list[np.ndarray], detected_tracks: list[np.ndarray], max_lag: int = MAX_LAG,
             min_overlap: int = 24, min_motion_px: float = 5.0) -> tuple[int | None, float | None]:
    """Shift of the detected tracks that maximizes the mean Pearson r against the truth. det[t + lag] matches truth[t]."""
    best: tuple[int | None, float | None] = (None, None)
    for lag in range(-max_lag, max_lag + 1):
        correlations = []
        for t_track, d_track in zip(truth_tracks, detected_tracks):
            for axis in (0, 1):
                t, d = t_track[:, axis], d_track[:, axis]
                if lag >= 0:
                    a, b = t[: len(t) - lag], d[lag:]
                else:
                    a, b = t[-lag:], d[: len(d) + lag]
                ok = np.isfinite(a) & np.isfinite(b)
                if ok.sum() < min_overlap or np.std(a[ok]) < min_motion_px or np.std(b[ok]) < 1e-6:
                    continue
                correlations.append(np.corrcoef(a[ok], b[ok])[0, 1])
        if correlations and (best[1] is None or np.mean(correlations) > best[1]):
            best = (lag, float(np.mean(correlations)))
    return best


def facing(truth_points: np.ndarray, found_points: np.ndarray, min_width_px: float) -> tuple[float | None, int, float | None]:
    """(agreement, pairs counted, share of the counted true pairs that face the camera) over (F, 60, 2) pixels.

    Each frame gives one vote per shoulder and hip pair that the truth shows wider than `min_width_px` and the detector
    found. The vote agrees when left minus right x has the same sign in the clip as in the shot.
    """
    agree = total = toward = 0
    for left, right in FACING_PAIRS:
        true_width = truth_points[:, left, 0] - truth_points[:, right, 0]
        found_width = found_points[:, left, 0] - found_points[:, right, 0]
        counted = np.isfinite(found_width) & (np.abs(true_width) >= min_width_px)
        agree += int(np.sum(np.sign(found_width[counted]) == np.sign(true_width[counted])))
        total += int(counted.sum())
        toward += int(np.sum(true_width[counted] > 0))
    return (agree / total, total, toward / total) if total else (None, 0, None)


def score_clip(people_per_frame: list[list[dict]], detections_per_frame: list[list[tuple[np.ndarray, np.ndarray]]],
               width: int, height: int) -> dict:
    """Pose numbers per actor and for the clip, from the manifest's people and the detector output of each frame."""
    threshold = PCK_FRACTION * float(np.hypot(width, height))
    ids = [person["persistentId"] for person in people_per_frame[0]]
    tallies = {actor: {"body": [0, 0], "hands": [0, 0], "detected_frames": 0} for actor in ids}
    tracks_truth = {actor: [] for actor in ids}
    tracks_detected = {actor: [] for actor in ids}
    projected = {actor: [] for actor in ids}
    for people, detections in zip(people_per_frame, detections_per_frame):
        truths = [truth(person) for person in people]
        detected = match([points for points, _ in truths], [detection_as_truth_order(k, s) for k, s in detections])
        for person, (points, visible), found in zip(people, truths, detected):
            actor = person["persistentId"]
            tally = tallies[actor]
            for key, indices in (("body", LIMBS), ("hands", range(18, 60))):
                correct, total = pck(points, visible, found, indices, threshold)
                tally[key][0] += correct
                tally[key][1] += total
            tally["detected_frames"] += int(np.isfinite(found[list(LIMBS)]).any())
            tracks_truth[actor].append(np.where(visible[:, None], points, np.nan))
            tracks_detected[actor].append(found)
            projected[actor].append(points)
    actors = {}
    for actor in ids:
        truth_points, found_points = np.stack(tracks_truth[actor]), np.stack(tracks_detected[actor])
        lag, r = best_lag([relative_track(truth_points, j, anchor) for j, anchor in TRACKS.values()],
                          [relative_track(found_points, j, anchor) for j, anchor in TRACKS.values()])
        # Facing reads every projected joint, hidden or not: which way a body faces does not depend on what covers it.
        agreement, pairs, toward = facing(np.stack(projected[actor]), found_points, FACING_MIN_WIDTH * width)
        tally = tallies[actor]
        actors[actor] = {
            "pck_body": tally["body"][0] / tally["body"][1] if tally["body"][1] else None, "visible_body": tally["body"][1],
            "pck_hands": tally["hands"][0] / tally["hands"][1] if tally["hands"][1] else None, "visible_hands": tally["hands"][1],
            "detection_rate": tally["detected_frames"] / len(people_per_frame), "lag_frames": lag, "lag_r": r,
            "facing_agreement": agreement, "facing_pairs": pairs, "truth_facing_camera": toward,
        }
    body = [sum(tallies[a]["body"][i] for a in ids) for i in (0, 1)]
    hands = [sum(tallies[a]["hands"][i] for a in ids) for i in (0, 1)]
    lags = [abs(actors[a]["lag_frames"]) for a in ids if actors[a]["lag_frames"] is not None]
    return {
        "pck_body": body[0] / body[1] if body[1] else None, "pck_hands": hands[0] / hands[1] if hands[1] else None,
        "lag_frames_median_abs": float(np.median(lags)) if lags else None, "pck_threshold_px": threshold, "actors": actors,
    }


def detect(frames: list[np.ndarray], device: str) -> list[list[tuple[np.ndarray, np.ndarray]]]:
    from rtmlib import Wholebody

    model = Wholebody(mode="performance", backend="onnxruntime", device=device, to_openpose=False)
    out = []
    for frame in frames:
        keypoints, scores = model(frame[..., ::-1].copy())  # rtmlib takes BGR
        out.append([(keypoints[i], scores[i]) for i in range(len(keypoints))])
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--video", type=Path, help="Generated clip. Omit to score the bundle's rgb channel (the floor).")
    parser.add_argument("--label", help="Recipe the table groups by. Defaults to `floor` without --video.")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    bundle = Bundle(args.bundle)
    cameras = bundle.manifest["cameras"]
    if "people" not in cameras[0]:
        raise SystemExit("The bundle has no pose truth. Export it again with the pose channels.")
    frames = video_frames(args.video) if args.video else [bundle.image("rgb", i) for i in range(len(cameras))]
    if len(frames) != len(cameras):
        raise SystemExit(f"The video has {len(frames)} frames; the bundle has {len(cameras)} cameras.")
    started = time.perf_counter()
    detections = detect(frames, args.device)
    result = score_clip([camera["people"] for camera in cameras], detections, bundle.manifest["width"], bundle.manifest["height"])
    result.update({
        "label": args.label or ("floor" if not args.video else "unlabeled"), "seed": args.seed, "shot": bundle.manifest.get("shotId"),
        "bundle": str(args.bundle), "video": str(args.video) if args.video else "bundle rgb (floor)",
        "detector": "rtmlib Wholebody performance (RTMW, COCO-WholeBody 133)", "detector_seconds": time.perf_counter() - started,
    })
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps({key: result[key] for key in ("shot", "label", "pck_body", "pck_hands", "lag_frames_median_abs", "detector_seconds")}))


if __name__ == "__main__":
    main()
