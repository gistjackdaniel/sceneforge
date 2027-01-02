"""Throwaway X1 prototype: does Union 2.0 follow DWPose-style face points?

Copies a bundle into a folder, draws 68 face points (white dots, DWPose's face style) on `pose_visible` from the
MediaPipe landmarks of the previz head crops (`expression_timing.py crops --video rgb` + `expression_landmarker.mjs`),
and drops the face track from `scene.json`, so the prompt says nothing about the expression.

    python face_points.py BUNDLE.tar CROPS_DIR OUT_DIR
"""
import json, sys, tarfile
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

# MediaPipe face mesh indices in iBUG 68 order: jaw, brows, nose, eyes, mouth.
IBUG68 = [162, 234, 93, 58, 172, 136, 149, 148, 152, 377, 378, 365, 397, 288, 323, 454, 389, 71, 63, 105, 66, 107, 336,
          296, 334, 293, 301, 168, 197, 5, 4, 75, 97, 2, 326, 305, 33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373,
          380, 61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181, 78, 82, 13, 312, 308, 317, 14, 87]
assert len(IBUG68) == 68
RADIUS = 2

bundle, crops, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
with tarfile.open(bundle) as tar:
    tar.extractall(out)
index = json.loads((crops / "index.json").read_text())
landmarks = json.loads((crops / "landmarks.json").read_text())
drawn = 0
by_frame = {}
for entry in index["crops"]:
    points = landmarks.get(entry["file"]) if entry["file"] else None
    if points:
        by_frame.setdefault(entry["frame"], []).append((entry["box"], points))
for frame, faces in by_frame.items():
    path = out / "pose_visible" / f"{frame:04d}.png"
    image = Image.open(path).convert("RGB")
    draw = ImageDraw.Draw(image)
    for (u, v, side), points in faces:
        half = side // 2
        for index_68 in IBUG68:
            x, y = points[index_68]
            px, py = u - half + x * 2 * half, v - half + y * 2 * half
            draw.ellipse((px - RADIUS, py - RADIUS, px + RADIUS, py + RADIUS), fill=(255, 255, 255))
    image.save(path)
    drawn += 1
scene = json.loads((out / "scene.json").read_text())
for subject in scene["subjects"]:
    subject.pop("face", None)
(out / "scene.json").write_text(json.dumps(scene))
print(json.dumps({"frames_with_face_points": drawn, "out": str(out)}))
