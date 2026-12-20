"""Independent review of a generated clip against its proxy, and a bounded repair loop. (AuraWorld, 2026-12-20)

Adapted from AuraWorld (Zhao et al., "An Agent Harness for Self-Evolving Code to World", arXiv 2612.26709;
github.com/NoizAI/AuraWorld, MIT). AuraWorld keeps MiniMax H3 clips faithful to a Three.js proxy with a reviewer that did
not make the clip and a proposer that turns its defects into the next prompt's correction. Here the proxy is the condition
bundle's `rgb` channel: the editor's preview render of the same shot.

1. `evidence`: the frames to judge, chosen in code and never by a model: eight spread over the shot, then the camera's
   fastest turn, each person's fastest motion (the manifest's per-camera `people`) and, for an edit, the frame where the
   regenerated region is largest. At most twelve.
2. `review`: a vision model compares each pair (generated left, proxy right, labelled by frame and second) and the cast
   pictures with fixed checks, and returns PASS or REWORK with at most three defects, each tied to a prescribed frame and
   a failed check. Code checks the verdict: a REWORK names defects of its failed checks only, a PASS names none. A verdict
   that breaks this is a failed review, not a label.
3. `propose`: a second call turns the defects into one positive correction that says what to draw where and when, never
   how the failed clip looked. The next attempt's prompt ends with it as `Correction: ...`.
4. `loop`: runs a generator command (`api_render.py`, `h3_queue.py generate` or `edit_job.py`, which all take
   `--correction`), reviews the clip it wrote, and runs it again with the correction until a PASS or `--attempts`. The kept
   clip is the first PASS, else the attempt with the fewest failed checks, the latest on a tie. `--keep` files (the edit's
   `locality.json`, a run record) are saved with each attempt and removed before the next, because `h3_queue.py` skips a
   clip whose record exists; the kept attempt's come back with its clip. `review.json` records every attempt. A review that fails
   keeps the clip and says so: the generation still succeeded.

The reviewer is Claude through the `anthropic` SDK, with `ANTHROPIC_API_KEY` or an `ant auth login` profile.
`LAB_REVIEW_MODEL` overrides the model (claude-opus-5-5); a request the model declines is retried on the API's fallback.

    python clip_review.py loop --bundle F/shot-h3-ref2va-conditions.tar --clip F/clip.mp4 --cast F/cast.json \
        --out F/review.json --attempts 2 -- python api_render.py --backend muse-video-2 --bundle ... --out F/clip.mp4
    python clip_review.py review --bundle B.tar --clip out.mp4 --cast cast.json --out review.json
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402

SCHEMA = "sceneforge-clip-review-v1"
MODEL = "claude-opus-5-5"
UNIFORM = 8
MAX_FRAMES = 12
MAX_DEFECTS = 3
MAX_CAST = 4
SIDE = 768
FEEDBACK_LIMIT = 900

# Scene-independent checks, after AuraWorld's `prompts/review/base.json`, for a shot with people.
CHECKS = {
    "camera": "The camera path, framing and lens follow the proxy: the same moves in the same order through the final view, "
              "with no cut, jump or reset.",
    "layout": "Every person and object is where the proxy puts it, at its size and in its count: nothing added, missing or "
              "moved, and empty areas stay empty.",
    "performance": "Each person follows the proxy's path, facing (toward or away from the camera), action phases and timing. "
                   "Coarse proxy poses may become natural articulation; a skipped, reversed or invented action may not.",
    "identity": "Each person looks like their cast picture (face, hair, clothing, build) throughout, and no two people swap.",
    "photoreal": "Surfaces and people are photographic; the proxy's flat colours, plain shapes, markers or mannequin look do "
                 "not survive.",
    "continuity": "Neighbouring frames continue each other: no flicker, morphing, or person who duplicates, vanishes or merges.",
}
EDIT_CHECKS = {
    "edit_blend": "The regenerated region blends with the kept clip around it: no visible edge, mismatched light or colour, "
                  "and no shadow, reflection or contact left behind by a person who is no longer there.",
}
ERROR_TYPES = {
    "camera_route": "The camera moves differently from the proxy: another path, order, speed profile or framing.",
    "position_change": "A person or object stands somewhere other than where the proxy puts them.",
    "count_change": "A person or object is added, missing, duplicated or merged against the proxy.",
    "action_phase": "A person skips, reverses, invents or badly mistimes an action of the proxy.",
    "facing_flip": "A person faces the camera where the proxy shows their back, or the reverse.",
    "identity_change": "A person's face, hair, clothing or build differs from their cast picture, or two people swap.",
    "proxy_material_leak": "The proxy's flat colours, plain shapes, markers or mannequin bodies show instead of real surfaces.",
    "temporal_discontinuity": "A cut, jump, flicker or morph between neighbouring frames.",
    "seam_or_leftover": "An edit's edge, light mismatch, or a removed person's shadow, reflection or contact still shows.",
}
TOLERANCE = ("Small smooth differences in timing, speed, angle or surface detail are allowed when every required view, "
             "action and state is still there. They do not permit a different camera route, a sustained wrong action phase, "
             "a reversed facing, a substituted person or a surviving placeholder. Detail too small to resolve at this size is "
             "not a defect.")
REVIEWER = ("You are an independent visual reviewer of generated film footage. You did not make the clip being reviewed. "
            "Judge only the attached pictures and the assignment text. Apply every check, the allowed differences and the "
            "decision rules literally. Reply only in the required JSON format.")
PROPOSER = ("Write one concise, positive correction for the next generation of this shot from the independent reviewer's "
            "defects. Describe what to render at each affected place and moment, not how the failed clip looked. Keep the "
            "same shot, people, layout and everything the reviewer did not flag. Locate moments in seconds. The generator "
            "receives the proxy video and the cast pictures, never these review pictures, frame numbers or the review "
            "itself, so make the correction self-contained. Never ask to change the camera path, layout, timing or people "
            "that the proxy defines. Reply through the JSON schema.")


class ReviewError(RuntimeError):
    """The review gave no usable verdict: the call failed, the model declined, or the verdict breaks the rules."""


@dataclass(frozen=True)
class Case:
    """What the reviewer is told about the clip besides the pictures."""
    shot: str
    fps: float
    cast: list[dict]
    edited: tuple[str, ...] = ()

    @property
    def checks(self) -> dict[str, str]:
        return {**CHECKS, **(EDIT_CHECKS if self.edited else {})}

    @property
    def people(self) -> list[dict]:
        return list({entry["subject"]: entry for entry in reversed(self.cast) if entry["subject"] != "room"}.values())[::-1]


def camera_turns(cameras: list[dict]) -> np.ndarray | None:
    """Degrees the camera turns between neighbouring frames, from the manifest's `c2w`. None without cameras."""
    if len(cameras) < 2 or not all("c2w" in camera for camera in cameras):
        return None
    rotations = np.array([np.asarray(camera["c2w"], dtype=np.float64)[:3, :3] for camera in cameras])
    relative = np.einsum("nji,njk->nik", rotations[:-1], rotations[1:])
    return np.degrees(np.arccos(np.clip((np.trace(relative, axis1=1, axis2=2) - 1) / 2, -1, 1)))


