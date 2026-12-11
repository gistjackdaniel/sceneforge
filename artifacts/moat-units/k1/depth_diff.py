"""Where two condition bundles of one camera path differ in `depth`. (H3 adapter plan, unit K1)

Two bundles exported by one machine from the same scene give the same depth bytes. This counts, per frame, the pixels
whose depth differs by more than 1 mm, and says how many of them lie in the head box of the actor named by --actor: a
box around the actor's nose and ear points, grown by half its size.

    python depth_diff.py A.tar B.tar --actor inst_fixture_actor_a --out diff.json

Run from apps/editor/scripts, or with that folder on PYTHONPATH.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from camera_metrics import Bundle

HEAD = (0, 14, 15, 16, 17)  # nose, eyes and ears in the OpenPose body order
MM = 1e-3


def head_box(camera: dict, actor: str) -> tuple[int, int, int, int] | None:
    person = next(person for person in camera["people"] if person["persistentId"] == actor)
    pixels = np.array([person["body"][index]["pixel"] for index in HEAD if person["body"][index]])
    if not len(pixels):
        return None
    (x0, y0), (x1, y1) = pixels.min(0), pixels.max(0)
    grow = max(x1 - x0, y1 - y0, 8) / 2
    return int(x0 - grow), int(y0 - grow), int(x1 + grow) + 1, int(y1 + grow) + 1


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("first", type=Path)
    parser.add_argument("second", type=Path)
    parser.add_argument("--actor", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    first, second = Bundle(args.first), Bundle(args.second)
    cameras = first.manifest["cameras"]
    if len(cameras) != len(second.manifest["cameras"]):
        raise SystemExit("The bundles have different frame counts.")
    frames = []
    for index, camera in enumerate(cameras):
        differs = np.abs(first.depth(index) - second.depth(index)) > MM
        box = head_box(camera, args.actor)
        inside = int(differs[max(box[1], 0):box[3], max(box[0], 0):box[2]].sum()) if box else 0
        frames.append({"frame": index, "seconds": round(camera["seconds"], 3), "pixels": int(differs.sum()), "in_head": inside})
    changed = [frame for frame in frames if frame["pixels"]]
    total = sum(frame["pixels"] for frame in frames)
    record = {
        "first": {"shot": first.manifest["shotId"], "file": args.first.name},
        "second": {"shot": second.manifest["shotId"], "file": args.second.name},
        "actor": args.actor,
        "threshold_m": MM,
        "frames": len(frames),
        "frames_that_differ": len(changed),
        "pixels_that_differ": total,
        "share_in_head": round(sum(frame["in_head"] for frame in frames) / total, 4) if total else None,
        "seconds_that_differ": [changed[0]["seconds"], changed[-1]["seconds"]] if changed else None,
        "per_frame": changed,
    }
    args.out.write_text(json.dumps(record, indent=1) + "\n")
    print(json.dumps({key: value for key, value in record.items() if key != "per_frame"}))


if __name__ == "__main__":
    main()
