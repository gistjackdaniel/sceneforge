"""Turn a GEM-X Body Motion prediction into a take's body track. (H3 adapter plan, unit T1)

GEM-X reads a person's body from a video as SOMA-77, the skeleton our rigs and Kimodo clips use. Both store each
joint's rotation relative to the bind pose in world-aligned axes, so a GEM-X pose is a Kimodo local rotation as it
is: joint k of `body_pose` is our joint k + 1, and `global_orient` is the hips. The track is `bodyTrackSchema` of
apps/editor/src/domain/performance/take.ts.

The scene decides where the actor stands and which way it faces (rule 1 of 2026-12-10). The track turns the
performer so the first frame faces the actor's forward, +Z, and keeps the performer's hips positions only as `root`.

`convert` needs numpy and torch (to read the .pt). `read` and `check` run with the Python of the GEM-X checkout's venv:
`read` runs GEM-X on a stretch of a video and converts the result (the editor server calls it for a take made from a
file); `check` poses the track on our skeleton and on GEM-X's own SOMA body and compares the bone directions.

    python gemx_take.py convert motion.pt --skeleton apps/editor/public/motions/eval-wave.json --covers full \
        --source-fps 30 --out take-body.json
    python gemx_take.py check motion.pt take-body.json --soma-assets ~/gem-x/assets/soma --out check.json
    ~/gem-x/.venv/bin/python gemx_take.py read clip.mp4 --start 2 --duration 8 --skeleton apps/editor/public/motions/eval-wave.json \
        --covers full --work /tmp/take --out take-body.json
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

READER = "gem-x-body-motion-native77"
FPS = 30
TORSO = ("Spine1", "Spine2", "Chest", "Neck1", "Neck2", "Head")
ARMS = tuple(f"{side}{part}" for side in ("Left", "Right") for part in ("Shoulder", "Arm", "ForeArm", "Hand"))
LEGS = tuple(f"{side}{part}" for side in ("Left", "Right") for part in ("Leg", "Shin", "Foot", "ToeBase"))
# Body Motion has no learned hand or face motion: fingers, jaw and eyes follow the shot's motion. End joints carry no
# rotation of their own.
DECIDES = {"upper": TORSO + ARMS, "full": ("Hips",) + TORSO + ARMS + LEGS}
# Parts a take may leave to the shot when they hold still: a seated performer's resting arm is not part of a gesture.
PARTS = {"torso": TORSO, "left arm": ARMS[:4], "right arm": ARMS[4:], "legs": ("Hips",) + LEGS}
# A part moves with the gesture when it turns at least this share of the part that turns most. A webcam's guess at an
# arm out of frame drifts 9-13 degrees while the arm doing the gesture turns 20-55 (2026-12-18).
GESTURE_SHARE = 1 / 3


def quaternions(rotvecs: np.ndarray) -> np.ndarray:
    """Axis-angle vectors `(..., 3)` as unit quaternions `(..., 4)`, `[x, y, z, w]`."""
    angle = np.linalg.norm(rotvecs, axis=-1, keepdims=True)
    half = angle / 2
    scale = np.where(angle > 1e-8, np.sin(half) / np.maximum(angle, 1e-12), 0.5 - angle**2 / 48)
    return np.concatenate([rotvecs * scale, np.cos(half)], axis=-1)


def multiply(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    ax, ay, az, aw = np.moveaxis(a, -1, 0)
    bx, by, bz, bw = np.moveaxis(b, -1, 0)
    return np.stack([aw * bx + ax * bw + ay * bz - az * by,
                     aw * by - ax * bz + ay * bw + az * bx,
                     aw * bz + ax * by - ay * bx + az * bw,
                     aw * bw - ax * bx - ay * by - az * bz], axis=-1)


def rotate(q: np.ndarray, v: np.ndarray) -> np.ndarray:
    u, w = q[..., :3], q[..., 3:]
    return v + 2 * np.cross(u, np.cross(u, v) + w * v)


def heading(hips: np.ndarray) -> float:
    """The hips' turn around +Y, with +Z forward: how a Kimodo clip measures `rootHeading`."""
    forward = rotate(hips, np.array([0.0, 0.0, 1.0]))
    return math.atan2(forward[0], forward[2])


