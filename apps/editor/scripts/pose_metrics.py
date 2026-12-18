"""Pose family numbers of a clip against its condition bundle: 2D PCK and gesture lag (H3 adapter plan A4).

The truth is the manifest's per-camera `people`: OpenPose COCO-18 body and 21-point hands projected from the rig's
joints, with a visibility flag. The clip's people come from a whole-body 2D detector (rtmlib Wholebody, the DWPose
family, COCO-WholeBody 133 points), run once with fixed weights for every clip.

- PCK: a visible truth keypoint is right when the detection of the matched person lies within 0.05 of the image
  diagonal (protocol §3). Body uses the 12 limb joints. Hands are reported apart.
- Gesture lag: the frame shift that best aligns the detected and true trajectories of the wrists (relative to the
  shoulder center) and ankles (relative to the hip center). Relative positions keep the travel of the camera and the
  body out. Each frame's offsets are divided by the body's size on screen in that frame, measured on the same series,
  so a camera that moves in or a body that walks toward it does not read as a gesture, whether or not the clip's camera
  follows the shot's. A positive lag means the clip moves later than the shot.
- Facing agreement: the share of frames where the clip's person faces the same way as the shot's, toward the camera
  or away from it. A person who faces the camera has the left shoulder and hip on the right of the image. A clip that
  draws the front of an actor who shows the back scores near 0.
- Torso center: the median distance between the clip's and the shot's torso center (the mean of the shoulders and hips
  the detector found, and the same joints of the shot), and the share of frames within the PCK threshold. It says
  whether the actor stands where the shot puts them, whatever the limbs do. An actor exported at `low` detail gets no
  joints from the bundle, so this and facing are the numbers that judge that actor.
- Action followed: does the clip do the shot's wave or bow, or does the actor only stand? The stance is each joint's
  median position over the shot, taken from the hip center and turned by the hips' heading, put back at every frame's
  hips and projected with the shot camera. An action keypoint is a visible limb joint whose shot position lies more
  than 0.025 of the image diagonal from the stance. It is followed when the clip's joint is closer to the shot's
  position than to the stance; a missing detection is not followed. A clip that only stands scores near 0 and one that
  acts on time near 1, with no floor needed. Body PCK counts every joint of every frame, so an actor who only stands
  scores high on a shot where the action is short.

The manifest marks a joint visible by testing it against the condition render. An actor exported at `low` detail
stands in that render as a mannequin with the arms down, so a raised arm reads as hidden. For those actors a joint
counts as visible when it is inside the frame, and the result says so in `visibility`. Another body in front of the
actor is then not seen; no shot measured so far has one.

Run in the WSL estimator env (`pip install rtmlib onnxruntime`):

    python pose_metrics.py --bundle B.tar --video clip.mp4 --label R3 --seed 0 --out pose.json
    python pose_metrics.py --bundle B.tar --label floor --out floor-pose.json   # the bundle's rgb channel
"""
from __future__ import annotations

import argparse
import json
import time
import warnings
from itertools import permutations
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames
from h3_prompt import FACING_MIN_WIDTH, FACING_PAIRS

try:
    from scipy.optimize import linear_sum_assignment
except ImportError:  # match falls back to trying every assignment, which is slow past five people
    linear_sum_assignment = None

PCK_FRACTION = 0.05
SCORE_MIN = 0.3
MAX_LAG = 12
# OpenPose COCO-18 indices of the 12 limb joints, and the COCO-17 index the detector gives for each.
LIMBS = {2: 6, 3: 8, 4: 10, 5: 5, 6: 7, 7: 9, 8: 12, 9: 14, 10: 16, 11: 11, 12: 13, 13: 15}
# The same for the nose, eyes and ears.
HEAD = {0: 0, 14: 2, 15: 1, 16: 4, 17: 3}
LEFT_HAND, RIGHT_HAND = range(91, 112), range(112, 133)
# Trajectories for the lag: (OpenPose index, the two OpenPose indices whose midpoint is the anchor).
TRACKS = {"right_wrist": (4, (2, 5)), "left_wrist": (7, (2, 5)), "right_ankle": (10, (8, 11)), "left_ankle": (13, (8, 11))}
# Segments whose lengths give the body's size on screen: shoulders, hips, torso sides, thighs, shins.
SIZE_SEGMENTS = [(2, 5), (8, 11), (2, 8), (5, 11), (8, 9), (9, 10), (11, 12), (12, 13)]
TORSO = [2, 5, 8, 11]
ACTION_FRACTION = 0.025


def truth(person: dict) -> tuple[np.ndarray, np.ndarray]:
    """(60, 2) pixels and (60,) visibility: 18 body points, then left and right hand. NaN where the rig lacks a joint."""
    points = np.full((60, 2), np.nan)
    visible = np.zeros(60, bool)
    for index, keypoint in enumerate(person["body"] + person["leftHand"] + person["rightHand"]):
        if keypoint:
            points[index] = keypoint["pixel"]
            visible[index] = keypoint["visible"]
    return points, visible


