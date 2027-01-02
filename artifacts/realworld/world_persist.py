"""One photo -> a world that holds from the side: the photo world of world_mesh.py, grown view by view.

The photo world has only what the photo saw, so a camera that turns or moves finds void past the photo's edges and
behind things. This script walks a camera around the pair (SCHEDULE). At each view it renders the world so far, has
Z-Image-Turbo paint only the void (known pixels stay as rendered), reads the painted view's depth with MoGe-2 at the
view's own lens, fits that depth to the rendered depth where both exist, and adds the painted part as a new textured
piece. Where a painted point would cover something an earlier camera saw, it slides back along the view's ray until every
earlier camera finds it hidden, so the photo's own view, the shot's frame 0, stays the photo. Triangles across a depth
jump lie on a background strip at the far side instead of a sheet from near to far, so nothing smears.

Run on Windows with the ComfyUI venv; it calls WSL (Pixal3D env) for MoGe and nvdiffrast, and ComfyUI for Z-Image:
    .local/comfyui/venv/Scripts/python artifacts/realworld/world_persist.py PHOTO OUT_DIR [--prompt "..."] [--camera-z 2.2]
Writes OUT_DIR/<name>.glb, OUT_DIR/<name>.json and the views it painted under OUT_DIR/<name>/.
"""
import argparse
import json
import shlex
import struct
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
STEP = 2  # the photo's grid; painted pieces use PAINT_STEP
PAINT_STEP = 4
RIM_PX = 6  # a far pixel this close to a nearer thing belongs to the thing's outline
CLIFF_RTOL = 0.08  # a step this deep between neighbours is always a depth jump (a plane only does it within ~1 degree of the ray)
EDGE_RTOL = 0.04  # a shallower depth jump spans more than this share of depth ...
JUMP_K = 4.0  # ... and changes inverse depth this many times faster than its 7x7 neighbourhood (a plane, however
             # slanted, has inverse depth linear in the picture, so it never does)
GRAZE_COS = 0.25  # a painted triangle its own camera sees more edge-on than 75.5 degrees is left for a better view
PUSH_BACK = 1.01  # painted pieces sit 1% behind, so where they overlap the world the world wins
COVER_TOL = 0.97  # a piece corner nearer than this share of what an earlier camera saw would cover it
# Wide views first, so the room beyond the photo is painted whole; the near ones then close the seams at its edge.
SCHEDULE = [("orbit", 25), ("orbit", -25), ("orbit", 45), ("orbit", -45), ("side", 1.2), ("side", -1.2),
            ("orbit", 12), ("orbit", -12), ("side", 0.6), ("side", -0.6)]
MIN_VOID = 0.003
# What Z-Image is told when nobody describes the place: the known part of each view has to say the rest.
ANY_PLACE = ("One photograph of a real place. The place goes on naturally past what is already in the picture: the same room or "
             "street, the same materials, light and time of day, natural perspective, sharp focus, high detail. No people.")
WALL_GAP = 0.4  # a painting camera keeps this far from what stands at its height on either side
COMFY = ROOT / ".local/comfyui/ComfyUI"
SERVER = "http://127.0.0.1:8190"
WSL_PYTHON = "~/photo-avatar/envs/pixal/bin/python"


# ---------------------------------------------------------------- WSL side: geometry (MoGe, nvdiffrast)

