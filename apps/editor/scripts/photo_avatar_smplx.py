"""Repose a SOMA-rigged photo avatar into the SMPL-X zero pose and rig it with the 22 SMPL-X body joints.

Usage: python photo_avatar_smplx.py --input avatar.glb --output avatar-smplx.glb
Run it with the rig stage's Python. The output keeps the mesh, texture, UVs, and expressions. Every joint rests with
an identity rotation, so SMPL-X and AMASS body pose parameters drive it directly.
"""

import argparse
import json
from pathlib import Path

import numpy as np
import pygltflib

from photo_avatar_rig import SOMA_SKIN, accessor_view, rotation_between

SMPLX_JOINTS = Path(__file__).with_name("assets") / "smplx22_joints.json"
FINGERS = tuple(f"Hand{finger}{part}" for finger in ("Thumb", "Index", "Middle", "Ring", "Pinky")
                for part in ("1", "2", "3", "4", "End"))

# Each SMPL-X body joint, its parent, the SOMA joint at its position, and the SOMA bones whose skin weights it takes.
SMPLX_BODY = [
    ("pelvis", None, "Hips", ("Hips",)),
    ("left_hip", "pelvis", "LeftLeg", ("LeftLeg",)),
    ("right_hip", "pelvis", "RightLeg", ("RightLeg",)),
    ("spine1", "pelvis", "Spine1", ("Spine1",)),
    ("left_knee", "left_hip", "LeftShin", ("LeftShin",)),
    ("right_knee", "right_hip", "RightShin", ("RightShin",)),
    ("spine2", "spine1", "Spine2", ("Spine2",)),
    ("left_ankle", "left_knee", "LeftFoot", ("LeftFoot",)),
    ("right_ankle", "right_knee", "RightFoot", ("RightFoot",)),
    ("spine3", "spine2", "Chest", ("Chest",)),
    ("left_foot", "left_ankle", "LeftToeBase", ("LeftToeBase", "LeftToeEnd")),
    ("right_foot", "right_ankle", "RightToeBase", ("RightToeBase", "RightToeEnd")),
    ("neck", "spine3", "Neck1", ("Neck1", "Neck2")),
    ("left_collar", "spine3", "LeftShoulder", ("LeftShoulder",)),
    ("right_collar", "spine3", "RightShoulder", ("RightShoulder",)),
    ("head", "neck", "Head", ("Head", "HeadEnd", "Jaw", "LeftEye", "RightEye")),
    ("left_shoulder", "left_collar", "LeftArm", ("LeftArm",)),
    ("right_shoulder", "right_collar", "RightArm", ("RightArm",)),
    ("left_elbow", "left_shoulder", "LeftForeArm", ("LeftForeArm",)),
    ("right_elbow", "right_shoulder", "RightForeArm", ("RightForeArm",)),
    ("left_wrist", "left_elbow", "LeftHand", ("LeftHand", *(f"Left{bone}" for bone in FINGERS))),
    ("right_wrist", "right_elbow", "RightHand", ("RightHand", *(f"Right{bone}" for bone in FINGERS))),
]
# SOMA and SMPL-X put their spine, hip, collar, and neck joints at different points of the body, so the directions
# between those joints are skeleton conventions, not posture. Forcing them onto SMPL-X's directions bent the waist,
# chest, and shoulders. The torso and collars take the posture of SOMA's rest pose instead, and the limbs aim along
# SMPL-X's bones.
TORSO = ("pelvis", "spine1", "spine2", "spine3", "neck", "head", "left_collar", "right_collar")
# The SOMA joint that ends each SMPL-X joint without a child. A hand continues its forearm, because SOMA's rest hand
# is bent. The head and toes take their direction in SOMA's rest pose.
ENDS = {"head": "HeadEnd", "left_wrist": "LeftHandMiddle1", "right_wrist": "RightHandMiddle1",
        "left_foot": "LeftToeEnd", "right_foot": "RightToeEnd"}
COMPONENT_TYPES = {np.dtype(np.uint8): 5121, np.dtype(np.uint16): 5123, np.dtype(np.uint32): 5125,
                   np.dtype(np.float32): 5126}
TYPES = {1: "SCALAR", 2: "VEC2", 3: "VEC3", 4: "VEC4", 16: "MAT4"}


