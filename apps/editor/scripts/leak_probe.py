"""Leak probe numbers of a clip: what a reference picture gave the clip that it was not meant to give.

A probe changes one attribute of one reference and keeps the rest (2026-12-05 direction note, section 5). The clip from
the changed reference is compared with the clip from the original one. This script measures two attributes away from
the actors, where a reference picture of an actor should decide nothing:

- `hue_share`: the share of the background whose hue lies in `--hue LOW:HIGH` degrees and that is saturated and
  bright enough to read as that color. Give the actor pictures a backdrop of a color the scene lacks, and this share
  is the backdrop that reached the scene.
- `right_minus_left`: mean brightness of the right half of the background minus the left half, 0 to 1 scale. Mirror
  the room picture, and a clip that takes its lighting from the picture changes sign.

The background is every 16 px cell that holds no actor pixel of the bundle's `instance` channel and has no such cell
within `--margin` cells. The margin covers a generated body that is wider than the mesh. Pose leak is not here:
`pose_metrics.py` reports it as `facing_agreement`.

    python leak_probe.py --bundle B.tar --video clip.mp4 --label R3s1bg --seed 0 --hue 290:340 --out leak.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames

CELL = 16
SATURATION_MIN = 0.35
VALUE_MIN = 0.2


def cells(image: np.ndarray, reduce) -> np.ndarray:
    """(H, W, ...) reduced over CELL x CELL blocks. Rows and columns past the last whole block are dropped."""
    rows, columns = image.shape[0] // CELL, image.shape[1] // CELL
    blocks = image[: rows * CELL, : columns * CELL].reshape(rows, CELL, columns, CELL, *image.shape[2:])
    return reduce(reduce(blocks, 3), 1)


def background(instance: np.ndarray, actor_colors: list[list[int]], margin: int) -> np.ndarray:
    """Boolean cell grid: True where neither the cell nor any cell within `margin` holds an actor pixel."""
    actor = np.zeros(instance.shape[:2], bool)
    for color in actor_colors:
        actor |= (instance == np.array(color, dtype=instance.dtype)).all(-1)
    near = cells(actor, np.max)
    for _ in range(margin):
        padded = np.pad(near, 1)
        near = padded[1:-1, 1:-1] | padded[:-2, 1:-1] | padded[2:, 1:-1] | padded[1:-1, :-2] | padded[1:-1, 2:]
    return ~near


def hue_degrees(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Hue in degrees, saturation and value of (..., 3) colors in 0 to 1."""
    high, low = rgb.max(-1), rgb.min(-1)
    spread = np.maximum(high - low, 1e-9)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    hue = np.where(high == r, (g - b) / spread % 6, np.where(high == g, (b - r) / spread + 2, (r - g) / spread + 4)) * 60
    return hue, (high - low) / np.maximum(high, 1e-9), high


def frame_numbers(frame: np.ndarray, keep: np.ndarray, hue: tuple[float, float]) -> tuple[float, float]:
    """(hue_share, right_minus_left) of one (H, W, 3) uint8 frame over the background cells `keep`."""
    color = cells(frame.astype(np.float32) / 255, np.mean)
    degrees, saturation, value = hue_degrees(color)
    in_hue = (degrees >= hue[0]) & (degrees <= hue[1]) & (saturation >= SATURATION_MIN) & (value >= VALUE_MIN)
    luma = color @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    half = keep.shape[1] // 2
    left, right = keep[:, :half], keep[:, half:]
    balance = float(luma[:, half:][right].mean() - luma[:, :half][left].mean()) if left.any() and right.any() else float("nan")
    return float(in_hue[keep].mean()) if keep.any() else float("nan"), balance


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--video", type=Path, help="Generated clip. Omit to measure the bundle's rgb channel.")
    parser.add_argument("--label")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--hue", default="290:340", help="LOW:HIGH in degrees. The default is magenta.")
    parser.add_argument("--margin", type=int, default=3, help="Cells around the actors that are left out.")
    parser.add_argument("--every", type=int, default=4, help="Measure every Nth frame.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    bundle = Bundle(args.bundle)
    manifest = bundle.manifest
    count = len(manifest["cameras"])
    frames = video_frames(args.video) if args.video else [bundle.image("rgb", index) for index in range(count)]
    if len(frames) != count:
        raise SystemExit(f"The video has {len(frames)} frames; the bundle has {count} cameras.")
    actor_colors = [instance["color"] for instance in manifest["instances"] if instance["role"] == "actor"]
    low, high = (float(value) for value in args.hue.split(":"))
    rows = []
    for index in range(0, count, args.every):
        keep = background(bundle.image("instance", index), actor_colors, args.margin)
        rows.append((*frame_numbers(frames[index], keep, (low, high)), float(keep.mean())))
    shares, balances, kept = (np.array(column) for column in zip(*rows))
    result = {
        "hue_share": float(np.nanmean(shares)), "hue_share_max_frame": float(np.nanmax(shares)), "hue_degrees": [low, high],
        "right_minus_left": float(np.nanmean(balances)), "background_share": float(kept.mean()), "frames": len(rows),
        "label": args.label or ("floor" if not args.video else "unlabeled"), "seed": args.seed, "shot": manifest.get("shotId"),
        "bundle": str(args.bundle), "video": str(args.video) if args.video else "bundle rgb (floor)",
    }
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps({key: result[key] for key in ("shot", "label", "seed", "hue_share", "right_minus_left", "background_share")}))


if __name__ == "__main__":
    main()
