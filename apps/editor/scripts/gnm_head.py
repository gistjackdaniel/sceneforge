"""Google's GNM Head as a face that the editor's expression tracks drive.

GNM Head (github.com/google/GNM, Apache 2.0) is a parametric head with skin, eyes, teeth and tongue. Its OpenXR variant
has 68 named expression shapes. The editor's face tracks hold MediaPipe's ARKit-style channels, and `faceRig.ts` binds
any morph target that carries a channel's name. `CHANNELS` joins the two, so the head needs no fitting and no new
editor code: each channel becomes one morph target.

    python gnm_head.py glb HEAD.glb                 # the head, one morph target per channel
    python gnm_head.py sheet SHEET.jpg              # the head under each pose of POSES
    python gnm_head.py sheet SHEET.jpg --track TRACK.json [--take TAKE.mp4 DIR]
                                                    # the head performing a face track, under the take's own frames

TRACK.json is a face track (`faceTrack.ts`), such as the one `performance_mask.py render` writes. DIR is that script's
work folder. The model is `gnm_openxr_head.npz` (setup_performance_mask.sh). Needs numpy, and opencv for `sheet`.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import struct
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MODEL = {
    "file": "gnm_openxr_head.npz",
    "source": "huggingface.co/google/gnm-v3, v3_0/gnm_openxr_head.npz",
    "sha256": "fdf022ef1563306ac274e455a76b3b5e7b7b009cefe4f85909271c850275055a",
    "license": "Apache-2.0, Copyright 2026 Google LLC (github.com/google/GNM)",
}

# Each face-track channel and the OpenXR shapes it drives. Left is the head's own left, which is +x.
CHANNELS: dict[str, tuple[str, ...]] = {
    "browDownLeft": ("brow_lowerer_l",), "browDownRight": ("brow_lowerer_r",),
    "browInnerUp": ("inner_brow_raiser_l", "inner_brow_raiser_r"),
    "browOuterUpLeft": ("outer_brow_raiser_l",), "browOuterUpRight": ("outer_brow_raiser_r",),
    "cheekPuff": ("cheek_puff_l", "cheek_puff_r"),
    "cheekSquintLeft": ("cheek_raiser_l",), "cheekSquintRight": ("cheek_raiser_r",),
    "eyeBlinkLeft": ("eyes_closed_l",), "eyeBlinkRight": ("eyes_closed_r",),
    "eyeLookDownLeft": ("eyes_look_down_l",), "eyeLookDownRight": ("eyes_look_down_r",),
    "eyeLookInLeft": ("eyes_look_right_l",), "eyeLookInRight": ("eyes_look_left_r",),
    "eyeLookOutLeft": ("eyes_look_left_l",), "eyeLookOutRight": ("eyes_look_right_r",),
    "eyeLookUpLeft": ("eyes_look_up_l",), "eyeLookUpRight": ("eyes_look_up_r",),
    "eyeSquintLeft": ("lid_tightener_l",), "eyeSquintRight": ("lid_tightener_r",),
    "eyeWideLeft": ("upper_lid_raiser_l",), "eyeWideRight": ("upper_lid_raiser_r",),
    "jawForward": ("jaw_thrust",), "jawLeft": ("jaw_sideways_left",), "jawOpen": ("jaw_drop",), "jawRight": ("jaw_sideways_right",),
    "mouthClose": ("lips_toward",),
    "mouthDimpleLeft": ("dimpler_l",), "mouthDimpleRight": ("dimpler_r",),
    "mouthFrownLeft": ("lip_corner_depressor_l",), "mouthFrownRight": ("lip_corner_depressor_r",),
    "mouthFunnel": ("lip_funneler_lb", "lip_funneler_lt", "lip_funneler_rb", "lip_funneler_rt"),
    "mouthLeft": ("mouth_left",), "mouthRight": ("mouth_right",),
    "mouthLowerDownLeft": ("lower_lip_depressor_l",), "mouthLowerDownRight": ("lower_lip_depressor_r",),
    "mouthPressLeft": ("lip_pressor_l",), "mouthPressRight": ("lip_pressor_r",),
    "mouthPucker": ("lip_pucker_l", "lip_pucker_r"),
    "mouthRollLower": ("lip_suck_lb", "lip_suck_rb"), "mouthRollUpper": ("lip_suck_lt", "lip_suck_rt"),
    "mouthShrugLower": ("chin_raiser_b",), "mouthShrugUpper": ("chin_raiser_t",),
    "mouthSmileLeft": ("lip_corner_puller_l",), "mouthSmileRight": ("lip_corner_puller_r",),
    "mouthStretchLeft": ("lip_stretcher_l",), "mouthStretchRight": ("lip_stretcher_r",),
    "mouthUpperUpLeft": ("upper_lip_raiser_l",), "mouthUpperUpRight": ("upper_lip_raiser_r",),
    "noseSneerLeft": ("nose_wrinkler_l",), "noseSneerRight": ("nose_wrinkler_r",),
    "tongueOut": ("tongue_out",),
}

# GNM's look shapes move the lids only. Its eyeballs turn on joints, which a morph target cannot do, so each look
# channel also carries its eyeball's turn as a straight move. 30 degrees at weight 1 is a choice, not a measurement.
EYE_TURN = np.radians(30)
# Channel -> (the eyeball's joint, the axis it turns about, the sign of the turn). The head looks along +z with +y up.
EYE_TURNS = {
    "eyeLookOutLeft": ("left_eye", 1, 1), "eyeLookInLeft": ("left_eye", 1, -1),
    "eyeLookInRight": ("right_eye", 1, 1), "eyeLookOutRight": ("right_eye", 1, -1),
    "eyeLookUpLeft": ("left_eye", 0, -1), "eyeLookDownLeft": ("left_eye", 0, 1),
    "eyeLookUpRight": ("right_eye", 0, -1), "eyeLookDownRight": ("right_eye", 0, 1),
}

# The clay's brightness on the vertex groups that are not plain clay. A gaze reads only if the iris is darker than the white.
TONES = {"irises": 0.35, "pupils": 0.05}
# The cornea is a clear shell over the iris. Clay would hide the iris, so the head leaves it out.
HIDDEN = "eye_exteriors"

# What `sheet` shows without a track.
POSES = {
    "neutral": {},
    "jawOpen": {"jawOpen": 1},
    "smile": {"mouthSmileLeft": 1, "mouthSmileRight": 1, "cheekSquintLeft": 0.6, "cheekSquintRight": 0.6},
    "frown": {"mouthFrownLeft": 1, "mouthFrownRight": 1},
    "browDown": {"browDownLeft": 1, "browDownRight": 1},
    "browInnerUp": {"browInnerUp": 1},
    "surprise": {"browInnerUp": 1, "browOuterUpLeft": 1, "browOuterUpRight": 1, "eyeWideLeft": 1, "eyeWideRight": 1, "jawOpen": 0.6},
    "eyeBlink": {"eyeBlinkLeft": 1, "eyeBlinkRight": 1},
    "look to its left": {"eyeLookOutLeft": 1, "eyeLookInRight": 1},
    "look up": {"eyeLookUpLeft": 1, "eyeLookUpRight": 1},
    "mouthPucker": {"mouthPucker": 1},
    "smile, left only": {"mouthSmileLeft": 1},
}


@dataclass(frozen=True)
class Head:
    """The head at rest and what each face-track channel adds to it."""
    vertices: np.ndarray  # (V, 3) meters. +y up, the face looks along +z.
    triangles: np.ndarray  # (T, 3)
    tones: np.ndarray  # (V,) the clay's brightness at each vertex, 1 for plain clay.
    moves: dict[str, np.ndarray]  # Channel -> (V, 3), the move at weight 1.

    def posed(self, weights: dict[str, float]) -> np.ndarray:
        """(V, 3) the head under the channel weights. A channel the head does not have is refused."""
        unknown = sorted(set(weights) - set(self.moves) - {"_neutral"})
        if unknown:
            raise ValueError(f"The head has no channel {', '.join(unknown)}.")
        return self.vertices + sum((weight * self.moves[channel] for channel, weight in weights.items() if channel in self.moves and weight),
                                   np.zeros_like(self.vertices))


def turned(points: np.ndarray, center: np.ndarray, axis: int, angle: float) -> np.ndarray:
    """`points` turned by `angle` about the line through `center` along the x (0) or y (1) axis."""
    cos, sin = np.cos(angle), np.sin(angle)
    turn = np.array([[1, 0, 0], [0, cos, -sin], [0, sin, cos]]) if axis == 0 else np.array([[cos, 0, sin], [0, 1, 0], [-sin, 0, cos]])
    return (points - center) @ turn.T + center


def head(model: dict[str, np.ndarray]) -> Head:
    """The head of a GNM OpenXR model's arrays, at the average identity."""
    names = [str(name) for name in model["expression_names"]]
    missing = sorted({shape for shapes in CHANNELS.values() for shape in shapes} - set(names))
    if missing:
        raise ValueError(f"The model has no expression shape {', '.join(missing)}. CHANNELS needs the OpenXR variant.")
    vertices = model["template_vertex_positions"].astype(np.float32)
    basis = model["expression_basis"]
    moves = {channel: sum(basis[names.index(shape)] for shape in shapes).astype(np.float32) for channel, shapes in CHANNELS.items()}
    joints = dict(zip((str(name) for name in model["joint_names"]), model["template_joint_positions"]))
    groups = dict(zip((str(name) for name in model["vertex_group_names"]), model["vertex_groups"]))
    for channel, (eye, axis, sign) in EYE_TURNS.items():
        ball = groups[eye] > 0.5
        moves[channel][ball] += turned(vertices[ball], joints[eye], axis, sign * EYE_TURN) - vertices[ball]
    tones = np.ones(len(vertices), np.float32)
    for group, tone in TONES.items():
        tones[groups[group] > 0.5] = tone
    triangles = model["triangles"].astype(np.uint32)
    return Head(vertices, triangles[~(groups[HIDDEN][triangles] > 0.5).all(1)], tones, moves)


