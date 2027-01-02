"""Blind review pack for the protocol §8 rubric (docs/phase0/02-evaluation-protocol.md).

Data shape
- Clip: a generated mp4 named `<shot>-h3-<recipe>-s<seed>.mp4`, the name `run_h3_ref2va.py` gives it. The name
  is the clip's only label: shot, recipe and seed.
- Pack folder: one `<code>.mp4` per clip and `sheet.csv`, nothing else. A code is four random letters. The copy
  is a stream-copy remux with no container metadata, so ComfyUI's `prompt` and `workflow` tags are gone. Every
  copy carries the same mtime.
- Key: a JSON file outside the pack folder, `{"seed", "rubric", "clips": [{code, shot, recipe, seed, source}]}`.
- Sheet: CSV in UTF-8 with BOM (Excel opens Korean headers), one row per code. Shots come in name order and the
  arms of one shot are shuffled together. Columns `code, shot`, the §8 items (integers 1-5, blank = not rated),
  `태그` (failure-mode tags, `;`-separated) and `메모`. The seed stays in the key: when arms ran different seeds
  the seed names the arm. Each reviewer fills a copy named after themselves; the file stem is the reviewer.

`make` assigns codes from a seeded RNG over the clips sorted by name, so the same seed and the same clips give
the same pack whatever the argument order. After writing it searches each copy's bytes for "prompt" and
"workflow" (any case), every source file stem, and every recipe label of five bytes or more (shorter labels
match compressed video by chance), and fails if any is found.

`score` joins filled sheets with the key and prints, per shot and per recipe, each item's mean, median (the
protocol's shot score) and count. Blank cells are skipped. Reviewer agreement is the mean absolute difference
between two reviewers' scores of one clip, over all such pairs.

    python review_pack.py make --pack D:/review/k1 --key D:/review/k1-key.json --seed 0 runs/h3/*-h3-*.mp4
    python review_pack.py score --key D:/review/k1-key.json alice.csv bob.csv carol.csv

Needs PyAV (`pip install av`).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import random
import re
import statistics
import sys
import time
from collections import defaultdict
from itertools import combinations
from pathlib import Path

RUBRIC = ("신원", "포즈", "접촉", "카메라", "편집 국소성", "시간 안정", "실사감", "자연스러움")
SCALE = range(1, 6)
TAGS, NOTE = "태그", "메모"
CODE_LETTERS = "ACDEFGHJKLMNPQRTUVWXY"
CLIP_NAME = re.compile(r"^(?P<shot>.+?)-h3-(?P<recipe>.+)-s(?P<seed>\d+)$")
METADATA_TERMS = (b"prompt", b"workflow")
MIN_LABEL_BYTES = 5


def parse_clip(path: Path) -> dict:
    match = CLIP_NAME.match(path.stem)
    if not match:
        raise SystemExit(f"{path.name} is not named <shot>-h3-<recipe>-s<seed>.mp4.")
    return {"shot": match["shot"], "recipe": match["recipe"], "seed": int(match["seed"]), "source": str(path.resolve())}


def assign_codes(clips: list[dict], seed: int) -> list[dict]:
    """Rows in sheet order: shots by name, the arms of each shot shuffled, each row with a fresh code."""
    rng = random.Random(seed)
    by_shot: dict[str, list[dict]] = defaultdict(list)
    for clip in sorted(clips, key=lambda clip: (clip["shot"], clip["recipe"], clip["seed"], clip["source"])):
        by_shot[clip["shot"]].append(clip)
    rows, used = [], set()
    for shot in sorted(by_shot):
        arms = by_shot[shot]
        rng.shuffle(arms)
        for clip in arms:
            code = "".join(rng.choices(CODE_LETTERS, k=4))
            while code in used:
                code = "".join(rng.choices(CODE_LETTERS, k=4))
            used.add(code)
            rows.append({"code": code, **clip})
    return rows


def strip_metadata(source: Path, target: Path) -> None:
    import av

    with av.open(str(source)) as reader, av.open(str(target), "w", format="mp4") as writer:
        streams = {stream.index: writer.add_stream_from_template(stream) for stream in reader.streams if stream.type in ("video", "audio")}
        for packet in reader.demux(*(reader.streams[index] for index in streams)):
            if packet.dts is None:
                continue
            packet.stream = streams[packet.stream.index]
            writer.mux(packet)


def leaks(path: Path, labels: set[str]) -> list[str]:
    data = path.read_bytes()
    lowered = data.lower()
    found = [term.decode() for term in METADATA_TERMS if term in lowered]
    return found + sorted(label for label in labels if len(label.encode()) >= MIN_LABEL_BYTES and label.encode() in data)


def make(clips: list[Path], pack: Path, key: Path, seed: int) -> list[dict]:
    pack, key = pack.resolve(), key.resolve()
    if key.is_relative_to(pack):
        raise SystemExit(f"The key {key} must sit outside the pack folder {pack}.")
    if pack.exists() and any(pack.iterdir()):
        raise SystemExit(f"{pack} is not empty. Give a new folder so no old clip or name stays in the pack.")
    rows = assign_codes([parse_clip(path) for path in clips], seed)
    if len({row["source"] for row in rows}) != len(rows):
        raise SystemExit("A clip is listed twice.")
    pack.mkdir(parents=True, exist_ok=True)
    stamp = time.time()
    labels = {row["recipe"] for row in rows} | {Path(row["source"]).stem for row in rows}
    for row in rows:
        target = pack / f"{row['code']}.mp4"
        strip_metadata(Path(row["source"]), target)
        os.utime(target, (stamp, stamp))
        found = leaks(target, labels)
        if found:
            raise SystemExit(f"{target.name} (from {Path(row['source']).name}) still contains {', '.join(found)}.")
    with open(pack / "sheet.csv", "w", newline="", encoding="utf-8-sig") as handle:
        writer = csv.writer(handle)
        writer.writerow(["code", "shot", *RUBRIC, TAGS, NOTE])
        for row in rows:
            writer.writerow([row["code"], row["shot"], *[""] * len(RUBRIC), "", ""])
    os.utime(pack / "sheet.csv", (stamp, stamp))
    key.parent.mkdir(parents=True, exist_ok=True)
    key.write_text(json.dumps({"seed": seed, "rubric": list(RUBRIC), "clips": rows}, ensure_ascii=False, indent=1), encoding="utf-8")
    searched = sorted(term.decode() for term in METADATA_TERMS) + sorted(label for label in labels if len(label.encode()) >= MIN_LABEL_BYTES)
    print(f"{len(rows)} clips in {pack}, key in {key}.")
    print(f"Searched every copy for {len(searched)} terms ({', '.join(searched)}): none found.")
    return rows


def read_sheet(path: Path) -> list[dict]:
    for encoding in ("utf-8-sig", "cp949"):
        try:
            with open(path, newline="", encoding=encoding) as handle:
                return list(csv.DictReader(handle))
        except UnicodeDecodeError:
            continue
    raise SystemExit(f"{path} is neither UTF-8 nor CP949.")


def score(key_path: Path, sheets: list[Path]) -> dict:
    """{"cells": {(shot, recipe): {item: [values]}}, "tags": {(shot, recipe): {tag: count}}, "agreement": {item: (mean_abs_diff, pairs)}}."""
    key = json.loads(key_path.read_text(encoding="utf-8"))
    clips = {clip["code"]: clip for clip in key["clips"]}
    reviewers = [path.stem for path in sheets]
    if len(set(reviewers)) != len(reviewers):
        raise SystemExit("Two sheets share a file name; the file name is the reviewer.")
    cells: dict = defaultdict(lambda: defaultdict(list))
    tags: dict = defaultdict(lambda: defaultdict(int))
    by_clip: dict = defaultdict(lambda: defaultdict(dict))
    for path, reviewer in zip(sheets, reviewers):
        rows = read_sheet(path)
        missing = [item for item in ("code", *RUBRIC) if rows and item not in rows[0]]
        if missing:
            raise SystemExit(f"{path} has no column {', '.join(missing)}.")
        seen = set()
        for row in rows:
            code = (row["code"] or "").strip()
            if code not in clips:
                raise SystemExit(f"{path}: code {code!r} is not in the key.")
            if code in seen:
                raise SystemExit(f"{path}: code {code} appears twice.")
            seen.add(code)
            arm = (clips[code]["shot"], clips[code]["recipe"])
            for item in RUBRIC:
                cell = (row[item] or "").strip()
                if not cell:
                    continue
                if not cell.isdigit() or int(cell) not in SCALE:
                    raise SystemExit(f"{path}: {code} {item} is {cell!r}; scores are integers {SCALE.start}-{SCALE.stop - 1}.")
                cells[arm][item].append(int(cell))
                by_clip[item][code][reviewer] = int(cell)
            for tag in re.split(r"[;,]", row.get(TAGS) or ""):
                if tag.strip():
                    tags[arm][tag.strip()] += 1
    agreement = {}
    for item in RUBRIC:
        gaps = [abs(a - b) for scores in by_clip[item].values() for a, b in combinations(scores.values(), 2)]
        agreement[item] = (statistics.fmean(gaps) if gaps else None, len(gaps))
    return {"cells": cells, "tags": tags, "agreement": agreement, "reviewers": reviewers}


def cell(values: list[int]) -> str:
    return f"{statistics.fmean(values):.2f} / {statistics.median(values):g} ({len(values)})" if values else ""


def report(result: dict) -> str:
    cells, tags = result["cells"], result["tags"]
    lines = [f"Reviewers: {', '.join(result['reviewers'])}. Cells read mean / median (count); blanks are skipped.", ""]
    for shot in sorted({shot for shot, _ in cells}):
        lines += [f"## {shot}", "", "| recipe | " + " | ".join(RUBRIC) + f" | {TAGS} |", "| --- |" + " --- |" * (len(RUBRIC) + 1)]
        for arm in sorted(arm for arm in cells if arm[0] == shot):
            arm_tags = ", ".join(f"{tag} x{count}" for tag, count in sorted(tags[arm].items()))
            lines.append(f"| {arm[1]} | " + " | ".join(cell(cells[arm][item]) for item in RUBRIC) + f" | {arm_tags} |")
        lines.append("")
    if len({shot for shot, _ in cells}) > 1:
        lines += ["## all shots", "", "| recipe | " + " | ".join(RUBRIC) + " |", "| --- |" + " --- |" * len(RUBRIC)]
        for recipe in sorted({recipe for _, recipe in cells}):
            pooled = {item: [value for arm in cells if arm[1] == recipe for value in cells[arm][item]] for item in RUBRIC}
            lines.append(f"| {recipe} | " + " | ".join(cell(pooled[item]) for item in RUBRIC) + " |")
        lines.append("")
    lines += ["## agreement", "", "Mean absolute difference between two reviewers' scores of one clip.", "",
              "| item | mean abs diff | pairs |", "| --- | --- | --- |"]
    for item, (gap, pairs) in result["agreement"].items():
        lines.append(f"| {item} | {'' if gap is None else f'{gap:.2f}'} | {pairs} |")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    make_parser = commands.add_parser("make", help="copy clips under random codes and write the rating sheet")
    make_parser.add_argument("--pack", type=Path, required=True, help="new or empty folder for the reviewers")
    make_parser.add_argument("--key", type=Path, required=True, help="key JSON, outside the pack folder")
    make_parser.add_argument("--seed", type=int, default=0)
    make_parser.add_argument("clips", type=Path, nargs="+")
    score_parser = commands.add_parser("score", help="join filled sheets with the key")
    score_parser.add_argument("--key", type=Path, required=True)
    score_parser.add_argument("sheets", type=Path, nargs="+")
    args = parser.parse_args(argv)
    if args.command == "make":
        make(args.clips, args.pack, args.key, args.seed)
    else:
        sys.stdout.reconfigure(encoding="utf-8")
        print(report(score(args.key, args.sheets)))


if __name__ == "__main__":
    main()