def mesh_from_points(points: np.ndarray, depth: np.ndarray, eye: np.ndarray, region: np.ndarray, step: int = STEP,
                     drop_grazing: bool = False) -> tuple:
    """Grid mesh of one view's points over `region`. Triangles across a depth jump move back onto a background strip:
    each of their corners takes the farthest depth around it, so the strip stays connected and nothing smears.

    With `drop_grazing`, surface triangles whose smoothed normal is more edge-on to the camera than GRAZE_COS stay out.
    """
    from scipy.ndimage import maximum_filter
    h, w = depth.shape
    grid, d, inside = points[::step, ::step], depth[::step, ::step], region[::step, ::step]
    jj, ii = np.meshgrid(np.arange(0, w, step) + 0.5, np.arange(0, h, step) + 0.5)
    uv = np.stack([jj / w, ii / h], -1).reshape(-1, 2)
    gh, gw = d.shape
    idx = np.arange(gh * gw).reshape(gh, gw)
    a, b, c, e = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel(), idx[1:, :-1].ravel(), idx[1:, 1:].ravel()
    faces = np.stack([np.stack([a, c, b], -1), np.stack([b, c, e], -1)], 1).reshape(-1, 3)
    faces = faces[inside.ravel()[faces].all(1)]
    flat, dd = grid.reshape(-1, 3), d.ravel()
    jump = depth_jumps(d, faces)
    kept, edges = faces[~jump], faces[jump]
    grazing = 0
    if drop_grazing:
        from scipy.ndimage import gaussian_filter
        smooth = np.stack([gaussian_filter(grid[..., k], 1.5) for k in range(3)], -1)
        normal = np.cross(np.gradient(smooth, axis=1), np.gradient(smooth, axis=0))
        ray = smooth - eye
        facing = (np.abs((normal * ray).sum(-1)) / (np.linalg.norm(normal, axis=-1) * np.linalg.norm(ray, axis=-1) + 1e-12)).ravel()
        edge_on = facing[kept].mean(1) < GRAZE_COS
        grazing, kept = int(edge_on.sum()), kept[~edge_on]
    background = eye + (flat - eye) * (maximum_filter(d, size=5).ravel() / dd)[:, None]
    positions = np.concatenate([flat, background])
    uvs = np.concatenate([uv, uv])
    faces = np.concatenate([kept, edges + len(flat)])
    used, faces = np.unique(faces, return_inverse=True)
    # (positions, uvs, faces, edge-on triangles left out, the grid point each vertex comes from)
    return (positions[used].astype(np.float32), uvs[used].astype(np.float32), faces.reshape(-1, 3).astype(np.int32),
            grazing, used % len(flat))


def depth_jumps(d: np.ndarray, faces: np.ndarray) -> np.ndarray:
    """Triangles of a grid depth map that cross an occlusion edge rather than lie on a surface, however slanted."""
    from scipy.ndimage import median_filter
    disparity = 1 / d
    slope = np.maximum(np.abs(np.diff(disparity, axis=1, append=disparity[:, -1:])),
                       np.abs(np.diff(disparity, axis=0, append=disparity[-1:])))
    usual = median_filter(slope, size=7).ravel()
    corner, inverse = d.ravel()[faces], disparity.ravel()[faces]
    deep = corner.max(1) > corner.min(1) * (1 + EDGE_RTOL)
    sharp = inverse.max(1) - inverse.min(1) > JUMP_K * usual[faces].max(1)
    cliff = corner.max(1) > corner.min(1) * (1 + CLIFF_RTOL)
    return cliff | (deep & sharp)


def camera_spec(camera) -> dict:
    return {"eye": camera.eye.tolist(), "target": camera.target.tolist(), "fov_x": camera.fov_x,
            "width": camera.width, "height": camera.height}


def camera_of(spec: dict):
    from world_view import Camera
    return Camera(np.array(spec["eye"]), np.array(spec["target"]), spec["fov_x"], spec["width"], spec["height"])


def load_pieces(work: Path, world: dict) -> list:
    from world_view import Piece
    pieces = []
    for entry in world["pieces"]:
        mesh = np.load(work / entry["mesh"])
        camera = entry["camera"]
        pieces.append(Piece(mesh["positions"].astype(np.float64), mesh["uvs"].astype(np.float64), mesh["faces"].astype(np.int64),
                            np.asarray(Image.open(work / entry["texture"]).convert("RGB")),
                            np.array(camera["eye"]), np.array(camera["target"])))
    return pieces


def add_piece(work: Path, world: dict, key: str, mesh: tuple, texture: Image.Image, camera, stats: dict) -> None:
    np.savez(work / f"piece-{key}.npz", positions=mesh[0], uvs=mesh[1], faces=mesh[2])
    texture.convert("RGB").save(work / f"piece-{key}.jpg", quality=95 if key == "00" else 90)
    world["pieces"].append({"mesh": f"piece-{key}.npz", "texture": f"piece-{key}.jpg", "camera": camera_spec(camera), **stats})
    (work / "world.json").write_text(json.dumps(world, indent=1) + "\n")