def load(path: Path) -> Head:
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != MODEL["sha256"]:
        raise SystemExit(f"{path} is not {MODEL['source']}: its SHA-256 is {digest}.")
    with np.load(path, allow_pickle=False) as arrays:
        return head({name: arrays[name] for name in arrays.files})


def normals(vertices: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """(V, 3) unit vertex normals, each the area-weighted mean of its triangles' normals."""
    corners = vertices[triangles]
    faces = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    total = np.zeros_like(vertices)
    for corner in range(3):
        np.add.at(total, triangles[:, corner], faces)
    return total / (np.linalg.norm(total, axis=1, keepdims=True) + 1e-12)


def glb(model: Head) -> bytes:
    """A binary glTF of the head: one mesh, and one morph target per channel, named in `extras.targetNames`.

    A target stores only the vertices it moves (a sparse accessor), with the normals that go with the move.
    """
    blob, views, accessors = bytearray(), [], []

    def view(data: np.ndarray, target: int | None = None) -> int:
        blob.extend(b"\0" * (-len(blob) % 4))
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": data.nbytes, **({"target": target} if target else {})})
        blob.extend(data.tobytes())
        return len(views) - 1

    def sparse(delta: np.ndarray, tolerance: float) -> int:
        moved = np.flatnonzero(np.abs(delta).max(1) > tolerance).astype(np.uint32)
        if not len(moved):
            moved = np.zeros(1, np.uint32)  # glTF needs at least one entry.
        values = delta[moved].astype(np.float32)
        accessors.append({"componentType": 5126, "type": "VEC3", "count": len(delta), "min": delta.min(0).tolist(), "max": delta.max(0).tolist(),
                          "sparse": {"count": len(moved), "indices": {"bufferView": view(moved), "componentType": 5125},
                                     "values": {"bufferView": view(values)}}})
        return len(accessors) - 1

    rest = normals(model.vertices, model.triangles).astype(np.float32)
    accessors.append({"bufferView": view(model.triangles.reshape(-1), 34963), "componentType": 5125, "type": "SCALAR", "count": model.triangles.size})
    accessors.append({"bufferView": view(model.vertices, 34962), "componentType": 5126, "type": "VEC3", "count": len(model.vertices),
                      "min": model.vertices.min(0).tolist(), "max": model.vertices.max(0).tolist()})
    accessors.append({"bufferView": view(rest, 34962), "componentType": 5126, "type": "VEC3", "count": len(rest)})
    accessors.append({"bufferView": view(np.repeat(model.tones[:, None], 3, 1), 34962), "componentType": 5126, "type": "VEC3", "count": len(rest)})
    targets = [{"POSITION": sparse(move, 1e-6), "NORMAL": sparse(normals(model.vertices + move, model.triangles).astype(np.float32) - rest, 1e-4)}
               for move in model.moves.values()]
    document = {
        "asset": {"version": "2.0", "generator": "SceneForge gnm_head.py", "copyright": f"GNM Head. {MODEL['license']}."},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"name": "gnm_head", "mesh": 0}],
        "materials": [{"name": "clay", "pbrMetallicRoughness": {"baseColorFactor": [0.62, 0.62, 0.62, 1], "metallicFactor": 0, "roughnessFactor": 0.45}}],
        "meshes": [{"name": "gnm_head", "weights": [0.0] * len(targets), "extras": {"targetNames": list(model.moves)},
                    "primitives": [{"attributes": {"POSITION": 1, "NORMAL": 2, "COLOR_0": 3}, "indices": 0, "material": 0, "targets": targets}]}],
        "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}],
    }
    text = json.dumps(document, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    blob.extend(b"\0" * (-len(blob) % 4))
    return b"".join([struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(blob)), struct.pack("<I4s", len(text), b"JSON"), text,
                     struct.pack("<I4s", len(blob), b"BIN\0"), bytes(blob)])


