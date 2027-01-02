"""Render a condition bundle with a video API backend. (Edit preservation direction P2, 2026-12-20)

The scene state is the source and the model is a swappable renderer. An API backend gets the bundle's preview render
(`rgb`, the frames the world view showed) as the video to restyle, and the cast's pictures as references. It returns a
clip that is fitted back to the bundle's size, frame rate and frame count, so `edit_locality.py` can composite and
measure it against an anchor of any backend.

Backends:

- `muse-video-2`: Meta Muse Video 2 on Meta's Model API (https://dev.meta.ai/docs/muse-video). Files go up with
  `POST /v1/files`, the job is `POST /v1/videos`, polled with `GET /v1/videos/{id}` and downloaded from
  `GET /v1/videos/{id}/content`. Input and output are 24 fps at one of six 720p sizes. Needs `META_API_KEY`;
  `META_API_BASE` overrides `https://api.meta.ai/v1`.
- `kling-o1-edit`: Kling O1 Edit on fal (`fal-ai/kling-video/o1/video-to-video/edit`). Takes 3 to 10.05 s of 24 to 60 fps
  video and at most 4 reference pictures. Needs the `fal-client` package and `FAL_KEY`.

Neither takes a mask or the depth and pose channels, so an edit on them goes the paste way (`edit_job.py --render api`).
Neither promises to keep the source's timing frame for frame; the edit receipt measures what came back.

The clip is written at `--out` and its record (backend, prompt, request id, how frames were fitted) beside it as
`<out>.json`. The raw download is kept as `<out stem>-raw.mp4`.

    python api_render.py --backend muse-video-2 --bundle shot-h3-ref2va-conditions.tar --cast cast.json --out clip.mp4
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
from h3_prompt import Brief, read_brief, told  # noqa: E402

RESTYLE = ("Restyle {video} into photoreal live-action footage; do not continue it. Keep {video_own} camera move, framing, "
           "and each person's place, movement and timing.")
# AuraWorld's proxy wording (prompts/generation/video-fragments.json): the preview's look is a placeholder to replace.
PLACEHOLDER = ("{video_own_cap} flat colours, plain shapes and mannequin bodies are placeholders: draw real surfaces and people "
               "in their place, not textured copies of them.")


@dataclass(frozen=True)
class Placement:
    """How a bundle frame maps onto a backend frame: scaled by `scale` to cover it, then cropped at the offset."""
    width: int
    height: int
    scale: float
    offset_x: int
    offset_y: int


def cover(source: tuple[int, int], target: tuple[int, int]) -> Placement:
    """Scale (width, height) `source` to cover `target` and centre-crop, as the Muse guide prepares a near size."""
    scale = max(target[0] / source[0], target[1] / source[1])
    scaled = (round(source[0] * scale), round(source[1] * scale))
    return Placement(target[0], target[1], scale, (scaled[0] - target[0]) // 2, (scaled[1] - target[1]) // 2)


def resize(frame: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    from PIL import Image

    if (frame.shape[1], frame.shape[0]) == size:
        return frame
    return np.asarray(Image.fromarray(frame).resize(size, Image.Resampling.LANCZOS))


def to_backend(frames: np.ndarray, placement: Placement) -> np.ndarray:
    scaled = (round(frames.shape[2] * placement.scale), round(frames.shape[1] * placement.scale))
    x, y = placement.offset_x, placement.offset_y
    return np.stack([resize(frame, scaled)[y:y + placement.height, x:x + placement.width] for frame in frames])


def from_backend(frames: np.ndarray, placement: Placement, source: tuple[int, int]) -> np.ndarray:
    """Backend frames put back on the bundle's (width, height) canvas. The cropped margins repeat the nearest edge."""
    covered = (round(placement.width / placement.scale), round(placement.height / placement.scale))
    left, top = round(placement.offset_x / placement.scale), round(placement.offset_y / placement.scale)
    out = []
    for frame in frames:
        frame = resize(frame[:placement.height, :placement.width], covered)[:source[1], :source[0]]
        pad = ((top, max(0, source[1] - top - frame.shape[0])), (left, max(0, source[0] - left - frame.shape[1])), (0, 0))
        out.append(np.pad(frame, pad, mode="edge")[:source[1], :source[0]])
    return np.stack(out)


