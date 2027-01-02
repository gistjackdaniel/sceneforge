"""MiniMax H3 reference-format prompts built from a shot record (the bundle's `scene.json`).

The format follows MiniMax's "Full-Reference Mode Rewrite Output Format Guide"
(huggingface.co/MiniMaxAI/MiniMax-H3, docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md): six `key: text` sections,
subjects defined from pictures, one retention line per reference, and the task type in brackets.

Appearance comes from the pictures. Body timing comes from the shot's Kimodo clips: each motion span, or each prompt
segment of a multi-segment clip, becomes a timed sentence. Facial expression comes from the actors' face tracks, in one
of the `EXPRESSION_TEXT` styles. `named` writes a timed sentence per span where a named expression holds
(`expression_spans`). `micro` writes one per beat and names the face parts that move (`expression_beats`), so nobody
types the expression by hand. Spoken lines (`Line`) go in `<d>` with a speaker ID, as the guide asks, and may carry
`DELIVERY_TAGS`. Each object of the scene gets a
sentence that names it, because the controls give its shape but not what it is. The previz reference video, when
given, has one of the `PREVIZ_ROLES`. `layout` is a weak reference for the camera path and where people stand only.
`motion` also gives each person's body movement and its timing, as an `attribute_transfer`.
A performance video (`performance_mask.py`) is a second kind of reference: the actor's definition says that the
expressions come from it, as the guide's "whose walking motion comes from <Video 1>" does for a body, and its
retention line is an `attribute_transfer`.
`back_spans` reads from the bundle manifest when each actor shows the back to the camera. The prompt can say so,
because the depth and pose control videos do not tell the front of a body from its back. `facing_spans` adds the side of
the picture they face when the camera still sees them in profile. `ambient_spans` reads from it
when an ambient performance (performance/ambient.ts) moves each actor, so the prompt says when they idle.

The editor's crew room (`src/domain/crew`) adds a `Brief`: the director's beats and lines, the look and sound the room
agreed on, and the notes from reviewing the last clip. The editor puts only what still holds for the scene in the bundle's
manifest. `prompt_parts` keeps who each sentence comes from (`OWNERS`), which the editor shows beside the prompt.

A signal goes in by one path. `delegated` names the signals that the control videos carry, and the prompt leaves those
out, so the text does not compete with the proxy.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path

# OpenPose COCO-18 (left, right) shoulders and hips. A person who faces the camera has the left joint on the image's right.
FACING_PAIRS = ((5, 2), (11, 8))
# A pair narrower than this share of the image width is side-on and does not vote.
FACING_MIN_WIDTH = 0.02
# OpenPose COCO-18 nose and ears. Seen in profile, the nose stands out past the ears by this many half ear widths; from
# behind it is between them.
NOSE, EARS = 0, (16, 17)
PROFILE_NOSE = 1.5
# The signal that each control channel carries, from the condition contract of the H3 adapter plan.
CHANNEL_CARRIES = {"depth": ("camera",), "depth_background": ("camera",), "pose": ("body_timing",), "pose_visible": ("body_timing",),
                   "gray": ("camera", "body_timing")}
# What the previz reference video, <Video 1>, is for.
PREVIZ_ROLES = ("layout", "motion")
# What the room's picture is. `photo` is a photograph of some room, which gives the look. `plate` is the previz render of
# the shot's own room with the actors hidden, which gives the layout and what is in the room.
ROOM_PICTURES = ("photo", "plate")
# How the camera clause reads when the selected camera take carries a hand-shake layer (`handheld` of shot/handheld.ts),
# by procedural profile; a recorded or borrowed layer, or a phone take without a layer, is a person's own hands.
HANDHELD_TEXT = {"steady": "a handheld camera, held steadily with only a faint drift,",
                 "active": "a handheld camera, with the small sway and shake of the hands that hold it,",
                 "walk": "a handheld camera carried by someone walking, bobbing slightly with each step,",
                 "run": "a handheld camera carried by someone running, shaking hard with each step,",
                 "hands": "a handheld camera, with the sway and shake of the hands that hold it,"}
# Named expressions read from ARKit weights, in the order a sentence names them. A frame shows the expression when the
# mean of its channels reaches the level.
EXPRESSIONS = (
    ("looks surprised, brows raised and mouth open", ("browInnerUp", "jawOpen"), 0.4),
    ("smiles", ("mouthSmileLeft", "mouthSmileRight"), 0.4),
    ("frowns", ("browDownLeft", "browDownRight", "mouthFrownLeft", "mouthFrownRight"), 0.4),
    ("closes their eyes", ("eyeBlinkLeft", "eyeBlinkRight"), 0.7),
)


@dataclass(frozen=True)
class FacialSignal:
    """One visible movement of a face part, read from ARKit weights. Its weight is the mean of its channels."""

    part: str
    words: str  # "the lip corners rise"
    channels: tuple[str, ...]
    level: float  # The weight where the movement starts to show.


# In the order a sentence names them, top of the face first. A beat names at most one signal per part.
FACIAL_SIGNALS = (
    FacialSignal("brows", "the inner brows lift", ("browInnerUp",), 0.3),
    FacialSignal("brows", "the brows lower and draw together", ("browDownLeft", "browDownRight"), 0.3),
    FacialSignal("brows", "the outer brows rise", ("browOuterUpLeft", "browOuterUpRight"), 0.3),
    FacialSignal("eyes", "the eyes widen", ("eyeWideLeft", "eyeWideRight"), 0.3),
    FacialSignal("eyes", "the eyes narrow", ("eyeSquintLeft", "eyeSquintRight"), 0.4),
    FacialSignal("eyes", "the eyes close", ("eyeBlinkLeft", "eyeBlinkRight"), 0.7),
    FacialSignal("eyes", "the gaze drops", ("eyeLookDownLeft", "eyeLookDownRight"), 0.5),
    FacialSignal("cheeks", "the cheeks lift", ("cheekSquintLeft", "cheekSquintRight"), 0.3),
    FacialSignal("nose", "the nose wrinkles", ("noseSneerLeft", "noseSneerRight"), 0.3),
    FacialSignal("mouth", "the lip corners rise", ("mouthSmileLeft", "mouthSmileRight"), 0.3),
    FacialSignal("mouth", "the lip corners pull down", ("mouthFrownLeft", "mouthFrownRight"), 0.3),
    FacialSignal("mouth", "the lips press together", ("mouthPressLeft", "mouthPressRight"), 0.4),
    FacialSignal("mouth", "the lips purse", ("mouthPucker",), 0.4),
    FacialSignal("jaw", "the jaw drops open", ("jawOpen",), 0.3),
)
# A movement whose mean weight over its beat stays under this is "slight".
SLIGHT = 0.5

# Tags inside a spoken line that are reported to steer MiniMax's delivery: pauses, breaths, laughs, emphasis. The H3
# prompt guides do not list them (read 2026-12-11), so a line with tags is a probe, not the guide's format.
DELIVERY_TAGS = frozenset({
    "pause", "long pause", "breath", "inhale", "exhale", "catches breath", "deep breath", "laughs", "chuckle", "sighs", "uh",
    "stutter", "gasp", "coughs", "clears throat", "sniff", "pant", "pants", "softer", "mhm", "phew"})
# Tags that wrap words and close with `</tag>`.
WRAPPING_TAGS = frozenset({"i", "whisper", "humming", "smacks lips"})
TAG = re.compile(r"<(/?)([^<>]*)>")


# The side of an actor a picture shows. An actor may have one picture per view; the room has one picture.
VIEWS = {"front": "front view", "left": "left side view", "back": "back view", "right": "right side view"}


@dataclass(frozen=True)
class CastPicture:
    """One `<Picture N>`: an actor of the shot (its `subjects[].name`) or the room.

    Pictures of one actor share its `subject` and `description` and differ in `view`, a key of `VIEWS`. A picture with an
    `expression` ("smiling") shows how the actor's face looks while making it; it does not set the actor's look.
    """

    subject: str
    file: str
    description: str  # "the woman in the teal t-shirt and dark jeans"
    view: str = ""
    expression: str = ""


@dataclass(frozen=True)
class Line:
    """One spoken line of an actor (its `subjects[].name`). `text` may carry `DELIVERY_TAGS` and `WRAPPING_TAGS`."""

    subject: str
    at: float  # Seconds on the shot clock.
    text: str  # "<sighs> I really tried."
    delivery: str = ""  # How it is said, written outside `<d>`: "in a low, tired voice".
    language: str = "English"

    def __post_init__(self):
        for closing, name in TAG.findall(self.text):
            if name not in WRAPPING_TAGS and (closing or name not in DELIVERY_TAGS):
                raise ValueError(f"Line at {self.at} s: <{closing}{name}> is not a delivery tag.")


# Who a sentence of the prompt speaks for: a member of the editor's crew (`src/domain/crew/roster.ts`), the shot's cast,
# the director, or the house, which is wording every prompt has.
OWNERS = ("previs", "storyboard", "voice", "acting", "animation", "effects", "comp", "grade", "cleanup", "upscale", "master",
          "cast", "director", "house")
Said = tuple[str, str]  # (owner, sentence)


@dataclass(frozen=True)
class Brief:
    """What the director and the crew decided about the shot, `brief.ts` as the bundle's manifest carries it.

    `{A}` inside a text is the actor named A. `beats` are (start, end, text). `look` and `sound` are (owner, text).
    """

    beats: tuple[tuple[float, float, str], ...] = ()
    look: tuple[Said, ...] = ()
    sound: tuple[Said, ...] = ()
    lines: tuple[Line, ...] = ()
    notes: tuple[str, ...] = ()


def read_brief(manifest: dict) -> Brief:
    """The bundle's brief, empty for a bundle without one."""
    brief = manifest.get("brief") or {}
    return Brief(
        beats=tuple((beat["from"], beat["to"], beat["en"]) for beat in brief.get("beats", [])),
        look=tuple((choice["by"][0], choice["en"]) for choice in brief.get("look", [])),
        sound=tuple((choice["by"][0], choice["en"]) for choice in brief.get("sound", [])),
        lines=tuple(Line(line["subject"], line["at"], line["text"], line.get("delivery", ""), line.get("language", "Korean"))
                    for line in brief.get("lines", [])),
        notes=tuple(note["en"] for note in brief.get("notes", [])))


