"""Re-measure the gesture lag of past clips with the current pose_metrics.py and compare it with the stored results.

Each stored result names its bundle and video relative to the checkout that made it (`--root`). The detector runs once
per clip and its output is cached in `--cache`, so a clip can be scored again without it. The new result goes to `--out`
under the stored file's name; stored files are never written. Results that share a name in several folders are one clip.

The table gives each actor's old and new lag and r, and the timing verdict of `joint_pass.py` before and after. The old
numbers are the stored ones, or for a floor with no stored result those of `--old-module`, an older pose_metrics.py run
on the same detections. With both, `reproduced` says whether the older code gives the stored lag and body PCK again;
when it does not, the detections differ from the ones the stored result came from and the row compares nothing.
`OMP_NUM_THREADS` caps the detector's threads.

    git show ff51b1a:apps/editor/scripts/pose_metrics.py > ../../.local/pose-lag-scale/pose_metrics_ff51b1a.py
    python rescore.py --root /mnt/c/.../sceneforge --cache ../../.local/pose-lag-scale/detections --out metrics \
        --old-module ../../.local/pose-lag-scale/pose_metrics_ff51b1a.py --table lag-table.json --markdown lag-table.md \
        ../h3-a5/metrics/pose-*.json ../h3-probes/metrics/pose-*.json ../moat-units/*/metrics/*.json
    python rescore.py ... --table k1-clips.json --markdown k1-clips.md /mnt/c/.../sceneforge/artifacts/moat-units/k1/metrics/pose-*.json
    python rescore.py ... --floor floor-photoreal --bundle B1.tar B2.tar   # floors with no stored result
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "editor" / "scripts"))
from camera_metrics import Bundle, video_frames  # noqa: E402
from joint_pass import LAG_MAX_FRAMES, trusted_lag  # noqa: E402
import pose_metrics  # noqa: E402


def limit_detector_threads() -> None:
    """rtmlib opens onnxruntime sessions with default options, which use every core whatever OMP_NUM_THREADS says."""
    threads = os.environ.get("OMP_NUM_THREADS")
    if not threads:
        return
    import onnxruntime

    open_session = onnxruntime.InferenceSession

    def session(*args, **kwargs):
        options = kwargs.setdefault("sess_options", onnxruntime.SessionOptions())
        options.intra_op_num_threads = options.inter_op_num_threads = int(threads)
        return open_session(*args, **kwargs)

    onnxruntime.InferenceSession = session


def cached_detections(name: str, frames, cache: Path, device: str) -> list[list[tuple[np.ndarray, np.ndarray]]]:
    """The detector output per frame, from `cache/name.npz` or by running the detector on `frames()` and saving it."""
    path = cache / f"{name}.npz"
    if not path.exists():
        detections = pose_metrics.detect(frames(), device)
        people = [person for frame in detections for person in frame]
        np.savez_compressed(path, counts=np.array([len(frame) for frame in detections]),
                            keypoints=np.array([k for k, _ in people]).reshape(-1, 133, 2),
                            scores=np.array([s for _, s in people]).reshape(-1, 133))
    data = np.load(path)
    out, start = [], 0
    for count in data["counts"]:
        out.append([(data["keypoints"][i], data["scores"][i]) for i in range(start, start + count)])
        start += count
    return out


def score(module, bundle: Bundle, detections) -> dict:
    """The same call as pose_metrics.main makes."""
    manifest = bundle.manifest
    low = frozenset(instance["persistentId"] for instance in manifest["instances"] if instance.get("detail") == "low")
    cameras = manifest["cameras"]
    return module.score_clip([camera["people"] for camera in cameras], detections, manifest["width"], manifest["height"], low, cameras)


def lag_and_pck(result: dict) -> tuple:
    """What two stored copies of one clip must agree on. Later versions of pose_metrics.py add other fields."""
    return result["pck_body"], sorted((a, v["lag_frames"], v["lag_r"]) for a, v in result["actors"].items())


def timing(result: dict | None) -> bool | None:
    """joint_pass.py's timing verdict."""
    if result is None:
        return None
    lag = trusted_lag(result)
    return lag is not None and lag <= LAG_MAX_FRAMES


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("stored", type=Path, nargs="*", help="Stored pose_metrics.py results.")
    parser.add_argument("--floor", help="Label for the bundles given with --bundle; they are scored on their rgb channel.")
    parser.add_argument("--bundle", type=Path, nargs="*", default=[])
    parser.add_argument("--root", type=Path, required=True, help="Checkout the stored bundle and video paths are relative to.")
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--old-module", type=Path)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--table", type=Path, help="Write the comparison as JSON here.")
    parser.add_argument("--markdown", type=Path, help="Write the comparison as a markdown table here.")
    args = parser.parse_args()
    limit_detector_threads()
    args.cache.mkdir(parents=True, exist_ok=True)
    args.out.mkdir(parents=True, exist_ok=True)
    old_module = None
    if args.old_module:
        spec = importlib.util.spec_from_file_location("pose_metrics_old", args.old_module)
        old_module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(old_module)

    jobs: dict[str, dict] = {}
    for path in args.stored:
        stored = json.loads(path.read_text())
        if not any("lag_frames" in actor for actor in stored.get("actors", {}).values()):
            continue  # not a pose_metrics.py result
        floor = stored["video"].startswith("bundle rgb")
        job = {"stored": stored, "bundle": args.root / stored["bundle"].replace("\\", "/"),
               "video": None if floor else args.root / stored["video"].replace("\\", "/")}
        if path.stem in jobs and lag_and_pck(jobs[path.stem]["stored"]) != lag_and_pck(stored):
            raise SystemExit(f"{path.stem}: stored results with this name differ in lag or body PCK")
        jobs.setdefault(path.stem, job)
    for bundle_path in args.bundle:
        bundle = Bundle(bundle_path)
        jobs[f"pose-{args.floor}-{bundle.manifest['shotId']}"] = {"stored": None, "bundle": bundle_path, "video": None, "label": args.floor}

    rows = []
    for name, job in jobs.items():
        bundle = Bundle(job["bundle"])
        cameras = bundle.manifest["cameras"]

        def frames():
            got = video_frames(job["video"]) if job["video"] else [bundle.image("rgb", i) for i in range(len(cameras))]
            if len(got) != len(cameras):
                raise SystemExit(f"{name}: {len(got)} frames, {len(cameras)} cameras")
            return got

        detections = cached_detections(name, frames, args.cache, args.device)
        stored = job["stored"]
        new = score(pose_metrics, bundle, detections)
        new.update({key: stored[key] for key in ("label", "seed", "shot", "bundle", "video", "detector")} if stored else
                   {"label": job["label"], "seed": None, "shot": bundle.manifest.get("shotId"), "bundle": str(job["bundle"]),
                    "video": "bundle rgb (floor)", "detector": "rtmlib Wholebody performance (RTMW, COCO-WholeBody 133)"})
        (args.out / f"{name}.json").write_text(json.dumps(new, indent=1))
        old_code = score(old_module, bundle, detections) if old_module else None
        old = stored or old_code
        reproduced = None
        if stored and old_code:
            reproduced = stored["pck_body"] == new["pck_body"] and all(
                stored["actors"][a]["lag_frames"] == old_code["actors"][a]["lag_frames"]
                and (stored["actors"][a]["lag_r"] is None) == (old_code["actors"][a]["lag_r"] is None)
                and abs((stored["actors"][a]["lag_r"] or 0) - (old_code["actors"][a]["lag_r"] or 0)) < 1e-9 for a in stored["actors"])
        row = {"clip": name, "label": new["label"], "shot": new["shot"], "seed": new["seed"],
               "old_from": "stored" if stored else "old code" if old_code else None, "reproduced": reproduced,
               "timing_old": timing(old), "timing_new": timing(new),
               "actors": {actor: {"old": None if old is None else [old["actors"][actor]["lag_frames"], old["actors"][actor]["lag_r"]],
                                  "new": [values["lag_frames"], values["lag_r"]]} for actor, values in new["actors"].items()}}
        rows.append(row)
        print(json.dumps(row))
    if args.table:
        args.table.write_text(json.dumps(rows, indent=1))
    if args.markdown:
        args.markdown.write_text(markdown(rows) + "\n", encoding="utf-8")