def local_rotations(params: dict) -> np.ndarray:
    """Per frame, the 77 local rotations `[x, y, z, w]` of one GEM-X sequence (batch of one)."""
    root = np.asarray(params["global_orient"], dtype=np.float64).reshape(-1, 1, 3)
    body = np.asarray(params["body_pose"], dtype=np.float64).reshape(root.shape[0], 76, 3)
    return quaternions(np.concatenate([root, body], axis=1))


def moving_parts(rotations: np.ndarray, joints: list[str], degrees: float, candidates: list[str]) -> set[str]:
    """Joints of the parts among `candidates` that move with the gesture.

    A part's turn is how far its most turning joint gets from its median rotation in 5% of the frames. A part moves when
    its turn passes `degrees` and `GESTURE_SHARE` of the largest part's turn.
    """
    turns = {}
    for name, members in PARTS.items():
        members = [joint for joint in members if joint in candidates]
        for joint in members:
            track = rotations[:, joints.index(joint)]
            middle = np.median(track * np.where(track @ track[0] < 0, -1.0, 1.0)[:, None], axis=0)
            middle /= np.linalg.norm(middle)
            turned = np.degrees(2 * np.arccos(np.clip(np.abs(track @ middle), 0, 1)))
            turns[name] = max(turns.get(name, 0.0), float(np.percentile(turned, 95)))
    least = max(degrees, GESTURE_SHARE * max(turns.values(), default=0.0))
    return {joint for name, turn in turns.items() if turn > least for joint in PARTS[name]}


def body_track(params: dict, observed: np.ndarray, skeleton: dict, covers: str, source_fps: float, start_frame: int,
               options: dict, moving_degrees: float | None = None) -> dict:
    """The take's body track: the decided joints' rotations, the first frame turned to face +Z.

    With `moving_degrees` the take decides only the parts that move (`moving_parts`); the rest follow the shot.
    """
    rotations = local_rotations(params)
    count = rotations.shape[0]
    if observed.shape != (count,):
        raise ValueError(f"Expected one observation flag per frame ({count}), got {observed.shape}")
    turn = heading(rotations[0, 0])
    rotations[:, 0] = multiply(np.array([0.0, math.sin(-turn / 2), 0.0, math.cos(-turn / 2)]), rotations[:, 0])
    # q and -q are one rotation. Keep each joint on the side of its previous frame so a turn plays the short way.
    for frame in range(1, count):
        rotations[frame] *= np.where(np.sum(rotations[frame] * rotations[frame - 1], axis=-1, keepdims=True) < 0, -1.0, 1.0)
    decides = list(DECIDES[covers])
    if moving_degrees is not None:
        moving = moving_parts(rotations, skeleton["joints"], moving_degrees, decides)
        decides = [joint for joint in decides if joint in moving]
        if not decides:
            raise ValueError(f"No part of the body turns more than {moving_degrees} degrees in this take.")
    columns = [skeleton["joints"].index(joint) for joint in decides]
    root = np.asarray(params["transl"], dtype=np.float64).reshape(count, 3)
    return {
        "joints": skeleton["joints"],
        "jointParents": skeleton["jointParents"],
        "jointOffsets": skeleton["jointOffsets"],
        "decides": decides,
        "covers": covers,
        "hands": False,
        "fps": FPS,
        "sourceFps": source_fps,
        "startFrame": start_frame,
        "frames": [{"rotations": np.round(rotations[frame, columns], 7).tolist(),
                    "observed": {"body": bool(observed[frame]), "leftHand": False, "rightHand": False}}
                   for frame in range(count)],
        "root": np.round(root, 5).tolist(),
        "provenance": {"reader": READER, "options": {**options, "firstHeading": round(turn, 6)}},
    }


def joint_positions(skeleton: dict, rotations: np.ndarray) -> np.ndarray:
    """`somaJointPose` of somaMotion.ts with the hips at the origin: joint positions `(frames, 77, 3)`."""
    offsets = np.asarray(skeleton["jointOffsets"], dtype=np.float64)
    count = rotations.shape[0]
    world = np.zeros((count, len(offsets), 4))
    positions = np.zeros((count, len(offsets), 3))
    world[:, 0] = rotations[:, 0]
    for joint, parent in enumerate(skeleton["jointParents"]):
        if parent < 0:
            continue
        positions[:, joint] = positions[:, parent] + rotate(world[:, parent], np.broadcast_to(offsets[joint], (count, 3)))
        world[:, joint] = multiply(world[:, parent], rotations[:, joint])
    return positions


