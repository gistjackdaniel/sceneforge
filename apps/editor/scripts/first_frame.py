"""Does a generated clip open on the room reference photo and cut to the shot on frame 1? (2026-12-06 probes)

H3 Ref2VA sometimes draws frame 0 as the room photo and cuts to the 3D room on frame 1. `camera_metrics.py` aligns on
frame 0, so such a clip reads 1.5-3.5 m of camera error from that one frame. This check finds those clips.

- `cut`: the change from frame 0 to frame 1 over the median change between the later neighbor frames.
- `room0`, `room1`: the distance of frame 0 and of frame 1 to the room photo, the mean absolute difference of 64x36
  grayscale thumbnails (0-255).
- `room_copy`: `cut` is at least 10 and `room0` is at least 15 below `room1`. On the 42 clips of 2026-12-06 the five
  copies had `cut` 28-70 and a gap of 25-42. The other clips had `cut` at most 11.6 and a gap of at most 5.

With `--patch`, a clip flagged `room_copy` is also written with frame 0 replaced by frame 1, so the camera can be
measured without the cut. Writing the mp4 again moves `cam_trans_m` by about 0.02 m on its own.

    python first_frame.py --clip V.mp4 --room artifacts/h3-a5/references/room-s1.png --label R3s1 --shot eval-h-cross \
        --seed 0 --out first.json [--patch V-f1.mp4]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from camera_metrics import video_frames

CUT_MIN = 10.0
ROOM_GAP_MIN = 15.0
FRAMES_READ = 48


def thumb(rgb: np.ndarray) -> np.ndarray:
    import cv2

    return cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY), (64, 36), interpolation=cv2.INTER_AREA).astype(np.float32)


def check(frames: list[np.ndarray], room: np.ndarray) -> dict:
    """`cut`, `room0`, `room1` and `room_copy` of RGB frames against the RGB room photo."""
    small = [thumb(frame) for frame in frames[:FRAMES_READ]]
    target = thumb(room)
    steps = [float(np.abs(a - b).mean()) for a, b in zip(small, small[1:])]
    cut = steps[0] / max(float(np.median(steps[1:])), 1e-6)
    room0, room1 = float(np.abs(small[0] - target).mean()), float(np.abs(small[1] - target).mean())
    return {"cut": cut, "room0": room0, "room1": room1, "room_copy": cut >= CUT_MIN and room1 - room0 >= ROOM_GAP_MIN}


def write_patched(frames: list[np.ndarray], target: Path, fps: float = 24) -> None:
    import cv2

    patched = [frames[1], *frames[1:]]
    writer = cv2.VideoWriter(str(target), cv2.VideoWriter_fourcc(*"mp4v"), fps, (patched[0].shape[1], patched[0].shape[0]))
    for frame in patched:
        writer.write(cv2.cvtColor(frame, cv2.COLOR_RGB2BGR))
    writer.release()


def main() -> None:
    from PIL import Image

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--clip", type=Path, required=True)
    parser.add_argument("--room", type=Path, required=True, help="The room reference photo the clip was made with.")
    parser.add_argument("--label")
    parser.add_argument("--shot")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--patch", type=Path, help="Where to write the frame-0-replaced copy when the clip is a room copy.")
    args = parser.parse_args()
    frames = video_frames(args.clip)
    result = {"label": args.label, "shot": args.shot, "seed": args.seed, "video": str(args.clip), "room": str(args.room),
              **check(frames, np.asarray(Image.open(args.room).convert("RGB")))}
    if args.patch and result["room_copy"]:
        write_patched(frames, args.patch)
        result["patched"] = str(args.patch)
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps(result))


if __name__ == "__main__":
    main()
