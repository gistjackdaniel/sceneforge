"""Does an actor's breathing reach the generated clip? (actor identity plan, I2)

Breathing moves the shoulders by a centimeter or two, under what a pose detector resolves in one clip. So the test is
paired: two bundles of one shot that differ only by the actor's breath, each generated with the same seed. The breath
the bundle asks for is how far the actor's shoulder midpoint moves on screen between the two bundles, frame by frame.
What the clip shows is how far the detected shoulder midpoint moves between the two clips. If the breath reached the
clip, the two curves rise and fall together: the correlation is high and the gain (clip over bundle) is near 1.

Runs with the estimator environment (setup_estimators.sh), as pose_metrics.py does:

    python breath_following.py --with breath.tar --without still.tar --actor inst_fixture_actor_a --span 64,128 \
        --clip-with breath.mp4 --clip-without still.mp4 --out breath.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from camera_metrics import Bundle, video_frames
from pose_metrics import detect, detection_as_truth_order, match, truth

SHOULDERS = (2, 5)  # OpenPose COCO-18 right and left shoulder.


def follow_breath(asked: np.ndarray, shown: np.ndarray) -> dict:
    """Correlation and gain of the clip's breath (`shown`) against the bundle's (`asked`), both per-frame pixel offsets."""
    keep = np.isfinite(asked) & np.isfinite(shown)
    a, s = asked[keep] - asked[keep].mean(), shown[keep] - shown[keep].mean()
    if keep.sum() < 8 or a.std() == 0 or s.std() == 0:
        return {"r": None, "gain": None, "frames": int(keep.sum())}
    return {"r": float(np.corrcoef(a, s)[0, 1]), "gain": float((a @ s) / (a @ a)), "frames": int(keep.sum())}


def shoulder_y(points: np.ndarray) -> float:
    return float(np.mean(points[list(SHOULDERS), 1]))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--with", dest="breathing", type=Path, required=True, help="Bundle with the breath.")
    parser.add_argument("--without", type=Path, required=True, help="The same shot's bundle without it.")
    parser.add_argument("--actor", required=True)
    parser.add_argument("--span", required=True, help="START,END bundle frames to score, end exclusive.")
    parser.add_argument("--clip-with", type=Path, required=True)
    parser.add_argument("--clip-without", type=Path, required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    bundles = (Bundle(args.breathing), Bundle(args.without))
    start, end = (int(value) for value in args.span.split(","))
    frames = range(start, min(end, len(bundles[0].manifest["cameras"])))
    person = lambda bundle, i: next(p for p in bundle.manifest["cameras"][i]["people"] if p["persistentId"] == args.actor)
    asked = np.array([shoulder_y(truth(person(bundles[0], i))[0]) - shoulder_y(truth(person(bundles[1], i))[0]) for i in frames])
    detected = []
    for bundle, clip in zip(bundles, (args.clip_with, args.clip_without)):
        images = video_frames(clip)
        found = []
        for i, people in zip(frames, detect([images[i] for i in frames], args.device)):
            truths = [truth(p)[0] for p in bundle.manifest["cameras"][i]["people"]]
            matched = match(truths, [detection_as_truth_order(k, s) for k, s in people])
            ids = [p["persistentId"] for p in bundle.manifest["cameras"][i]["people"]]
            found.append(shoulder_y(matched[ids.index(args.actor)]))
        detected.append(np.array(found))
    shown = detected[0] - detected[1]
    result = {"span": [start, end], "actor": args.actor, "asked_peak_to_peak_px": float(np.nanmax(asked) - np.nanmin(asked)),
              "shown_peak_to_peak_px": float(np.nanmax(shown) - np.nanmin(shown)), **follow_breath(asked, shown),
              "asked_px": np.round(asked, 2).tolist(), "shown_px": np.round(shown, 2).tolist(),
              "bundles": [str(args.breathing), str(args.without)], "clips": [str(args.clip_with), str(args.clip_without)]}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=1))
    print(json.dumps({k: result[k] for k in ("asked_peak_to_peak_px", "shown_peak_to_peak_px", "r", "gain", "frames")}))


if __name__ == "__main__":
    main()
