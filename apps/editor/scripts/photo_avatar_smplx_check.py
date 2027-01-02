"""Convert SOMA-rigged avatars to the SMPL-X zero pose and compare each result with its SOMA rig.

Usage: python photo_avatar_smplx_check.py avatar.glb [more.glb ...]
Run it with the rig stage's Python. Each input is written as <name>-smplx.glb beside it. Lengths are at the editor's
1.72 m actor height. The report gives:
- the angle between each converted bone and the same bone in SMPL-X's zero pose,
- the smallest gap between a hand and the torso or thighs, in the photo pose and in the zero pose,
- edge stretch of the SOMA rig in its probe poses, and of the SMPL-X rig in SMPL-X test poses, measured from its
  zero pose and from the photo mesh.
It exits with 1 when a limb bone is 2° or more off, a hand lies within 5 cm of the torso or thighs, or raising the
arms or striding stretches more edges, or stretches its 99th-percentile edge further, than on the SOMA rig. The squat
and the longest edge are reported, not checked: the zero pose itself lengthens the edges where the photo pressed an
arm to the chest or the legs together, so the longest edge measures that pose rather than the rig.
"""

import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from photo_avatar_probe import EDITOR_HEIGHT, SMPLX_POSES, measure, read_rig, stretch
from photo_avatar_smplx import SMPLX_JOINTS, TORSO, convert

BODY = ("pelvis", "spine1", "spine2", "spine3", "left_hip", "right_hip")
# Each SMPL-X test pose and the SOMA probe pose it is compared with.
MATCHING = {"arms raised 90°": "arms up 150°", "stride 35°": "stride 35°", "squat 90°": "squat 90°"}
CHECKED = ("arms raised 90°", "stride 35°")


def hand_gaps(positions, owner, names):
    scale = EDITOR_HEIGHT / np.ptp(positions[:, 1])
    body = cKDTree(positions[np.isin(owner, [names.index(name) for name in BODY])] * scale)
    return {side: round(float(body.query(positions[owner == names.index(f"{side}_wrist")] * scale)[0].min() * 100), 1)
            for side in ("left", "right")}


def check(path):
    output = path.with_name(f"{path.stem}-smplx.glb")
    output.write_bytes(convert(path.read_bytes()))
    soma, smplx = read_rig(path), read_rig(output)
    names = smplx["names"]
    canonical = json.loads(SMPLX_JOINTS.read_text())
    limbs, torso = {}, {}
    for j, parent in enumerate(smplx["parent"]):
        if parent < 0:
            continue
        ours = smplx["joints"][j] - smplx["joints"][parent]
        theirs = np.subtract(canonical[names[j]], canonical[names[parent]])
        angle = np.degrees(np.arccos(np.clip(ours @ theirs / np.linalg.norm(ours) / np.linalg.norm(theirs), -1, 1)))
        (torso if names[parent] in TORSO else limbs)[f"{names[parent]}>{names[j]}"] = round(float(angle), 2)

    owner = smplx["weights"].argmax(axis=1)
    soma_probe, smplx_probe = measure(path), measure(output)
    versus = {f"{label} | {soma_label}": {metric: [smplx_probe[label][metric], soma_probe[soma_label][metric]]
                                          for metric in smplx_probe[label]}
              for label, soma_label in MATCHING.items()}
    worse = [f"{label} {metric}" for label in CHECKED for metric in ("edgesOver3x", "p99Stretch")
             if smplx_probe[label][metric] > soma_probe[MATCHING[label]][metric]]
    gaps = {"photo": hand_gaps(soma["positions"], owner, names), "zeroPose": hand_gaps(smplx["positions"], owner, names)}
    return {
        "output": str(output),
        "limbBoneErrorDeg": limbs,
        "torsoBoneAngleDeg": torso,
        "handToTorsoCm": gaps,
        "smplxVersusSoma": versus,
        "smplxFromPhotoMesh": {label: stretch(smplx, pose, rest=soma["positions"]) for label, pose in {"zero pose": {}, **SMPLX_POSES}.items()},
        "expressionsMm": {key: [smplx_probe[key], soma_probe[key]] for key in soma_probe if key.endswith("MaxMm")},
        "worseThanSoma": worse,
        "pass": max(limbs.values()) < 2 and min(gaps["zeroPose"].values()) > 5 and not worse,
    }


def main():
    reports = [check(Path(path)) for path in sys.argv[1:]]
    print(json.dumps(reports, ensure_ascii=False, indent=2))
    sys.exit(0 if all(report["pass"] for report in reports) else 1)


if __name__ == "__main__":
    main()