def init(args) -> None:
    from world_mesh import infer, load_moge, place
    from world_view import Camera
    work = Path(args.work)
    work.mkdir(parents=True, exist_ok=True)
    photo = Image.open(args.photo).convert("RGB")
    image = np.asarray(photo)
    h, w = image.shape[:2]
    points, valid, intrinsics = infer(load_moge(), image)
    placed = place(points, valid, intrinsics, args.camera_z)
    camera = Camera(placed["eye"], placed["eye"] + placed["look"] * 3.0, placed["fov_x"], w, h)
    # The outline of a thing is blended into what is behind it, and MoGe puts those pixels at the far depth, where they
    # show from the side as a ring on the wall. Hand them to the thing: same rays, so the photo's view does not change.
    from scipy.ndimage import minimum_filter
    depth = placed["depth"] * placed["scale"]
    near = minimum_filter(depth, size=2 * RIM_PX + 1)
    owned = np.where(depth > near * (1 + CLIFF_RTOL), near, depth)
    points = placed["eye"] + (placed["world"] - placed["eye"]) * (owned / depth)[..., None]
    mesh = mesh_from_points(points, owned, placed["eye"], np.ones((h, w), bool))[:3]
    world = {"photo": str(args.photo), "far_m": float(placed["far"] * placed["scale"]), "camera_z": args.camera_z,
             "moge_fov_x": round(placed["fov_x"], 3), "moge_camera_height_m": round(placed["height"], 3),
             "scale": round(placed["scale"], 4), "floor_inlier_share": round(placed["share"], 3),
             "free_x": free_x(placed["world"][::4, ::4].reshape(-1, 3), placed["eye"]), "pitch_deg": round(placed["pitch"], 2), "roll_deg": round(placed["roll"], 2), "pieces": [], "views": []}
    add_piece(work, world, "00", mesh, photo, camera, {"source": "photo", "faces": int(len(mesh[2]))})
    print(json.dumps({k: v for k, v in world.items() if k not in ("pieces", "views")}))


def free_x(points: np.ndarray, eye: np.ndarray) -> list[float]:
    """How far left and right a camera can stand: WALL_GAP short of what the photo shows at its height beside the pair."""
    level = points[(np.abs(points[:, 1] - eye[1]) < 0.4) & (points[:, 2] > -0.5) & (points[:, 2] < eye[2])][:, 0]
    left, right = level[level < 0], level[level > 0]
    return [float(np.percentile(left, 95)) + WALL_GAP if len(left) > 200 else -10.0,
            float(np.percentile(right, 5)) - WALL_GAP if len(right) > 200 else 10.0]


def view_camera(world: dict, index: int):
    from world_view import moved
    kind, amount = SCHEDULE[index - 1]
    camera = moved(camera_of(world["pieces"][0]["camera"]), kind, amount)
    # Inside a wall a camera sees nothing real: step back into the room, looking the same way.
    shift = np.array([float(np.clip(camera.eye[0], *world["free_x"])) - camera.eye[0], 0.0, 0.0])
    camera.eye, camera.target = camera.eye + shift, camera.target + shift
    return camera, f"{kind} {amount:+g}"