def retime(frames: np.ndarray, fps: float, target_fps: float, count: int) -> np.ndarray:
    """`count` frames at `target_fps`, each the source frame nearest its time. A short clip holds its last frame."""
    return frames[[min(round(index * fps / target_fps), len(frames) - 1) for index in range(count)]]


def references(cast: list[dict], limit: int) -> list[dict]:
    """The cast's pictures to send, actors first and the room last, each subject's first picture before its others."""
    actors = [entry for entry in cast if entry["subject"] != "room"]
    firsts = list({entry["subject"]: entry for entry in reversed(actors)}.values())[::-1]
    ordered = firsts + [entry for entry in actors if entry not in firsts] + [entry for entry in cast if entry["subject"] == "room"]
    if len(ordered) > limit:
        room = [entry for entry in ordered if entry["subject"] == "room"]
        ordered = [entry for entry in ordered if entry["subject"] != "room"][:limit - len(room[:1])] + room[:1]
    return ordered


def crew_lines(pictures: list[dict], brief: Brief, correction: str | None) -> list[str]:
    """What the director and the crew decided (`h3_prompt.Brief`), with people by their names as the pictures' lines give them."""
    names = {picture["subject"]: picture["subject"] for picture in pictures}
    lines = [f"From {start:.1f} s to {end:.1f} s, {told(text, names)}" for start, end, text in sorted(brief.beats)]
    lines.extend(told(text, names) for _, text in brief.look)
    if brief.notes or correction:
        lines.append("Correction: " + " ".join(told(text, names) for text in (*brief.notes, *([correction] if correction else []))))
    return lines


def prompt(pictures: list[dict], video: str, video_own: str, correction: str | None = None, brief: Brief = Brief()) -> str:
    """The restyle prompt. A picture gives a person's look only; where they are and how they move follow the video.
    `correction` is the review loop's (`clip_review.py`), the prompt's last line. These backends make no sound, so the
    brief's sound and lines stay out."""
    lines = [RESTYLE.format(video=video, video_own=video_own), PLACEHOLDER.format(video_own_cap=video_own[:1].upper() + video_own[1:])]
    for index, picture in enumerate(pictures, 1):
        if picture["subject"] == "room":
            lines.append(f"The place is {picture['description']}, as in @Image{index}.")
        else:
            seen = f" seen from the {picture['view']}" if picture.get("view") else ""
            lines.append(f"{picture['subject']} is {picture['description']}, who looks as in @Image{index}{seen}; "
                         f"where {picture['subject']} is and how they move follow {video}.")
    return " ".join([*lines, *crew_lines(pictures, brief, correction)])


def write_mp4(path: Path, frames: np.ndarray, fps: float) -> None:
    from run_h3_ref2va import write_mp4 as write

    write(path, frames, round(fps))


def read_mp4(path: Path) -> tuple[np.ndarray, float]:
    import av

    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        fps = float(stream.average_rate or stream.guessed_rate or 24)
        return np.stack([frame.to_ndarray(format="rgb24") for frame in container.decode(video=0)]), fps


class BackendError(RuntimeError):
    """A refusal or failure of the backend, written for the lab log and the job's message."""


# Meta Muse Video 2 -------------------------------------------------------------------------------------------------

MUSE_SIZES = {"16:9": (1280, 720), "9:16": (720, 1280), "4:3": (960, 720), "3:4": (720, 960), "1:1": (720, 720), "21:9": (1680, 720)}
MUSE_FPS = 24
MUSE_SECONDS = (4, 30)


def muse_ratio(width: int, height: int) -> str:
    return min(MUSE_SIZES, key=lambda ratio: abs(math.log((width / height) / (MUSE_SIZES[ratio][0] / MUSE_SIZES[ratio][1]))))


