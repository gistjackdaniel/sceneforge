"""One channel of a condition bundle as a video, so the editor can play the proxy beside the clip made from it.

    python bundle_clip.py --bundle shot-h3-ref2va-conditions.tar --out proxy.mp4 [--channel rgb]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
from run_h3_ref2va import write_mp4  # noqa: E402

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--channel", default="rgb")
    args = parser.parse_args()
    bundle = Bundle(args.bundle)
    write_mp4(args.out, np.stack([bundle.image(args.channel, index) for index in range(len(bundle.manifest["cameras"]))]), bundle.manifest["fps"])
