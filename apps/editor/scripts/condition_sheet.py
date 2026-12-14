"""Condition sheet: what the video model gets from each bundle. One block per bundle, one row per channel, the same frames in each row.

`gray`, `depth`, `depth_background`, `pose` and `pose_visible` are drawn the way `run_h3_ref2va.py` feeds them to the
model. Each label names the bundle's shot and channel.

    python condition_sheet.py LOW.tar MID.tar HIGH.tar --out sheet.jpg [--channels gray,depth,pose_visible] [--frames 0,48,96,144,188]
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

from camera_metrics import Bundle
from contact_sheet import row
from run_h3_ref2va import CONTROL_CHANNELS, reference_frame

CHANNELS = tuple(dict.fromkeys(("gray", *CONTROL_CHANNELS)))


def main() -> None:
    import cv2

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("bundles", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--channels", default="gray,depth,pose_visible", help=f"Any of {', '.join(CHANNELS)}.")
    parser.add_argument("--frames", default="0,48,96,144,188")
    args = parser.parse_args()
    channels = args.channels.split(",")
    if unknown := set(channels) - set(CHANNELS):
        raise SystemExit(f"Unknown channels: {', '.join(sorted(unknown))}. Channels: {', '.join(CHANNELS)}.")
    indices = [int(index) for index in args.frames.split(",")]
    rows = []
    for path in args.bundles:
        bundle = Bundle(path)
        for channel in channels:
            rows.append(row({index: reference_frame(bundle, channel, index) for index in indices}, f"{bundle.manifest['shotId']} {channel}", indices))
    cv2.imwrite(str(args.out), cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 85])


if __name__ == "__main__":
    main()