def person_motion(cameras: list[dict]) -> dict[str, np.ndarray]:
    """Mean on-screen travel of each person's body keypoints between neighbouring frames, in pixels."""
    motion: dict[str, np.ndarray] = {}
    for index in range(1, len(cameras)):
        before = {person["persistentId"]: person["body"] for person in cameras[index - 1].get("people") or []}
        for person in cameras[index].get("people") or []:
            pairs = [(a["pixel"], b["pixel"]) for a, b in zip(before.get(person["persistentId"], []), person["body"]) if a and b]
            if pairs:
                travel = float(np.mean([np.hypot(b[0] - a[0], b[1] - a[1]) for a, b in pairs]))
                motion.setdefault(person["persistentId"], np.zeros(len(cameras) - 1))[index - 1] = travel
    return motion


def evidence(manifest: dict, total: int, mask_share: np.ndarray | None = None, names: dict[str, str] | None = None) -> dict:
    """The prescribed frames and why each was chosen, after AuraWorld's `review/sampling.py`. No model judgement here."""
    selected = {int(index) for index in np.linspace(0, total - 1, min(UNIFORM, total)).round()}
    reasons = {index: ["spread over the shot"] for index in selected}
    candidates: dict[int, list[tuple[int, str]]] = {}

    def add(index: int, reason: str, priority: int) -> None:
        index = min(total - 1, max(0, int(index)))
        if index in selected:
            reasons[index].append(reason)
        else:
            candidates.setdefault(index, []).append((priority, reason))

    cameras = manifest.get("cameras", [])[:total]
    turns = camera_turns(cameras)
    if turns is not None and turns.max() > 0.05:
        add(int(turns.argmax()) + 1, "camera turns fastest", 1)
    for person, travel in person_motion(cameras).items():
        if travel.max() > 0:
            add(int(travel.argmax()) + 1, f"{(names or {}).get(person, person)} moves fastest", 2)
    if mask_share is not None and mask_share[:total].max() > 0:
        add(int(mask_share[:total].argmax()), "edited region largest", 3)
    while candidates and len(selected) < MAX_FRAMES:
        index = max(candidates, key=lambda i: (max(p for p, _ in candidates[i]), min(abs(i - s) for s in selected), -i))
        selected.add(index)
        reasons[index] = sorted({reason for _, reason in candidates.pop(index)})
    return {"frames": sorted(selected), "reasons": {str(index): reasons[index] for index in sorted(selected)}}