def actor_labels(cast: list[CastPicture]) -> dict[str, str]:
    """`<Subject N>` of each subject of the cast, in the order of their first pictures. The room has one too."""
    return {subject: f"<Subject {index}>" for index, subject in enumerate(dict.fromkeys(picture.subject for picture in cast), 1)}


def told(text: str, labels: dict[str, str]) -> str:
    """A text of the crew, its `{A}` replaced by the label of actor A."""
    def label(match: re.Match) -> str:
        if match[1] not in labels or match[1] == "room":
            raise ValueError(f"The brief names {match[1]!r}, who is not an actor of the cast: {text!r}")
        return labels[match[1]]
    return _sentence(re.sub(r"\{([^{}]+)\}", label, text))


def _after_when(sentence: str) -> str:
    """A sentence as it reads after the words that say when: a capital that only opened it goes."""
    return sentence if sentence[1:2].isupper() else sentence[:1].lower() + sentence[1:]


def _sentence(text: str) -> str:
    """One line that ends like a sentence."""
    text = " ".join(text.split())
    return text if text.endswith((".", "!", "?")) else f"{text}."


def _seconds(frame: float, fps: float) -> str:
    return f"{frame / fps:.1f} s"


def _action(prompt: str, label: str) -> str:
    """Kimodo prompts start with "A person"; the sentence takes the subject label instead."""
    text = prompt.strip().rstrip(".")
    for opening in ("A person ", "a person ", "The person "):
        if text.startswith(opening):
            return f"{label} {text[len(opening):]}"
    return f"{label}: {text}"


