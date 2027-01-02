"""Render world GLBs from shot cameras with nvdiffrast and score how much of each view the world leaves broken.

A broken pixel is void (no surface behind it) or stretched: its triangle spans a depth jump as seen from the camera
whose picture made it, and this view sees it more than SMEAR times larger than that camera did, so it shows as a smear. Run in the Pixal3D env (WSL), which has nvdiffrast:
    python world_view.py check OUT [--worlds DIR] [--only cafe,park] [--suffix -persist]
    python world_view.py compare PNG RENDERED.png
`check` renders each world at the shot's frame-0 camera, orbited +-15/30 degrees around the pair, and moved +-0.5/1 m
sideways, then writes OUT/sheet.jpg (what the editor would show), OUT/broken.jpg (void magenta, stretched red) and
OUT/metrics.json.
"""
import argparse
import io
import json
import math
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import torch
from PIL import Image, ImageDraw

SHOT_FOV_X = 2 * math.degrees(math.atan(18 / 28))  # The eval shots' 28 mm lens.
SHOT_SIZE = (1344, 768)
STRETCH_RTOL = 0.04
SMEAR = 3.0
# The RW shots' frame-0 camera: eye (0, y, 2.2) pitched down, as `pushIn` in evalShots.ts.
WORLDS = {"cafe": (1.35, -1.43), "office": (1.35, -1.74), "park": (1.615, -3.2), "street": (1.65, -2.01), "bookstore": (1.35, -1.74)}
PIVOT = np.array([0.0, 0.0, 0.0])  # The pair's midpoint: orbits turn around it.
VIEWS = [("orbit", -30), ("orbit", -15), ("base", 0), ("orbit", 15), ("orbit", 30),
         ("side", -1.0), ("side", -0.5), ("side", 0.5), ("side", 1.0)]


@dataclass
class Piece:
    positions: np.ndarray  # (N, 3) world metres
    uvs: np.ndarray  # (N, 2), v down
    faces: np.ndarray  # (M, 3)
    texture: np.ndarray  # (H, W, 3) uint8
    eye: np.ndarray | None = None  # the camera whose picture made the piece
    target: np.ndarray | None = None
    stretched: np.ndarray | None = field(default=None)  # (M,) bool


@dataclass
class Camera:
    eye: np.ndarray
    target: np.ndarray
    fov_x: float = SHOT_FOV_X
    width: int = SHOT_SIZE[0]
    height: int = SHOT_SIZE[1]

    def view(self) -> np.ndarray:
        z = self.eye - self.target
        z = z / np.linalg.norm(z)
        x = np.cross([0.0, 1.0, 0.0], z)
        x = x / np.linalg.norm(x)
        y = np.cross(z, x)
        m = np.eye(4)
        m[0, :3], m[1, :3], m[2, :3] = x, y, z
        m[:3, 3] = -m[:3, :3] @ self.eye
        return m

    def projection(self, near=0.05, far=500.0) -> np.ndarray:
        fx = 1 / math.tan(math.radians(self.fov_x) / 2)
        fy = fx * self.width / self.height
        return np.array([[fx, 0, 0, 0], [0, fy, 0, 0],
                         [0, 0, -(far + near) / (far - near), -2 * far * near / (far - near)], [0, 0, -1, 0]])

    def rays(self) -> np.ndarray:
        """(H, W, 3) world-space ray directions with unit view depth through each pixel centre."""
        fx = 1 / math.tan(math.radians(self.fov_x) / 2)
        fy = fx * self.width / self.height
        jj, ii = np.meshgrid(np.arange(self.width) + 0.5, np.arange(self.height) + 0.5)
        local = np.stack([(2 * jj / self.width - 1) / fx, -(2 * ii / self.height - 1) / fy, -np.ones_like(jj)], -1)
        return local @ self.view()[:3, :3]  # rows of the view rotation are the camera axes


def shot_camera(world: str, meta: Path | None = None) -> Camera:
    """The RW shot's frame-0 camera, or for any other world the camera of its own photo with the shot's lens."""
    if world not in WORLDS:
        record = json.loads(meta.read_text())
        return Camera(np.array(record["eye"]), np.array(record["target"]))
    y, pitch = WORLDS[world]
    p = math.radians(pitch)
    eye = np.array([0.0, y, 2.2])
    return Camera(eye, eye + np.array([0.0, 3 * math.sin(p), -3 * math.cos(p)]))


def moved(camera: Camera, kind: str, amount: float) -> Camera:
    if kind == "side":
        shift = np.array([amount, 0.0, 0.0])
        return Camera(camera.eye + shift, camera.target + shift, camera.fov_x, camera.width, camera.height)
    if kind == "orbit":
        a = math.radians(amount)
        rot = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
        turn = lambda p: PIVOT + rot @ (p - PIVOT)  # noqa: E731
        return Camera(turn(camera.eye), turn(camera.target), camera.fov_x, camera.width, camera.height)
    return camera