def fit(frame: np.ndarray, side: int = SIDE) -> Image.Image:
    image = Image.fromarray(frame)
    scale = side / max(image.size)
    return image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS) if scale < 1 else image


def pair(generated: np.ndarray, proxy: np.ndarray, index: int, fps: float) -> Image.Image:
    """The generated frame on the left and the proxy on the right, each labelled."""
    left, right = fit(generated), fit(proxy).resize(fit(generated).size)
    bar = 18
    sheet = Image.new("RGB", (left.width * 2, left.height + bar))
    sheet.paste(left, (0, bar))
    sheet.paste(right, (left.width, bar))
    draw = ImageDraw.Draw(sheet)
    draw.text((4, 3), f"generated frame {index} ({index / fps:.2f} s)", fill=(255, 255, 255))
    draw.text((left.width + 4, 3), f"proxy frame {index}", fill=(255, 255, 255))
    return sheet


def png_block(image: Image.Image) -> dict:
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                        "data": base64.standard_b64encode(buffer.getvalue()).decode("ascii")}}


def brief(case: Case, frames: list[int]) -> str:
    """The review assignment, after AuraWorld's `prompts/review/video.md`."""
    people = "; ".join(f"{entry['subject']}: {entry['description']}" for entry in case.people) or "none"
    edit = (f"\nOnly the region where {', '.join(case.edited)} is or was before this edit was regenerated. Everywhere else the clip is an approved "
            "earlier clip copied pixel for pixel, so judge mainly that region and its edges." if case.edited else "")
    checks = "\n".join(f"- {name}: {text}" for name, text in case.checks.items())
    types = "\n".join(f"- {name}: {text}" for name, text in ERROR_TYPES.items())
    return f"""Task
Judge one generated clip of the shot "{case.shot}" against its proxy: the editor's simplified 3D render of the same shot, \
which fixes the camera, where each person and object is, how people move and when. Return PASS or REWORK.

Inputs
- {len(frames)} pairs at the prescribed frames {frames}: the generated frame on the LEFT, the proxy at the same frame on \
the RIGHT, at {case.fps:g} fps.
- Cast pictures: what each person looks like. They never decide position, pose or camera.

How to use the inputs
The proxy decides the camera path and framing, the layout, counts and sizes, and each person's path, facing, action phases \
and timing. The cast pictures decide faces, hair, clothing and build. The proxy's flat colours, plain shapes and mannequin \
bodies are placeholders, not the finished look.

This clip
People: {people}.{edit}

Checks (answer each PASS or REWORK)
{checks}

Allowed differences
{TOLERANCE}

Defect types
{types}

Decision
No observed defect beyond the allowed differences means PASS with no defects. A REWORK names one to {MAX_DEFECTS} clear \
defects, each at the prescribed frame where it is clearest: video_frame (that frame), proxy_frame (the proxy frame it \
should match, or null for a timing defect), subject (a person's name from the list, or null), error_type, check (that check \
is REWORK) and reason (what the generated frame shows against what the proxy or a cast picture requires). Do not claim to \
have inspected frames you were not given."""