def played_spans(spans: list[dict]) -> list[dict]:
    """The motion spans someone sees. A later span plays over an earlier one, so one that a later span covers whole is out."""
    return [span for index, span in enumerate(spans)
            if not any(over["subjectId"] == span["subjectId"] and over["startFrame"] <= span["startFrame"] and over["endFrame"] >= span["endFrame"]
                       for over in spans[index + 1:])]


def expression_spans(track: dict, shot_fps: float, min_seconds: float = 0.3) -> list[tuple[str, float, float]]:
    """(words, start, end) seconds of each named expression in a face track, in time order. Runs under `min_seconds` drop."""
    start = track["startFrame"] / shot_fps
    column = {channel: index for index, channel in enumerate(track["channels"])}
    spans = []
    for words, channels, level in EXPRESSIONS:
        if not all(channel in column for channel in channels):
            continue
        on = [sum(row[column[channel]] for channel in channels) / len(channels) >= level for row in track["samples"]]
        first = None
        for index, state in enumerate([*on, False]):
            if state and first is None:
                first = index
            elif not state and first is not None:
                if (index - first) / track["fps"] >= min_seconds:
                    spans.append((words, start + first / track["fps"], start + index / track["fps"]))
                first = None
    return sorted(spans, key=lambda span: span[1])


def expression_beats(track: dict, shot_fps: float, min_seconds: float = 0.3, most: int = 3) -> list[tuple[tuple[str, ...], float, float]]:
    """(words, start, end) seconds of each beat of a face track, in time order.

    A beat is a stretch where the same `FACIAL_SIGNALS` show. A movement shorter than `min_seconds` drops, so a blink is
    not a beat. A stretch shorter than `min_seconds` joins the neighbour that shows more, so the frames where a smile
    builds belong to the smile. A beat names its `most` strongest movements, one per face part, top of the face first.
    """
    rate, short = track["fps"], min_seconds * track["fps"]
    column = {channel: index for index, channel in enumerate(track["channels"])}
    signals = [signal for signal in FACIAL_SIGNALS if all(channel in column for channel in signal.channels)]
    weights = [[sum(row[column[channel]] for channel in signal.channels) / len(signal.channels) for row in track["samples"]]
               for signal in signals]

    def runs(states: list) -> list[list]:
        """[state, first sample, sample count] of each stretch of equal states."""
        found: list[list] = []
        for index, state in enumerate(states):
            if found and found[-1][0] == state:
                found[-1][2] += 1
            else:
                found.append([state, index, 1])
        return found

    shown = []
    for signal, series in zip(signals, weights):
        on = [weight >= signal.level for weight in series]
        for state, first, count in runs(on):
            if state and count < short:
                on[first:first + count] = [False] * count
        shown.append(on)
    states = [frozenset(index for index, on in enumerate(shown) if on[sample]) for sample in range(len(track["samples"]))]
    while True:
        beats = runs(states)
        brief = next((index for index, beat in enumerate(beats) if beat[2] < short), None)
        if brief is None or len(beats) == 1:
            break
        neighbours = [beats[index] for index in (brief - 1, brief + 1) if 0 <= index < len(beats)]
        fuller = max(neighbours, key=lambda beat: len(beat[0]))  # The one before wins a tie.
        states[beats[brief][1]:beats[brief][1] + beats[brief][2]] = [fuller[0]] * beats[brief][2]

    start = track["startFrame"] / shot_fps
    result = []
    for active, first, count in beats:
        mean = {index: sum(weights[index][first:first + count]) / count for index in active}
        named: list[int] = []
        for index in sorted(active, key=lambda index: -mean[index]):
            if len(named) < most and signals[index].part not in {signals[other].part for other in named}:
                named.append(index)
        words = tuple(signals[index].words + (" slightly" if mean[index] < SLIGHT else "") for index in sorted(named))
        if words:
            result.append((words, start + first / rate, start + (first + count) / rate))
    return result


def _named_expressions(track: dict, shot_fps: float, label: str) -> list[str]:
    return [f"From {start:.1f} s to {end:.1f} s, {label} {words}." for words, start, end in expression_spans(track, shot_fps)]


