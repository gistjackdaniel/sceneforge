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
sentence that names it, because the controls give its shape but not what it is. A reference video, when given, is a weak reference for the camera path and where people stand only.
A performance video (`performance_mask.py`) is a second kind of reference: the actor's definition says that the
expressions come from it, as the guide's "whose walking motion comes from <Video 1>" does for a body, and its
retention line is an `attribute_transfer`.
`back_spans` reads from the bundle manifest when each actor shows the back to the camera. The prompt can say so,
because the depth and pose control videos do not tell the front of a body from its back.

A signal goes in by one path. `delegated` names the signals that the control videos carry, and the prompt leaves those
out, so the text does not compete with the proxy.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# OpenPose COCO-18 (left, right) shoulders and hips. A person who faces the camera has the left joint on the image's right.
FACING_PAIRS = ((5, 2), (11, 8))
# A pair narrower than this share of the image width is side-on and does not vote.
FACING_MIN_WIDTH = 0.02
# The signal that each control channel carries, from the condition contract of the H3 adapter plan.
CHANNEL_CARRIES = {"depth": "camera", "depth_background": "camera", "pose": "body_timing", "pose_visible": "body_timing"}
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


@dataclass(frozen=True)
class CastPicture:
    """One `<Picture N>`: an actor of the shot (its `subjects[].name`) or the room."""

    subject: str
    file: str
    description: str  # "the woman in the teal t-shirt and dark jeans"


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


def _seconds(frame: float, fps: float) -> str:
    return f"{frame / fps:.1f} s"


def _action(prompt: str, label: str) -> str:
    """Kimodo prompts start with "A person"; the sentence takes the subject label instead."""
    text = prompt.strip().rstrip(".")
    for opening in ("A person ", "a person ", "The person "):
        if text.startswith(opening):
            return f"{label} {text[len(opening):]}"
    return f"{label}: {text}"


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