def bone_angles(skeleton: dict, ours: np.ndarray, theirs: np.ndarray, joints: list[str]) -> np.ndarray:
    """Degrees between our bone and GEM-X's bone, per frame, for each joint's bone to its parent."""
    index = [skeleton["joints"].index(joint) for joint in joints]
    parents = [skeleton["jointParents"][joint] for joint in index]
    a = ours[:, index] - ours[:, parents]
    b = theirs[:, index] - theirs[:, parents]
    cosine = np.sum(a * b, axis=-1) / (np.linalg.norm(a, axis=-1) * np.linalg.norm(b, axis=-1) + 1e-12)
    return np.degrees(np.arccos(np.clip(cosine, -1.0, 1.0)))


def motion_params(prediction: dict) -> tuple[dict, np.ndarray]:
    """The world parameters and per-frame observation flags of a saved `motion-video` result."""
    params = {key: value.detach().cpu().numpy()[0] for key, value in prediction["pred_soma_params_global"].items()}
    length = int(np.asarray(prediction["length"]).reshape(-1)[0])
    params = {key: value[:length] for key, value in params.items()}
    observed = observation(prediction, length)
    return params, observed


def observation(prediction: dict, length: int) -> np.ndarray:
    """True where the tracker saw the person, False where it filled the box in."""
    return np.asarray(prediction["tracking"]["observed_primary"], dtype=bool).reshape(-1)[:length]


def load(path: Path) -> dict:
    import torch

    return torch.load(path, map_location="cpu", weights_only=False)


def convert(args: argparse.Namespace) -> None:
    prediction = load(args.prediction)
    params, observed = motion_params(prediction)
    skeleton = json.loads(args.skeleton.read_text(encoding="utf-8"))
    options = {"prediction": args.prediction.name, "postprocessed": bool(prediction.get("postprocessing"))}
    track = body_track(params, observed, skeleton, args.covers, args.source_fps, args.start_frame, options)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(track, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"frames": len(track["frames"]), "decides": len(track["decides"]), "observed": float(observed.mean()),
                      "firstHeading": track["provenance"]["options"]["firstHeading"]}))


def read(args: argparse.Namespace) -> None:
    """Read a video's body with GEM-X Body Motion, then write its body track. Runs with the GEM-X venv's Python.

    GEM-X's video config names its weights relative to the GEM-X checkout, and its pipeline calls `ffmpeg` from PATH:
    the venv's bin folder holds a static one.
    """
    import os
    import subprocess
    import sys

    root = args.gemx_root or Path(sys.prefix).parent
    args.work.mkdir(parents=True, exist_ok=True)
    prediction = args.work / "motion.pt"
    command = [sys.executable, "-m", "gem.inference", "motion-video", "--task", "body", "--input", str(args.video.resolve()),
               "--config", "weights/body_video_native77.yaml", "--camera-mode", "static", "--device", "cuda",
               "--start", str(args.start), "--duration", str(args.duration),
               "--postprocess", "--soma-assets", "assets/soma", "--output", str(prediction.resolve())]
    env = {**os.environ, "PATH": f"{Path(sys.prefix) / 'bin'}{os.pathsep}{os.environ.get('PATH', '')}"}
    subprocess.run(command, cwd=root, env=env, check=True, stdout=sys.stderr)
    saved = load(prediction)
    params, observed = motion_params(saved)
    skeleton = json.loads(args.skeleton.read_text(encoding="utf-8"))
    source_fps = float(saved["video"]["source"]["fps"])
    options = {"start": args.start, "duration": args.duration, "cameraMode": "static", "postprocessed": True}
    if args.moving_only is not None:
        options["movingOnlyDegrees"] = args.moving_only
    track = body_track(params, observed, skeleton, args.covers, source_fps, 0, options, args.moving_only)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(track, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"frames": len(track["frames"]), "observed": float(observed.mean()), "sourceFps": source_fps}))