def picture(model: Head, vertices: np.ndarray, face: np.ndarray, side: int) -> np.ndarray:
    """(side, side) uint8. The head with its `vertices` moved, from the front, in clay lit as the performance mask is.

    `face` is (center x, center y, width) in meters.
    """
    import cv2

    from performance_mask import clay

    corners = vertices[model.triangles]
    toward = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])[:, 2] > 0
    order = np.flatnonzero(toward)[np.argsort(corners[toward][:, :, 2].mean(1))]  # Far triangles first.
    shown = model.triangles[order]
    shade = np.round(clay(normals(vertices, model.triangles)[shown].mean(1)[None])[0] * model.tones[shown].mean(1) * 255).astype(int)
    scale = 2 * side / face[2]  # Drawn at twice the side, then halved, to smooth the edges.
    pixels = np.round((corners[order][:, :, :2] - [face[0], face[1]]) * [scale, -scale] + side).astype(np.int32)
    canvas = np.zeros((2 * side, 2 * side), np.uint8)
    for triangle, level in zip(pixels, shade):
        cv2.fillConvexPoly(canvas, triangle, int(level))
    return cv2.resize(canvas, (side, side), interpolation=cv2.INTER_AREA)


def framing(model: Head) -> np.ndarray:
    """(center x, center y, width) of a square that holds the head from the front."""
    low, high = model.vertices.min(0), model.vertices.max(0)
    return np.array([(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, 1.08 * max(high[0] - low[0], high[1] - low[1])])


def labelled(image: np.ndarray, text: str) -> np.ndarray:
    import cv2

    cv2.putText(image, text, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, 255, 1, cv2.LINE_AA)
    return image


def pose_sheet(model: Head, side: int, columns: int = 4) -> np.ndarray:
    tiles = [labelled(picture(model, model.posed(weights), framing(model), side), name) for name, weights in POSES.items()]
    tiles += [np.zeros((side, side), np.uint8)] * (-len(tiles) % columns)
    return np.concatenate([np.concatenate(tiles[row:row + columns], 1) for row in range(0, len(tiles), columns)], 0)


def track_sheet(model: Head, track: dict, side: int, count: int, take: Path | None, folder: Path | None) -> np.ndarray:
    """The head under `count` evenly spaced samples of a face track. With a take, its own crops go above."""
    import cv2

    shown = np.linspace(0, len(track["samples"]) - 1, count).round().astype(int)
    heads = [labelled(picture(model, model.posed(dict(zip(track["channels"], track["samples"][sample]))), framing(model), side),
                      f"{sample / track['fps']:.2f} s") for sample in shown]
    rows = [np.concatenate(heads, 1)]
    if take:
        from performance_mask import crop_track, read_frames, window

        index = json.loads((folder / "index.json").read_text())
        landmarks = json.loads((folder / "landmarks.json").read_text())
        size = [index["width"], index["height"]]
        points = [np.array(landmarks[entry["file"]], dtype=np.float32) * size if landmarks.get(entry["file"]) else None for entry in index["crops"]]
        crops = {}
        for number, (frame, square) in enumerate(zip(read_frames(take, *size), crop_track(points, index["fps"]))):
            if number in shown:
                crops[number] = cv2.cvtColor(window(frame, *square, side, side), cv2.COLOR_RGB2GRAY)
        rows.insert(0, np.concatenate([crops[number] for number in shown], 1))
    return np.concatenate(rows, 0)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", type=Path, default=Path(__file__).parents[3] / ".local/face/gnm" / MODEL["file"])
    commands = parser.add_subparsers(dest="command", required=True)
    glb_command = commands.add_parser("glb")
    glb_command.add_argument("out", type=Path)
    sheet_command = commands.add_parser("sheet")
    sheet_command.add_argument("out", type=Path)
    sheet_command.add_argument("--track", type=Path, help="A face track. Without it the sheet shows POSES.")
    sheet_command.add_argument("--take", type=Path, nargs=2, metavar=("TAKE", "DIR"), help="The track's take and its performance_mask.py work folder.")
    sheet_command.add_argument("--frames", type=int, default=6)
    sheet_command.add_argument("--side", type=int, default=384)
    args = parser.parse_args()

    model = load(args.model)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    if args.command == "glb":
        data = glb(model)
        args.out.write_bytes(data)
        print(json.dumps({"glb": str(args.out), "bytes": len(data), "vertices": len(model.vertices), "triangles": len(model.triangles),
                          "morph_targets": len(model.moves)}))
        return
    import cv2

    if args.track:
        take, folder = args.take or (None, None)
        sheet = track_sheet(model, json.loads(args.track.read_text()), args.side, args.frames, take, folder)
    else:
        sheet = pose_sheet(model, args.side)
    cv2.imwrite(str(args.out), sheet)
    print(json.dumps({"sheet": str(args.out), "size": [sheet.shape[1], sheet.shape[0]]}))


if __name__ == "__main__":
    main()
