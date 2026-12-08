"""Throwaway: how much each actor moves in a generated clip, per 2 s window, from rtmlib detections matched to the
bundle's people. Speed = mean limb-joint displacement per frame / the actor's projected body height, so camera zoom
and actor size cancel. The same number on the bundle's projected joints is the truth."""
import json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, "apps/editor/scripts")
from camera_metrics import Bundle, video_frames
from pose_metrics import LIMBS, truth, detection_as_truth_order, match, detect

out = {}
for label, bundle_path, clip in [a.split("=") for a in sys.argv[1:]]:
    bundle = Bundle(Path(bundle_path))
    cams = bundle.manifest["cameras"]
    frames = video_frames(Path(clip))
    dets = detect(frames, "cpu")
    fps = bundle.manifest["fps"]
    ids = [p["persistentId"] for p in cams[0]["people"]]
    found = {a: [] for a in ids}; proj = {a: [] for a in ids}
    for cam, d in zip(cams, dets):
        truths = [truth(p) for p in cam["people"]]
        matched = match([pts for pts, _ in truths], [detection_as_truth_order(k, s) for k, s in d])
        for p, (pts, _), m in zip(cam["people"], truths, matched):
            found[p["persistentId"]].append(m[list(LIMBS)]); proj[p["persistentId"]].append(pts[list(LIMBS)])
    result = {}
    for a in ids:
        f, t = np.stack(found[a]), np.stack(proj[a])
        height = np.nanmedian(np.nanmax(t[:, :, 1], 1) - np.nanmin(t[:, :, 1], 1))
        def speed(x):
            return np.nanmean(np.linalg.norm(np.diff(x, axis=0), axis=-1), axis=1) / height * fps  # body heights per second
        sf, st = speed(f), speed(t)
        windows = [(s, s + 2) for s in range(0, int(len(sf) / fps + 0.5), 2)]
        result[a] = {f"{s}-{e}s": {"clip": round(float(np.nanmean(sf[int(s*fps):int(e*fps)])), 3),
                                   "truth": round(float(np.nanmean(st[int(s*fps):int(e*fps)])), 3)} for s, e in windows}
    out[label] = result
    print(label, json.dumps(result))
Path(".local/camera-baseline/metrics-n1/n1-clip-motion.json").write_text(json.dumps(out, indent=1))