def reference_prompt(scene: dict, cast: list[CastPicture], has_video: bool, back: dict[str, list[tuple[float, float]]] | None = None,
                     delegated: frozenset[str] = frozenset(), expression: str = "named", lines: tuple[Line, ...] = (),
                     performances: tuple[str, ...] = ()) -> str:
    """`back` maps a subject name to the (start, end) seconds where that actor shows the back to the camera.

    `delegated` holds values of `CHANNEL_CARRIES`. With `camera` the prompt drops the camera clause. With `body_timing`
    it drops the timed actions and who stays in place. `expression` is a key of `EXPRESSION_TEXT`. `lines` are the
    spoken lines; a speaker gets its `(Sn)` ID in the order the speakers first talk. `performances` names the actors
    whose face follows a performance video, in the order of those videos, which are numbered after the previz video.
    """
    labels = {picture.subject: f"<Subject {index}>" for index, picture in enumerate(cast, 1)}
    room = next((picture for picture in cast if picture.subject == "room"), None)
    actors = [picture for picture in cast if picture.subject != "room"]
    for subject in performances:
        if subject not in labels or subject == "room":
            raise ValueError(f"A performance names {subject!r}, who is not an actor of the cast.")
    performed = {subject: f"<Video {index}>" for index, subject in enumerate(performances, 2 if has_video else 1)}
    fps = scene["time"]["fps"]
    duration = scene["time"]["durationFrames"]
    names = {subject["id"]: subject["name"] for subject in scene["subjects"]}
    head = next(revision for revision in scene["revisions"] if revision["id"] == scene["headRevisionId"])
    sources = scene.get("motionSources", {})

    definitions = [f"{labels[picture.subject]} is {picture.description}, whose appearance comes from <Picture {index}>"
                   + (f" and whose facial expressions, lip movement and head movement come from {performed[picture.subject]}"
                      if picture.subject in performed else "") + "."
                   for index, picture in enumerate(cast, 1) if picture.subject != "room"]
    if room:
        definitions.append(f"{labels['room']} is {room.description}, whose look comes from <Picture {cast.index(room) + 1}>.")

    people = " and ".join(labels[picture.subject] for picture in actors)
    place = f" in {labels['room']}" if room else ""
    summary = (f"[reference generation] One continuous {duration / fps:.0f}-second shot{place}: {people} move with natural, "
               "weighted body motion" + ("." if "camera" in delegated else " while the camera moves along a set path."))
    if has_video:
        summary += " The camera path and where each person stands come from <Video 1>."

    retention = [f"{labels[picture.subject]} (appears in [Shot 1]): fully_preserved - face, hairstyle, body shape and clothing."
                 for picture in actors]
    if room:
        retention.append(f"{labels['room']} (appears in [Shot 1]): partially_preserved - materials, colors and lighting; "
                         "the furniture layout follows the shot.")
    if has_video:
        retention.append("<Video 1> (camera movement and subject positions): weak_reference - only the camera path and where "
                         "the people stand; its gray untextured look and stiff movement are not kept.")
    retention.extend(f"{video} (facial performance of {labels[subject]}): attribute_transfer - the expressions, the movement "
                     "of the lips, eyes and brows, and the head turns, each at its own time; its gray clay look, black "
                     "background and close framing are not kept." for subject, video in performed.items())

    timeline = []
    for span in sorted(head.get("motionSpans", []), key=lambda span: span["startFrame"]):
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
            timeline.append(f"From {_seconds(start, fps)} to {_seconds(end, fps)}, {_action(segment['prompt'], label)}.")
            start = end
        if start < limit:
            timeline[-1] = timeline[-1][:-1] + ", then holds still."
    moving = {names.get(span["subjectId"]) for span in head.get("motionSpans", [])}
    still = [labels[picture.subject] for picture in actors if picture.subject not in moving]
    if "body_timing" in delegated:
        timeline, still = [], []
    timeline.extend(f"Through the whole shot, {labels[subject]}'s face performs what {video} shows, moment by moment."
                    for subject, video in performed.items())
    for subject in scene["subjects"]:
        label = labels.get(subject.get("name", ""))
        if label and subject.get("face"):
            timeline.extend(EXPRESSION_TEXT[expression](subject["face"], fps, label))
    speakers: dict[str, str] = {}
    for line in sorted(lines, key=lambda line: line.at):
        if line.subject not in labels or line.subject == "room":
            raise ValueError(f"A line names {line.subject!r}, who is not an actor of the cast.")
        speaker = speakers.setdefault(line.subject, f"S{len(speakers) + 1}")
        said = f" {line.delivery}" if line.delivery else ""
        timeline.append(f"At {line.at:.1f} s, {labels[line.subject]} ({speaker}) says{said}: <d>[{line.language}] {line.text}</d>")
    # The depth control alone does not make an object appear (2026-12-08, measured), so the text names each one.
    where = labels["room"] if room else "the scene"
    objects = [f"{'An' if subject['name'][:1].lower() in 'aeiou' else 'A'} {subject['name'].lower()} stands in {where} and does not move."
               for subject in scene["subjects"] if subject.get("kind") == "object" and subject.get("name")]
    first_seen = " ".join(f"{labels[picture.subject]} is {picture.description}." for picture in actors)
    shot_seconds = duration / fps
    for picture in actors:
        for start, end in (back or {}).get(picture.subject, []):
            when = "for the whole shot" if start < 0.05 and end > shot_seconds - 0.05 else f"from {start:.1f} s to {end:.1f} s"
            timeline.append(f"{labels[picture.subject]} has their back to the camera {when}: the camera sees the back of their "
                            "head and body, not their face.")
    description = " ".join([
        f"[Shot 1] {first_seen}", *objects, *timeline, *([f"{' and '.join(still)} stays in place."] if still else []),
        "Arms, hands and fingers move naturally and the people shift their weight as real people do.",
        *([f"The scene stays inside {labels['room']}."] if room else [])])

    return "\n".join([
        "subject_definitions: " + " ".join(definitions),
        "summary: " + summary,
        "retention_analysis: " + " ".join(retention),
        "detailed_description: " + description,
        "overall_soundscape: Quiet indoor room tone with soft footsteps and clothing rustle, "
        + ("" if lines else "with no speech, ") + "continuing throughout the video.",
        "non_diegetic_music: N/A",
    ])
