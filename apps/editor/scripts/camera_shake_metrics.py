"""Handheld shake per frequency band: the bundle's true camera against the camera a video shows.

Shake is measured on angular velocity, not on the path, so nothing drifts: the rotation from each frame to the next,
R_t^T R_{t+1} in OpenCV camera axes, as a rotation vector in degrees per second with three series, pitch (x), yaw (y)
and roll (z). Each band of `BANDS_HZ` under the Nyquist frequency is cut out with a zero-phase FFT band-pass and the
truth and the estimate are compared there: RMS of each, gain (estimate over truth), correlation, the lag of the best
correlation within +/-6 frames, and the RMS of their difference (`error_rms_deg_s`).

The estimate tracks corners from each frame to the next with OpenCV, away from the actors of the bundle's `instance`
channel, and solves the rotation alone from the matched rays with a Kabsch fit inside RANSAC, so the background is
taken as far. A clip that opens on a cut (first_frame.py) loses its first frame pair.

The floor is the bundle's own rgb channel run through the same tracker (`--rgb`). Given `--floor`, a band is
`judgeable` only when its truth RMS is above 3x the floor's error RMS there; without a floor it is null.

`screen_shake` is the truth's shake as the frame shows it: the angle of the forward and up vectors from their centred
5-frame mean, aim times fx / width plus roll times 0.5, in percent of the frame width.

Everything is measured over the cameras up to the shot's last frame (`shot_cameras`).

A bundle whose take carries a hand-shake layer also has each camera's `intent_c2w`; `layer` then reports the shake the
editor laid on the path, band by band in degrees like the profile table of shot/handheld.ts (`shake_layer`).

`--truth-only` needs no OpenCV. Tracking runs in the WSL estimator env (setup_estimators.sh):

    python camera_shake_metrics.py --bundle B.tar --truth-only --out truth.json
    python camera_shake_metrics.py --bundle B.tar --rgb --out floor.json
    python camera_shake_metrics.py --bundle B.tar --video clip.mp4 --floor floor.json --out run.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation
from scipy.spatial.transform import Rotation

from camera_metrics import Bundle, video_frames
from first_frame import CUT_MIN, check

BANDS_HZ = ((0.1, 0.5), (0.5, 1.0), (1.0, 3.0), (3.0, 6.0), (6.0, 12.0))
# The bands of shot/handheld.ts (SHAKE_BANDS_HZ). The velocity bands above start at 0.1 Hz to leave the slow bends of the
# intended path out; the layer has no path in it, so it is read from 0.05 Hz like the profile table.
LAYER_BANDS_HZ = ((0.05, 0.5), (0.5, 1.0), (1.0, 3.0), (3.0, 6.0), (6.0, 12.0))
AXES = ("pitch", "yaw", "roll")
LAG_FRAMES = 6
JUDGEABLE_OVER_FLOOR = 3.0
# A truth band below this holds only rounding error: it has no gain, correlation or lag.
NO_MOTION_DEG_S = 1e-6
SCREEN_WINDOW = 5
SCREEN_SHAKE_PERCENT = 1.0
INLIER_PX = 1.5
MIN_INLIERS = 12
RANSAC_ITERATIONS = 200
MAX_CORNERS = 500
FORWARD_BACKWARD_PX = 1.0
ACTOR_MARGIN_PX = 6


# ---------------------------------------------------------------- rotation from rays (no OpenCV)


def kabsch_rotation(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Rotation R that best maps unit rays `source` onto `target`, target ~ source @ R.T, without centring (Wahba).
    Both are (..., n, 3); a stack of problems gives a stack of rotations."""
    u, _, vt = np.linalg.svd(np.swapaxes(target, -1, -2) @ source)
    u[..., 2] *= np.sign(np.linalg.det(u @ vt))[..., None]
    return u @ vt