def _micro_expressions(track: dict, shot_fps: float, label: str) -> list[str]:
    """One sentence per beat: what moves on the face, and that the face relaxes when no beat follows at once."""
    beats = expression_beats(track, shot_fps)
    track_end = track["startFrame"] / shot_fps + len(track["samples"]) / track["fps"]
    sentences = []
    for index, (words, start, end) in enumerate(beats):
        following = beats[index + 1][1] if index + 1 < len(beats) else track_end
        moves = words[0] if len(words) == 1 else ", ".join(words[:-1]) + " and " + words[-1]
        sentences.append(f"From {start:.1f} s to {end:.1f} s, on {label}'s face {moves}"
                         + (", then the face relaxes." if following - end > 1e-6 else "."))
    if sentences:
        sentences.append(f"Between these moments {label}'s face stays relaxed and neutral.")
    return sentences


# How a face track becomes text. Each style maps (track, shot fps, subject label) to the sentences of the timeline.
EXPRESSION_TEXT = {"named": _named_expressions, "micro": _micro_expressions, "none": lambda track, shot_fps, label: []}


def back_spans(manifest: dict, min_seconds: float = 0.5) -> dict[str, list[tuple[float, float]]]:
    """Per actor `persistentId`, the (start, end) seconds where the actor's back faces the camera.

    Each frame, the shoulder and hip pairs vote by which side of the image their left joint is on. A frame with no vote
    (side-on, or the joints are missing) keeps the state before it. A run shorter than `min_seconds` takes the state
    before it, so a turn does not flicker.
    """
    width, fps, cameras = manifest["width"], manifest["fps"], manifest["cameras"]
    ids = [person["persistentId"] for person in cameras[0].get("people", [])]
    spans: dict[str, list[tuple[float, float]]] = {}
    for actor in ids:
        states, away = [], False
        for camera in cameras:
            person = next((p for p in camera.get("people", []) if p["persistentId"] == actor), None)
            votes = 0
            for left, right in FACING_PAIRS:
                a, b = (person["body"][left], person["body"][right]) if person else (None, None)
                if a and b and abs(a["pixel"][0] - b["pixel"][0]) >= FACING_MIN_WIDTH * width:
                    votes += 1 if a["pixel"][0] > b["pixel"][0] else -1
            away = votes < 0 if votes else away
            states.append(away)
        runs = []  # [state, first frame, frame count]
        for index, state in enumerate(states):
            if runs and runs[-1][0] == state:
                runs[-1][2] += 1
            else:
                runs.append([state, index, 1])
        merged = []
        for state, first, count in runs:
            if merged and (count < min_seconds * fps or merged[-1][0] == state):
                merged[-1][2] += count
            else:
                merged.append([state, first, count])
        spans[actor] = [(first / fps, (first + count) / fps) for state, first, count in merged if state]
    return spans


def facing_spans(manifest: dict) -> dict[str, list[tuple[float, float, str | None]]]:
    """`back_spans`, each with the side of the picture the person faces when most of it shows their face in profile.

    A body turned a little past side-on already has its back to the camera, and the camera still sees the face.
    """
    def side(actor: str, start: float, end: float) -> str | None:
        seen = []
        for camera in manifest["cameras"][round(start * manifest["fps"]):round(end * manifest["fps"])]:
            body = next((person["body"] for person in camera.get("people", []) if person["persistentId"] == actor), [])
            points = [body[index] for index in (NOSE, *EARS)] if len(body) > max(EARS) else [None]
            if not all(points):
                continue
            nose, *ears = (point["pixel"][0] for point in points)
            out, half = nose - sum(ears) / 2, abs(ears[0] - ears[1]) / 2
            seen.append(None if abs(out) < PROFILE_NOSE * half else "left" if out < 0 else "right")
        return max(set(seen), key=seen.count) if seen else None

    return {actor: [(start, end, side(actor, start, end)) for start, end in spans] for actor, spans in back_spans(manifest).items()}


def ambient_spans(manifest: dict, min_seconds: float = 0.5) -> dict[str, list[tuple[float, float]]]:
    """Per actor `persistentId`, the (start, end) seconds where the actor's ambient performance moves them.

    A run of frames whose `direction` is `ambient` starts at its first camera's seconds and ends at the next camera's,
    or at the shot's end. A run shorter than `min_seconds` drops.
    """
    cameras = manifest["cameras"]
    shot_end = manifest["shotDurationFrames"] / manifest["shotFps"]
    ids = dict.fromkeys(person["persistentId"] for camera in cameras for person in camera.get("people", []))
    spans: dict[str, list[tuple[float, float]]] = {}
    for actor in ids:
        runs, first = [], None
        for camera in [*cameras, None]:
            person = next((p for p in camera.get("people", []) if p["persistentId"] == actor), None) if camera else None
            if person and person.get("direction") == "ambient":
                first = camera["seconds"] if first is None else first
            elif first is not None:
                start, end = min(first, shot_end), min(camera["seconds"] if camera else shot_end, shot_end)
                if end - start >= min_seconds - 1e-9:
                    runs.append((start, end))
                first = None
        spans[actor] = runs
    return spans


def delegated_signals(channels) -> frozenset[str]:
    """The signals that these control channels carry, which a proxy-aware prompt leaves out."""
    return frozenset(signal for channel in channels for signal in CHANNEL_CARRIES[channel])