def load_glb(path: Path) -> list[Piece]:
    data = path.read_bytes()
    length = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20:20 + length])
    binary = data[20 + length + 8:]

    def view(index: int) -> bytes:
        v = gltf["bufferViews"][index]
        return binary[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]

    def accessor(index: int) -> np.ndarray:
        a = gltf["accessors"][index]
        dtype = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a["componentType"]]
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        return np.frombuffer(view(a["bufferView"]), dtype=dtype, count=a["count"] * width).reshape(a["count"], width)

    pieces = []
    for node in gltf["nodes"]:
        extras = node.get("extras", {})
        for primitive in gltf["meshes"][node["mesh"]]["primitives"]:
            material = gltf["materials"][primitive["material"]]
            image = gltf["images"][gltf["textures"][material["pbrMetallicRoughness"]["baseColorTexture"]["index"]]["source"]]
            texture = np.asarray(Image.open(io.BytesIO(view(image["bufferView"]))).convert("RGB"))
            pieces.append(Piece(accessor(primitive["attributes"]["POSITION"]).astype(np.float64),
                                accessor(primitive["attributes"]["TEXCOORD_0"]).astype(np.float64),
                                accessor(primitive["indices"]).reshape(-1, 3).astype(np.int64), texture,
                                np.array(extras["source_eye"]) if "source_eye" in extras else None,
                                np.array(extras["source_target"]) if "source_target" in extras else None))
    return pieces


def mark_stretched(piece: Piece, rtol=STRETCH_RTOL) -> None:
    """Triangles whose corner distances from the source camera differ by more than `rtol`: a depth jump, not a surface."""
    d = np.linalg.norm(piece.positions - piece.eye, axis=1)[piece.faces]
    piece.stretched = d.max(1) > d.min(1) * (1 + rtol)


class Renderer:
    @staticmethod
    def face_area(positions: torch.Tensor, faces: torch.Tensor, camera: Camera) -> torch.Tensor:
        """Screen area in pixels of each triangle (0 if a corner is behind the camera)."""
        m = torch.tensor(camera.projection() @ camera.view(), dtype=torch.float32, device=positions.device)
        clip = torch.cat([positions, torch.ones_like(positions[:, :1])], 1) @ m.T
        w = clip[:, 3:4]
        xy = clip[:, :2] / w.clamp_min(1e-6) * torch.tensor([camera.width / 2, camera.height / 2], device=positions.device)
        a, b, c = xy[faces[:, 0]], xy[faces[:, 1]], xy[faces[:, 2]]
        area = 0.5 * ((b - a)[:, 0] * (c - a)[:, 1] - (b - a)[:, 1] * (c - a)[:, 0]).abs()
        return torch.where((w[faces][..., 0] > 0.05).all(1), area, torch.zeros_like(area))

    def __init__(self) -> None:
        import nvdiffrast.torch as dr
        self.dr = dr
        self.ctx = dr.RasterizeCudaContext()

    def render(self, pieces: list[Piece], camera: Camera) -> dict:
        dr, dev = self.dr, "cuda"
        offsets = np.cumsum([0] + [len(p.positions) for p in pieces])
        face_offsets = np.cumsum([0] + [len(p.faces) for p in pieces])
        positions = torch.tensor(np.concatenate([p.positions for p in pieces]), dtype=torch.float32, device=dev)
        uvs = torch.tensor(np.concatenate([p.uvs for p in pieces]), dtype=torch.float32, device=dev)
        faces = torch.tensor(np.concatenate([p.faces + o for p, o in zip(pieces, offsets)]), dtype=torch.int32, device=dev)
        flags = torch.tensor(np.concatenate([p.stretched if p.stretched is not None else np.zeros(len(p.faces), bool)
                                             for p in pieces]), device=dev)
        # A depth-jump triangle is a smear only where this view sees it much larger than its source camera did.
        growth = torch.cat([self.face_area(positions, faces[int(a):int(b)], camera)
                            / self.face_area(positions, faces[int(a):int(b)], Camera(p.eye, p.target, camera.fov_x, camera.width, camera.height)).clamp_min(1e-6)
                            if p.eye is not None and p.target is not None else torch.zeros(int(b - a), device=dev)
                            for p, a, b in zip(pieces, face_offsets[:-1], face_offsets[1:])])
        flags = flags & (growth > SMEAR)
        view = torch.tensor(camera.view(), dtype=torch.float32, device=dev)
        clip_m = torch.tensor(camera.projection() @ camera.view(), dtype=torch.float32, device=dev)
        homo = torch.cat([positions, torch.ones_like(positions[:, :1])], 1)
        clip = (homo @ clip_m.T)[None].contiguous()
        depth_view = -(homo @ view.T)[:, 2:3].contiguous()
        rast, _ = dr.rasterize(self.ctx, clip, faces, resolution=[camera.height, camera.width])
        tri = rast[0, ..., 3].long() - 1  # -1 where nothing is hit
        hit = tri >= 0
        uv, _ = dr.interpolate(uvs[None].contiguous(), rast, faces)
        depth, _ = dr.interpolate(depth_view[None], rast, faces)
        rgb = torch.zeros(camera.height, camera.width, 3, device=dev)
        for index, piece in enumerate(pieces):
            mine = hit & (tri >= int(face_offsets[index])) & (tri < int(face_offsets[index + 1]))
            if not mine.any():
                continue
            tex = torch.tensor(piece.texture, dtype=torch.float32, device=dev)[None] / 255
            sampled = dr.texture(tex.contiguous(), uv.contiguous(), filter_mode="linear")[0]
            rgb[mine] = sampled[mine]
        stretched = torch.zeros_like(hit)
        stretched[hit] = flags[tri[hit]]
        flip = lambda t: t.flip(0).cpu().numpy()  # noqa: E731  (nvdiffrast's row 0 is the bottom)
        return {"rgb": (flip(rgb).clip(0, 1) * 255 + 0.5).astype(np.uint8), "depth": np.where(flip(hit), flip(depth[0, ..., 0]), np.inf),
                "hit": flip(hit), "stretched": flip(stretched), "face": flip(tri)}