def render(args) -> None:
    import cv2
    from world_view import Renderer, mark_stretched
    work, index = Path(args.work), args.index
    world = json.loads((work / "world.json").read_text())
    camera, name = view_camera(world, index)
    renderer, pieces = Renderer(), load_pieces(work, world)
    for piece in pieces:
        mark_stretched(piece)
    out = renderer.render(pieces, camera)
    # A painted triangle that this view sees smeared goes, and this view paints the place again. Painted pieces never
    # show in the photo's view, so the shot's frame 0 does not change.
    offsets = np.cumsum([0] + [len(piece.faces) for piece in pieces])
    smeared = np.unique(out["face"][out["stretched"]])
    replaced = 0
    for number, entry in enumerate(world["pieces"][1:], 1):
        mine = smeared[(smeared >= offsets[number]) & (smeared < offsets[number + 1])] - offsets[number]
        if len(mine):
            mesh = dict(np.load(work / entry["mesh"]))
            mesh["faces"] = np.delete(mesh["faces"], mine, axis=0)
            np.savez(work / entry["mesh"], **mesh)
            entry["faces"], replaced = int(len(mesh["faces"])), replaced + len(mine)
    if replaced:
        (work / "world.json").write_text(json.dumps(world, indent=1) + "\n")
        out = renderer.render(load_pieces(work, world), camera)
    view = work / f"view-{index}"
    view.mkdir(exist_ok=True)
    void = ~out["hit"]
    share = float(void.mean())
    np.save(view / "depth.npy", out["depth"].astype(np.float32))
    shown = out["rgb"].copy()
    shown[void] = (255, 0, 255)
    Image.fromarray(shown).save(view / "render.png")
    # Paint the void and a soft 8 px ring around it; seed the void with a smooth guess of its colours.
    ring = cv2.dilate(void.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
    mask = np.maximum(cv2.GaussianBlur(ring.astype(np.float32), (0, 0), 3), void.astype(np.float32))
    Image.fromarray((mask * 255).astype(np.uint8)).save(view / "mask.png")
    small = cv2.resize(out["rgb"], (camera.width // 4, camera.height // 4), interpolation=cv2.INTER_AREA)
    small_void = (cv2.resize(void.astype(np.uint8), small.shape[1::-1], interpolation=cv2.INTER_NEAREST) > 0).astype(np.uint8)
    guess = cv2.resize(cv2.inpaint(small, small_void, 5, cv2.INPAINT_TELEA), (camera.width, camera.height), interpolation=cv2.INTER_CUBIC)
    Image.fromarray(np.where(void[..., None], guess, out["rgb"])).save(view / "seed.png")
    meta = {"index": index, "name": name, "camera": camera_spec(camera), "void": round(share, 4), "skip": share < MIN_VOID,
            "smeared_faces_replaced": int(replaced)}
    (view / "meta.json").write_text(json.dumps(meta, indent=1) + "\n")
    print(json.dumps(meta))


def lift(args) -> None:
    import cv2
    from world_mesh import infer, load_moge
    from world_view import Renderer
    work, index = Path(args.work), args.index
    world = json.loads((work / "world.json").read_text())
    view = work / f"view-{index}"
    meta = json.loads((view / "meta.json").read_text())
    camera = camera_of(meta["camera"])
    painted = Image.open(view / "painted.png").convert("RGB")
    rendered = np.load(view / "depth.npy").astype(np.float64)
    void = ~np.isfinite(rendered)
    far = world["far_m"]
    points, valid, _ = infer(load_moge(), np.asarray(painted), camera.fov_x)
    guess = points[..., 2]
    valid &= guess > 0
    # Fit MoGe's depth to the rendered depth where both exist, then carry the leftover misfit into the void smoothly.
    near_void = cv2.dilate(void.astype(np.uint8), np.ones((25, 25), np.uint8)) > 0
    known = ~near_void & valid & (rendered < far * 0.9)
    log_misfit = np.zeros_like(rendered)
    log_misfit[known] = np.log(rendered[known]) - np.log(guess[known])
    scale = float(np.exp(np.median(log_misfit[known]))) if known.sum() > 1000 else 1.0
    residual = np.where(known, log_misfit - np.log(scale), 0).astype(np.float32)
    qw, qh = camera.width // 4, camera.height // 4
    small = cv2.resize(residual, (qw, qh), interpolation=cv2.INTER_AREA)
    small_known = cv2.resize(known.astype(np.uint8), (qw, qh), interpolation=cv2.INTER_NEAREST)
    filled = cv2.inpaint(small, (1 - small_known).astype(np.uint8), 7, cv2.INPAINT_TELEA)
    residual = np.clip(cv2.resize(filled, (camera.width, camera.height), interpolation=cv2.INTER_LINEAR), -0.7, 0.7)
    depth = np.where(valid, scale * guess * np.exp(residual), far)
    depth = np.clip(depth, 0.3, far) * PUSH_BACK
    region = cv2.dilate(void.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (33, 33))) > 0  # four painted grid cells past the void, behind the edge

    # A painted point nearer than a surface an earlier camera saw would cover it, and that camera saw no such thing.
    # Slide such points back along this view's rays until every earlier camera finds them hidden, smoothly; points that
    # never hide within 4x their depth are left out. Steps of 2.3% and a blur keep the slide from tearing the piece.
    # The test takes the farthest surface within 4 px, so a triangle between hidden corners hides too.
    from scipy.ndimage import maximum_filter
    renderer, pieces = Renderer(), load_pieces(work, world)
    earlier = [(c, maximum_filter(renderer.render(pieces, c)["depth"], size=9))
               for c in (camera_of(entry["camera"]) for entry in world["pieces"])]
    rays = camera.rays()[::PAINT_STEP, ::PAINT_STEP]
    grid_depth, grid_region = depth[::PAINT_STEP, ::PAINT_STEP].copy(), region[::PAINT_STEP, ::PAINT_STEP].copy()
    offsets = (rays * grid_depth[..., None])[grid_region]
    need = np.full(len(offsets), np.inf)
    for factor in np.geomspace(1.0, 4.0, 61):
        points = camera.eye + offsets * factor
        hidden = np.ones(len(points), bool)
        for other, seen in earlier:
            homo = np.concatenate([points, np.ones((len(points), 1))], 1) @ (other.projection() @ other.view()).T
            z = homo[:, 3]
            ok = z > 0.05
            px = ((homo[:, 0] / np.where(ok, z, 1) + 1) / 2 * other.width).astype(int)
            py = ((1 - homo[:, 1] / np.where(ok, z, 1)) / 2 * other.height).astype(int)
            ok &= (px >= 0) & (px < other.width) & (py >= 0) & (py < other.height)
            behind = np.full(len(points), np.inf)
            behind[ok] = seen[py[ok], px[ok]]
            nearer = ok & np.isfinite(behind) & (z < behind * COVER_TOL)
            hidden &= ~nearer
        need = np.where(np.isinf(need) & hidden, factor, need)
    field = np.ones(grid_depth.shape, np.float32)
    field[grid_region] = np.where(np.isfinite(need), need, 1.0)
    field = np.maximum(field, cv2.GaussianBlur(cv2.dilate(field, np.ones((5, 5), np.uint8)), (0, 0), 1.5))
    reachable = np.ones(grid_depth.shape, bool)
    reachable[grid_region] = np.isfinite(need)
    region[::PAINT_STEP, ::PAINT_STEP] &= reachable
    full_rays = camera.rays()

    # Check against the real renders: where an earlier camera still sees the piece, push those grid points 8% further
    # and mesh again (the new steps become background strips); after four tries, what still shows goes.
    from world_view import Piece
    first = sum(len(piece.faces) for piece in pieces)
    shown_faces = 0
    for attempt in range(5):
        depth[::PAINT_STEP, ::PAINT_STEP] = grid_depth * field
        positions, uvs, faces, grazing, source = mesh_from_points(camera.eye + full_rays * depth[..., None], depth, camera.eye,
                                                                  region, PAINT_STEP, drop_grazing=True)
        piece = Piece(positions.astype(np.float64), uvs.astype(np.float64), faces.astype(np.int64), np.asarray(painted), camera.eye, camera.target)
        shown = np.unique(np.concatenate([renderer.render(pieces + [piece], c)["face"].ravel() for c, _ in earlier]))
        shown = shown[shown >= first] - first
        if not len(shown):
            break
        if attempt < 4:
            bump = np.zeros(grid_depth.shape, np.uint8)
            bump.flat[np.unique(source[faces[shown]])] = 1
            field = np.where(cv2.dilate(bump, np.ones((3, 3), np.uint8)) > 0, field * 1.08, field).astype(np.float32)
        else:
            shown_faces = len(shown)
            faces = np.delete(faces, shown, axis=0)
    stats = {"source": meta["name"], "void": meta["void"], "depth_scale": round(scale, 4),
             "known_share": round(float(known.mean()), 4), "faces": int(len(faces)),
             "pushed_share": round(float((need[np.isfinite(need)] > 1).mean()), 4), "left_out_points": int((~np.isfinite(need)).sum()),
             "grazing_faces_left": grazing, "shown_faces_removed": shown_faces}
    if len(faces):
        add_piece(work, world, f"{index:02d}", (positions, uvs, faces), painted, camera, stats)
    print(json.dumps(stats))


def clean(args) -> None:
    """Take out every painted triangle the photo's camera sees, at 1x and 1.5x, so the shot's frame 0 is the photo alone.

    A later view can expose one (it took away a smeared face in front of it), and the photo's grid leaves its last
    pixel column and row open.
    """
    from world_view import Renderer
    work = Path(args.work)
    world = json.loads((work / "world.json").read_text())
    photo = world["pieces"][0]["camera"]
    cameras = [camera_of(photo), camera_of(dict(photo, width=photo["width"] * 3 // 2, height=photo["height"] * 3 // 2))]
    renderer, removed = Renderer(), 0
    for _ in range(4):
        pieces = load_pieces(work, world)
        offsets = np.cumsum([0] + [len(piece.faces) for piece in pieces])
        seen = np.unique(np.concatenate([renderer.render(pieces, c)["face"].ravel() for c in cameras]))
        changed = False
        for number, entry in enumerate(world["pieces"][1:], 1):
            mine = seen[(seen >= offsets[number]) & (seen < offsets[number + 1])] - offsets[number]
            if len(mine):
                mesh = dict(np.load(work / entry["mesh"]))
                mesh["faces"] = np.delete(mesh["faces"], mine, axis=0)
                np.savez(work / entry["mesh"], **mesh)
                entry["faces"], removed, changed = int(len(mesh["faces"])), removed + len(mine), True
        if not changed:
            break
    world["photo_view_faces_removed"] = world.get("photo_view_faces_removed", 0) + removed
    (work / "world.json").write_text(json.dumps(world, indent=1) + "\n")
    print(json.dumps({"photo_view_faces_removed": removed}))


def write_glb(pieces: list[dict], path: Path) -> int:
    blobs, views, accessors, offset = [], [], [], 0

    def add(data: bytes, target: int | None) -> int:
        nonlocal offset
        pad = (-len(data)) % 4
        views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(data)} | ({"target": target} if target else {}))
        blobs.append(data + b"\0" * pad)
        offset += len(data) + pad
        return len(views) - 1

    meshes, materials, textures, images, nodes = [], [], [], [], []
    for i, piece in enumerate(pieces):
        pos, uv, faces = piece["positions"], piece["uvs"], piece["faces"]
        accessors.append({"bufferView": add(pos.astype(np.float32).tobytes(), 34962), "componentType": 5126, "count": len(pos),
                          "type": "VEC3", "min": pos.min(0).tolist(), "max": pos.max(0).tolist()})
        accessors.append({"bufferView": add(uv.astype(np.float32).tobytes(), 34962), "componentType": 5126, "count": len(uv), "type": "VEC2"})
        accessors.append({"bufferView": add(faces.astype(np.uint32).tobytes(), 34963), "componentType": 5125,
                          "count": int(faces.size), "type": "SCALAR"})
        images.append({"bufferView": add(piece["jpeg"], None), "mimeType": "image/jpeg"})
        textures.append({"source": i, "sampler": 0})
        materials.append({"pbrMetallicRoughness": {"baseColorTexture": {"index": i}, "metallicFactor": 0, "roughnessFactor": 1},
                          "extensions": {"KHR_materials_unlit": {}}, "doubleSided": True})
        meshes.append({"primitives": [{"attributes": {"POSITION": 3 * i, "TEXCOORD_0": 3 * i + 1}, "indices": 3 * i + 2, "material": i}]})
        nodes.append({"mesh": i, "name": piece["name"], "extras": {"source_eye": piece["eye"], "source_target": piece["target"]}})
    binary = b"".join(blobs)
    gltf = {
        "asset": {"version": "2.0", "generator": "sceneforge realworld world_persist.py"},
        "extensionsUsed": ["KHR_materials_unlit"], "scene": 0, "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes, "meshes": meshes, "materials": materials, "textures": textures,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": images, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(binary)}],
    }
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * ((-len(text)) % 4)
    total = 12 + 8 + len(text) + 8 + len(binary)
    path.write_bytes(struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(text), 0x4E4F534A) + text
                     + struct.pack("<II", len(binary), 0x004E4942) + binary)
    return total