def zero_pose(at, smplx, soma_rest):
    """Each SMPL-X joint's photo-pose position, its rotation from the photo pose to the zero pose, and its zero-pose
    position. A joint with several children turns its children onto their directions together (Kabsch). A joint with
    one turns after its parent by the shortest arc, so the twist carries down the limb."""
    index = {name: j for j, (name, *_) in enumerate(SMPLX_BODY)}
    parents = [index[parent] if parent else -1 for _, parent, _, _ in SMPLX_BODY]
    photo = np.array([at[soma] for _, _, soma, _ in SMPLX_BODY])
    rotations = np.zeros((len(SMPLX_BODY), 3, 3))
    positions = np.zeros((len(SMPLX_BODY), 3))
    for j, (name, _, soma, _) in enumerate(SMPLX_BODY):
        children = [k for k, parent in enumerate(parents) if parent == j]
        if children:
            ends = [SMPLX_BODY[k][2] for k in children]
            target = ([soma_rest[end] - soma_rest[soma] for end in ends] if name in TORSO
                      else [smplx[SMPLX_BODY[k][0]] - smplx[name] for k in children])
        elif name.endswith("_wrist"):
            ends, target = [ENDS[name]], [smplx[name] - smplx[SMPLX_BODY[parents[j]][0]]]
        else:
            ends, target = [ENDS[name]], [soma_rest[ENDS[name]] - soma_rest[soma]]
        source = [at[end] - photo[j] for end in ends]
        parent = rotations[parents[j]] if parents[j] >= 0 else np.eye(3)
        rotations[j] = (rotation_between(source, target) if len(source) > 1
                        else rotation_between([parent @ source[0]], target) @ parent)
        positions[j] = photo[j] if parents[j] < 0 else positions[parents[j]] + parent @ (photo[j] - photo[parents[j]])
    return photo, rotations, positions