def by_subject(scene: dict, spans: dict[str, list[tuple]]) -> dict[str, list[tuple]]:
    """Spans keyed by an actor's `persistentId`, keyed instead by its subject name. Actors the scene does not name drop."""
    names = {subject["id"]: subject["name"] for subject in scene["subjects"]}
    return {names[actor]: runs for actor, runs in spans.items() if actor in names}


def shot_parts(scene: dict, manifest: dict, cast: list[CastPicture], facing: bool = False, correction: str | None = None,
               **options) -> dict[str, list[Said]]:
    """The prompt of a bundle, by section: what the runner sends and what the editor shows before it is sent.

    `facing` says when each actor shows the back. `correction` is the review loop's, after the notes of the brief.
    `options` go to `prompt_parts`.
    """
    parts = prompt_parts(scene, cast, back=by_subject(scene, facing_spans(manifest)) if facing else None,
                         ambient=by_subject(scene, ambient_spans(manifest)), brief=read_brief(manifest), **options)
    if correction:
        parts.setdefault("Correction", []).append(("cleanup", told(correction, actor_labels(cast))))
    return parts


def add_prompt_arguments(parser: argparse.ArgumentParser) -> None:
    """The runner's options that change the text of the prompt. The editor's prompt sheet reads the same recipe."""
    parser.add_argument("--video", choices=["gray", "depth", "none"], default="gray", help="What <Video 1> carries.")
    parser.add_argument("--video-role", choices=list(PREVIZ_ROLES), default="layout",
                        help="With --cast and a --video, what the prompt takes from <Video 1>: the camera path and where people stand, "
                             "or with motion also each person's body movement and its timing.")
    parser.add_argument("--room-plate", type=int, metavar="FRAME",
                        help="With --cast, the room's picture is the bundle's rgb_background at this frame, the previz room with the "
                             "actors hidden, and the prompt keeps its layout and contents.")
    parser.add_argument("--facing", action="store_true",
                        help="With --cast, the prompt says when each actor shows the back to the camera, read from the manifest's joints.")
    parser.add_argument("--proxy-prompt", action="store_true",
                        help="With --cast, the prompt leaves out what the --control videos carry: the camera clause with a depth control, "
                             "the timed actions with a pose control.")
    parser.add_argument("--expression", choices=list(EXPRESSION_TEXT), default="named",
                        help="With --cast, how an actor's face track becomes text: a sentence per named expression, a sentence per "
                             "beat that names the face parts that move, or nothing.")


def prompt_options(args: argparse.Namespace, channels) -> dict:
    """The options of `shot_parts` that `add_prompt_arguments` and the --control channels decide."""
    return {"facing": args.facing, "previz": args.video_role if args.video != "none" else None,
            "delegated": delegated_signals(channels) if args.proxy_prompt else frozenset(), "expression": args.expression,
            "room_picture": "plate" if args.room_plate is not None else "photo"}


def joined(parts: dict[str, list[Said]]) -> str:
    return "\n".join(f"{section}: {' '.join(sentence for _, sentence in said)}" for section, said in parts.items())


def reference_prompt(scene: dict, cast: list[CastPicture], previz: str | None, *args, **options) -> str:
    """`prompt_parts` as the text H3 reads."""
    return joined(prompt_parts(scene, cast, previz, *args, **options))