def review_schema(case: Case, frames: list[int]) -> dict:
    subjects = [entry["subject"] for entry in case.people]
    defect = {
        "type": "object", "additionalProperties": False,
        "required": ["video_frame", "proxy_frame", "subject", "error_type", "check", "reason"],
        "properties": {
            "video_frame": {"type": "integer", "enum": frames},
            "proxy_frame": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
            "subject": {"anyOf": [{"type": "string", "enum": subjects}, {"type": "null"}]} if subjects else {"type": "null"},
            "error_type": {"type": "string", "enum": sorted(ERROR_TYPES)},
            "check": {"type": "string", "enum": sorted(case.checks)},
            "reason": {"type": "string"},
        },
    }
    return {
        "type": "object", "additionalProperties": False, "required": ["verdict", "summary", "checks", "defects"],
        "properties": {
            "verdict": {"type": "string", "enum": ["PASS", "REWORK"]},
            "summary": {"type": "string"},
            "checks": {"type": "object", "additionalProperties": False, "required": sorted(case.checks),
                       "properties": {name: {"type": "string", "enum": ["PASS", "REWORK"]} for name in sorted(case.checks)}},
            "defects": {"type": "array", "items": defect},
        },
    }


def validate(result: dict, case: Case, frames: list[int]) -> dict:
    """The verdict, if it keeps the rules of AuraWorld's `review/defects.py`; else ReviewError."""
    checks, defects = result.get("checks") or {}, result.get("defects") or []
    if set(checks) != set(case.checks) or any(value not in ("PASS", "REWORK") for value in checks.values()):
        raise ReviewError("The review did not answer every check with PASS or REWORK.")
    failing = {name for name, value in checks.items() if value == "REWORK"}
    if result.get("verdict") == "PASS":
        if failing or defects:
            raise ReviewError("A PASS review failed a check or named a defect.")
    elif result.get("verdict") == "REWORK":
        if not 1 <= len(defects) <= MAX_DEFECTS:
            raise ReviewError(f"A REWORK review must name 1 to {MAX_DEFECTS} defects, not {len(defects)}.")
        for defect in defects:
            if defect.get("video_frame") not in frames:
                raise ReviewError(f"A defect is at frame {defect.get('video_frame')}, which the review was not given.")
            if defect.get("check") not in failing:
                raise ReviewError(f"A defect fails check {defect.get('check')}, which the review passed.")
            if not str(defect.get("reason") or "").strip():
                raise ReviewError("A defect has no reason.")
        if not failing <= {defect["check"] for defect in defects}:
            raise ReviewError("A failed check has no defect.")
    else:
        raise ReviewError(f"The review's verdict is {result.get('verdict')!r}.")
    return result


def defect_lines(defects: list[dict], fps: float) -> list[str]:
    return [f"- {d.get('subject') or 'scene'} at {d['video_frame'] / fps:.2f} s (frame {d['video_frame']}), "
            f"{d['check']}/{d['error_type']}: {d['reason']}" for d in defects]


def trim(text: str, limit: int = FEEDBACK_LIMIT) -> str:
    """At most `limit` characters, cut after the last whole sentence that fits."""
    text = " ".join(text.split())
    if len(text) <= limit:
        return text
    cut = text[:limit]
    return cut[:cut.rfind(". ") + 1] if ". " in cut else cut.rstrip()


