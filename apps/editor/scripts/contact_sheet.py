"""Contact sheet: the bundle's `rgb` on top, then one row per clip, the same frames in each row.

The facing and duplicate checks of the 2026-12-06 probes were read from these sheets by eye.

    python contact_sheet.py --bundle B.tar --out sheet.jpg CLIP.mp4 [CLIP.mp4 ...] [--frames 0,48,96,144,188]
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames

TILE_WIDTH = 480


def row(frames: dict[int, np.ndarray] | list[np.ndarray], label: str, indices: list[int]) -> np.ndarray:
    import cv2

    tiles = []
    for index in indices:
        frame = frames[index]
        tile = cv2.resize(frame, (TILE_WIDTH, TILE_WIDTH * frame.shape[0] // frame.shape[1]))
        cv2.putText(tile, f"{label} {index}", (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 0), 2)
        tiles.append(tile)
    return np.concatenate(tiles, 1)


def main() -> None:
    import cv2

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("clips", type=Path, nargs="+")
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--frames", default="0,48,96,144,188")
    args = parser.parse_args()
    indices = [int(index) for index in args.frames.split(",")]
    bundle = Bundle(args.bundle)
    rows = [row({index: bundle.image("rgb", index) for index in indices}, "bundle", indices)]
    for clip in args.clips:
        label = clip.stem.split("-h3-", 1)[-1]
        rows.append(row(video_frames(clip), label, indices))
    cv2.imwrite(str(args.out), cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])


if __name__ == "__main__":
    main()