class MuseVideo2:
    name = "muse-video-2"
    model = "muse-video-2.0"
    max_pictures = 20

    def __init__(self, base: str | None = None, key: str | None = None, poll_seconds: float = 15, timeout_seconds: float = 1800):
        self.base = (base or os.environ.get("META_API_BASE") or "https://api.meta.ai/v1").rstrip("/")
        self.key = key if key is not None else os.environ.get("META_API_KEY", "")
        self.poll_seconds, self.timeout_seconds = poll_seconds, timeout_seconds

    def unavailable(self) -> str | None:
        return None if self.key else "META_API_KEY가 없어 Muse Video 2를 쓸 수 없습니다."

    def placement(self, width: int, height: int) -> Placement:
        return cover((width, height), MUSE_SIZES[muse_ratio(width, height)])

    def fps(self, bundle_fps: float) -> float:
        return MUSE_FPS

    def check(self, seconds: float) -> None:
        if not MUSE_SECONDS[0] <= seconds <= MUSE_SECONDS[1]:
            raise BackendError(f"Muse Video 2는 {MUSE_SECONDS[0]}–{MUSE_SECONDS[1]}초 영상을 받습니다. 이 샷은 {seconds:.2f}초입니다.")

    def _request(self, method: str, path: str, body: bytes | None = None, content_type: str | None = None) -> bytes:
        headers = {"Authorization": f"Bearer {self.key}"}
        if content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(f"{self.base}{path}", data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            raise BackendError(f"Muse API {method} {path}: {error.code} {error.read()[:500].decode('utf-8', 'replace')}") from error

    def _json(self, method: str, path: str, value: dict | None = None) -> dict:
        body = json.dumps(value).encode() if value is not None else None
        return json.loads(self._request(method, path, body, "application/json" if body is not None else None))

    def upload(self, path: Path, mime: str) -> str:
        """`POST /files` as multipart, the file part last. Returns the file id."""
        boundary = uuid.uuid4().hex
        head = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\nuser_data\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{path.name}\"\r\n"
                f"Content-Type: {mime}\r\n\r\n").encode()
        body = head + path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
        return json.loads(self._request("POST", "/files", body, f"multipart/form-data; boundary={boundary}"))["id"]

    def render(self, video: Path, seconds: float, pictures: list[dict], placement: Placement, seed: int, out: Path,
               correction: str | None = None, brief: Brief = Brief()) -> dict:
        text = prompt(pictures, "@Video1", "@Video1's", correction, brief)
        video_id = self.upload(video, "video/mp4")
        images = [{"file_id": self.upload(Path(picture["file"]), mime(picture["file"]))} for picture in pictures]
        ratio = next(name for name, size in MUSE_SIZES.items() if size == (placement.width, placement.height))
        job = self._json("POST", "/videos", {
            "model": self.model, "prompt": text, "reference_videos": [{"file_id": video_id}], "reference_images": images,
            "duration": math.ceil(seconds - 1e-6), "ratio": ratio, "resolution": "720p",
        })
        deadline = time.monotonic() + self.timeout_seconds
        while job.get("status") not in ("completed", "failed"):
            if time.monotonic() > deadline:
                raise BackendError(f"Muse 작업 {job.get('id')}이 {self.timeout_seconds:.0f}초 안에 끝나지 않았습니다.")
            time.sleep(self.poll_seconds)
            job = self._json("GET", f"/videos/{job['id']}")
        if job["status"] == "failed":
            raise BackendError(f"Muse 작업 {job['id']}이 실패했습니다: {json.dumps(job.get('error'), ensure_ascii=False)}")
        out.write_bytes(self._request("GET", f"/videos/{job['id']}/content"))
        return {"request_id": job["id"], "prompt": text, "ratio": ratio}


# Kling O1 Edit on fal ----------------------------------------------------------------------------------------------

KLING_SECONDS = (3, 10.05)
KLING_FPS = (24, 60)
KLING_SIDE = (720, 2160)