def export(args) -> None:
    work, out = Path(args.work), Path(args.out)
    world = json.loads((work / "world.json").read_text())
    pieces = []
    for entry in world["pieces"]:
        mesh = np.load(work / entry["mesh"])
        pieces.append({"positions": mesh["positions"], "uvs": mesh["uvs"], "faces": mesh["faces"], "name": entry["source"],
                       "jpeg": (work / entry["texture"]).read_bytes(), "eye": entry["camera"]["eye"], "target": entry["camera"]["target"]})
    size = write_glb(pieces, out)
    photo = world["pieces"][0]["camera"]
    record = {k: v for k, v in world.items() if k != "pieces"} | {
        "eye": photo["eye"], "target": photo["target"], "glb_bytes": size,
        "pieces": [{k: v for k, v in entry.items() if k not in ("mesh", "texture", "camera")} for entry in world["pieces"]]}
    out.with_suffix(".json").write_text(json.dumps(record, indent=1) + "\n")
    print(json.dumps({"glb": str(out), "bytes": size, "pieces": len(pieces)}))


# ---------------------------------------------------------------- Windows side: the loop and Z-Image

def comfy(path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(SERVER + path, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(request, timeout=60) as response:
        text = response.read()
    return json.loads(text) if text.strip() else {}


def comfy_alive() -> bool:
    try:
        comfy("/system_stats")
        return True
    except OSError:
        return False


def paint(view: Path, prompt: str, seed: int, tag: str) -> None:
    """Z-Image-Turbo repaints the masked part of seed.png; DifferentialDiffusion blends the soft ring."""
    staged = {}
    for name in ("seed", "mask"):
        staged[name] = f"realworld-persist-{tag}-{name}.png"
        (COMFY / "input" / staged[name]).write_bytes((view / f"{name}.png").read_bytes())
    width, height = Image.open(view / "seed.png").size
    graph = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_bf16.safetensors", "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b.safetensors", "type": "lumina2", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "shift": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["unet", 0], "shift": 3}},
        "blend": {"class_type": "DifferentialDiffusion", "inputs": {"model": ["shift", 0]}},
        "positive": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["clip", 0], "text": prompt}},
        "negative": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["positive", 0]}},
        "load": {"class_type": "LoadImage", "inputs": {"image": staged["seed"]}},
        "mask": {"class_type": "LoadImageMask", "inputs": {"image": staged["mask"], "channel": "red"}},
        "encode": {"class_type": "VAEEncode", "inputs": {"pixels": ["load", 0], "vae": ["vae", 0]}},
        "noise": {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["encode", 0], "mask": ["mask", 0]}},
        "sample": {"class_type": "KSampler", "inputs": {"model": ["blend", 0], "positive": ["positive", 0], "negative": ["negative", 0],
                   "latent_image": ["noise", 0], "seed": seed, "steps": 8, "cfg": 1.0, "sampler_name": "res_multistep",
                   "scheduler": "simple", "denoise": 1.0}},
        "decode": {"class_type": "VAEDecode", "inputs": {"samples": ["sample", 0], "vae": ["vae", 0]}},
        "keep": {"class_type": "ImageCompositeMasked", "inputs": {"destination": ["load", 0], "source": ["decode", 0], "x": 0, "y": 0,
                 "resize_source": False, "mask": ["mask", 0]}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["keep", 0], "filename_prefix": f"realworld/persist-{tag}"}},
    }
    started = time.time()
    prompt_id = comfy("/prompt", {"prompt": graph})["prompt_id"]
    while True:
        history = comfy(f"/history/{prompt_id}")
        if prompt_id in history:
            entry = history[prompt_id]
            if entry.get("status", {}).get("status_str") == "error":
                raise RuntimeError(json.dumps(entry["status"])[:2000])
            image = entry["outputs"]["save"]["images"][0]
            source = COMFY / "output" / image["subfolder"] / image["filename"]
            Image.open(source).convert("RGB").resize((width, height)).save(view / "painted.png")
            print(json.dumps({"painted": str(view / "painted.png"), "seconds": round(time.time() - started, 1)}), flush=True)
            return
        time.sleep(1)