def pair_rotation(points_a: np.ndarray, points_b: np.ndarray, k_a: np.ndarray, k_b: np.ndarray,
                  seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """R_a^T R_b, the camera's rotation from frame a to frame b, from (n >= 2, 2) pixels of the same points in both
    frames, taken as far. Returns the rotation and the inlier mask of the RANSAC fit (INLIER_PX in frame a)."""
    def rays(points: np.ndarray, k: np.ndarray) -> np.ndarray:
        out = np.c_[points, np.ones(len(points))] @ np.linalg.inv(k).T
        return out / np.linalg.norm(out, axis=1, keepdims=True)

    source, target = rays(points_b, k_b), rays(points_a, k_a)
    threshold = INLIER_PX / k_a[0, 0]
    rng = np.random.default_rng(seed)
    first = rng.integers(len(source), size=RANSAC_ITERATIONS)
    second = (first + rng.integers(1, len(source), size=RANSAC_ITERATIONS)) % len(source)
    samples = np.stack([first, second], 1)
    candidates = kabsch_rotation(source[samples], target[samples])
    residual = np.linalg.norm(target - source @ np.swapaxes(candidates, -1, -2), axis=-1)
    inliers = residual[np.argmax((residual < threshold).sum(1))] < threshold
    for _ in range(2):
        rotation = kabsch_rotation(source[inliers], target[inliers])
        inliers = np.linalg.norm(target - source @ rotation.T, axis=1) < threshold
    return rotation, inliers


def shot_cameras(manifest: dict) -> int:
    """How many of the bundle's cameras lie at or before the shot's last frame. The export schedule can run up to one
    frame step past it, where the camera path holds, and that short last step would read as a jolt in every band."""
    last = manifest["shotDurationFrames"] - 1
    return sum(camera["shotFrame"] <= last + 1e-6 for camera in manifest["cameras"])


def frame_steps(rotations: np.ndarray) -> np.ndarray:
    """(N-1, 3, 3) R_t^T R_{t+1} of (N, 3, 3) camera-to-world rotations."""
    return np.einsum("nji,njk->nik", rotations[:-1], rotations[1:])


def angular_velocity(steps: np.ndarray, fps: float) -> np.ndarray:
    """(M, 3) rotation vectors of per-frame rotation steps in degrees per second: pitch, yaw, roll. NaN steps give NaN rows."""
    out = np.full((len(steps), 3), np.nan)
    known = np.isfinite(steps).all((1, 2))
    if known.any():
        out[known] = Rotation.from_matrix(steps[known]).as_rotvec(degrees=True) * fps
    return out


def rotation_velocity(pairs: list[tuple[np.ndarray, np.ndarray] | None], intrinsics: np.ndarray,
                      fps: float) -> tuple[np.ndarray, np.ndarray]:
    """Estimated angular velocity (M, 3) from point pairs between frame t and t + 1 (`pairs[t]`, None to skip) and the
    (N, 3, 3) K of the frames; and the inlier count of each pair. Pairs with fewer than MIN_INLIERS are NaN rows."""
    steps = np.full((len(pairs), 3, 3), np.nan)
    inliers = np.zeros(len(pairs), int)
    for index, pair in enumerate(pairs):
        if pair is None or len(pair[0]) < MIN_INLIERS:
            continue
        rotation, agree = pair_rotation(*pair, intrinsics[index], intrinsics[index + 1], seed=index)
        inliers[index] = agree.sum()
        if inliers[index] >= MIN_INLIERS:
            steps[index] = rotation
    return angular_velocity(steps, fps), inliers


# ---------------------------------------------------------------- band and screen metrics


def band_pass(series: np.ndarray, fps: float, band: tuple[float, float]) -> np.ndarray:
    """Zero-phase FFT band-pass of `series` along its first axis, keeping [low, high) Hz. The series is mirrored
    first, so its two ends meet without a jump."""
    mirrored = np.concatenate([series, series[::-1]])
    spectrum = np.fft.rfft(mirrored, axis=0)
    frequency = np.fft.rfftfreq(len(mirrored), 1 / fps)
    spectrum[(frequency < band[0]) | (frequency >= band[1])] = 0
    return np.fft.irfft(spectrum, len(mirrored), axis=0)[: len(series)]


def shake_layer(c2w: np.ndarray, intent: np.ndarray, fps: float) -> dict:
    """The hand-shake layer a bundle carries: each camera against its `intent_c2w`, as the editor composed it
    (shot/handheld.ts). Rotation R_intent^T R as a rotation vector in degrees (pitch, yaw, roll, OpenCV axes), and the
    offset R_intent^T (p - p_intent) in millimetres; RMS of the angles in each band of `LAYER_BANDS_HZ`, the bands of
    `HANDHELD_PROFILE_TABLE`, so a profile can be checked against the bundle that carries it."""
    rotation = np.einsum("nji,njk->nik", intent[:, :3, :3], c2w[:, :3, :3])
    angles = Rotation.from_matrix(rotation).as_rotvec(degrees=True)
    offset = np.einsum("nji,nj->ni", intent[:, :3, :3], c2w[:, :3, 3] - intent[:, :3, 3]) * 1000
    return {
        "max_deg": float(np.linalg.norm(angles, axis=1).max()),
        "bands": [{"band_hz": list(band), "rms_deg": dict(zip(AXES, (_rms(band_pass(angles[:, axis], fps, band)) for axis in range(3))))}
                  for band in LAYER_BANDS_HZ if band[1] <= fps / 2],
        "translation_rms_mm": dict(zip("xyz", (_rms(offset[:, axis] - offset[:, axis].mean()) for axis in range(3)))),
    }


def _rms(series: np.ndarray) -> float:
    """RMS of the per-frame magnitude, over all axes the series has."""
    return float(np.sqrt(np.mean(np.sum(series.reshape(len(series), -1) ** 2, axis=1))))


def _pearson(a: np.ndarray, b: np.ndarray) -> float | None:
    a, b = a - a.mean(0), b - b.mean(0)
    scale = np.sqrt(np.sum(a * a) * np.sum(b * b))
    return float(np.sum(a * b) / scale) if scale > 0 else None


def _lag(truth: np.ndarray, estimate: np.ndarray) -> int | None:
    """Shift k within +/-LAG_FRAMES whose estimate[t + k] best correlates with truth[t]; positive when the estimate lags."""
    count, best = len(truth), None
    for shift in range(-LAG_FRAMES, LAG_FRAMES + 1):
        score = _pearson(truth[max(0, -shift): count - max(0, shift)], estimate[max(0, shift): count - max(0, -shift)])
        if score is not None and (best is None or score > best[0]):
            best = (score, shift)
    return None if best is None else best[1]


def _band_numbers(truth: np.ndarray, estimate: np.ndarray | None, floor_error: float | None) -> dict:
    truth_rms = _rms(truth)
    if estimate is None:
        return {"truth_rms_deg_s": truth_rms}
    estimate_rms, moving = _rms(estimate), truth_rms > NO_MOTION_DEG_S
    return {
        "truth_rms_deg_s": truth_rms, "estimate_rms_deg_s": estimate_rms, "error_rms_deg_s": _rms(estimate - truth),
        "gain": estimate_rms / truth_rms if moving else None,
        "correlation": _pearson(truth, estimate) if moving else None, "lag_frames": _lag(truth, estimate) if moving else None,
        "floor_error_rms_deg_s": floor_error,
        "judgeable": None if floor_error is None else bool(truth_rms > JUDGEABLE_OVER_FLOOR * floor_error),
    }


def compare_bands(truth: np.ndarray, estimate: np.ndarray | None, fps: float,
                  floor_bands: list[dict] | None = None) -> list[dict]:
    """Numbers of each band under the Nyquist frequency, all axes together and per axis (`axes`), for (M, 3) angular
    velocities of the same frames. Without an estimate only `truth_rms_deg_s`. `floor_bands` is the `bands` list of a
    floor run; its `error_rms_deg_s` decides `judgeable`."""
    floors = {tuple(entry["band_hz"]): entry for entry in floor_bands or []}
    out = []
    for band in (band for band in BANDS_HZ if band[1] <= fps / 2):
        truth_band = band_pass(truth, fps, band)
        estimate_band = None if estimate is None else band_pass(estimate, fps, band)
        floor = floors.get(band)
        entry = {"band_hz": list(band), **_band_numbers(truth_band, estimate_band, floor and floor["error_rms_deg_s"])}
        entry["axes"] = {
            axis: _band_numbers(truth_band[:, index], None if estimate_band is None else estimate_band[:, index],
                                floor and floor["axes"][axis]["error_rms_deg_s"])
            for index, axis in enumerate(AXES)
        }
        out.append(entry)
    return out


def _angle(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.arctan2(np.linalg.norm(np.cross(a, b), axis=-1), np.sum(a * b, axis=-1))


def screen_shake(rotations: np.ndarray, fx: np.ndarray, width: int, seconds: np.ndarray) -> dict:
    """Shake of (N, 3, 3) camera-to-world rotations on screen, in percent of the frame width, over the frames with a
    whole SCREEN_WINDOW around them: the largest, its time, the share of those frames above SCREEN_SHAKE_PERCENT, and
    the largest aim and roll parts. `fx` is per frame, in the pixels of `width`."""
    if len(rotations) < SCREEN_WINDOW:
        raise ValueError(f"Screen shake needs at least {SCREEN_WINDOW} frames.")
    half = SCREEN_WINDOW // 2
    inner = slice(half, len(rotations) - half)
    forward, up = rotations[:, :, 2], -rotations[:, :, 1]

    def mean_direction(vectors: np.ndarray) -> np.ndarray:
        windows = np.lib.stride_tricks.sliding_window_view(vectors, SCREEN_WINDOW, axis=0).mean(-1)
        return windows / np.linalg.norm(windows, axis=1, keepdims=True)

    mean_forward, mean_up = mean_direction(forward), mean_direction(up)
    aim = _angle(forward[inner], mean_forward) * fx[inner] / width * 100
    # Roll is the turn of the up vector about the frame's own forward axis, so the mean up is laid into that plane.
    level = mean_up - np.sum(mean_up * forward[inner], axis=1, keepdims=True) * forward[inner]
    roll = _angle(up[inner], level) * 0.5 * 100
    total = aim + roll
    worst = int(np.argmax(total))
    return {
        "max_percent": float(total[worst]), "max_seconds": float(seconds[inner][worst]),
        "share_above_1_percent": float(np.mean(total > SCREEN_SHAKE_PERCENT)),
        "aim_max_percent": float(aim.max()), "roll_max_percent": float(roll.max()),
    }


def bridge_gaps(estimate: np.ndarray) -> tuple[slice, np.ndarray]:
    """The span from the first to the last finite row of an (M, 3) estimate, and the estimate with the NaN rows inside
    that span filled linearly."""
    known = np.isfinite(estimate).all(1)
    if known.sum() < 2:
        raise SystemExit("Fewer than two frame pairs could be tracked.")
    first, last = np.flatnonzero(known)[[0, -1]]
    rows = np.arange(len(estimate))
    filled = np.stack([np.interp(rows, rows[known], estimate[known, axis]) for axis in range(3)], 1)
    return slice(int(first), int(last) + 1), filled


# ---------------------------------------------------------------- tracking (OpenCV)


def _import_cv2():
    try:
        import cv2
    except ImportError as error:
        raise SystemExit("Tracking needs OpenCV (cv2). Run in the WSL estimator env (setup_estimators.sh), "
                         "or use --truth-only.") from error
    return cv2


def actor_pixels(bundle: Bundle, index: int) -> np.ndarray:
    """(H, W) bool at the bundle's size: actor pixels of the `instance` channel and ACTOR_MARGIN_PX around them."""
    instance = bundle.image("instance", index)
    actor = np.zeros(instance.shape[:2], bool)
    for entry in bundle.manifest["instances"]:
        if entry["role"] == "actor":
            actor |= (instance == np.array(entry["color"], dtype=instance.dtype)).all(-1)
    return binary_dilation(actor, iterations=ACTOR_MARGIN_PX)


def track_pairs(frames: list[np.ndarray], keep_out: list[np.ndarray] | None = None) -> list[tuple[np.ndarray, np.ndarray]]:
    """Corners of each RGB frame tracked into the next, kept when the track also comes back (pyramidal Lucas-Kanade):
    (n, 2) pixels in frame t and in frame t + 1. `keep_out[t]` (any size, resized to the frame) marks pixels of frame t
    where no corner may start or land."""
    cv2 = _import_cv2()
    height, width = frames[0].shape[:2]
    gray = [cv2.cvtColor(frame, cv2.COLOR_RGB2GRAY) for frame in frames]
    masks = None if keep_out is None else [
        cv2.resize(mask.astype(np.uint8), (width, height), interpolation=cv2.INTER_NEAREST).astype(bool) for mask in keep_out]
    flow = {"winSize": (21, 21), "maxLevel": 3}
    pairs = []
    for index in range(len(frames) - 1):
        allowed = None if masks is None else (~masks[index]).astype(np.uint8) * 255
        corners = cv2.goodFeaturesToTrack(gray[index], MAX_CORNERS, 0.01, 10, mask=allowed)
        if corners is None:
            pairs.append((np.empty((0, 2)), np.empty((0, 2))))
            continue
        ahead, found, _ = cv2.calcOpticalFlowPyrLK(gray[index], gray[index + 1], corners, None, **flow)
        back, found_back, _ = cv2.calcOpticalFlowPyrLK(gray[index + 1], gray[index], ahead, None, **flow)
        start, end = corners[:, 0].astype(np.float64), ahead[:, 0].astype(np.float64)
        keep = (found[:, 0] == 1) & (found_back[:, 0] == 1) & (np.linalg.norm(back[:, 0] - start, axis=1) < FORWARD_BACKWARD_PX)
        keep &= (end >= 0).all(1) & (end[:, 0] < width - 0.5) & (end[:, 1] < height - 0.5)
        if masks is not None:
            landing = np.round(np.clip(end, 0, [width - 1, height - 1])).astype(int)
            keep &= ~masks[index + 1][landing[:, 1], landing[:, 0]]
        pairs.append((start[keep], end[keep]))
    return pairs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True, help="Condition bundle, tar or extracted folder.")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--video", type=Path, help="Generated clip with one frame per bundle camera.")
    source.add_argument("--rgb", action="store_true", help="Track the bundle's rgb channel: the floor.")
    source.add_argument("--truth-only", action="store_true", help="Only the bundle camera. Needs no OpenCV.")
    parser.add_argument("--floor", type=Path, help="Output of an --rgb run on the same bundle.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.floor and args.truth_only:
        parser.error("--floor judges an estimate; --truth-only has none.")

    bundle = Bundle(args.bundle)
    manifest = bundle.manifest
    count = shot_cameras(manifest)
    c2w, seconds = (values[:count] for values in bundle.cameras())
    rotations = c2w[:, :3, :3]
    intrinsics = np.array([camera["K"] for camera in manifest["cameras"][:count]], dtype=np.float64)
    fps = float(manifest["fps"])
    truth = angular_velocity(frame_steps(rotations), fps)
    result = {
        "shot": manifest.get("shotId"), "spec": manifest.get("spec"), "bundle": str(args.bundle), "fps": fps,
        "video": str(args.video) if args.video else "bundle rgb (floor)" if args.rgb else None,
        "cameras_in_shot": count,
        "screen_shake": screen_shake(rotations, intrinsics[:, 0, 0], manifest["width"], seconds),
    }
    if all("intent_c2w" in camera for camera in manifest["cameras"][:count]):
        intent = np.array([camera["intent_c2w"] for camera in manifest["cameras"][:count]], dtype=np.float64)
        result["layer"] = {"handheld": manifest.get("camera_handheld"), **shake_layer(c2w, intent, fps)}
    if args.truth_only:
        result["bands"] = compare_bands(truth, None, fps)
    else:
        floor_bands = None
        if args.floor:
            floor = json.loads(args.floor.read_text())
            if floor.get("shot") != result["shot"] or any("error_rms_deg_s" not in band for band in floor["bands"]):
                raise SystemExit(f"--floor must be an --rgb run of shot {result['shot']}.")
            floor_bands = floor["bands"]
        _import_cv2()
        frames = video_frames(args.video) if args.video else [bundle.image("rgb", index) for index in range(count)]
        if args.video and len(frames) != len(manifest["cameras"]):
            raise SystemExit(f"The video has {len(frames)} frames; the bundle has {len(manifest['cameras'])} cameras.")
        frames = frames[:count]
        height, width = frames[0].shape[:2]
        scaled = intrinsics * np.array([width / manifest["width"], height / manifest["height"], 1])[:, None]
        masked = "instance" in manifest.get("channels", {}) and any(entry["role"] == "actor" for entry in manifest["instances"])
        pairs = track_pairs(frames, [actor_pixels(bundle, index) for index in range(len(frames))] if masked else None)
        # `check` also scores a room photo; only its frame-0 cut ratio is read here.
        cut = check(frames, room=frames[0])["cut"] >= CUT_MIN
        if cut:
            pairs[0] = None
        estimate, inliers = rotation_velocity(pairs, scaled, fps)
        span, filled = bridge_gaps(estimate)
        tracked = np.isfinite(estimate).all(1)
        result["bands"] = compare_bands(truth[span], filled[span], fps, floor_bands)
        result["tracking"] = {
            "first_frame_cut": bool(cut), "actors_masked": bool(masked), "pairs": len(pairs),
            "pairs_tracked": int(tracked.sum()), "pairs_filled": int((~tracked[span]).sum()),
            "span_pairs": [span.start, span.stop], "median_inliers": float(np.median(inliers[tracked])),
        }
    args.out.write_text(json.dumps(result, indent=1))
    summary = {"shot": result["shot"], "screen_shake_max_percent": result["screen_shake"]["max_percent"],
               "bands": {f"{band['band_hz'][0]}-{band['band_hz'][1]}": {key: band.get(key) for key in ("truth_rms_deg_s", "gain", "correlation", "judgeable")}
                         for band in result["bands"]}}
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
