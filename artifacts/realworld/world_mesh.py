"""One photo -> a shot world GLB the editor can import, placed so the shot camera at frame 0 sees the photo. Throwaway.

MoGe-2 reads metric points and the field of view of the photo (Z-Image draws 74-89 degrees; forcing the shot lens
bent the geometry). The shot camera (28 mm, 65.5 degrees) then sees the middle of the photo. A RANSAC plane on the lower
part of the picture is the floor. The world puts that floor at y = 0 and the camera at (0, h, CAMERA_Z) looking down
-Z, with h MoGe's camera height clamped to 1.35-1.65 m (the points scale by the clamp). Pixels MoGe
leaves out (sky) go to a far surface at 50 m. The GLB is one unlit, double-sided grid mesh textured with the photo,
so the editor's previz render of the room is the photo itself. Run in the Pixal3D env (WSL), which has MoGe:
    python world_mesh.py photo.png out_dir [--camera-z 2.2] [--pair-x 0.5]
Writes out_dir/<name>.glb and out_dir/<name>.json (camera keys, scale, floor fit, actor clearance).
"""
import argparse
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
import torch
from PIL import Image

FOV_X = 2 * math.degrees(math.atan(18 / 28))  # 28 mm on a 36 mm wide frame: the editor's eval shot lens.
EYE_MIN, EYE_MAX = 1.35, 1.65
FAR = 50.0
STEP = 2


def floor_plane(points: np.ndarray, valid: np.ndarray, rng: np.random.Generator) -> tuple[np.ndarray, float, float]:
    """(unit normal pointing up, camera height, inlier share) of the floor in the lower 38% of the picture."""
    h = points.shape[0]
    region = np.zeros_like(valid)
    region[int(h * 0.62):] = True
    cand = points[valid & region & (points[..., 2] < 20)]
    cand = cand[rng.choice(len(cand), min(len(cand), 60000), replace=False)]
    best, best_count = None, 0
    for _ in range(800):
        a, b, c = cand[rng.choice(len(cand), 3, replace=False)]
        n = np.cross(b - a, c - a)
        norm = np.linalg.norm(n)
        if norm < 1e-9:
            continue
        n = n / norm
        if n[1] > 0:
            n = -n  # OpenCV y points down, so up is -y.
        if -n[1] < 0.8:
            continue
        d = -n @ a
        count = int((np.abs(cand @ n + d) < 0.03).sum())
        if count > best_count:
            best, best_count = (n, d), count
    n, d = best
    inliers = cand[np.abs(cand @ n + d) < 0.03]
    centroid = inliers.mean(0)
    _, _, vt = np.linalg.svd(inliers - centroid, full_matrices=False)
    n = vt[-1] if vt[-1][1] < 0 else -vt[-1]
    d = -n @ centroid
    return n, float(d), best_count / len(cand)


def glb(positions: np.ndarray, uvs: np.ndarray, indices: np.ndarray, jpeg: bytes) -> bytes:
    blobs, views, offset = [], [], 0
    for data, target in ((positions.astype(np.float32).tobytes(), 34962), (uvs.astype(np.float32).tobytes(), 34962),
                         (indices.astype(np.uint32).tobytes(), 34963), (jpeg, None)):
        pad = (-len(data)) % 4
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)} | ({"target": target} if target else {}))
        blobs.append(data + b"\0" * pad)
        offset += len(data) + pad
    binary = b"".join(blobs)
    gltf = {
        "asset": {"version": "2.0", "generator": "sceneforge realworld world_mesh.py"},
        "extensionsUsed": ["KHR_materials_unlit"],
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "photo-world"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1}, "indices": 2, "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 1},
                       "extensions": {"KHR_materials_unlit": {}}, "doubleSided": True}],
        "textures": [{"source": 0, "sampler": 0}],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [{"bufferView": 3, "mimeType": "image/jpeg"}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
             "min": positions.min(0).tolist(), "max": positions.max(0).tolist()},
            {"bufferView": 1, "componentType": 5126, "count": len(uvs), "type": "VEC2"},
            {"bufferView": 2, "componentType": 5125, "count": int(indices.size), "type": "SCALAR"},
        ],
        "bufferViews": views,
        "buffers": [{"byteLength": len(binary)}],
    }
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * ((-len(text)) % 4)
    total = 12 + 8 + len(text) + 8 + len(binary)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(text), 0x4E4F534A) + text
            + struct.pack("<II", len(binary), 0x004E4942) + binary)


def clearance(world: np.ndarray, centers: list[tuple[float, float]], radius=0.38) -> list[int]:
    """Room points inside each actor's standing cylinder (0.15-1.9 m high)."""
    out = []
    for x, z in centers:
        inside = (np.hypot(world[:, 0] - x, world[:, 2] - z) < radius) & (world[:, 1] > 0.15) & (world[:, 1] < 1.9)
        out.append(int(inside.sum()))
    return out


def load_moge():
    from moge.model.v2 import MoGeModel
    return MoGeModel.from_pretrained("Ruicheng/moge-2-vitl").cuda().eval()


