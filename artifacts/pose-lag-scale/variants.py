"""Which per-frame divisor makes the gesture lag measure the gesture? Synthetic clips on each shot's real joints and camera.

For each bundle and actor, clips are projected from the manifest's world joints, with 2 px of jitter:
- still: the actor's median stance at each frame's hips (no gesture), through the shot camera or a camera held at frame 0.
- late by 4: the joints of 4 frames earlier, through the shot camera or a held camera. Late by -3: through the shot's
  cameras in reverse order.
A clip that stands still should give r below joint_pass.LAG_R_MIN. A late clip should give its delay.

Divisors of the wrist and ankle offsets:
  old  none (pixels)
  D1   none, and a fitted line is subtracted from each track
  A    the shot's projective scale fx / z of the hips, for both series
  B    truth by A; clip by A times the running median of clip-over-truth segment lengths
  E    each series by its own body size, pose_metrics.body_scale (what pose_metrics.py uses)

    python variants.py BUNDLE.tar [BUNDLE.tar ...]
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "editor" / "scripts"))
from camera_metrics import Bundle  # noqa: E402
from joint_pass import LAG_R_MIN  # noqa: E402
from pose_metrics import SIZE_SEGMENTS, TRACKS, best_lag, body_scale, relative_track, world_body  # noqa: E402

VARIANTS = ["old", "D1", "A", "B", "E"]


def project(world: np.ndarray, cameras: list[dict]) -> np.ndarray:
    """(F, 60, 2) pixels of (F, 18, 3) joints, the hand points NaN."""
    out = np.full((len(world), 60, 2), np.nan)
    for i, camera in enumerate(cameras):
        c2w, K = np.array(camera["c2w"], float), np.array(camera["K"], float)
        local = (world[i] - c2w[:3, 3]) @ c2w[:3, :3]
        out[i, :18] = local[:, :2] / local[:, 2:] * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]]
    return out


def projective_scale(world: np.ndarray, cameras: list[dict]) -> np.ndarray:
    scale = []
    for joints, camera in zip(world, cameras):
        c2w, K = np.array(camera["c2w"], float), np.array(camera["K"], float)
        scale.append(K[0, 0] / (((joints[8] + joints[11]) / 2 - c2w[:3, 3]) @ c2w[:3, :3])[2])
    return np.array(scale) / np.median(scale)


def running_median(x: np.ndarray, window: int = 25) -> np.ndarray:
    out = np.array([np.nanmedian(x[max(0, i - window // 2): i + window // 2 + 1]) for i in range(len(x))])
    ok = np.isfinite(out)
    return np.interp(np.arange(len(x)), np.flatnonzero(ok), out[ok])


def detrend(track: np.ndarray) -> np.ndarray:
    x, out = np.arange(len(track)), track.copy()
    for axis in (0, 1):
        ok = np.isfinite(track[:, axis])
        out[ok, axis] -= np.polyval(np.polyfit(x[ok], track[ok, axis], 1), x[ok])
    return out


def lag(variant: str, shot: np.ndarray, clip: np.ndarray, world: np.ndarray, cameras: list[dict]) -> tuple:
    ones = np.ones(len(shot))
    if variant in ("old", "D1"):
        divisors = ones, ones
    elif variant == "A":
        divisors = (projective_scale(world, cameras),) * 2
    elif variant == "B":
        lengths = [np.stack([np.linalg.norm(p[:, a] - p[:, b], axis=1) for a, b in SIZE_SEGMENTS], 1) for p in (clip, shot)]
        k = running_median(np.nanmedian(lengths[0] / lengths[1], 1))
        divisors = projective_scale(world, cameras), projective_scale(world, cameras) * k / np.median(k)
    else:
        divisors = body_scale(shot), body_scale(clip)
    tracks = [[relative_track(points, j, anchor, divisor) for j, anchor in TRACKS.values()] for points, divisor in zip((shot, clip), divisors)]
    if variant == "D1":
        tracks = [[detrend(track) for track in series] for series in tracks]
    return best_lag(*tracks)


def stance(world: np.ndarray) -> np.ndarray:
    """(F, 18, 3) median stance placed at each frame's hips and heading, as pose_metrics.stance_pixels places it."""
    hips = (world[:, 8] + world[:, 11]) / 2
    across = world[:, 11] - world[:, 8]
    angle = np.arctan2(across[:, 2], across[:, 0])
    cos, sin = np.cos(angle)[:, None], np.sin(angle)[:, None]
    offset = world - hips[:, None]
    body = np.nanmedian(np.stack([offset[..., 0] * cos + offset[..., 2] * sin, offset[..., 1], -offset[..., 0] * sin + offset[..., 2] * cos], -1), 0)
    return hips[:, None] + np.stack([body[:, 0] * cos - body[:, 2] * sin, np.broadcast_to(body[:, 1], cos.shape[:1] + body.shape[:1]),
                                     body[:, 0] * sin + body[:, 2] * cos], -1)


def main() -> None:
    rng = np.random.default_rng(0)
    confident_still = {variant: 0 for variant in VARIANTS}
    misread_late = {variant: 0 for variant in VARIANTS}
    for path in sys.argv[1:]:
        manifest = Bundle(Path(path)).manifest
        cameras = manifest["cameras"]
        held, reverse = [cameras[0]] * len(cameras), cameras[::-1]
        print(f"== {manifest.get('shotId')}  " + "  ".join(f"{v:>11}" for v in VARIANTS))
        for actor in [person["persistentId"] for person in cameras[0]["people"]]:
            world = np.stack([world_body(next(p for p in camera["people"] if p["persistentId"] == actor)) for camera in cameras])
            shot = project(world, cameras)
            earlier = lambda d: world[np.clip(np.arange(len(world)) - d, 0, len(world) - 1)]  # noqa: E731
            cases = {"still, shot camera": (project(stance(world), cameras), None),
                     "still, held camera": (project(stance(world), held), None),
                     "late 4, shot camera": (project(earlier(4), cameras), 4),
                     "late 4, held camera": (project(earlier(4), held), 4),
                     "late -3, reversed camera": (project(earlier(-3), reverse), -3)}
            print(f"  {actor}")
            for name, (clip, delay) in cases.items():
                clip = clip + rng.normal(0, 2.0, clip.shape)
                cells = []
                for variant in VARIANTS:
                    found, r = lag(variant, shot, clip, world, cameras)
                    confident = r is not None and r >= LAG_R_MIN
                    if delay is None:
                        confident_still[variant] += confident
                        mark = "*" if confident else " "
                    else:
                        misread_late[variant] += found != delay or not confident
                        mark = "x" if found != delay else "?" if not confident else " "
                    cells.append(f"{mark}{found!s:>3} {'-' if r is None else f'{r:.2f}':>5}")
                print(f"    {name:26s}" + "  ".join(f"{c:>11}" for c in cells))
    print(f"* a still clip read with r >= {LAG_R_MIN}: " + ", ".join(f"{v} {n}" for v, n in confident_still.items()))
    print("x a late clip read at another lag, ? at its lag with a lower r: " + ", ".join(f"{v} {n}" for v, n in misread_late.items()))


if __name__ == "__main__":
    main()