class KlingO1Edit:
    name = "kling-o1-edit"
    model = "fal-ai/kling-video/o1/video-to-video/edit"
    max_pictures = 4

    def unavailable(self) -> str | None:
        if not os.environ.get("FAL_KEY"):
            return "FAL_KEY가 없어 Kling O1을 쓸 수 없습니다."
        try:
            import fal_client  # noqa: F401
        except ImportError:
            return "fal-client 패키지가 없어 Kling O1을 쓸 수 없습니다. pip install fal-client"
        return None

    def placement(self, width: int, height: int) -> Placement:
        # Kept at the bundle's size when it fits, else scaled into the accepted sides.
        scale = max(1.0, KLING_SIDE[0] / min(width, height))
        scale = min(scale, KLING_SIDE[1] / max(width, height))
        return Placement(round(width * scale), round(height * scale), scale, 0, 0)

    def fps(self, bundle_fps: float) -> float:
        return min(max(bundle_fps, KLING_FPS[0]), KLING_FPS[1])

    def check(self, seconds: float) -> None:
        if not KLING_SECONDS[0] <= seconds <= KLING_SECONDS[1]:
            raise BackendError(f"Kling O1 Edit은 {KLING_SECONDS[0]}–{KLING_SECONDS[1]}초 영상을 받습니다. 이 샷은 {seconds:.2f}초입니다.")

    def render(self, video: Path, seconds: float, pictures: list[dict], placement: Placement, seed: int, out: Path,
               correction: str | None = None, brief: Brief = Brief()) -> dict:
        import fal_client

        text = prompt(pictures, "the input video", "its", correction, brief)
        result = fal_client.subscribe(self.model, arguments={
            "prompt": text, "video_url": fal_client.upload_file(str(video)),
            "image_urls": [fal_client.upload_file(picture["file"]) for picture in pictures], "keep_audio": False,
        })
        url = result["video"]["url"]
        with urllib.request.urlopen(url, timeout=300) as response:
            out.write_bytes(response.read())
        return {"request_id": result.get("request_id"), "prompt": text, "video_url": url}


BACKENDS = {backend.name: backend for backend in (MuseVideo2, KlingO1Edit)}


def mime(file: str) -> str:
    return {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(Path(file).suffix.lower(), "application/octet-stream")


def render(backend, bundle: Bundle, cast: list[dict], out: Path, seed: int = 0, correction: str | None = None) -> dict:
    """Restyles the bundle's preview render with `backend` and writes the fitted clip at `out`. Returns the record."""
    cameras = bundle.manifest["cameras"]
    fps = float(bundle.manifest["fps"])
    frames = np.stack([bundle.image("rgb", index) for index in range(len(cameras))])
    source = (frames.shape[2], frames.shape[1])
    seconds = len(frames) / fps
    backend.check(seconds)
    placement = backend.placement(*source)
    send_fps = backend.fps(fps)
    driving = to_backend(retime(frames, fps, send_fps, round(seconds * send_fps)), placement)
    out.parent.mkdir(parents=True, exist_ok=True)
    driving_path = out.with_name(f"{out.stem}-driving.mp4")
    write_mp4(driving_path, driving, send_fps)
    pictures = references(cast, backend.max_pictures)
    raw = out.with_name(f"{out.stem}-raw.mp4")
    sent = backend.render(driving_path, seconds, pictures, placement, seed, raw, correction, read_brief(bundle.manifest))
    returned, returned_fps = read_mp4(raw)
    if returned.shape[1:3] != (placement.height, placement.width):
        returned = np.stack([resize(frame, (placement.width, placement.height)) for frame in returned])
    fitted = from_backend(retime(returned, returned_fps, fps, len(frames)), placement, source)
    write_mp4(out, fitted, fps)
    record = {"backend": backend.name, "model": backend.model, "seed": seed, **sent, "pictures": [picture["file"] for picture in pictures],
              "placement": asdict(placement), "frames": len(frames), "fps": fps, "sent_fps": send_fps,
              "returned_frames": len(returned), "returned_fps": returned_fps}
    out.with_suffix(".json").write_text(json.dumps(record, indent=1, ensure_ascii=False), encoding="utf-8")
    return record


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--backend", choices=sorted(BACKENDS), required=True)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--cast", type=Path, required=True, help="run_h3_ref2va.py --cast entries: subject, file, description, view?.")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--correction", help="clip_review.py's correction, appended to the prompt as `Correction: ...`.")
    parser.add_argument("--check", action="store_true", help="Only say whether the backend can run here, and exit 0 or 1.")
    args = parser.parse_args()
    backend = BACKENDS[args.backend]()
    if reason := backend.unavailable():
        raise SystemExit(reason)
    if args.check:
        return
    try:
        record = render(backend, Bundle(args.bundle), json.loads(args.cast.read_text(encoding="utf-8")), args.out, args.seed, args.correction)
    except BackendError as error:
        raise SystemExit(str(error)) from error
    print(json.dumps({"clip": str(args.out), "backend": record["backend"], "request_id": record.get("request_id")}), flush=True)


if __name__ == "__main__":
    main()