def infer(model, image: np.ndarray, fov_x: float | None = None) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(points in OpenCV camera axes, valid mask, normalized intrinsics) of one picture; `fov_x` None lets MoGe read it."""
    with torch.no_grad():
        result = model.infer(torch.tensor(image / 255, dtype=torch.float32).permute(2, 0, 1).cuda(), fov_x=fov_x)
    points = result["points"].cpu().numpy().astype(np.float64)
    valid = result["mask"].cpu().numpy().astype(bool) & np.isfinite(points).all(-1)
    return points, valid, result["intrinsics"].cpu().numpy()


def place(points: np.ndarray, valid: np.ndarray, intrinsics: np.ndarray, camera_z: float) -> dict:
    """Put the photo's points in the shot world: floor at y = 0, camera at (0, h, camera_z) looking down -Z."""
    h, w = points.shape[:2]
    n, height, share = floor_plane(points, valid, np.random.default_rng(0))
    eye_height = min(max(height, EYE_MIN), EYE_MAX)
    scale = eye_height / height
    # Pixels MoGe leaves out, and anything past FAR, sit on a far surface along their rays.
    fx, fy = intrinsics[0, 0] * w, intrinsics[1, 1] * h
    cx, cy = intrinsics[0, 2] * w, intrinsics[1, 2] * h
    jj, ii = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    rays = np.stack([(jj - cx) / fx, (ii - cy) / fy, np.ones_like(jj)], -1)
    far = FAR / scale
    depth = np.where(valid, np.minimum(points[..., 2], far), far)
    points = rays * depth[..., None]

    up = n
    f = np.array([0.0, 0.0, 1.0])
    forward = f - (f @ up) * up
    forward /= np.linalg.norm(forward)
    back = -forward
    right = np.cross(up, back)
    axes = np.stack([right, up, back])  # rows: world X, Y, Z in camera coordinates
    eye = np.array([0.0, eye_height, camera_z])
    look = axes @ f
    return {
        "world": points @ axes.T * scale + eye, "depth": depth, "far": far, "valid": valid, "eye": eye, "look": look,
        "scale": scale, "height": height, "share": share, "jj": jj, "ii": ii,
        "fov_x": math.degrees(2 * math.atan(0.5 / intrinsics[0, 0])),
        "roll": math.degrees(math.asin(np.clip((axes @ np.array([1.0, 0, 0]))[1], -1, 1))),
        "pitch": math.degrees(math.asin(np.clip(look[1], -1, 1))),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("photo", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--camera-z", type=float, default=2.1)
    parser.add_argument("--pair-x", type=float, default=0.5)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    name = args.photo.stem
    image = np.asarray(Image.open(args.photo).convert("RGB"))
    h, w = image.shape[:2]

    model = load_moge()
    points, valid, intrinsics = infer(model, image)
    del model
    torch.cuda.empty_cache()
    placed = place(points, valid, intrinsics, args.camera_z)
    world, depth, far, eye, look = placed["world"], placed["depth"], placed["far"], placed["eye"], placed["look"]
    height, scale, share, jj, ii = placed["height"], placed["scale"], placed["share"], placed["jj"], placed["ii"]
    pitch, roll = placed["pitch"], placed["roll"]

    room = world[valid & (depth < far * 0.99)]
    pair = [(-args.pair_x, 0.0), (args.pair_x, 0.0)]
    blocked = clearance(room, pair)
    # If the default spot is taken, look for the nearest clear one for the pair.
    best = None
    for dz in np.arange(-0.6, 0.61, 0.1):
        for dx in np.arange(-0.8, 0.81, 0.1):
            spot = [(x + dx, z + dz) for x, z in pair]
            if max(clearance(room, spot)) == 0:
                cost = dx * dx + dz * dz
                if best is None or cost < best[0]:
                    best = (cost, round(float(dx), 2), round(float(dz), 2))

    grid = world[::STEP, ::STEP]
    gh, gw = grid.shape[:2]
    uv = np.stack([(jj[::STEP, ::STEP]) / w, (ii[::STEP, ::STEP]) / h], -1)
    idx = np.arange(gh * gw).reshape(gh, gw)
    a, b, c, d = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, :-1].ravel(), idx[1:, 1:].ravel()
    triangles = np.stack([np.stack([a, c, b], -1), np.stack([b, c, d], -1)], 1).reshape(-1, 3)
    buffer = io.BytesIO()
    Image.fromarray(image).save(buffer, "JPEG", quality=92)
    data = glb(grid.reshape(-1, 3), uv.reshape(-1, 2), triangles, buffer.getvalue())
    (args.out / f"{name}.glb").write_bytes(data)

    target = eye + look * 3.0
    record = {
        "photo": str(args.photo.name), "fov_x": FOV_X, "moge_fov_x": placed["fov_x"],
        "floor_inlier_share": round(share, 3), "moge_camera_height_m": round(height, 3), "scale": round(scale, 3),
        "pitch_deg": round(pitch, 2), "roll_deg": round(roll, 2),
        "eye": eye.round(3).tolist(), "target": target.round(3).tolist(),
        "pair": pair, "pair_blocked_points": blocked,
        "nearest_clear_shift": None if best is None else {"dx": best[1], "dz": best[2]},
        "room_extent_m": {"min": room.min(0).round(2).tolist(), "max": room.max(0).round(2).tolist()},
        "sky_share": round(float((~valid).mean()), 3), "glb_bytes": len(data), "vertices": gh * gw, "triangles": len(triangles),
    }
    (args.out / f"{name}.json").write_text(json.dumps(record, indent=1))
    print(json.dumps(record))


if __name__ == "__main__":
    main()