def in_frame(points: np.ndarray, width: int, height: int) -> np.ndarray:
    """(60,) True where a point lies inside the image."""
    with np.errstate(invalid="ignore"):
        return (points[:, 0] >= 0) & (points[:, 0] < width) & (points[:, 1] >= 0) & (points[:, 1] < height)


def world_body(person: dict) -> np.ndarray:
    """(18, 3) world meters of the body points. NaN where the rig lacks a joint or the manifest has no world position."""
    return np.array([keypoint["world"] if keypoint and "world" in keypoint else [np.nan] * 3 for keypoint in person["body"]], float)


def stance_pixels(world: np.ndarray, cameras: list[dict]) -> np.ndarray:
    """(F, 18, 2) pixels of the actor's usual stance at each frame, from (F, 18, 3) world joints and the shot cameras.

    Offsets are taken from the hip center and turned by the heading of the right-to-left hip line in the ground plane,
    so walking and turning stay in the stance. The stance is each joint's median offset over the shot.
    """
    hips = (world[:, 8] + world[:, 11]) / 2
    across = world[:, 11] - world[:, 8]
    cos, sin = np.cos(np.arctan2(across[:, 2], across[:, 0]))[:, None], np.sin(np.arctan2(across[:, 2], across[:, 0]))[:, None]
    offset = world - hips[:, None]
    body = np.stack([offset[..., 0] * cos + offset[..., 2] * sin, offset[..., 1], -offset[..., 0] * sin + offset[..., 2] * cos], -1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # a joint the rig lacks is NaN in every frame
        stance = np.nanmedian(body, 0)
    placed = hips[:, None] + np.stack([stance[:, 0] * cos - stance[:, 2] * sin, np.broadcast_to(stance[:, 1], cos.shape[:1] + stance.shape[:1]),
                                       stance[:, 0] * sin + stance[:, 2] * cos], -1)
    pixels = np.full(world.shape[:2] + (2,), np.nan)
    for index, camera in enumerate(cameras):
        c2w, K = np.array(camera["c2w"], float), np.array(camera["K"], float)
        local = (placed[index] - c2w[:3, 3]) @ c2w[:3, :3]
        with np.errstate(invalid="ignore", divide="ignore"):
            pixels[index] = np.where(local[:, 2:] > 0, (local[:, :2] / local[:, 2:]) * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]], np.nan)
    return pixels


def detection_as_truth_order(keypoints: np.ndarray, scores: np.ndarray) -> np.ndarray:
    """(60, 2) detected pixels in the truth order, NaN where the detector is unsure or has no such point."""
    out = np.full((60, 2), np.nan)
    for openpose, coco in (LIMBS | HEAD).items():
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
    costs = np.array([[cost(t, d) for d in padded] for t in truths]).reshape(len(truths), len(padded))
    if linear_sum_assignment is None:
        best = min(permutations(range(len(padded)), len(truths)), key=lambda order: costs[range(len(truths)), order].sum())
    else:
        best = linear_sum_assignment(costs)[1]
    return [padded[i] for i in best]


def pck(truth_points: np.ndarray, visible: np.ndarray, detected: np.ndarray, indices, threshold: float) -> tuple[int, int]:
    """(correct, total) over the visible truth keypoints at `indices`."""
    indices = [index for index in indices if visible[index] and np.isfinite(truth_points[index]).all()]
    distance = np.linalg.norm(detected[indices] - truth_points[indices], axis=1)
    return int(np.sum(distance <= threshold)), len(indices)


def body_scale(points: np.ndarray) -> np.ndarray:
    """(F,) size of the body on screen in each frame of (F, 60, 2) pixels, relative to its median over the clip.

    Each segment's length is divided by its own median over the clip, and the frame takes the median over segments, so a
    segment that a gesture shortens on screen (the torso in a bow) or that the detector misses moves it little. NaN where
    no segment is found.
    """
    lengths = np.stack([np.linalg.norm(points[:, a] - points[:, b], axis=1) for a, b in SIZE_SEGMENTS], 1)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)  # a segment or a frame with nothing found
        return np.nanmedian(lengths / np.nanmedian(lengths, 0), 1)


def relative_track(points: np.ndarray, joint: int, anchor: tuple[int, int], scale: np.ndarray) -> np.ndarray:
    """(F, 2) joint position minus the anchor midpoint, over the (F,) body scale: pixels at the body's median size.

    NaN where any of them is missing.
    """
    return (points[:, joint] - (points[:, anchor[0]] + points[:, anchor[1]]) / 2) / scale[:, None]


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