def wsl_path(path: Path) -> str:
    path = path.resolve()
    return f"/mnt/{path.drive[0].lower()}{path.as_posix()[2:]}"


def wsl(*args: str) -> None:
    command = (f"cd {shlex.quote(wsl_path(HERE))} && HF_HUB_OFFLINE=1 PYTHONDONTWRITEBYTECODE=1 {WSL_PYTHON} world_persist.py "
               + " ".join(shlex.quote(a) for a in args))
    subprocess.run(["wsl.exe", "-e", "bash", "-lc", command], check=True)


def run(args) -> None:
    photo, out = Path(args.photo).resolve(), Path(args.out).resolve()
    name = photo.stem
    work = out / name
    work.mkdir(parents=True, exist_ok=True)
    server, log = None, None
    if not comfy_alive():
        log = open(work / "comfyui.log", "w", encoding="utf-8")
        server = subprocess.Popen([sys.executable, "main.py", "--listen", "127.0.0.1", "--port", "8190", "--disable-auto-launch"],
                                  cwd=COMFY, stdout=log, stderr=subprocess.STDOUT)
    try:
        started = time.time()
        if not (work / "world.json").exists():
            wsl("init", wsl_path(photo), wsl_path(work), "--camera-z", str(args.camera_z))
        for index in range(1, len(SCHEDULE) + 1):
            world = json.loads((work / "world.json").read_text())
            if index in world["views"]:
                continue
            view = work / f"view-{index}"
            wsl("render", wsl_path(work), str(index))
            if not json.loads((view / "meta.json").read_text())["skip"]:
                while not comfy_alive():
                    time.sleep(2)
                paint(view, args.prompt, index, f"{name}-{index}")
                comfy("/free", {"unload_models": True, "free_memory": True})
                wsl("lift", wsl_path(work), str(index))
            world = json.loads((work / "world.json").read_text())
            world["views"].append(index)
            (work / "world.json").write_text(json.dumps(world, indent=1) + "\n")
        wsl("clean", wsl_path(work))
        wsl("export", wsl_path(work), wsl_path(out / f"{name}.glb"))
        print(json.dumps({"world": name, "seconds": round(time.time() - started)}))
    finally:
        if server:
            server.terminate()
            server.wait(timeout=60)
            log.close()


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] in ("init", "render", "lift", "clean", "export"):
        sys.path.insert(0, str(HERE))
        parser = argparse.ArgumentParser()
        sub = parser.add_subparsers(dest="command", required=True)
        p = sub.add_parser("init")
        p.add_argument("photo")
        p.add_argument("work")
        p.add_argument("--camera-z", type=float, default=2.2)
        for name in ("render", "lift"):
            p = sub.add_parser(name)
            p.add_argument("work")
            p.add_argument("index", type=int)
        p = sub.add_parser("clean")
        p.add_argument("work")
        p = sub.add_parser("export")
        p.add_argument("work")
        p.add_argument("out")
        args = parser.parse_args()
        {"init": init, "render": render, "lift": lift, "clean": clean, "export": export}[args.command](args)
        return
    parser = argparse.ArgumentParser()
    parser.add_argument("photo")
    parser.add_argument("out")
    parser.add_argument("--prompt", default=ANY_PLACE, help="a description of the place; optional")
    parser.add_argument("--camera-z", type=float, default=2.2)
    run(parser.parse_args())


if __name__ == "__main__":
    main()
