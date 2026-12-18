"""Joint pass: does one clip clear every measured line at once? (H3 adapter plan, 판정)

Family means can sit above their lines while few clips clear all of them together. This table counts the clips that do.
It reads `camera_metrics.py` and `pose_metrics.py` results and compares each clip with the floor of its own shot,
the same measurement on the bundle's `rgb` channel:

- camera: `cam_trans_m` is at most the floor + 0.05 m, and at most 10% of the frames are missing.
- timing: the median |gesture lag| is at most 2 frames over the actors whose best correlation is at least 0.5.
  A clip with no such actor fails.
- position: body PCK is at least the floor - 0.10.

The plan sets the camera line on the five-shot mean. Here every line is per shot, so a clip can be judged alone.
Identity and motion are rubric families and are not read. A clip that lacks a result or a floor is "not measured"
and leaves the count. Other result files in the same folders, such as `leak_probe.py` output, are skipped.

    python joint_pass.py artifacts/h3-a5/metrics --floor floor-photoreal
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from camera_baseline_table import MISSING_LIMIT

CAMERA_MARGIN_M = 0.05
LAG_MAX_FRAMES = 2
LAG_R_MIN = 0.5
PCK_MARGIN = 0.10
FAMILIES = ("camera", "timing", "position")

Clip = tuple[str, str, int | None]  # label, shot, seed


def trusted_lag(pose: dict) -> float | None:
    """Median |lag| in frames over the actors whose best correlation is at least `LAG_R_MIN`. None when there is none."""
    lags = [abs(actor["lag_frames"]) for actor in pose["actors"].values()
            if actor.get("lag_frames") is not None and actor["lag_r"] >= LAG_R_MIN]
    return float(np.median(lags)) if lags else None


def verdicts(results: list[dict], floor: str) -> dict[Clip, dict[str, bool | None]]:
    """Per clip, each family's pass (True), fail (False) or not measured (None), and `joint` over the three."""
    camera: dict[Clip, dict] = {}
    pose: dict[Clip, dict] = {}
    for result in results:
        if "label" not in result:  # camera_shake_metrics.py and liveliness.py results name no clip label
            continue
        key = (result["label"], result["shot"], result.get("seed"))
        if "cam_trans_m" in result:
            camera[key] = result
        elif "actors" in result:
            pose[key] = result
    table = {}
    for clip in sorted(set(camera) | set(pose), key=lambda clip: (clip[0], clip[1], -1 if clip[2] is None else clip[2])):
        label, shot, _ = clip
        if label.startswith("floor"):
            continue
        cam, cam_floor = camera.get(clip), camera.get((floor, shot, None))
        body, body_floor = pose.get(clip), pose.get((floor, shot, None))
        row: dict[str, bool | None] = {family: None for family in FAMILIES}
        if cam and cam_floor:
            row["camera"] = cam["missing_rate"] <= MISSING_LIMIT and cam["cam_trans_m"] <= cam_floor["cam_trans_m"] + CAMERA_MARGIN_M
        if body:
            lag = trusted_lag(body)
            row["timing"] = lag is not None and lag <= LAG_MAX_FRAMES
        if body and body_floor:
            row["position"] = body["pck_body"] >= body_floor["pck_body"] - PCK_MARGIN
        row["joint"] = None if None in row.values() else all(row.values())
        table[clip] = row
    return table


def markdown(table: dict[Clip, dict[str, bool | None]]) -> str:
    shots = sorted({shot for _, shot, _ in table})
    runs = sorted({(label, seed) for label, _, seed in table}, key=lambda run: (run[0], -1 if run[1] is None else run[1]))
    lines = ["| 실행 | 시드 | " + " | ".join(f"`{shot}`" for shot in shots) + " | 동시 통과 |", "| --- | --- |" + " --- |" * (len(shots) + 1)]
    for label, seed in runs:
        cells, passed, measured = [], 0, 0
        for shot in shots:
            row = table.get((label, shot, seed))
            if row is None:
                cells.append("")
            elif row["joint"] is None:
                cells.append("재지 않음: " + ", ".join(family for family in FAMILIES if row[family] is None))
            else:
                measured += 1
                passed += row["joint"]
                cells.append("통과" if row["joint"] else "실패: " + ", ".join(family for family in FAMILIES if not row[family]))
        lines.append(f"| {label} | {'' if seed is None else seed} | " + " | ".join(cells) + f" | {passed}/{measured} |")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("results", type=Path, nargs="+", help="Result JSON files or folders of them.")
    parser.add_argument("--floor", default="floor-photoreal", help="Label of the floor results.")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    files = [file for path in args.results for file in (sorted(path.glob("*.json")) if path.is_dir() else [path])]
    table = verdicts([json.loads(file.read_text()) for file in files], args.floor)
    print(markdown(table))
    if args.out:
        args.out.write_text(json.dumps([{"label": label, "shot": shot, "seed": seed, **row} for (label, shot, seed), row in table.items()], indent=1))


if __name__ == "__main__":
    main()