def convert(data):
    """The SMPL-X GLB for a SOMA-rigged GLB. A GLB that already has the SMPL-X joints comes back unchanged."""
    source = pygltflib.GLTF2.load_from_bytes(data)
    blob = bytearray(source.binary_blob())
    if len(source.skins) != 1:
        raise ValueError(f"Expected one skin, found {len(source.skins)}")
    skin = source.skins[0]
    names = [source.nodes[node].name.rsplit(":", 1)[-1] for node in skin.joints]
    if set(names) == {name for name, *_ in SMPLX_BODY}:
        return data
    take = {bone: j for j, (*_, bones) in enumerate(SMPLX_BODY) for bone in bones}
    unknown = [name for name in names if name not in take]
    if unknown:
        raise ValueError(f"No SMPL-X joint takes the weights of {', '.join(unknown)}")
    needed = {soma for _, _, soma, _ in SMPLX_BODY} | set(ENDS.values())
    if not needed <= set(names):
        raise ValueError(f"The avatar has no SOMA joint {', '.join(sorted(needed - set(names)))}")
    mesh_nodes = [node for node in source.nodes if node.mesh is not None]
    if len(mesh_nodes) != 1 or len(source.meshes[mesh_nodes[0].mesh].primitives) != 1:
        raise ValueError("Expected one skinned mesh primitive")
    mesh = source.meshes[mesh_nodes[0].mesh]
    primitive = mesh.primitives[0]

    binds = accessor_view(source, blob, skin.inverseBindMatrices).reshape(-1, 4, 4).transpose(0, 2, 1)
    at = {name: np.linalg.inv(bind.astype(np.float64))[:3, 3] for name, bind in zip(names, binds)}
    smplx = {name: np.array(position) for name, position in json.loads(SMPLX_JOINTS.read_text()).items()}
    soma = np.load(SOMA_SKIN)
    soma_rest = {str(name): soma["bind_rig_transform"][i, :3, 3].astype(np.float64)
                 for i, name in enumerate(soma["rig_joint_names"])}
    photo, rotations, joints = zero_pose(at, smplx, soma_rest)

    attributes = {key: value for key, value in vars(primitive.attributes).items() if value is not None}
    weights = np.zeros((accessor_view(source, blob, attributes["POSITION"]).shape[0], len(SMPLX_BODY)))
    bone_ids = accessor_view(source, blob, attributes["JOINTS_0"]).astype(np.int64)
    bone_weights = accessor_view(source, blob, attributes["WEIGHTS_0"]).astype(np.float64)
    for k in range(bone_ids.shape[1]):
        np.add.at(weights, (np.arange(len(weights)), np.array([take[names[i]] for i in bone_ids[:, k]])), bone_weights[:, k])
    weights /= weights.sum(axis=1, keepdims=True)

    # Linear blend skinning from the photo pose: v' = sum_j w_j (R_j (v - c_j) + t_j).
    blend = np.einsum("vj,jab->vab", weights, rotations)
    positions = accessor_view(source, blob, attributes["POSITION"]).astype(np.float64)
    rest = np.einsum("vab,vb->va", blend, positions) + weights @ (joints - np.einsum("jab,jb->ja", rotations, photo))
    low, high = rest.min(axis=0), rest.max(axis=0)
    # The feet stand on the ground and the origin lies between them, as the mesh stage leaves the photo mesh.
    shift = np.array([-(low[0] + high[0]) / 2, -low[1], -(low[2] + high[2]) / 2])
    rest += shift
    joints += shift
    normals = np.einsum("vab,vb->va", blend, accessor_view(source, blob, attributes["NORMAL"]).astype(np.float64))
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
    order = np.argsort(-weights, axis=1)[:, :4]
    top = np.take_along_axis(weights, order, axis=1)

    out = pygltflib.GLTF2(asset=pygltflib.Asset(version="2.0", generator="SceneForge photo_avatar_smplx.py"))
    chunks = bytearray()

    def view(data, target=None):
        while len(chunks) % 4:
            chunks.append(0)
        out.bufferViews.append(pygltflib.BufferView(buffer=0, byteOffset=len(chunks), byteLength=len(data), target=target))
        chunks.extend(data)
        return len(out.bufferViews) - 1

    def add(array, kind=None, target=None, bounds=False, normalized=None):
        array = np.ascontiguousarray(array)
        rows = array.reshape(len(array), -1)
        out.accessors.append(pygltflib.Accessor(
            bufferView=view(array.tobytes(), target), componentType=COMPONENT_TYPES[array.dtype], count=len(array),
            type=kind or TYPES[rows.shape[1]], normalized=normalized,
            min=rows.min(axis=0).tolist() if bounds else None, max=rows.max(axis=0).tolist() if bounds else None))
        return len(out.accessors) - 1

    vertex = pygltflib.ARRAY_BUFFER
    built = pygltflib.Attributes(
        POSITION=add(rest.astype(np.float32), target=vertex, bounds=True),
        NORMAL=add(normals.astype(np.float32), target=vertex),
        JOINTS_0=add(order.astype(np.uint8), target=vertex),
        WEIGHTS_0=add((top / top.sum(axis=1, keepdims=True)).astype(np.float32), target=vertex),
    )
    for key, index in attributes.items():
        if key in ("POSITION", "NORMAL", "JOINTS_0", "WEIGHTS_0"):
            continue
        if not key.startswith(("TEXCOORD_", "COLOR_")):
            raise ValueError(f"Unsupported vertex attribute {key}")
        setattr(built, key, add(accessor_view(source, blob, index), target=vertex, normalized=source.accessors[index].normalized))
    targets = []
    for shape in primitive.targets or []:
        if set(shape) - {"POSITION", "NORMAL"}:
            raise ValueError(f"Unsupported morph target attributes {sorted(shape)}")
        # A delta turns with the surface beneath it.
        targets.append({key: add(np.einsum("vab,vb->va", blend, accessor_view(source, blob, index).astype(np.float64))
                                 .astype(np.float32), target=vertex, bounds=key == "POSITION")
                        for key, index in shape.items()})
    indices = add(accessor_view(source, blob, primitive.indices).reshape(-1), target=pygltflib.ELEMENT_ARRAY_BUFFER)
    out.meshes = [pygltflib.Mesh(name=mesh.name, weights=mesh.weights, extras=mesh.extras, primitives=[pygltflib.Primitive(
        attributes=built, indices=indices, material=primitive.material, mode=primitive.mode, targets=targets or None)])]

    for image in source.images:
        if image.bufferView is not None:
            image_view = source.bufferViews[image.bufferView]
            start = image_view.byteOffset or 0
            image.bufferView = view(bytes(blob[start:start + image_view.byteLength]))
    out.images, out.textures, out.samplers, out.materials = source.images, source.textures, source.samplers, source.materials
    out.extensionsUsed, out.extensionsRequired = source.extensionsUsed, source.extensionsRequired

    index = {name: j for j, (name, *_) in enumerate(SMPLX_BODY)}
    out.nodes = [pygltflib.Node(name=mesh_nodes[0].name, mesh=0, skin=0)]
    for name, parent, _, _ in SMPLX_BODY:
        offset = joints[index[name]] - (joints[index[parent]] if parent else 0.0)
        children = [1 + k for k, (_, other, _, _) in enumerate(SMPLX_BODY) if other == name]
        out.nodes.append(pygltflib.Node(name=name, translation=offset.tolist(), children=children or None))
    inverse_binds = np.tile(np.eye(4, dtype=np.float32), (len(SMPLX_BODY), 1, 1))
    inverse_binds[:, :3, 3] = -joints
    out.skins = [pygltflib.Skin(joints=list(range(1, 1 + len(SMPLX_BODY))), skeleton=1,
                                inverseBindMatrices=add(inverse_binds.transpose(0, 2, 1).reshape(-1, 16), kind="MAT4"))]
    out.scenes = [pygltflib.Scene(nodes=[0, 1])]
    out.scene = 0
    out.buffers = [pygltflib.Buffer(byteLength=len(chunks))]
    out.set_binary_blob(bytes(chunks))
    saved = out.save_to_bytes()
    return b"".join(saved) if isinstance(saved, (list, tuple)) else saved


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.write_bytes(convert(args.input.read_bytes()))


if __name__ == "__main__":
    main()