def check(args: argparse.Namespace) -> None:
    """Pose the prediction on our skeleton and on GEM-X's SOMA body; compare bone directions."""
    import torch
    from gem.motion.geometry import MotionGeometry

    prediction = load(args.prediction)
    params, _ = motion_params(prediction)
    track = json.loads(args.track.read_text(encoding="utf-8"))
    rotations = local_rotations(params)
    ours = joint_positions(track, rotations)
    length = rotations.shape[0]
    world = {key: value[:, :length].float() for key, value in prediction["pred_soma_params_global"].items()}
    theirs = MotionGeometry(args.soma_assets, apply_correctives=False)(world)["joints"][0].numpy().astype(np.float64)
    theirs = theirs - theirs[:, :1]
    rest = joint_positions(track, np.tile(np.array([0.0, 0.0, 0.0, 1.0]), (1, rotations.shape[1], 1)))
    zero = {key: torch.zeros_like(value[:, :1]) if key in ("global_orient", "body_pose", "transl") else value[:, :1]
            for key, value in world.items()}
    their_rest = MotionGeometry(args.soma_assets, apply_correctives=False)(zero)["joints"][0].numpy().astype(np.float64)
    joints = [joint for joint in track["joints"][1:] if not joint.endswith("End")]
    angles = bone_angles(track, ours, theirs, joints)
    rest_angles = bone_angles(track, rest, their_rest - their_rest[:, :1], joints)[0]
    decided = [joints.index(joint) for joint in track["decides"] if joint in joints]
    result = {
        "frames": length,
        "bones": len(joints),
        "pose_degrees": {"median": float(np.median(angles)), "p95": float(np.percentile(angles, 95)), "max": float(angles.max())},
        "decided_pose_degrees": {"median": float(np.median(angles[:, decided])), "p95": float(np.percentile(angles[:, decided], 95))},
        "rest_degrees": {"median": float(np.median(rest_angles)), "max": float(rest_angles.max()),
                         "worst": [joints[i] for i in np.argsort(rest_angles)[-5:][::-1]]},
        # Both bodies turn each bone by the same world rotation when the conventions agree, so a bone's angle stays
        # its rest angle in every frame. A wrong convention moves it with the pose.
        "pose_minus_rest_degrees_max": float(np.abs(angles - rest_angles).max()),
        "worst_pose_bones": [joints[i] for i in np.argsort(np.median(angles, axis=0))[-5:][::-1]],
    }
    text = json.dumps(result, indent=1)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text, encoding="utf-8")
    print(text)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    steps = parser.add_subparsers(dest="step", required=True)
    make = steps.add_parser("convert", help="Write the body track of a GEM-X motion-video result.")
    make.add_argument("prediction", type=Path)
    make.add_argument("--skeleton", type=Path, required=True, help="A Kimodo clip whose joints, parents and offsets the track uses.")
    make.add_argument("--covers", choices=sorted(DECIDES), default="full")
    make.add_argument("--source-fps", type=float, required=True, help="Frame rate of the video GEM-X read.")
    make.add_argument("--start-frame", type=int, default=0, help="Shot frame of the track's first sample.")
    make.add_argument("--out", type=Path, required=True)
    video = steps.add_parser("read", help="Run GEM-X on a stretch of a video and write its body track.")
    video.add_argument("video", type=Path)
    video.add_argument("--start", type=float, required=True, help="Seconds into the video where the take starts.")
    video.add_argument("--duration", type=float, required=True, help="Seconds to read, at most 60.")
    video.add_argument("--skeleton", type=Path, required=True)
    video.add_argument("--covers", choices=sorted(DECIDES), default="full")
    video.add_argument("--work", type=Path, required=True, help="Folder for GEM-X's prediction.")
    video.add_argument("--moving-only", type=float, metavar="DEGREES",
                       help="Decide only the parts (torso, each arm, legs) in which a joint turns more than DEGREES.")
    video.add_argument("--gemx-root", type=Path, help="The GEM-X checkout. Default: the folder that holds this Python's venv.")
    video.add_argument("--out", type=Path, required=True)
    test = steps.add_parser("check", help="Compare the track's bones on our skeleton with GEM-X's own SOMA body.")
    test.add_argument("prediction", type=Path)
    test.add_argument("track", type=Path)
    test.add_argument("--soma-assets", type=Path, required=True)
    test.add_argument("--out", type=Path)
    args = parser.parse_args()
    {"convert": convert, "read": read, "check": check}[args.step](args)


if __name__ == "__main__":
    main()