def prompt_parts(scene: dict, cast: list[CastPicture], previz: str | None, back: dict[str, list[tuple]] | None = None,
                 ambient: dict[str, list[tuple[float, float]]] | None = None,
                 delegated: frozenset[str] = frozenset(), expression: str = "named", lines: tuple[Line, ...] = (),
                 performances: tuple[str, ...] = (), room_picture: str = "photo", performance_sound: bool = False,
                 voices: tuple[str, ...] = (), brief: Brief = Brief()) -> dict[str, list[Said]]:
    """The six sections, each a list of (owner, sentence), and a `Correction` section when `brief` has notes.

    `previz` is the role of the previz reference video, one of `PREVIZ_ROLES`, or None without one.

    `back` maps a subject name to the (start, end) seconds where that actor shows the back to the camera, with the side
    of the picture they face when the camera sees them in profile (`facing_spans`). `ambient` maps
    a subject name to the (start, end) seconds where the actor's ambient performance moves them (`ambient_spans`).
    Without it, an actor with an ambient performance whom no motion span and no applied take's body directs idles
    through the whole shot.

    `delegated` holds signals of `CHANNEL_CARRIES`. With `camera` the prompt drops the camera clause. With `body_timing`
    it drops the timed actions and who stays in place or idles. `expression` is a key of `EXPRESSION_TEXT`. `lines` are the
    spoken lines; a speaker gets its `(Sn)` ID in the order the speakers first talk. `performances` names the actors
    whose face follows a performance video, in the order of those videos, which are numbered after the previz video.
    `room_picture` is one of `ROOM_PICTURES`. With `performance_sound` each performance video brings its sound, the
    take's, as `<Audio j>` in the same order, and the prompt reuses the performer's voice from it. `voices` names the
    actors whose voice timbre comes from a recording of its own, an `<Audio j>` numbered after the soundtracks; each needs
    a line, and the recording's words are not kept. The lines of `brief` follow `lines`.
    """
    lines = (*lines, *brief.lines)
    if previz is not None and previz not in PREVIZ_ROLES:
        raise ValueError(f"The previz role {previz!r} is not one of {', '.join(PREVIZ_ROLES)}.")
    if room_picture not in ROOM_PICTURES:
        raise ValueError(f"The room picture {room_picture!r} is not one of {', '.join(ROOM_PICTURES)}.")
    for picture in cast:
        if picture.expression and (picture.view or picture.subject == "room"):
            raise ValueError(f"The picture {picture.file} shows an expression: it belongs to an actor and has no view.")
        if picture.view and (picture.view not in VIEWS or picture.subject == "room"):
            raise ValueError(f"The picture {picture.file} has view {picture.view!r}: an actor's view is one of {', '.join(VIEWS)}.")
    subjects = list(dict.fromkeys(picture.subject for picture in cast))
    labels = actor_labels(cast)
    room = next((picture for picture in cast if picture.subject == "room"), None)
    # One entry per actor, its first picture: the description and the order of subjects come from it.
    actors = [next(picture for picture in cast if picture.subject == subject) for subject in subjects if subject != "room"]
    for subject in performances:
        if subject not in labels or subject == "room":
            raise ValueError(f"A performance names {subject!r}, who is not an actor of the cast.")
    performed = {subject: f"<Video {index}>" for index, subject in enumerate(performances, 2 if previz else 1)}
    # H3 numbers <Audio j> on its own, so the soundtracks of the performance videos are the only audio.
    voiced = {subject: f"<Audio {index}>" for index, subject in enumerate(performances, 1)} if performance_sound else {}
    timbres = {subject: f"<Audio {index}>" for index, subject in enumerate(voices, len(voiced) + 1)}
    speakers: dict[str, str] = {}
    for line in sorted(lines, key=lambda line: line.at):
        if line.subject not in labels or line.subject == "room":
            raise ValueError(f"A line names {line.subject!r}, who is not an actor of the cast.")
        speakers.setdefault(line.subject, f"S{len(speakers) + 1}")
    for subject in voices:
        if subject not in speakers:
            raise ValueError(f"A voice is given for {subject!r}, who says no line.")
    fps = scene["time"]["fps"]
    duration = scene["time"]["durationFrames"]
    names = {subject["id"]: subject["name"] for subject in scene["subjects"]}
    # A shot whose people were never given motion has no revision yet.
    head = next((revision for revision in scene.get("revisions", []) if revision["id"] == scene.get("headRevisionId")), {})
    sources = scene.get("motionSources", {})

    definitions = []
    for picture in actors:
        shown = [(index, seen.view) for index, seen in enumerate(cast, 1) if seen.subject == picture.subject and not seen.expression]
        named = [f"<Picture {index}>" + (f" ({VIEWS[view]})" if view else "") for index, view in shown]
        origins = ["whose appearance comes from " + (named[0] if len(named) == 1 else ", ".join(named[:-1]) + " and " + named[-1])]
        origins.extend(f"whose face when {seen.expression} looks as in <Picture {index}>" for index, seen in enumerate(cast, 1)
                       if seen.subject == picture.subject and seen.expression)
        if previz == "motion":
            origins.append("whose body movement comes from their gray figure in <Video 1>")
        if picture.subject in performed:
            origins.append(f"whose facial expressions, lip movement and head movement come from {performed[picture.subject]}")
        listed = origins[0] if len(origins) == 1 else ", ".join(origins[:-1]) + " and " + origins[-1]
        definitions.append(f"{labels[picture.subject]} is {picture.description}, {listed}.")
    if room:
        comes = ("whose layout, furniture and wall contents come from <Picture {}>, a 3D previz render of this room without the people"
                 if room_picture == "plate" else "whose look comes from <Picture {}>").format(cast.index(room) + 1)
        definitions.append(f"{labels['room']} is {room.description}, {comes}.")
    definitions.extend(f"{audio} is the synchronized audio track of {performed[subject]}: the sound of {labels[subject]}'s performance."
                       for subject, audio in voiced.items())
    definitions.extend(f"{audio} is the voice-timbre reference for {labels[subject]} ({speakers[subject]})." for subject, audio in timbres.items())

    people = " and ".join(labels[picture.subject] for picture in actors)
    place = f" in {labels['room']}" if room else ""
    camera = scene.get("camera") or {}
    take = next((take for take in camera.get("takes", []) if take.get("id") == camera.get("selectedTakeId")), {})
    # A phone take (shot/handheld.ts handRecorded: a record take with a capture id, or with a device calibration from
    # before capture ids) without a layer plays its path as recorded, the hands in it, as a recorded layer at gain 1
    # does. A take recorded with the mouse has the viewport's calibration and no hands.
    phone = take.get("source") == "record" and bool(
        take.get("captureId") or (take.get("calibration") or {}).get("arFramework", "viewport") != "viewport")
    shake = take.get("handheld") or ({"kind": "recorded", "gain": 1} if phone else {})
    held = HANDHELD_TEXT[shake.get("profile", "hands")] if shake.get("gain", 0) > 0 else "the camera"
    summary = (f"[reference generation{' + audio reuse' if voiced else ''}{' + audio reference' if timbres else ''}] One continuous {duration / fps:.0f}-second shot{place}: {people} {'moves' if len(actors) == 1 else 'move'} with natural, "
               "weighted body motion" + ("." if "camera" in delegated else f" while {held} moves along a set path."))
    if previz == "layout":
        summary += " The camera path and where each person stands come from <Video 1>."
    if previz == "motion":
        summary += " The camera path, where each person stands and how each person's body moves come from <Video 1>."

    retention = [f"{labels[picture.subject]} (appears in [Shot 1]): fully_preserved - face, hairstyle, body shape and clothing."
                 for picture in actors]
    retention.extend(f"<Picture {index}> ({labels[seen.subject]} {seen.expression}): attribute_transfer - how this face looks while "
                     f"{seen.expression}: the shape of the expression and the creases and folds it makes; only while the timeline "
                     "says so, and not the picture's pose, framing or background." for index, seen in enumerate(cast, 1) if seen.expression)
    if room and room_picture == "plate":
        retention.append(f"{labels['room']} (appears in [Shot 1]): fully_preserved - the layout, the furniture and everything on "
                         "the walls, each where the picture shows it; the picture is a 3D previz render, so its flat lighting "
                         "and plain materials become those of a real photographed room.")
    elif room:
        retention.append(f"{labels['room']} (appears in [Shot 1]): partially_preserved - materials, colors and lighting; "
                         "the furniture layout follows the shot.")
    if previz == "motion":
        retention.append("<Video 1> (camera movement, subject positions and body movement): attribute_transfer - the camera "
                         "path, where the people stand, and each person's body movement, each at its own time; its gray "
                         "untextured look is not kept.")
    if previz == "layout":
        retention.append("<Video 1> (camera movement and subject positions): weak_reference - only the camera path and where "
                         "the people stand; its gray untextured look and stiff movement are not kept.")
    retention.extend(f"{video} (facial performance of {labels[subject]}): attribute_transfer - the expressions, the movement "
                     "of the lips, eyes and brows, and the head turns, each at its own time; its gray clay look, black "
                     "background and close framing are not kept." for subject, video in performed.items())
    retention.extend(f"{audio}: partially_copy - only the voice and breath of {labels[subject]}, each at its own time and in step "
                     "with their lips; the room tone of the recording is not kept." for subject, audio in voiced.items())
    retention.extend(f"{audio}: reference - {labels[subject]} ({speakers[subject]}) speaks with the voice timbre and delivery of "
                     f"{audio}; its words and its recording are not copied." for subject, audio in timbres.items())

    acted = []  # (start seconds, sentence) of each clip segment, spans in the order they start.
    for span in sorted(played_spans(head.get("motionSpans", [])), key=lambda span: span["startFrame"]):
        label = labels.get(names.get(span["subjectId"], ""))
        source = sources.get(span["sourceId"])
        if not label or not source:
            continue
        # A clip plays once at its own rate and then holds its last pose until the span ends.
        limit = min(span["endFrame"], duration)
        clip_frames = source["frameCount"] / source["fps"] * fps if source.get("frameCount") and source.get("fps") else span["endFrame"]
        segments = source.get("segments") or [{"prompt": source["prompt"], "frames": clip_frames * source.get("fps", fps) / fps}]
        start = span["startFrame"]
        for segment in segments:
            if start >= limit:
                break
            end = min(limit, start + segment["frames"] / source.get("fps", fps) * fps)
            acted.append((start / fps, f"From {_seconds(start, fps)} to {_seconds(end, fps)}, {_action(segment['prompt'], label)}."))
            start = end
        if start < limit:
            acted[-1] = (acted[-1][0], acted[-1][1][:-1] + ", then holds still.")
    moving = {names.get(span["subjectId"]) for span in head.get("motionSpans", [])}
    shot_seconds = duration / fps
    by_name = {subject.get("name"): subject for subject in scene["subjects"]}
    if ambient is None:
        ambient = {name: [(0.0, shot_seconds)] for name, subject in by_name.items() if subject.get("ambient") and name not in moving
                   and not any(take.get("applied") and take.get("body") for take in subject.get("performanceTakes", []))}

    def idling(subject: str) -> tuple[str, str]:
        """How an idling actor's sentence ends, for a stretch and for the whole shot, by the gaze of its ambient performance."""
        gaze = (by_name.get(subject, {}).get("ambient") or {}).get("gaze", "auto")
        watched = names.get(gaze["subjectId"]) if isinstance(gaze, dict) else None
        if gaze == "none":
            return ("breathing and shifting their weight",) * 2
        if watched in labels and watched != "room":
            return (f"breathing, shifting their weight and watching {labels[watched]}",) * 2
        return "breathing, shifting their weight and glancing around", "breathing, shifting their weight and glancing around now and then"

    whole, idled = [], []
    for picture in actors:
        runs = ambient.get(picture.subject, [])
        if picture.subject not in moving and any(start <= 0.1 and end >= shot_seconds - 0.1 for start, end in runs):
            whole.append(picture.subject)
        else:
            idled.extend((start, f"From {start:.1f} s to {end:.1f} s, {labels[picture.subject]} stands where they are, "
                                 f"{idling(picture.subject)[0]}.") for start, end in runs)
    # With idle stretches, clips and stretches in time order, a clip first at the same start. Without, the clips keep the
    # order of their spans, so a segment can follow a later span's start.
    timeline: list[Said] = [("animation", sentence) for _, sentence in (sorted(acted + idled, key=lambda entry: entry[0]) if idled else acted)]
    groups: dict[str, list[str]] = {}
    for subject in whole:
        groups.setdefault(idling(subject)[1], []).append(labels[subject])
    idle = [f"{' and '.join(group)} {'stands' if len(group) == 1 else 'stand'} where they are through the whole shot, {words}."
            for words, group in groups.items()]
    still = [labels[picture.subject] for picture in actors if picture.subject not in moving and not ambient.get(picture.subject)]
    # Where the scene turns a head (`gazeCues`). The control videos carry the turn; the words say it is a look.
    for subject in scene["subjects"]:
        for cue in subject.get("gazeCues") or []:
            watched = "the floor" if cue["at"] == "floor" else labels.get(names.get(cue["at"]["subjectId"], ""))
            if subject.get("name") in labels and watched and cue["startFrame"] < duration:
                does = "'s head is lowered, their eyes on the floor" if cue["at"] == "floor" else f"'s head is turned to {watched}, their eyes on them"
                timeline.append(("animation", f"From {_seconds(cue['startFrame'], fps)} to {_seconds(min(cue['endFrame'], duration), fps)}, "
                                              f"{labels[subject['name']]}{does}."))
    if "body_timing" in delegated:
        timeline, still, idle = [], [], []
    if previz == "motion" and actors:
        timeline.append(("animation", "Through the whole shot, each person's body performs what their gray figure in <Video 1> does, moment by moment."))
    timeline.extend(("acting", f"Through the whole shot, {labels[subject]}'s face performs what {video} shows, moment by moment.")
                    for subject, video in performed.items())
    for subject in scene["subjects"]:
        label = labels.get(subject.get("name", ""))
        if label and subject.get("face"):
            timeline.extend(("acting", sentence) for sentence in EXPRESSION_TEXT[expression](subject["face"], fps, label))
    timeline.extend(("director", f"From {start:.1f} s to {end:.1f} s, {_after_when(told(text, labels))}") for start, end, text in sorted(brief.beats))
    for line in sorted(lines, key=lambda line: line.at):
        speaker = speakers[line.subject]
        said = f" {line.delivery}" if line.delivery else ""
        timeline.append(("voice", f"At {line.at:.1f} s, {labels[line.subject]} ({speaker}) says{said}: <d>[{line.language}] {line.text}</d>"))
    # The depth control alone does not make an object appear (2026-12-08, measured), so the text names each one.
    where = labels["room"] if room else "the scene"
    objects = [f"{'An' if subject['name'][:1].lower() in 'aeiou' else 'A'} {subject['name'].lower()} stands in {where} and does not move."
               for subject in scene["subjects"] if subject.get("kind") == "object" and subject.get("name")]
    first_seen = " ".join(f"{labels[picture.subject]} is {picture.description}." for picture in actors)
    for picture in actors:
        for start, end, *profile in (back or {}).get(picture.subject, []):
            when = "for the whole shot" if start < 0.05 and end > shot_seconds - 0.05 else f"from {start:.1f} s to {end:.1f} s"
            seen = (f"stands side-on to the camera {when}, facing the {profile[0]} side of the picture: the camera sees their face in profile."
                    if any(profile) else f"has their back to the camera {when}: the camera sees the back of their head and body, not their face.")
            timeline.append(("previs", f"{labels[picture.subject]} {seen}"))
    description: list[Said] = [
        ("cast", f"[Shot 1] {first_seen}"), *(("previs", sentence) for sentence in objects), *timeline,
        *([("animation", f"{' and '.join(still)} {'stays' if len(still) == 1 else 'stay'} in place.")] if still else []),
        *(("animation", sentence) for sentence in idle),
        ("house", "Arms, hands and fingers move naturally and the people shift their weight as real people do."),
        *((owner, told(text, labels)) for owner, text in brief.look),
        *([("previs", f"The scene stays inside {labels['room']}.")] if room else [])]

    return {
        "subject_definitions": [("cast", sentence) for sentence in definitions],
        "summary": [("previs", summary)],
        "retention_analysis": [("cast", sentence) for sentence in retention],
        "detailed_description": description,
        "overall_soundscape": [("voice" if lines or voiced else "house", "Quiet indoor room tone with soft footsteps and clothing rustle, "
        + ("" if lines or voiced else "with no speech, ")
        + "".join(f"with the voice of {labels[subject]} from {audio}, " for subject, audio in voiced.items())
        + "".join(f"with {labels[subject]} speaking in the voice of {audio}, " for subject, audio in timbres.items())
        + "continuing throughout the video."), *((owner, told(text, labels)) for owner, text in brief.sound)],
        "non_diegetic_music": [("house", "N/A")],
        **({"Correction": [("cleanup", told(note, labels)) for note in brief.notes]} if brief.notes else {}),
    }


def sheet(request: dict) -> dict:
    """The prompt of a shot before it is rendered. `request` is {scene, manifest, cast, recipe}: the manifest needs only
    the cameras' people, and `recipe` is the runner's options."""
    parser = argparse.ArgumentParser()
    add_prompt_arguments(parser)
    parser.add_argument("--control", action="append", default=[])
    args, _ = parser.parse_known_args(request["recipe"])
    cast = [CastPicture(**picture) for picture in request["cast"]]
    parts = shot_parts(request["scene"], request["manifest"], cast, **prompt_options(args, [control.split(":")[0] for control in args.control]))
    return {"prompt": joined(parts), "sections": [{"name": name, "said": [{"owner": owner, "text": text} for owner, text in said]}
                                                    for name, said in parts.items()]}


if __name__ == "__main__":
    # python h3_prompt.py REQUEST.json: the editor's prompt sheet, on stdout.
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(sheet(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))), ensure_ascii=False))
