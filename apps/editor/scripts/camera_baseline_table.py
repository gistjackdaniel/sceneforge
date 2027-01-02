"""Camera baseline table (protocol §10, §11) from `camera_metrics.py` results.

Each result JSON carries `label` (backbone or `floor-*`), `shot`, `seed` and `cam_trans_m`. Seeds of one shot
are averaged into the shot score. A shot whose mean missing rate is over 10% leaves the sample and is listed
as failed. Each `--pair A:B` compares label A with label B on the shots both have: the mean of the per-shot
differences and its bootstrap 95% interval over shots (10,000 resamples, implementation seed 0).

    python camera_baseline_table.py .local/camera-baseline/metrics --pair wan22cam:floor-wan --pair h3-gray:floor-h3
"""
from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np

MISSING_LIMIT = 0.10
RESAMPLES = 10_000


def shot_scores(results: list[dict]) -> dict[str, dict[str, dict]]:
    """label -> shot -> {score, worst, seeds, missing, drift, failed}."""
    grouped: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    for result in results:
        grouped[result["label"]][result["shot"]].append(result)
    table: dict[str, dict[str, dict]] = {}
    for label, shots in grouped.items():
        table[label] = {}
        for shot, runs in shots.items():
            missing = float(np.mean([run["missing_rate"] for run in runs]))
            errors = [run["cam_trans_m"] for run in runs]
            table[label][shot] = {
                "score": float(np.mean(errors)), "worst": float(np.max(errors)), "seeds": sorted(run.get("seed") for run in runs if run.get("seed") is not None),
                "missing": missing, "drift": sum(run["drift"]["flag"] for run in runs), "runs": len(runs), "failed": missing > MISSING_LIMIT,
            }
    return table


def paired(table: dict, label: str, against: str, rng_seed: int = 0) -> dict:
    shots = sorted(shot for shot in table[label] if shot in table[against] and not table[label][shot]["failed"] and not table[against][shot]["failed"])
    differences = np.array([table[label][shot]["score"] - table[against][shot]["score"] for shot in shots])
    if len(differences) == 0:
        return {"label": label, "against": against, "shots": [], "mean_difference_m": None, "ci95_m": None}
    rng = np.random.default_rng(rng_seed)
    means = differences[rng.integers(0, len(differences), (RESAMPLES, len(differences)))].mean(1)
    return {"label": label, "against": against, "shots": shots, "mean_difference_m": float(differences.mean()),
            "ci95_m": [float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))], "resamples": RESAMPLES, "rng_seed": rng_seed}


def markdown(table: dict, pairs: list[dict]) -> str:
    shots = sorted({shot for rows in table.values() for shot in rows})
    lines = ["| label | " + " | ".join(f"`{shot}`" for shot in shots) + " | 5-shot mean |", "| --- |" + " --- |" * (len(shots) + 1)]
    for label, rows in table.items():
        cells = []
        for shot in shots:
            row = rows.get(shot)
            cells.append("" if row is None else ("failed" if row["failed"] else f"{row['score']:.4f}"))
        valid = [row["score"] for row in rows.values() if not row["failed"]]
        mean = f"{np.mean(valid):.4f}" if valid else ""
        lines.append(f"| {label} | " + " | ".join(cells) + f" | {mean} |")
    lines.append("")
    for pair in pairs:
        if pair["ci95_m"] is None:
            lines.append(f"- {pair['label']} - {pair['against']}: no shared shots.")
        else:
            low, high = pair["ci95_m"]
            lines.append(f"- {pair['label']} - {pair['against']}: {pair['mean_difference_m']:+.4f} m, 95% CI [{low:+.4f}, {high:+.4f}] over {len(pair['shots'])} shots.")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("results", type=Path, nargs="+", help="Result JSON files or folders of them.")
    parser.add_argument("--pair", action="append", default=[], help="LABEL:AGAINST, compared on shared shots.")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    files = [file for path in args.results for file in (sorted(path.glob("*.json")) if path.is_dir() else [path])]
    table = shot_scores([json.loads(file.read_text()) for file in files])
    pairs = [paired(table, *pair.split(":", 1)) for pair in args.pair]
    print(markdown(table, pairs))
    if args.out:
        args.out.write_text(json.dumps({"shots": table, "pairs": pairs, "files": [str(file) for file in files]}, indent=1))


if __name__ == "__main__":
    main()