class Claude:
    """The reviewer and the proposer: two independent calls to a Claude vision model."""

    def __init__(self, model: str | None = None, client=None):
        self.model = model or os.environ.get("LAB_REVIEW_MODEL") or MODEL
        self._client = client

    @property
    def client(self):
        if self._client is None:
            import anthropic

            self._client = anthropic.Anthropic()
        return self._client

    def _json(self, system: str, content: list[dict], schema: dict) -> dict:
        import anthropic

        try:
            response = self.client.beta.messages.create(
                model=self.model, max_tokens=16000, system=system, messages=[{"role": "user", "content": content}],
                thinking={"type": "adaptive"}, output_config={"effort": "high", "format": {"type": "json_schema", "schema": schema}},
                betas=["server-side-fallback-2026-07-01"], fallbacks="default")
        except anthropic.APIConnectionError as error:
            raise ReviewError(f"Claude에 연결하지 못했습니다: {error}") from error
        except anthropic.APIStatusError as error:
            raise ReviewError(f"Claude가 {error.status_code}로 답했습니다: {error.message}") from error
        if response.stop_reason == "refusal":
            raise ReviewError("Claude가 이 검토를 거절했습니다.")
        if response.stop_reason == "max_tokens":
            raise ReviewError("Claude의 답이 max_tokens에서 잘렸습니다.")
        text = next((block.text for block in response.content if block.type == "text"), None)
        try:
            return json.loads(text or "")
        except json.JSONDecodeError as error:
            raise ReviewError("Claude의 답이 JSON이 아닙니다.") from error

    def review(self, case: Case, pairs: list[tuple[int, Image.Image]]) -> dict:
        frames = [index for index, _ in pairs]
        content: list[dict] = []
        for entry in case.people[:MAX_CAST]:
            content += [{"type": "text", "text": f"Cast picture of {entry['subject']}: {entry['description']}."},
                        png_block(fit(np.asarray(Image.open(entry["file"]).convert("RGB"))))]
        for index, image in pairs:
            content += [{"type": "text", "text": f"Pair at frame {index} ({index / case.fps:.2f} s): generated LEFT, proxy RIGHT."},
                        png_block(image)]
        content.append({"type": "text", "text": brief(case, frames)})
        return validate(self._json(REVIEWER, content, review_schema(case, frames)), case, frames)

    def propose(self, case: Case, verdict: dict, pairs: dict[int, Image.Image]) -> str:
        content: list[dict] = []
        for index in sorted({defect["video_frame"] for defect in verdict["defects"]}):
            content += [{"type": "text", "text": f"Defect at frame {index} ({index / case.fps:.2f} s): generated LEFT, proxy RIGHT."},
                        png_block(pairs[index])]
        people = "; ".join(f"{entry['subject']}: {entry['description']}" for entry in case.people) or "none"
        content.append({"type": "text", "text": (
            f'Shot "{case.shot}" at {case.fps:g} fps. People: {people}.\nReviewer defects:\n'
            + "\n".join(defect_lines(verdict["defects"], case.fps))
            + f"\nWrite at most {FEEDBACK_LIMIT} characters of correction for the next attempt.")})
        schema = {"type": "object", "additionalProperties": False, "required": ["feedback"], "properties": {"feedback": {"type": "string"}}}
        feedback = trim(str(self._json(PROPOSER, content, schema).get("feedback") or ""))
        if len(feedback) < 20:
            raise ReviewError("The proposer wrote no usable correction.")
        return feedback


def read_frames(path: Path) -> np.ndarray:
    from edit_locality import read_video

    return read_video(path)


def mask_shares(path: Path | None) -> np.ndarray | None:
    if path is None:
        return None
    from edit_locality import read_mask

    mask = read_mask(path)
    return mask.reshape(len(mask), -1).mean(1)


def review(reviewer: Claude, case: Case, bundle: Bundle, clip: Path, mask: Path | None = None) -> tuple[dict, dict[int, Image.Image]]:
    """One review of `clip`: the prescribed frames, the verdict, and the pairs it saw (for the proposer)."""
    generated = read_frames(clip)
    total = min(len(generated), len(bundle.manifest["cameras"]))
    try:
        names = {subject["id"]: subject["name"] for subject in json.loads(bundle.read("scene.json"))["subjects"]}
    except (FileNotFoundError, KeyError, TypeError, json.JSONDecodeError):
        names = {}
    chosen = evidence(bundle.manifest, total, mask_shares(mask), names)
    pairs = {index: pair(generated[index], bundle.image("rgb", index), index, case.fps) for index in chosen["frames"]}
    verdict = reviewer.review(case, sorted(pairs.items()))
    return {**chosen, **verdict}, pairs


def keep_best(attempts: list[dict]) -> dict:
    """The first PASS, else the reviewed attempt with the fewest failed checks (the latest on a tie), else the last."""
    reviewed = [a for a in attempts if a.get("review")]
    passing = [a for a in reviewed if a["review"]["verdict"] == "PASS"]
    if passing:
        return passing[0]
    if not reviewed:
        return attempts[-1]
    return min(reversed(reviewed), key=lambda a: sum(v == "REWORK" for v in a["review"]["checks"].values()))


