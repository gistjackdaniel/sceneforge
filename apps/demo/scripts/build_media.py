"""Pack one edit into a single atlas video, so the page can never show its clips out of sync.

Rows, top to bottom: approved clip, edited clip, (whole regeneration), then half-size tiles:
edit mask | pixels changed by the edit, and below them pixels changed by the whole regeneration.
"Changed" is the rule of apps/editor/scripts/edit_locality.py: the largest channel difference is over 8.
Differences are measured on the original 1344x768 clips, before this atlas is compressed.

    python build_media.py OUT.mp4 --before A.mp4 --after B.mp4 --mask M.mp4 [--full F.mp4]
"""
import argparse, json, subprocess
import numpy as np
from PIL import Image

W, H, N, FPS, LEAK = 1344, 768, 192, 24, 8
TW, TH = 1120, 640


def frames(path):
    pipe = subprocess.Popen(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    for _ in range(N):
        yield np.frombuffer(pipe.stdout.read(W * H * 3), np.uint8).reshape(H, W, 3)


def fit(frame, width, height):
    return np.asarray(Image.fromarray(frame).resize((width, height), Image.LANCZOS if frame.ndim == 3 else Image.BOX))


args = argparse.ArgumentParser()
args.add_argument("out")
for name in ("before", "after", "mask"):
    args.add_argument(f"--{name}", required=True)
args.add_argument("--full")
args = args.parse_args()

rows = 3 if args.full else 2
height = TH * rows + (TH // 2) * (2 if args.full else 1)
encode = subprocess.Popen(
    ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{TW}x{height}", "-r", str(FPS), "-i", "-",
     "-c:v", "libx264", "-preset", "slow", "-crf", "27", "-pix_fmt", "yuv420p", "-g", "24", "-movflags", "+faststart",
     "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-vf", "scale=out_color_matrix=bt709", args.out],
    stdin=subprocess.PIPE)
outside, leak, leak_full, share = 0, 0, 0, 0
clips = [frames(path) for path in (args.before, args.after, args.mask, args.full) if path]
for shot in zip(*clips):
    before, after, mask = shot[0].astype(np.int16), shot[1].astype(np.int16), shot[2][..., 0] > 127
    changed = np.abs(after - before).max(-1) > LEAK
    outside += (~mask).sum(); share += mask.mean()
    leak += (changed & ~mask).sum()
    small = lambda values: np.repeat(fit(values.astype(np.uint8) * 255, TW // 2, TH // 2)[..., None], 3, -1)
    atlas = [fit(shot[0], TW, TH), fit(shot[1], TW, TH)]
    if args.full:
        changed_full = np.abs(shot[3].astype(np.int16) - before).max(-1) > LEAK
        leak_full += (changed_full & ~mask).sum()
        atlas.append(fit(shot[3], TW, TH))
    atlas.append(np.hstack([small(mask), small(changed)]))
    if args.full:
        atlas.append(np.hstack([small(changed_full), np.zeros((TH // 2, TW // 2, 3), np.uint8)]))
    encode.stdin.write(np.vstack(atlas).tobytes())
encode.stdin.close(); encode.wait()
print(json.dumps({"mask_share": share / N, "leak_out": leak / outside, "leak_out_full": leak_full / outside if args.full else None}))
