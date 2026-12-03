"""MiniMax H3 reference-format prompts built from a shot record (the bundle's `scene.json`).

The format follows MiniMax's "Full-Reference Mode Rewrite Output Format Guide"
(huggingface.co/MiniMaxAI/MiniMax-H3, docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md): six `key: text` sections,
subjects defined from pictures, one retention line per reference, and the task type in brackets.

Appearance comes from the pictures. Body timing comes from the shot's Kimodo clips: each motion span becomes a timed
sentence. A reference video, when given, is a weak reference for the camera path and where people stand only.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CastPicture:
    """One `<Picture N>`: an actor of the shot (its `subjects[].name`) or the room."""

    subject: str
    file: str
    description: str  # "the woman in the teal t-shirt and dark jeans"


def _seconds(frame: float, fps: float) -> str:
    return f"{frame / fps:.1f} s"


def _action(prompt: str, label: str) -> str:
    """Kimodo prompts start with "A person"; the sentence takes the subject label instead."""
    text = prompt.strip().rstrip(".")
    for opening in ("A person ", "a person ", "The person "):
        if text.startswith(opening):
            return f"{label} {text[len(opening):]}"
    return f"{label}: {text}"


def reference_prompt(scene: dict, cast: list[CastPicture], has_video: bool) -> str:
    labels = {picture.subject: f"<Subject {index}>" for index, picture in enumerate(cast, 1)}
    room = next((picture for picture in cast if picture.subject == "room"), None)
    actors = [picture for picture in cast if picture.subject != "room"]
    fps = scene["time"]["fps"]
    duration = scene["time"]["durationFrames"]
    names = {subject["id"]: subject["name"] for subject in scene["subjects"]}
    head = next(revision for revision in scene["revisions"] if revision["id"] == scene["headRevisionId"])
    sources = scene.get("motionSources", {})

    definitions = [f"{labels[picture.subject]} is {picture.description}, whose appearance comes from <Picture {index}>."
                   for index, picture in enumerate(cast, 1) if picture.subject != "room"]
    if room:
        definitions.append(f"{labels['room']} is {room.description}, whose look comes from <Picture {cast.index(room) + 1}>.")

    people = " and ".join(labels[picture.subject] for picture in actors)
    place = f" in {labels['room']}" if room else ""
    summary = (f"[reference generation] One continuous {duration / fps:.0f}-second shot{place}: {people} move with natural, "
               "weighted body motion while the camera moves along a set path.")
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

    timeline = []
    for span in sorted(head.get("motionSpans", []), key=lambda span: span["startFrame"]):
        label = labels.get(names.get(span["subjectId"], ""))
        source = sources.get(span["sourceId"])
        if not label or not source:
            continue
        # A clip plays once at its own rate and then holds its last pose until the span ends.
        clip_frames = source["frameCount"] / source["fps"] * fps if source.get("frameCount") and source.get("fps") else span["endFrame"]
        end = min(span["endFrame"], duration, span["startFrame"] + clip_frames)
        timeline.append(f"From {_seconds(span['startFrame'], fps)} to {_seconds(end, fps)}, {_action(source['prompt'], label)}"
                        + (", then holds still." if end < min(span["endFrame"], duration) else "."))
    moving = {names.get(span["subjectId"]) for span in head.get("motionSpans", [])}
    still = [labels[picture.subject] for picture in actors if picture.subject not in moving]
    first_seen = " ".join(f"{labels[picture.subject]} is {picture.description}." for picture in actors)
    description = (f"[Shot 1] {first_seen} " + " ".join(timeline)
                   + (f" {' and '.join(still)} stays in place." if still else "")
                   + " Arms, hands and fingers move naturally and the people shift their weight as real people do."
                   + (f" The scene stays inside {labels['room']}." if room else ""))

    return "\n".join([
        "subject_definitions: " + " ".join(definitions),
        "summary: " + summary,
        "retention_analysis: " + " ".join(retention),
        "detailed_description: " + description,
        "overall_soundscape: Quiet indoor room tone with soft footsteps and clothing rustle, with no speech, continuing throughout the video.",
        "non_diegetic_music: N/A",
    ])