def markdown(rows: list[dict]) -> str:
    """One line per clip: each actor's lag and r before and after, and the timing verdict."""

    def cell(pair) -> str:
        return "" if pair is None else "없음" if pair[0] is None else f"{pair[0]} / {pair[1]:.3f}"

    def verdict(passed) -> str:
        return {True: "통과", False: "실패", None: ""}[passed]

    actors = sorted({actor for row in rows for actor in row["actors"]})
    names = [actor.rsplit("_", 1)[-1].upper() for actor in actors]
    lines = ["| 클립 | " + " | ".join(f"{n} 이전 | {n} 새" for n in names) + " | 타이밍 이전 | 타이밍 새 | 뒤집힘 |",
             "| --- |" + " --- | --- |" * len(actors) + " --- | --- | --- |"]
    for row in sorted(rows, key=lambda row: (row["shot"], row["label"], -1 if row["seed"] is None else row["seed"])):
        clip = f"`{row['shot']}` {row['label']}" + ("" if row["seed"] is None else f" s{row['seed']}")
        values = [cell(row["actors"].get(actor, {}).get(key)) for actor in actors for key in ("old", "new")]
        flipped = row["timing_old"] is not None and row["timing_old"] != row["timing_new"]
        lines.append(f"| {clip} | " + " | ".join(values)
                     + f" | {verdict(row['timing_old'])} | {verdict(row['timing_new'])} | {'뒤집힘' if flipped else ''} |")
    return "\n".join(lines)


if __name__ == "__main__":
    main()