def loop(reviewer: Claude, case: Case, bundle: Path, clip: Path, command: list[str], attempts: int, out: Path,
         mask: Path | None = None, keep: list[Path] | None = None) -> dict:
    folder = out.parent / "attempts"
    record: dict = {"schema": SCHEMA, "model": reviewer.model, "fps": case.fps, "attempts_allowed": attempts, "attempts": []}
    files = [clip, *(keep or [])]
    correction = None
    for number in range(1, attempts + 1):
        if number > 1:
            # Saved with the attempt before; a generator that skips what exists must make them again.
            for file in files:
                file.unlink(missing_ok=True)
        run = command + (["--correction", correction] if correction else [])
        if subprocess.run(run).returncode != 0 or not clip.exists():
            if not record["attempts"]:
                raise SystemExit(f"{Path(command[min(2, len(command) - 1)]).name} did not make {clip.name}.")
            print(json.dumps({"attempt": number, "generated": False}), flush=True)
            break
        saved = folder / str(number)
        saved.mkdir(parents=True, exist_ok=True)
        for file in files:
            if file.exists():
                shutil.copy2(file, saved / file.name)
        attempt: dict = {"attempt": number, "correction": correction, "folder": str(saved)}
        record["attempts"].append(attempt)
        try:
            verdict, pairs = review(reviewer, case, Bundle(bundle), clip, mask if mask and mask.exists() else None)
        except ReviewError as error:
            attempt["error"] = str(error)
            print(json.dumps({"attempt": number, "review": None, "error": str(error)}, ensure_ascii=False), flush=True)
            break
        attempt["review"] = verdict
        print(json.dumps({"attempt": number, "verdict": verdict["verdict"]}), flush=True)
        if verdict["verdict"] == "PASS" or number == attempts:
            break
        try:
            correction = reviewer.propose(case, verdict, pairs)
        except ReviewError as error:
            attempt["error"] = str(error)
            break
        attempt["next_correction"] = correction
    kept = keep_best(record["attempts"])
    saved = Path(kept["folder"])
    for file in files:
        if (saved / file.name).exists():
            shutil.copy2(saved / file.name, file)
    record.update(kept=kept["attempt"], verdict=(kept.get("review") or {}).get("verdict"), error=kept.get("error"))
    out.write_text(json.dumps(record, indent=1, ensure_ascii=False))
    return record


def case_of(bundle: Path, cast: Path, edited: str | None) -> Case:
    manifest = Bundle(bundle).manifest
    return Case(shot=manifest.get("shotId", bundle.stem), fps=float(manifest["fps"]), cast=json.loads(cast.read_text()),
                edited=tuple(name for name in (edited or "").split(",") if name))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["review", "loop"])
    parser.add_argument("--bundle", type=Path, required=True, help="The condition bundle the clip was made from (after the edit).")
    parser.add_argument("--clip", type=Path, required=True, help="The clip to review; with loop, the file the generator writes.")
    parser.add_argument("--cast", type=Path, required=True, help="run_h3_ref2va.py --cast entries: subject, file, description.")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--edited", help="Comma-separated names of the edited subjects, for an edit.")
    parser.add_argument("--mask", type=Path, help="The edit's mask.mp4: the frame where it is largest is judged.")
    parser.add_argument("--attempts", type=int, default=2, help="Generations at most, the first included.")
    parser.add_argument("--keep", type=Path, action="append", default=[],
                        help="A file the generator writes beside the clip: saved with each attempt, removed before the next, "
                             "and put back with the kept clip.")
    argv = sys.argv[1:]
    # Everything after `--` is the generator's: its own options must not reach this parser.
    command = argv[argv.index("--") + 1:] if "--" in argv else []
    args = parser.parse_args(argv[:argv.index("--")] if "--" in argv else argv)
    reviewer = Claude()
    if args.step == "loop":
        if not command or args.attempts < 1:
            parser.error("loop takes --attempts of 1 or more, then -- and the generator command.")
        record = loop(reviewer, case_of(args.bundle, args.cast, args.edited), args.bundle, args.clip, command, args.attempts,
                      args.out, args.mask, args.keep)
        print(json.dumps({"review": str(args.out), "kept": record["kept"], "verdict": record["verdict"]}), flush=True)
        return
    try:
        verdict, _ = review(reviewer, case_of(args.bundle, args.cast, args.edited), Bundle(args.bundle), args.clip, args.mask)
    except ReviewError as error:
        raise SystemExit(str(error)) from error
    args.out.write_text(json.dumps({"schema": SCHEMA, "model": reviewer.model, **verdict}, indent=1, ensure_ascii=False))
    print(json.dumps({"verdict": verdict["verdict"]}), flush=True)


if __name__ == "__main__":
    main()
