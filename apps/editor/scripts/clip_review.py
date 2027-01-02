"""Independent review of a generated clip against its proxy, and a bounded repair loop. (AuraWorld, 2026-12-20)

Adapted from AuraWorld (Zhao et al., "An Agent Harness for Self-Evolving Code to World", arXiv 2612.26709;
github.com/NoizAI/AuraWorld, MIT). AuraWorld keeps MiniMax H3 clips faithful to a Three.js proxy with a reviewer that did
not make the clip and a proposer that turns its defects into the next prompt's correction. Here the proxy is the condition
bundle's `rgb` channel: the editor's preview render of the same shot.

1. `evidence`: the frames to judge, chosen in code and never by a model: eight spread over the shot, then the camera's
   fastest turn, each person's fastest motion (the manifest's per-camera `people`) and, for an edit, the frame where the
   regenerated region is largest. At most twelve. For each beat the director wrote, a close-up of that person's head and
   chest at its start, middle and end, cut out where the scene says they are: at the whole frame's size a face is a few
   pixels, and a smile that never fades passes.
2. `review`: a vision model compares each pair (generated left, proxy right, labelled by frame and second) and the cast
   pictures with fixed checks, and returns PASS or REWORK with at most three defects, each tied to a prescribed frame and
   a failed check. The `direction` check asks whether each beat and look in the bundle's brief can be seen, because a clip
   may follow the proxy and still miss what the director wrote. Code checks the verdict: a REWORK names defects of its failed checks only, a PASS names none. A verdict
   that breaks this is a failed review, not a label.
3. `propose`: a second call turns each defect into a note that says what to draw where and when, never how the failed clip
   looked, and for whom. The next attempt's prompt ends with them as `Correction: ...`. The last attempt's defects become
   notes too: the editor keeps them on the shot, so its next generation starts from what this one got wrong.
4. `loop`: runs a generator command (`api_render.py`, `h3_queue.py generate` or `edit_job.py`, which all take
   `--correction`), reviews the clip it wrote, and runs it again with the correction until a PASS or `--attempts`. The kept
   clip is the first PASS, else the attempt with the fewest failed checks, the latest on a tie. `--keep` files (the edit's
   `locality.json`, a run record) are saved with each attempt and removed before the next, because `h3_queue.py` skips a
   clip whose record exists; the kept attempt's come back with its clip. `review.json` records every attempt. A review that fails
   keeps the clip and says so: the generation still succeeded.

The reviewer is Claude through the `anthropic` SDK, with `ANTHROPIC_API_KEY` or an `ant auth login` profile.
`LAB_REVIEW_MODEL` overrides the model (claude-opus-5-5); a request the model declines is retried on the API's fallback.
With `LAB_CLAUDE=code` it asks the Claude Code installed and signed in on this machine instead (`claude -p`), for a person
trying the editor on their own computer. A service for other people uses an API key.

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
import re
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
CLOSE = 360
FEEDBACK_LIMIT = 900

# Scene-independent checks, after AuraWorld's `prompts/review/base.json`, for a shot with people.
CHECKS = {
    "camera": "The camera path, framing and lens follow the proxy: the same moves in the same order through the final view, "
              "with no cut, jump or reset.",
    "layout": "Every person and object is where the proxy puts it, at its size and in its count: nothing added, missing or "
              "moved, and empty areas stay empty.",
    "performance": "Each person follows the proxy's path, facing (toward or away from the camera, and the side the head is "
                   "turned to where the proxy plainly turns it), action phases and timing. "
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
DIRECTION_CHECKS = {
    "direction": "What the director asked for on top of the proxy is there: each numbered line can be seen, in its seconds "
                 "when it has them. The proxy cannot show these, so they are judged from the text and not against the proxy.",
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
DIRECTION_ERRORS = {
    "direction_missed": "A numbered line of the director cannot be seen in its seconds, or the picture says the opposite.",
}
TOLERANCE = ("Small smooth differences in timing, speed, angle or surface detail are allowed when every required view, "
             "action and state is still there. They do not permit a different camera route, a sustained wrong action phase, "
             "a reversed facing, a substituted person or a surviving placeholder. Detail too small to resolve at this size is "
             "not a defect.")
REVIEWER = ("You are an independent visual reviewer of generated film footage. You did not make the clip being reviewed. "
            "Judge only the attached pictures and the assignment text. Apply every check, the allowed differences and the "
            "decision rules literally. Reply only in the required JSON format.")
PROPOSER = ("Turn an independent reviewer's defects into notes for the next generation of this shot, one per defect. A note "
            "is concise and positive: it describes what to render at the affected place and moment, not how the failed clip "
            "looked. Keep the same shot, people, layout and everything the reviewer did not flag. Locate moments in seconds. "
            "Write a person's name in braces, {A}, in the English text. The generator receives the proxy video and the cast "
            "pictures, never these review pictures, frame numbers or the review itself, so make each note self-contained. "
            "Never ask to change the camera path, layout, timing or people that the proxy defines. `ko` says the same to the "
            "director in plain Korean, in one short sentence, with the bare name. When a line about a face did not come "
            "through, say it with what shows from the camera's distance: where the head and eyes turn, the mouth open or closed, "
            "the shoulders, the breath. The generator hardly follows the names of feelings, and it draws every expression a "
            "note names, so say the face to be seen and never the one that should go: not that a smile fades. When the fix is where someone looks, "
            "`look` says it for the 3D scene too: at whom, or `floor`, and from which second to which. Else `look` is null. "
            "Reply through the JSON schema.")


class ReviewError(RuntimeError):
    """The review gave no usable verdict: the call failed, the model declined, or the verdict breaks the rules."""


@dataclass(frozen=True)
class Asked:
    """A line of the shot's brief that the proxy cannot show: a beat with its person and seconds, or a look without them."""
    text: str
    subject: str | None = None
    seconds: tuple[float, float] | None = None


