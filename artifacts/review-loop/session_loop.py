"""clip_review.loop with the running Claude Code session as reviewer and proposer, through files instead of the API.

review: writes cast and pair PNGs, brief.txt and schema.json to HANDOFF/review-N/, waits for verdict.json, runs validate().
propose: writes the defect pairs and the proposer text to HANDOFF/propose-N/, waits for correction.txt, trims it.
Everything else (generation, attempt folders, keep_best, review.json) is clip_review.loop unchanged.
It runs with the clip_review.py of its commit; since then LAB_CLAUDE=code asks the signed-in Claude Code directly.

    python session_loop.py HANDOFF --bundle B --clip C --cast J --out O --attempts 2 [--keep K ...] -- GENERATOR...
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps" / "editor" / "scripts"))
import clip_review as cr  # noqa: E402


def wait_for(path: Path) -> Path:
    print(json.dumps({"waiting_for": str(path)}), flush=True)
    while not path.exists():
        time.sleep(5)
    time.sleep(1)
    return path


class SessionReviewer:
    model = "claude-opus-5-5 (Claude Code session, no API key)"

    def __init__(self, handoff: Path):
        self.handoff = handoff
        self.reviews = 0
        self.proposals = 0

    def review(self, case: cr.Case, pairs: list[tuple[int, Image.Image]]) -> dict:
        self.reviews += 1
        folder = self.handoff / f"review-{self.reviews}"
        folder.mkdir(parents=True, exist_ok=True)
        frames = [index for index, _ in pairs]
        for entry in case.people[:cr.MAX_CAST]:
            cr.fit(np.asarray(Image.open(entry["file"]).convert("RGB"))).save(folder / f"cast-{entry['subject']}.png")
        for index, image in pairs:
            image.save(folder / f"pair-{index:04d}.png")
        (folder / "schema.json").write_text(json.dumps(cr.review_schema(case, frames), indent=1))
        (folder / "brief.txt").write_text(f"SYSTEM\n{cr.REVIEWER}\n\n{cr.brief(case, frames)}\n", encoding="utf-8")
        verdict = json.loads(wait_for(folder / "verdict.json").read_text(encoding="utf-8"))
        try:
            return cr.validate(verdict, case, frames)
        except cr.ReviewError as error:
            (folder / "invalid.txt").write_text(str(error), encoding="utf-8")
            raise

    def propose(self, case: cr.Case, verdict: dict, pairs: dict[int, Image.Image]) -> str:
        self.proposals += 1
        folder = self.handoff / f"propose-{self.proposals}"
        folder.mkdir(parents=True, exist_ok=True)
        for index in sorted({defect["video_frame"] for defect in verdict["defects"]}):
            pairs[index].save(folder / f"defect-{index:04d}.png")
        people = "; ".join(f"{entry['subject']}: {entry['description']}" for entry in case.people) or "none"
        (folder / "brief.txt").write_text(
            f"SYSTEM\n{cr.PROPOSER}\n\nShot \"{case.shot}\" at {case.fps:g} fps. People: {people}.\nReviewer defects:\n"
            + "\n".join(cr.defect_lines(verdict["defects"], case.fps))
            + f"\nWrite at most {cr.FEEDBACK_LIMIT} characters of correction for the next attempt.\n", encoding="utf-8")
        feedback = cr.trim(wait_for(folder / "correction.txt").read_text(encoding="utf-8"))
        if len(feedback) < 20:
            raise cr.ReviewError("The proposer wrote no usable correction.")
        return feedback


def main() -> None:
    argv = sys.argv[1:]
    handoff, rest = Path(argv[0]), argv[1:]
    command = rest[rest.index("--") + 1:]
    options = rest[:rest.index("--")]
    get = lambda name: Path(options[options.index(name) + 1])  # noqa: E731
    keep = [Path(options[i + 1]) for i, value in enumerate(options) if value == "--keep"]
    attempts = int(options[options.index("--attempts") + 1])
    reviewer = SessionReviewer(handoff)
    record = cr.loop(reviewer, cr.case_of(get("--bundle"), get("--cast"), None), get("--bundle"), get("--clip"), command,
                     attempts, get("--out"), None, keep)
    print(json.dumps({"kept": record["kept"], "verdict": record["verdict"]}), flush=True)


if __name__ == "__main__":
    main()
