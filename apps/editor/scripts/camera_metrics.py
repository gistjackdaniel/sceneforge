"""Camera-following error of a video against its condition bundle (protocol §4, `cam_trans_m`).

The bundle is an editor condition export (`*-conditions.tar` or its extracted folder). Its `manifest.json`
holds the true camera per model frame: OpenCV `c2w` and `K`. The video is either a generated clip with one
frame per manifest camera, or the bundle's own `rgb` channel, whose error is the estimator floor.

Alignment follows the protocol. The estimated path is moved onto the true one at the first frame only:
rotation and translation from frame 0, scale from the ratio of the bundle depth to the estimated depth
on frame 0. Later frames keep that transform, so drift stays in the error.

Run in the WSL estimator env (`.local/camera-baseline/setup-estimators.sh`):

    python camera_metrics.py --bundle eval-h-cross-h3-ref2va.tar --estimator vggt --out floor.json
    python camera_metrics.py --bundle B.tar --video out.mp4 --estimator vggt --out run.json
"""
from __future__ import annotations

import argparse
import io
import json
import tarfile
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

# Frames whose estimate is non-finite or has depth on less than this share of pixels count as missing.
MIN_VALID_DEPTH_SHARE = 0.1
DRIFT_LIMIT_M = 0.02


@dataclass
class Estimate:
    """Per-frame estimator output for the frames it was given."""

    c2w: np.ndarray  # (N, 4, 4) OpenCV camera-to-world in the estimator's own frame and scale
    depth0: np.ndarray  # (H, W) z-depth of the first frame in the estimator's scale, 0 where unknown
    valid: np.ndarray  # (N,) bool, False for a missing frame


# ---------------------------------------------------------------- metrics (no estimator)


def first_frame_alignment(gt_c2w0: np.ndarray, est_c2w0: np.ndarray, scale: float) -> np.ndarray:
    """4x4 similarity that maps the scaled estimated frame-0 camera onto the true one."""
    scaled = est_c2w0.copy()
    scaled[:3, 3] *= scale
    return gt_c2w0 @ np.linalg.inv(scaled)


def align(est_c2w: np.ndarray, transform: np.ndarray, scale: float) -> np.ndarray:
    out = est_c2w.copy()
    out[:, :3, 3] *= scale
    return transform @ out


def rotation_error_deg(gt: np.ndarray, est: np.ndarray) -> np.ndarray:
    relative = np.einsum("nji,njk->nik", gt[:, :3, :3], est[:, :3, :3])
    cos = (np.trace(relative, axis1=1, axis2=2) - 1) / 2
    return np.degrees(np.arccos(np.clip(cos, -1, 1)))


