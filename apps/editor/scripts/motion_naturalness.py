"""How natural the actors move in a condition bundle, before any clip is generated from it.

The generator follows the bundle's motion (depth and pose controls), so a frozen or sliding actor in the bundle comes
out frozen or sliding in the clip. The numbers come from the manifest's world joints (`people[].body[].world`, the 18
OpenPose body points), per actor:

- `still`: the share of frame steps whose mean joint speed is under 5 mm/s. A clip that ended and holds its last pose
  is still. 2026-12-04 performance naturalness note.
- `contact_foot_speed`: the mean horizontal speed of an ankle while it is on the ground, in m/s. An ankle is on the
  ground when it is within 2.5 cm of its lowest height in the shot. A planted foot that moves is foot skating.
- `jerk`: the mean magnitude of the third time derivative of the joints, in m/s^3. Clips that stop dead or pop between
  poses raise it.

`--max-still` turns the script into the check before generation: it exits with 1 when an actor is still for more than
that share of the shot.

    python motion_naturalness.py .local/camera-baseline/bundles-photoreal/*.tar --out naturalness.json
    python motion_naturalness.py bundle.tar --max-still 0.2
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402

STILL_SPEED = 0.005
CONTACT_HEIGHT = 0.025
ANKLES = ("right_ankle", "left_ankle")


def actor_joints(manifest: dict) -> dict[str, np.ndarray]:
    """(F, 18, 3) world body points per actor, NaN where the manifest has none."""
    actors: dict[str, list] = {}
    for camera in manifest["cameras"]:
        for person in camera.get("people", []):
            actors.setdefault(person["persistentId"], []).append([point["world"] if point else [np.nan] * 3 for point in person["body"]])
    return {actor: np.array(frames, dtype=np.float64) for actor, frames in actors.items()}


def naturalness(joints: np.ndarray, fps: float, body: list[str]) -> dict:
    """The three numbers of one actor's (F, 18, 3) world joints. Y is up."""
    velocity = np.diff(joints, axis=0) * fps
    speed = np.nanmean(np.linalg.norm(velocity, axis=-1), axis=1)
    jerk = np.diff(joints, n=3, axis=0) * fps ** 3
    contact_speeds = []
    for name in ANKLES:
        ankle = joints[:, body.index(name)]
        height = ankle[:, 1]
        on_ground = height <= np.nanmin(height) + CONTACT_HEIGHT
        # A step counts when the ankle is on the ground at both of its ends.
        planted = on_ground[:-1] & on_ground[1:]
        horizontal = np.linalg.norm(np.diff(ankle[:, [0, 2]], axis=0), axis=-1) * fps
        contact_speeds.append(horizontal[planted])
    contact = np.concatenate(contact_speeds)
    return {
        "still": float(np.mean(speed < STILL_SPEED)),
        "contact_foot_speed": float(np.nanmean(contact)) if contact.size else None,
        "jerk": float(np.nanmean(np.linalg.norm(jerk, axis=-1))),
        "frames": len(joints),
    }


def bundle_naturalness(path: Path) -> dict:
    manifest = Bundle(path).manifest
    body = manifest["pose"]["body"]
    return {"bundle": str(path), "shot": manifest["shotId"],
            "actors": {actor: naturalness(joints, manifest["fps"], body) for actor, joints in actor_joints(manifest).items()}}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("bundles", type=Path, nargs="+")
    parser.add_argument("--max-still", type=float, help="Exit with 1 when an actor is still for more than this share of the shot.")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    results = [bundle_naturalness(path) for path in args.bundles]
    for result in results:
        for actor, numbers in result["actors"].items():
            print(json.dumps({"shot": result["shot"], "actor": actor, **numbers}))
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(results, indent=1))
    if args.max_still is not None:
        over = [(result["shot"], actor, numbers["still"]) for result in results for actor, numbers in result["actors"].items()
                if numbers["still"] > args.max_still]
        if over:
            for shot, actor, still in over:
                print(f"{shot}: {actor} is still for {still:.0%} of the shot, over {args.max_still:.0%}.", file=sys.stderr)
            raise SystemExit(1)


if __name__ == "__main__":
    main()