@dataclass(frozen=True)
class View:
    """A picture the reviewer sees, and the frames in it. A close-up is of one person."""
    frames: tuple[int, ...]
    text: str
    image: Image.Image
    subject: str | None = None


@dataclass(frozen=True)
class Case:
    """What the reviewer is told about the clip besides the pictures."""
    shot: str
    fps: float
    cast: list[dict]
    edited: tuple[str, ...] = ()
    asked: tuple[Asked, ...] = ()

    @property
    def checks(self) -> dict[str, str]:
        return {**CHECKS, **(DIRECTION_CHECKS if self.asked else {}), **(EDIT_CHECKS if self.edited else {})}

    @property
    def errors(self) -> dict[str, str]:
        return {**ERROR_TYPES, **(DIRECTION_ERRORS if self.asked else {})}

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


def moments(asked: Asked, total: int, fps: float) -> list[int]:
    """The first, middle and last frame of a beat."""
    start, end = asked.seconds
    first = min(total - 1, round(start * fps))
    last = max(first, min(total - 1, round(end * fps) - 1))
    return sorted({first, (first + last) // 2, last})


def head_box(person: dict | None, size: tuple[int, int]) -> tuple[int, int, int, int] | None:
    """A square around the head and chest, from the manifest's OpenPose body points. None when the trunk is not in view."""
    body = (person or {}).get("body") or []
    neck, hips = (body[1] if len(body) > 11 else None), [body[index] for index in (8, 11) if len(body) > 11 and body[index]]
    if not neck or not hips:
        return None
    x, y = neck["pixel"]
    trunk = float(np.hypot(*(np.mean([hip["pixel"] for hip in hips], axis=0) - [x, y])))
    half = max(24.0, 1.1 * trunk)
    box = [x - half, y - 1.25 * half, x + half, y + 0.75 * half]
    left, top, right, bottom = (int(np.clip(value, 0, size[at % 2])) for at, value in enumerate(box))
    return (left, top, right, bottom) if min(right - left, bottom - top) >= 32 else None


def close_up(generated: np.ndarray, bundle: Bundle, asked: Asked, person_id: str, fps: float) -> View | None:
    """One person at a beat's first, middle and last frame: the generated clip on top, the proxy below."""
    frames = moments(asked, min(len(generated), len(bundle.manifest["cameras"])), fps)
    size = (generated.shape[2], generated.shape[1])
    scale = size[0] / bundle.manifest["width"]
    cells = []
    for index in frames:
        person = next((item for item in bundle.manifest["cameras"][index].get("people") or [] if item["persistentId"] == person_id), None)
        box = head_box(person, (bundle.manifest["width"], bundle.manifest["height"]))
        if box is None:
            return None
        cells.append((Image.fromarray(generated[index]).crop(tuple(round(value * scale) for value in box)),
                      Image.fromarray(bundle.image("rgb", index)).crop(box)))
    bar = 18
    sheet = Image.new("RGB", (CLOSE * len(cells), (CLOSE + bar) * 2))
    draw = ImageDraw.Draw(sheet)
    for column, (index, pictures) in enumerate(zip(frames, cells)):
        for row, (name, picture) in enumerate(zip(("generated", "proxy"), pictures)):
            fitted = picture.resize((CLOSE, max(1, round(picture.height * CLOSE / picture.width))), Image.LANCZOS)
            sheet.paste(fitted.crop((0, 0, CLOSE, CLOSE)), (column * CLOSE, row * (CLOSE + bar) + bar))
            draw.text((column * CLOSE + 4, row * (CLOSE + bar) + 3), f"{name} frame {index} ({index / fps:.2f} s)", fill=(255, 255, 255))
    return View(tuple(frames), f"Close-up of {asked.subject} at frames {frames}: generated on TOP, proxy BELOW.", sheet, asked.subject)


def png_block(image: Image.Image) -> dict:
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return {"type": "image", "source": {"type": "base64", "media_type": "image/png",
                                        "data": base64.standard_b64encode(buffer.getvalue()).decode("ascii")}}


def bare(text: str) -> str:
    return re.sub(r"\{([^{}]*)\}", r"\1", text)


def asked_lines(case: Case) -> str:
    if not case.asked:
        return ""
    lines = "\n".join(f"{number}. " + (f"{item.seconds[0]:.1f} to {item.seconds[1]:.1f} s: " if item.seconds else "Look: ") + bare(item.text)
                      for number, item in enumerate(case.asked))
    return f"""

What the director asked for (check `direction`)
{lines}
Read a line literally and look for it in the close-ups of that person, or in the pairs for a look. The proxy still decides \
where the body is; the line decides the face, the eyes and the light. A line that shows weakly but is there passes. A line \
that does not happen, or whose opposite is on screen when it ends, fails."""


def brief(case: Case, frames: list[int]) -> str:
    """The review assignment, after AuraWorld's `prompts/review/video.md`."""
    people = "; ".join(f"{entry['subject']}: {entry['description']}" for entry in case.people) or "none"
    edit = (f"\nOnly the region where {', '.join(case.edited)} is or was before this edit was regenerated. Everywhere else the clip is an approved "
            "earlier clip copied pixel for pixel, so judge mainly that region and its edges." if case.edited else "")
    checks = "\n".join(f"- {name}: {text}" for name, text in case.checks.items())
    types = "\n".join(f"- {name}: {text}" for name, text in case.errors.items())
    close = ("\n- Close-ups: one person's head and chest at the first, middle and last frame of a line the director wrote, generated "
             "on TOP and the proxy BELOW." if any(item.seconds for item in case.asked) else "")
    asked = (", asked (for check direction the number of the director's line, else null)" if case.asked else "")
    return f"""Task
Judge one generated clip of the shot "{case.shot}" against its proxy: the editor's simplified 3D render of the same shot, \
which fixes the camera, where each person and object is, how people move and when. Return PASS or REWORK.

Inputs
- {len(frames)} pairs at the prescribed frames {frames}: the generated frame on the LEFT, the proxy at the same frame on \
the RIGHT, at {case.fps:g} fps.
- Cast pictures: what each person looks like. They never decide position, pose or camera.{close}

How to use the inputs
The proxy decides the camera path and framing, the layout, counts and sizes, and each person's path, facing, action phases \
and timing. The cast pictures decide faces, hair, clothing and build. The proxy's flat colours, plain shapes and mannequin \
bodies are placeholders, not the finished look.

This clip
People: {people}.{edit}{asked_lines(case)}

Checks (answer each PASS or REWORK)
{checks}

Allowed differences
{TOLERANCE}

Defect types
{types}

Decision
No observed defect beyond the allowed differences means PASS with no defects. A REWORK names one to {MAX_DEFECTS} clear \
defects, the ones an audience would notice first, each at the given frame where it is clearest: video_frame (that frame), proxy_frame (the proxy frame it \
should match, or null for a timing defect), subject (a person's name from the list, or null), error_type, check (that check \
is REWORK){asked} and reason (what the generated frame shows against what the proxy, a cast picture or the director's line requires). Do not claim to \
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
            "error_type": {"type": "string", "enum": sorted(case.errors)},
            "check": {"type": "string", "enum": sorted(case.checks)},
            "reason": {"type": "string"},
        },
    }
    if case.asked:
        defect["required"].append("asked")
        defect["properties"]["asked"] = {"anyOf": [{"type": "integer", "enum": list(range(len(case.asked)))}, {"type": "null"}]}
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
            line = defect.get("asked")
            if (defect["check"] == "direction") != (line is not None and 0 <= line < len(case.asked)):
                raise ReviewError("A direction defect names the director's line it is about, and no other defect does.")
        if not failing <= {defect["check"] for defect in defects}:
            raise ReviewError("A failed check has no defect.")
    else:
        raise ReviewError(f"The review's verdict is {result.get('verdict')!r}.")
    return result


def defect_lines(defects: list[dict], fps: float) -> list[str]:
    return [f"- {d.get('subject') or 'scene'} at {d['video_frame'] / fps:.2f} s (frame {d['video_frame']}), "
            f"{d['check']}/{d['error_type']}: {d['reason']}" + (f" The director's line: {bare(d['about'])}" if d.get("about") else "") for d in defects]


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

    def review(self, case: Case, views: list[View]) -> dict:
        frames = sorted({view.frames[0] for view in views if view.subject is None})
        given = sorted({index for view in views for index in view.frames})
        content: list[dict] = []
        for entry in case.people[:MAX_CAST]:
            content += [{"type": "text", "text": f"Cast picture of {entry['subject']}: {entry['description']}."},
                        png_block(fit(np.asarray(Image.open(entry["file"]).convert("RGB"))))]
        for view in views:
            content += [{"type": "text", "text": view.text}, png_block(view.image)]
        content.append({"type": "text", "text": brief(case, frames)})
        verdict = validate(self._json(REVIEWER, content, review_schema(case, given)), case, given)
        # The line itself and not its number: the editor drops the note when the director drops or rewrites the line.
        defects = [{**{key: value for key, value in defect.items() if key != "asked"},
                    **({"about": case.asked[defect["asked"]].text} if defect["check"] == "direction" else {})} for defect in verdict["defects"]]
        return {**verdict, "defects": defects}

    def propose(self, case: Case, verdict: dict, views: list[View]) -> list[dict]:
        """One note per defect: {defect, subject, check, seconds, en, ko} and, when the fix is a look, where and when."""
        content: list[dict] = []
        for view in views:
            if any(defect["video_frame"] in view.frames and view.subject in (None, defect.get("subject")) for defect in verdict["defects"]):
                content += [{"type": "text", "text": f"A defect is here. {view.text}"}, png_block(view.image)]
        people = "; ".join(f"{entry['subject']}: {entry['description']}" for entry in case.people) or "none"
        content.append({"type": "text", "text": (
            f'Shot "{case.shot}" at {case.fps:g} fps. People: {people}.\nReviewer defects:\n'
            + "\n".join(defect_lines(verdict["defects"], case.fps))
            + f"\nWrite {len(verdict['defects'])} notes, numbered from 0 in the defects' order, at most "
            f"{FEEDBACK_LIMIT // MAX_DEFECTS} characters of English each.")})
        look = {"type": "object", "additionalProperties": False, "required": ["at", "from", "to"],
                "properties": {"at": {"type": "string", "enum": [*(entry["subject"] for entry in case.people), "floor"]},
                               "from": {"type": "number"}, "to": {"type": "number"}}}
        note = {"type": "object", "additionalProperties": False, "required": ["defect", "en", "ko", "look"],
                "properties": {"defect": {"type": "integer"}, "en": {"type": "string"}, "ko": {"type": "string"}, "look": {"anyOf": [look, {"type": "null"}]}}}
        schema = {"type": "object", "additionalProperties": False, "required": ["notes"],
                  "properties": {"notes": {"type": "array", "items": note}}}
        written = {item.get("defect"): item for item in self._json(PROPOSER, content, schema).get("notes") or []}
        names = {entry["subject"] for entry in case.people}
        notes = []
        for number, defect in enumerate(verdict["defects"]):
            item = written.get(number) or {}
            # A name the shot does not have would stop the generator, so it stays as plain text.
            text = re.sub(r"\{([^{}]*)\}", lambda match: match[0] if match[1] in names else match[1], trim(str(item.get("en") or "")))
            if len(text) < 20:
                raise ReviewError("The proposer wrote no usable note for a defect.")
            notes.append({"defect": number, "subject": defect.get("subject"), "check": defect["check"],
                          "seconds": round(defect["video_frame"] / case.fps, 2), "en": text, "ko": " ".join(str(item.get("ko") or "").split()),
                          **({"look": item["look"]} if item.get("look") and item["look"]["at"] != defect.get("subject") else {})})
        return notes


class ClaudeCode(Claude):
    """The same two calls through the Claude Code signed in on this machine, one `claude -p` each, with no tools."""

    def _json(self, system: str, content: list[dict], schema: dict) -> dict:
        command = [shutil.which("claude") or "claude", "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                   "--model", self.model, "--effort", "high", "--system-prompt", system, "--tools", "", "--strict-mcp-config",
                   "--setting-sources", "", "--no-session-persistence", "--json-schema", json.dumps(schema)]
        message = json.dumps({"type": "user", "message": {"role": "user", "content": content}})
        try:
            done = subprocess.run(command, input=message + "\n", capture_output=True, text=True, encoding="utf-8", timeout=600,
                                  env={key: value for key, value in os.environ.items() if key not in ("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT")})
        except (OSError, subprocess.TimeoutExpired) as error:
            raise ReviewError(f"Claude Code를 실행하지 못했습니다: {error}") from error
        events = [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]
        result = next((event for event in reversed(events) if event.get("type") == "result"), {})
        answer = result.get("structured_output")
        if result.get("is_error") or not isinstance(answer, dict):
            raise ReviewError(f"Claude Code가 답하지 않았습니다: {result.get('result') or done.stderr.strip()[-300:] or done.returncode}")
        return answer


def reviewer_here() -> Claude:
    return ClaudeCode() if os.environ.get("LAB_CLAUDE") == "code" else Claude()


def read_frames(path: Path) -> np.ndarray:
    from edit_locality import read_video

    return read_video(path)


def mask_shares(path: Path | None) -> np.ndarray | None:
    if path is None:
        return None
    from edit_locality import read_mask

    mask = read_mask(path)
    return mask.reshape(len(mask), -1).mean(1)


def review(reviewer: Claude, case: Case, bundle: Bundle, clip: Path, mask: Path | None = None) -> tuple[dict, list[View]]:
    """One review of `clip`: the prescribed frames, the verdict, and the pictures it saw (for the proposer)."""
    generated = read_frames(clip)
    total = min(len(generated), len(bundle.manifest["cameras"]))
    try:
        names = {subject["id"]: subject["name"] for subject in json.loads(bundle.read("scene.json"))["subjects"]}
    except (FileNotFoundError, KeyError, TypeError, json.JSONDecodeError):
        names = {}
    chosen = evidence(bundle.manifest, total, mask_shares(mask), names)
    views = [View((index,), f"Pair at frame {index} ({index / case.fps:.2f} s): generated LEFT, proxy RIGHT.",
                  pair(generated[index], bundle.image("rgb", index), index, case.fps)) for index in chosen["frames"]]
    ids = {name: person for person, name in names.items()}
    views += [view for item in case.asked if item.seconds and item.subject in ids
              if (view := close_up(generated, bundle, item, ids[item.subject], case.fps))]
    verdict = reviewer.review(case, views)
    return {**chosen, **verdict}, views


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
            verdict, views = review(reviewer, case, Bundle(bundle), clip, mask if mask and mask.exists() else None)
        except ReviewError as error:
            attempt["error"] = str(error)
            print(json.dumps({"attempt": number, "review": None, "error": str(error)}, ensure_ascii=False), flush=True)
            break
        attempt["review"] = verdict
        print(json.dumps({"attempt": number, "verdict": verdict["verdict"]}), flush=True)
        if verdict["verdict"] == "PASS":
            break
        try:
            attempt["notes"] = reviewer.propose(case, verdict, views)
        except ReviewError as error:
            attempt["error"] = str(error)
            break
        correction = attempt["next_correction"] = " ".join(note["en"] for note in attempt["notes"])
    kept = keep_best(record["attempts"])
    saved = Path(kept["folder"])
    for file in files:
        if (saved / file.name).exists():
            shutil.copy2(saved / file.name, file)
    record.update(kept=kept["attempt"], verdict=(kept.get("review") or {}).get("verdict"), error=kept.get("error"))
    out.write_text(json.dumps(record, indent=1, ensure_ascii=False), encoding="utf-8")
    return record


def case_of(bundle: Path, cast: Path, edited: str | None) -> Case:
    manifest = Bundle(bundle).manifest
    decided = manifest.get("brief") or {}
    asked = [Asked(beat["en"], beat.get("subject"), (beat["from"], beat["to"])) for beat in decided.get("beats", [])]
    asked += [Asked(look["en"]) for look in decided.get("look", [])]
    return Case(shot=manifest.get("shotId", bundle.stem), fps=float(manifest["fps"]), cast=json.loads(cast.read_text(encoding="utf-8")),
                edited=tuple(name for name in (edited or "").split(",") if name), asked=tuple(asked))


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
    reviewer = reviewer_here()
    if args.step == "loop":
        if not command or args.attempts < 1:
            parser.error("loop takes --attempts of 1 or more, then -- and the generator command.")
        record = loop(reviewer, case_of(args.bundle, args.cast, args.edited), args.bundle, args.clip, command, args.attempts,
                      args.out, args.mask, args.keep)
        print(json.dumps({"review": str(args.out), "kept": record["kept"], "verdict": record["verdict"]}), flush=True)
        return
    case = case_of(args.bundle, args.cast, args.edited)
    try:
        verdict, views = review(reviewer, case, Bundle(args.bundle), args.clip, args.mask)
        notes = reviewer.propose(case, verdict, views) if verdict["verdict"] == "REWORK" else []
    except ReviewError as error:
        raise SystemExit(str(error)) from error
    # The loop's record too, as one attempt, so the editor reads a later review of a clip the same way.
    args.out.write_text(json.dumps({"schema": SCHEMA, "model": reviewer.model, "fps": case.fps, "kept": 1, **verdict,
                                    "attempts": [{"attempt": 1, "review": verdict, "notes": notes}]}, indent=1, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"verdict": verdict["verdict"]}), flush=True)


if __name__ == "__main__":
    main()