def umeyama_sim3(source: np.ndarray, target: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    """Scale, rotation, translation that best map `source` points onto `target` points."""
    mu_s, mu_t = source.mean(0), target.mean(0)
    s, t = source - mu_s, target - mu_t
    u, d, vt = np.linalg.svd(t.T @ s / len(source))
    sign = np.eye(3)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        sign[2, 2] = -1
    rotation = u @ sign @ vt
    variance = (s**2).sum() / len(source)
    scale = float(np.trace(np.diag(d) @ sign) / variance) if variance > 0 else 1.0
    return scale, rotation, mu_t - scale * rotation @ mu_s


def depth_scale(gt_depth0: np.ndarray, est_depth0: np.ndarray) -> float:
    """Median of true over estimated depth where both are known. Shapes must match."""
    mask = (gt_depth0 > 0) & (est_depth0 > 0) & np.isfinite(gt_depth0) & np.isfinite(est_depth0)
    if mask.sum() < 100:
        raise ValueError("Too few pixels with depth on frame 0 to fix the scale.")
    return float(np.median(gt_depth0[mask] / est_depth0[mask]))


def camera_errors(gt_c2w: np.ndarray, est: Estimate, seconds: np.ndarray, gt_depth0: np.ndarray) -> dict:
    """Protocol §4 numbers for one clip. `gt_c2w`, `seconds` and `est` cover the same frames, frame 0 first."""
    if not est.valid[0]:
        raise ValueError("Frame 0 is missing, so the path cannot be aligned.")
    scale = depth_scale(gt_depth0, est.depth0)
    transform = first_frame_alignment(gt_c2w[0], est.c2w[0], scale)
    aligned = align(est.c2w, transform, scale)
    trans = np.linalg.norm(aligned[:, :3, 3] - gt_c2w[:, :3, 3], axis=1)
    rot = rotation_error_deg(gt_c2w, aligned)
    # Frame 0 is the alignment anchor and is zero by construction; the statistics leave it out.
    scored = est.valid.copy()
    scored[0] = False
    if not scored.any():
        raise ValueError("No scored frames.")
    s_scale, s_rot, s_trans = umeyama_sim3(est.c2w[est.valid, :3, 3], gt_c2w[est.valid, :3, 3])
    sim_centers = (s_scale * (s_rot @ est.c2w[:, :3, 3].T)).T + s_trans
    sim_trans = np.linalg.norm(sim_centers - gt_c2w[:, :3, 3], axis=1)
    first = scored & (seconds < seconds[0] + 1)
    last = scored & (seconds > seconds[-1] - 1)
    first_mean = float(trans[first].mean()) if first.any() else float("nan")
    last_mean = float(trans[last].mean()) if last.any() else float("nan")
    return {
        "cam_trans_m": float(np.median(trans[scored])),
        "trans_p95_m": float(np.percentile(trans[scored], 95)),
        "rot_median_deg": float(np.median(rot[scored])),
        "rot_p95_deg": float(np.percentile(rot[scored], 95)),
        "sim3_trans_median_m": float(np.median(sim_trans[est.valid & scored])),
        "drift": {"first_second_mean_m": first_mean, "last_second_mean_m": last_mean,
                  "flag": bool(last_mean - first_mean >= DRIFT_LIMIT_M)},
        "missing_rate": float(1 - est.valid.mean()),
        "depth_scale": scale,
        # Scale that best fits the whole path. Far from `depth_scale` means the estimator's depth and poses disagree.
        "sim3_scale": s_scale,
        "per_frame": [{"seconds": float(t), "trans_m": float(e), "rot_deg": float(r), "valid": bool(v)}
                      for t, e, r, v in zip(seconds, trans, rot, est.valid)],
    }


# ---------------------------------------------------------------- bundle and video


class Bundle:
    def __init__(self, path: Path):
        self.path = path
        self.tar = tarfile.open(path) if path.is_file() else None
        self.manifest = json.loads(self.read("manifest.json"))

    def read(self, name: str) -> bytes:
        if self.tar:
            member = self.tar.extractfile(name)
            if member is None:
                raise FileNotFoundError(name)
            return member.read()
        return (self.path / name).read_bytes()

    def image(self, channel: str, index: int) -> np.ndarray:
        from PIL import Image

        return np.asarray(Image.open(io.BytesIO(self.read(f"{channel}/{index:04d}.png"))).convert("RGB"))

    def depth(self, index: int, channel: str = "depth") -> np.ndarray:
        """Linear camera z in meters, 0 where the ray missed. `channel` is `depth` or `depth_background`."""
        rgb = self.image(channel, index).astype(np.float64)
        far = self.manifest["cameras"][index]["depthFar"]
        z = far * (rgb[..., 0] + rgb[..., 1] / 255 + rgb[..., 2] / 65025) / 255
        z[(rgb == 255).all(-1)] = 0
        return z

    def cameras(self) -> tuple[np.ndarray, np.ndarray]:
        cams = self.manifest["cameras"]
        return np.array([c["c2w"] for c in cams], dtype=np.float64), np.array([c["seconds"] for c in cams])


def video_frames(path: Path) -> list[np.ndarray]:
    import cv2

    capture = cv2.VideoCapture(str(path))
    frames = []
    while True:
        ok, frame = capture.read()
        if not ok:
            break
        frames.append(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
    return frames


def pick(count: int, limit: int) -> np.ndarray:
    """Evenly spread frame indices, first and last kept."""
    return np.unique(np.round(np.linspace(0, count - 1, min(count, limit))).astype(int))


# ---------------------------------------------------------------- estimators


def _estimator_size(frame: np.ndarray) -> tuple[int, int]:
    """518 px wide, height on the 14 px patch grid, no crop. Both estimators see the whole frame."""
    width = 518
    return width, int(round(frame.shape[0] * width / frame.shape[1] / 14)) * 14


def _resize_nearest(image: np.ndarray, height: int, width: int) -> np.ndarray:
    rows = np.minimum((np.arange(height) + 0.5) * image.shape[0] / height, image.shape[0] - 1).astype(int)
    cols = np.minimum((np.arange(width) + 0.5) * image.shape[1] / width, image.shape[1] - 1).astype(int)
    return image[rows][:, cols]


def estimate_vggt(frames: list[np.ndarray], model_dir: Path) -> Estimate:
    import torch
    from vggt.models.vggt import VGGT
    from vggt.utils.pose_enc import pose_encoding_to_extri_intri

    width, height = _estimator_size(frames[0])
    images = np.stack([_resize_area(frame, height, width) for frame in frames]).astype(np.float32) / 255
    tensor = torch.from_numpy(images).permute(0, 3, 1, 2).cuda()
    model = VGGT.from_pretrained(str(model_dir)).cuda().eval()
    with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16):
        predictions = model(tensor)
    extrinsic, _ = pose_encoding_to_extri_intri(predictions["pose_enc"], tensor.shape[-2:])
    w2c = np.tile(np.eye(4), (len(frames), 1, 1))
    w2c[:, :3, :4] = extrinsic[0].float().cpu().numpy()
    c2w = np.linalg.inv(w2c)
    depth = predictions["depth"][0, ..., 0].float().cpu().numpy()
    valid = np.isfinite(c2w).all((1, 2)) & ((depth > 0).mean((1, 2)) >= MIN_VALID_DEPTH_SHARE)
    return Estimate(c2w=c2w, depth0=depth[0], valid=valid)


def estimate_mapanything(frames: list[np.ndarray], model_dir: Path) -> Estimate:
    import torch
    from mapanything.models import MapAnything
    from mapanything.utils.image import preprocess_inputs

    model = MapAnything.from_pretrained(str(model_dir)).cuda().eval()
    width, height = _estimator_size(frames[0])
    views = preprocess_inputs([{"img": torch.from_numpy(frame)} for frame in frames], resize_mode="fixed_size", size=(width, height))
    with torch.no_grad():
        predictions = model.infer(views, memory_efficient_inference=True, use_amp=True, amp_dtype="bf16",
                                  apply_mask=True, mask_edges=True)
    c2w = np.stack([p["camera_poses"][0].float().cpu().numpy() for p in predictions])
    depth = np.stack([p["depth_z"][0, ..., 0].float().cpu().numpy() for p in predictions])
    valid = np.isfinite(c2w).all((1, 2)) & ((depth > 0).mean((1, 2)) >= MIN_VALID_DEPTH_SHARE)
    return Estimate(c2w=c2w, depth0=depth[0], valid=valid)


def _resize_area(image: np.ndarray, height: int, width: int) -> np.ndarray:
    from PIL import Image

    return np.asarray(Image.fromarray(image).resize((width, height), Image.Resampling.BICUBIC))


ESTIMATORS = {"vggt": ("VGGT-1B", estimate_vggt), "mapanything": ("map-anything-apache", estimate_mapanything)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--video", type=Path, help="Generated clip. Omit to measure the bundle's rgb channel (the floor).")
    parser.add_argument("--estimator", choices=sorted(ESTIMATORS), default="vggt")
    parser.add_argument("--models", type=Path, default=Path.home() / "sf-cam/models")
    parser.add_argument("--max-frames", type=int, default=128,
                        help="Frames given to the estimator, spread evenly. VGGT on 16 GB: 128 frames take 12.8 GB; 189 spill and run 11x slower.")
    parser.add_argument("--label", help="Backbone or condition name the table groups by. Defaults to `floor` without --video.")
    parser.add_argument("--seed", type=int, help="Generation seed of --video, kept for the table.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    import torch

    bundle = Bundle(args.bundle)
    gt_c2w, seconds = bundle.cameras()
    if args.video:
        frames = video_frames(args.video)
        if len(frames) != len(gt_c2w):
            raise SystemExit(f"The video has {len(frames)} frames; the bundle has {len(gt_c2w)} cameras.")
    else:
        frames = None
    indices = pick(len(gt_c2w), args.max_frames)
    chosen = [frames[i] if frames else bundle.image("rgb", int(i)) for i in indices]
    model_name, estimate = ESTIMATORS[args.estimator]
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    est = estimate(chosen, args.models / model_name)
    seconds_spent = time.perf_counter() - started
    gt_depth0 = _resize_nearest(bundle.depth(0), *est.depth0.shape)
    result = camera_errors(gt_c2w[indices], est, seconds[indices], gt_depth0)
    result.update({
        "label": args.label or ("floor" if not args.video else "unlabeled"), "seed": args.seed,
        "bundle": str(args.bundle), "video": str(args.video) if args.video else "bundle rgb (floor)",
        "spec": bundle.manifest.get("spec"), "shot": bundle.manifest.get("shotId"),
        "estimator": args.estimator, "model": model_name, "frames_used": len(indices), "frames_total": len(gt_c2w),
        "estimator_seconds": seconds_spent, "peak_vram_gb": torch.cuda.max_memory_allocated() / 2**30,
    })
    args.out.write_text(json.dumps(result, indent=1))
    summary = {key: result[key] for key in ("shot", "estimator", "cam_trans_m", "rot_median_deg", "sim3_trans_median_m", "missing_rate", "frames_used", "estimator_seconds", "peak_vram_gb")}
    summary["drift"] = result["drift"]["flag"]
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