def broken_overlay(out: dict) -> np.ndarray:
    image = out["rgb"].astype(np.float32)
    image[out["stretched"]] = image[out["stretched"]] * 0.4 + np.array([255, 0, 0]) * 0.6
    image[~out["hit"]] = (255, 0, 255)
    return image.astype(np.uint8)


def label(image: Image.Image, text: str) -> Image.Image:
    draw = ImageDraw.Draw(image)
    draw.rectangle([0, 0, 8 + 6 * len(text), 15], fill=(0, 0, 0))
    draw.text((4, 2), text, fill=(255, 255, 255))
    return image


def view_name(kind: str, amount: float) -> str:
    return "base" if kind == "base" else f"{kind} {amount:+g}" + ("°" if kind == "orbit" else " m")


def check(args) -> None:
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    renderer = Renderer()
    worlds = args.only.split(",") if args.only else list(WORLDS)
    metrics, rows, broken_rows = {}, [], []
    tw, th = 336, 192
    for world in worlds:
        glb_path = Path(args.worlds) / f"{world}{args.suffix}.glb"
        pieces = load_glb(glb_path)
        meta = Path(args.worlds) / f"{world}{args.suffix}.json"
        for piece in pieces:
            if piece.eye is None:  # a single-photo world: the photo's camera is the shot's frame-0 camera
                record = json.loads(meta.read_text())
                piece.eye, piece.target = np.array(record["eye"]), np.array(record["target"])
            if piece.stretched is None:
                mark_stretched(piece)
        base = shot_camera(world, meta)
        row, broken_row, metrics[world] = Image.new("RGB", (tw * len(VIEWS), th)), Image.new("RGB", (tw * len(VIEWS), th)), {}
        for column, (kind, amount) in enumerate(VIEWS):
            out = renderer.render(pieces, moved(base, kind, amount))
            void, stretched = float((~out["hit"]).mean()), float(out["stretched"].mean())
            name = view_name(kind, amount)
            metrics[world][name] = {"void": round(void, 4), "stretched": round(stretched, 4), "broken": round(void + stretched, 4)}
            Image.fromarray(out["rgb"]).save(out_dir / f"{world}-{kind}{amount:+g}.png")
            text = f"{world} {name} broken {100 * (void + stretched):.1f}%"
            row.paste(label(Image.fromarray(out["rgb"]).resize((tw, th), Image.LANCZOS), text), (column * tw, 0))
            broken_row.paste(label(Image.fromarray(broken_overlay(out)).resize((tw, th), Image.LANCZOS), text), (column * tw, 0))
        rows.append(row)
        broken_rows.append(broken_row)
        print(world, json.dumps({k: v["broken"] for k, v in metrics[world].items()}), flush=True)
    for name, images in (("sheet.jpg", rows), ("broken.jpg", broken_rows)):
        sheet = Image.new("RGB", (tw * len(VIEWS), th * len(images)))
        for index, image in enumerate(images):
            sheet.paste(image, (0, index * th))
        sheet.save(out_dir / name, quality=90)
    (out_dir / "metrics.json").write_text(json.dumps(metrics, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")


def compare(args) -> None:
    a = np.asarray(Image.open(args.reference).convert("RGB"), dtype=np.float64)
    b = np.asarray(Image.open(args.rendered).convert("RGB"), dtype=np.float64)
    mse = ((a - b) ** 2).mean()
    print(json.dumps({"psnr_db": round(10 * math.log10(255 ** 2 / mse), 2), "mean_abs": round(float(np.abs(a - b).mean()), 2)}))


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("check")
    p.add_argument("out")
    p.add_argument("--worlds", default=".local/realworld/meshes")
    p.add_argument("--only")
    p.add_argument("--suffix", default="")
    p = sub.add_parser("compare")
    p.add_argument("reference")
    p.add_argument("rendered")
    args = parser.parse_args()
    {"check": check, "compare": compare}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