def torso_center(truth_points: np.ndarray, found_points: np.ndarray, threshold: float) -> tuple[float | None, float | None, int]:
    """(median distance in pixels, share within `threshold`, frames counted) of the torso centers over (F, 60, 2) pixels.

    A frame counts when the detector found at least two torso joints. Both centers average the same found joints.
    """
    distances = []
    for truth_frame, found_frame in zip(truth_points[:, TORSO], found_points[:, TORSO]):
        found = np.isfinite(found_frame).all(1) & np.isfinite(truth_frame).all(1)
        if found.sum() >= 2:
            distances.append(float(np.linalg.norm(found_frame[found].mean(0) - truth_frame[found].mean(0))))
    if not distances:
        return None, None, 0
    return float(np.median(distances)), float(np.mean(np.array(distances) <= threshold)), len(distances)


def score_clip(people_per_frame: list[list[dict]], detections_per_frame: list[list[tuple[np.ndarray, np.ndarray]]],
               width: int, height: int, in_frame_only: frozenset[str] = frozenset(), cameras: list[dict] | None = None) -> dict:
    """Pose numbers per actor and for the clip, from the manifest's people and the detector output of each frame.

    For the actors in `in_frame_only`, every joint inside the frame is visible, whatever the manifest says. Without the
    manifest's `cameras`, the action numbers are None.
    """
    threshold = PCK_FRACTION * float(np.hypot(width, height))
    ids = [person["persistentId"] for person in people_per_frame[0]]
    tallies = {actor: {"body": [0, 0], "hands": [0, 0], "detected_frames": 0} for actor in ids}
    worlds = {actor: [] for actor in ids}
    tracks_truth = {actor: [] for actor in ids}
    tracks_detected = {actor: [] for actor in ids}
    projected = {actor: [] for actor in ids}
    for people, detections in zip(people_per_frame, detections_per_frame):
        truths = [truth(person) for person in people]
        truths = [(points, in_frame(points, width, height) if person["persistentId"] in in_frame_only else visible)
                  for person, (points, visible) in zip(people, truths)]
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
            worlds[actor].append(world_body(person))
    actors = {}
    for actor in ids:
        truth_points, found_points = np.stack(tracks_truth[actor]), np.stack(tracks_detected[actor])
        # The body's size, facing and the torso center read every projected joint, hidden or not: none depends on what
        # covers the body.
        all_points = np.stack(projected[actor])
        truth_scale, found_scale = body_scale(all_points), body_scale(found_points)
        lag, r = best_lag([relative_track(truth_points, j, anchor, truth_scale) for j, anchor in TRACKS.values()],
                          [relative_track(found_points, j, anchor, found_scale) for j, anchor in TRACKS.values()])
        agreement, pairs, toward = facing(all_points, found_points, FACING_MIN_WIDTH * width)
        center_px, center_within, center_frames = torso_center(all_points, found_points, threshold)
        limbs = list(LIMBS)
        stance = stance_pixels(np.stack(worlds[actor]), cameras)[:, limbs] if cameras else np.full(truth_points[:, limbs].shape, np.nan)
        shot, found = truth_points[:, limbs], found_points[:, limbs]
        with np.errstate(invalid="ignore"):
            in_action = np.linalg.norm(shot - stance, axis=-1) > ACTION_FRACTION * np.hypot(width, height)
            followed = (np.linalg.norm(found - shot, axis=-1) < np.linalg.norm(found - stance, axis=-1))[in_action]
        tally = tallies[actor]
        actors[actor] = {
            "pck_body": tally["body"][0] / tally["body"][1] if tally["body"][1] else None, "visible_body": tally["body"][1],
            "pck_hands": tally["hands"][0] / tally["hands"][1] if tally["hands"][1] else None, "visible_hands": tally["hands"][1],
            "detection_rate": tally["detected_frames"] / len(people_per_frame), "lag_frames": lag, "lag_r": r,
            "facing_agreement": agreement, "facing_pairs": pairs, "truth_facing_camera": toward,
            "center_error_px": center_px, "center_within": center_within, "center_frames": center_frames,
            "action_followed": float(np.mean(followed)) if followed.size else None,
            "action_keypoints": int(followed.size), "action_frames": int(in_action.any(1).sum()),
            "visibility": "in frame" if actor in in_frame_only else "manifest",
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
    low = frozenset(instance["persistentId"] for instance in bundle.manifest["instances"] if instance.get("detail") == "low")
    result = score_clip([camera["people"] for camera in cameras], detections, bundle.manifest["width"], bundle.manifest["height"], low, cameras)
    result.update({
        "label": args.label or ("floor" if not args.video else "unlabeled"), "seed": args.seed, "shot": bundle.manifest.get("shotId"),
        "bundle": str(args.bundle), "video": str(args.video) if args.video else "bundle rgb (floor)",
        "detector": "rtmlib Wholebody performance (RTMW, COCO-WholeBody 133)", "detector_seconds": time.perf_counter() - started,
    })
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps({key: result[key] for key in ("shot", "label", "pck_body", "pck_hands", "lag_frames_median_abs", "detector_seconds")}))


if __name__ == "__main__":
    main()
