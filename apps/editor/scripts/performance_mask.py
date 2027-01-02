"""A clay face video of an actor's take: the performance, without the actor's skin tone, clothes or room.

A video model follows the result as a performance reference. The design is the Emotion Control workflow's
(github.com/sirioberati/Emotion-Control-Open-Source-Workflow): a gray, glossy clay face on black, 512 px, with the
take's sound, where the eyes, lips and brows keep the take's own pixels. That workflow fits FLAME 2020 with SPECTRE,
and both are licensed for noncommercial research only. This script fits no face model. The surface is the per-pixel
normals that one of `ESTIMATORS` reads from the take, and the face regions come from MediaPipe's face landmarker
(Apache 2.0).

Three steps, with files between them:

- `frames`: the take's frames as PNGs for the landmarker, and `index.json`.
- `expression_landmarker.mjs DIR` reads them in Chrome and writes `landmarks.json` and `detected.json`.
- `render`: per frame, a window around the face, the normals of it, a clay shade of the normals, and the mix of
  `REGIONS`. Writes the video, a run record beside it, and the take's face track (`faceTrack.ts`), which
  `h3_prompt.py` turns into expression sentences. It reads only the three JSON files of DIR, not the PNGs.

    python performance_mask.py frames TAKE.mp4 DIR
    node expression_landmarker.mjs DIR
    python performance_mask.py render TAKE.mp4 DIR --out mask.mp4 [--surface sapiens2] [--sheet sheet.jpg]

The mask keeps the actor's face shape and the pixels of their eyes and mouth. It does not hide who they are.
`render` needs numpy, opencv and the estimator's runtime (setup_performance_mask.sh), and ffmpeg on the PATH.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

SIZE = 512  # The mask's side.
LANDMARKER_LONG_SIDE = 960
FACE_MARGIN = 1.35  # Crop side over the larger side of the landmarks' box.
CROP_SMOOTH_S = 0.25  # Gaussian sigma of the crop's path: landmark jitter goes, head travel stays.

# Clay shading in the mask's normal frame: x to the image's right, y up, z to the camera.
LIGHT = np.array([-0.35, 0.45, 0.82], dtype=np.float32)
LIGHT /= np.linalg.norm(LIGHT)
HALF = LIGHT + np.array([0, 0, 1], dtype=np.float32)  # Between the light and the camera.
HALF /= np.linalg.norm(HALF)
AMBIENT, DIFFUSE, SPECULAR, SHININESS = 0.16, 0.62, 0.38, 40.0


@dataclass(frozen=True)
class Region:
    """A closed loop of MediaPipe face landmarks. `clay` is the clay's share there; the rest is the take's own gray pixels."""
    name: str
    loop: tuple[int, ...]
    clay: float
    grow: float  # The loop grows by this share of the crop side, to take in lids and lip edges.
    feather: float  # Gaussian sigma of its edge, as a share of the crop side.


# The first region is the face. The others lie inside it and replace its share.
REGIONS = (
    Region("skin", (10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149,
                    150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109), 0.84, 0.0, 0.004),
    Region("lips", (61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185), 0.10, 0.006, 0.006),
    Region("right eye", (33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246), 0.10, 0.012, 0.006),
    Region("left eye", (263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466), 0.10, 0.012, 0.006),
    Region("right brow", (46, 53, 52, 65, 55, 107, 66, 105, 63, 70), 0.10, 0.006, 0.006),
    Region("left brow", (276, 283, 282, 295, 285, 336, 296, 334, 293, 300), 0.10, 0.006, 0.006),
)


def probe(take: Path) -> dict:
    """Width, height and frame rate of the take's video stream."""
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate",
                          "-of", "json", str(take)], capture_output=True, text=True, check=True).stdout
    stream = json.loads(out)["streams"][0]
    rate, _, base = stream["r_frame_rate"].partition("/")
    return {"width": stream["width"], "height": stream["height"], "fps": float(rate) / float(base or 1)}


def read_frames(take: Path, width: int, height: int):
    """The take's frames in order, (H, W, 3) uint8 RGB, one per coded frame."""
    with subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(take), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                          stdout=subprocess.PIPE) as decoder:
        while True:
            data = decoder.stdout.read(width * height * 3)
            if len(data) < width * height * 3:
                break
            yield np.frombuffer(data, np.uint8).reshape(height, width, 3)


def crop_track(points: list[np.ndarray | None], fps: float) -> np.ndarray:
    """(F, 3) center x, center y and side of the square around the face, in the units of `points`.

    A frame with no face takes its square from the frames around it. The path is smoothed over `CROP_SMOOTH_S`.
    """
    found = [index for index, face in enumerate(points) if face is not None]
    if not found:
        raise ValueError("No frame has a face.")
    boxes = np.array([[*(points[index].min(0) + points[index].max(0)) / 2, np.ptp(points[index], 0).max() * FACE_MARGIN] for index in found])
    track = np.stack([np.interp(np.arange(len(points)), found, boxes[:, column]) for column in range(3)], 1)
    sigma = CROP_SMOOTH_S * fps
    reach = int(np.ceil(3 * sigma))
    kernel = np.exp(-0.5 * (np.arange(-reach, reach + 1) / sigma) ** 2)
    padded = np.pad(track, ((reach, reach), (0, 0)), mode="edge")
    return np.stack([np.convolve(padded[:, column], kernel / kernel.sum(), mode="valid") for column in range(3)], 1)


def window(frame: np.ndarray, center_x: float, center_y: float, side: float, width: int, height: int) -> np.ndarray:
    """The part of the frame `side` wide around the center, scaled to `width` by `height`, black where it leaves the frame.

    Its middle `width` rows are the mask's square. Rows above and below are context for an estimator that reads a portrait.
    """
    import cv2

    scale = width / side
    matrix = np.array([[scale, 0, width / 2 - center_x * scale], [0, scale, height / 2 - center_y * scale]], dtype=np.float32)
    return cv2.warpAffine(frame, matrix, (width, height), flags=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)


def middle(image: np.ndarray) -> np.ndarray:
    """The mask's square of a window, or of a map as large as the window, scaled to SIZE."""
    import cv2

    top = (image.shape[0] - image.shape[1]) // 2
    square = image[top:top + image.shape[1]]
    return square if square.shape[0] == SIZE else cv2.resize(square, (SIZE, SIZE), interpolation=cv2.INTER_AREA)


def clay(normal: np.ndarray) -> np.ndarray:
    """(H, W) brightness from 0 to 1 of glossy gray clay with the surface `normal` (H, W, 3), lit from the upper left."""
    diffuse = np.clip(normal @ LIGHT, 0, 1)
    highlight = np.clip(normal @ HALF, 0, 1) ** SHININESS
    return np.clip(AMBIENT + DIFFUSE * diffuse + SPECULAR * highlight, 0, 1)


def region_weights(points: np.ndarray) -> list[np.ndarray]:
    """(H, W) weight from 0 to 1 of each of `REGIONS`, from the face landmarks in crop pixels."""
    import cv2

    weights = []
    for region in REGIONS:
        weight = np.zeros((SIZE, SIZE), np.float32)
        cv2.fillPoly(weight, [np.round(points[list(region.loop)]).astype(np.int32)], 1.0)
        if region.grow:
            reach = max(1, round(region.grow * SIZE))
            weight = cv2.dilate(weight, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * reach + 1, 2 * reach + 1)))
        weights.append(cv2.GaussianBlur(weight, (0, 0), region.feather * SIZE))
    return weights


def mask_frame(gray: np.ndarray, shade: np.ndarray, weights: list[np.ndarray]) -> np.ndarray:
    """(H, W) uint8. Clay and the take's `gray` (0 to 1) mixed by each region's share inside the face, black elsewhere."""
    share = np.full_like(shade, REGIONS[0].clay)
    for region, weight in zip(REGIONS[1:], weights[1:]):
        share = share * (1 - weight) + region.clay * weight
    mixed = share * shade + (1 - share) * gray
    return np.round(np.clip(mixed * weights[0], 0, 1) * 255).astype(np.uint8)


def face_track(detected: list[dict | None], fps: float) -> dict:
    """The take's blendshapes as a face track (`faceTrack.ts`). A frame with no face holds the last weights."""
    channels = sorted({name for scores in detected if scores for name in scores} - {"_neutral"})
    samples, held = [], dict.fromkeys(channels, 0.0)
    for scores in detected:
        held = scores or held
        samples.append([round(min(1.0, max(0.0, held.get(channel, 0.0))), 3) for channel in channels])
    return {"fps": fps, "startFrame": 0, "channels": channels, "samples": samples}


class Surface(Protocol):
    """A loaded estimator. It reads a `width` by `height` RGB window and returns unit normals in the mask's frame."""
    width: int
    height: int
    device: str
    weights: Path  # The file the run record hashes.

    def __call__(self, image: np.ndarray) -> np.ndarray: ...


class Sapiens2:
    """Sapiens2's normal model (Meta, ICLR 2026) through transformers. It reads a 768 by 1024 portrait.

    Its normals are already in the mask's frame: per axis they correlate 0.97, 0.82 and 0.88 with DAViD's inside the face.
    """

    def __init__(self, model: Path, device: str):
        import torch
        from transformers import Sapiens2ForNormalEstimation

        if device == "cuda" and not torch.cuda.is_available():
            raise SystemExit("torch sees no CUDA device. Fix the runtime or pass --device cpu.")
        reads = json.loads((model / "preprocessor_config.json").read_text())
        self.width, self.height = reads["size"]["width"], reads["size"]["height"]
        self.device, self.weights = device, model / "model.safetensors"
        # Half precision on the GPU. float16, because RTX 20 cards run it and float32 gives the same mask.
        self.dtype = torch.float16 if device == "cuda" else torch.float32
        self.mean = torch.tensor(reads["image_mean"], device=device).view(1, 3, 1, 1)
        self.std = torch.tensor(reads["image_std"], device=device).view(1, 3, 1, 1)
        self.model = Sapiens2ForNormalEstimation.from_pretrained(model, local_files_only=True, dtype=self.dtype).to(device).eval()

    def __call__(self, image: np.ndarray) -> np.ndarray:
        import torch

        pixels = torch.from_numpy(image).to(self.device).permute(2, 0, 1)[None].float() / 255
        with torch.inference_mode():
            normal = self.model(pixel_values=((pixels - self.mean) / self.std).to(self.dtype)).normals[0].float()
            normal = torch.nn.functional.normalize(normal, dim=0).permute(1, 2, 0)
        return normal.cpu().numpy()


class David:
    """DAViD's multi-task model (Microsoft, ICCV 2025) through onnxruntime. It reads a SIZE square."""
    width = height = SIZE
    providers = {"cuda": "CUDAExecutionProvider", "cpu": "CPUExecutionProvider"}

    def __init__(self, model: Path, device: str):
        import onnxruntime

        if device == "cuda" and hasattr(onnxruntime, "preload_dlls"):
            onnxruntime.preload_dlls()  # CUDA and cuDNN from the nvidia wheels of setup_performance_mask.sh.
        self.session = onnxruntime.InferenceSession(str(model), providers=[self.providers[device]])
        # onnxruntime otherwise reruns a failed GPU call on the CPU and says so only in a warning.
        self.session.disable_fallback()
        if self.session.get_providers()[0] != self.providers[device]:
            raise SystemExit(f"onnxruntime loaded {self.session.get_providers()[0]}, not {self.providers[device]}. Fix the runtime or pass --device cpu.")
        self.device, self.weights, self.input = device, model, self.session.get_inputs()[0].name

    def __call__(self, image: np.ndarray) -> np.ndarray:
        pixels = (image[..., ::-1].astype(np.float32) / 255).transpose(2, 0, 1)[None]  # The model reads BGR from 0 to 1.
        normal = self.session.run(None, {self.input: pixels})[1][0].transpose(1, 2, 0)
        return normal / (np.linalg.norm(normal, axis=-1, keepdims=True) + 1e-8)


@dataclass(frozen=True)
class Estimator:
    """A model that reads a person's surface normals from one image."""
    surface: type[Surface]
    weights: str  # Its default weights under .local/face. setup_performance_mask.sh puts them there.
    source: str
    license: str


ESTIMATORS = {
    "sapiens2": Estimator(Sapiens2, "sapiens2/normal-1b", "huggingface.co/facebook/sapiens2-normal-<size>",
                          "Sapiens2 License (github.com/facebookresearch/sapiens2, LICENSE.md)"),
    "david": Estimator(David, "david/multi-task-model-vitl16_384.onnx",
                       "facesyntheticspubwedata.z6.web.core.windows.net/iccv-2025/models/multi-task-model-vitl16_384.onnx",
                       "MIT (github.com/microsoft/DAViD, LICENSE-MIT.txt)"),
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for block in iter(lambda: file.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def write_frames(take: Path, folder: Path) -> dict:
    (folder / "frames").mkdir(parents=True, exist_ok=True)
    for stale in (folder / "frames").glob("*.png"):
        stale.unlink()
    long_side = f"min({LANDMARKER_LONG_SIDE},max(iw,ih))"
    scale = f"scale='if(gte(iw,ih),{long_side},-2)':'if(gte(iw,ih),-2,{long_side})':flags=area"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(take), "-fps_mode", "passthrough", "-vf", scale, "-start_number", "0",
                    str(folder / "frames" / "%05d.png")], check=True)
    files = sorted(path.name for path in (folder / "frames").glob("*.png"))
    index = {"take": str(take), "sha256": sha256(take), **probe(take),
             "crops": [{"file": f"frames/{name}", "frame": frame} for frame, name in enumerate(files)]}
    (folder / "index.json").write_text(json.dumps(index))
    return index


def render(take: Path, folder: Path, out: Path, estimator: str, model: Path, device: str, sheet: Path | None, sheet_frames: int) -> dict:
    import cv2

    index = json.loads((folder / "index.json").read_text())
    if index["sha256"] != sha256(take):
        raise SystemExit(f"{folder} holds the frames of another take. Run `frames` again.")
    files = [entry["file"] for entry in index["crops"]]
    width, height, fps = index["width"], index["height"], index["fps"]
    landmarks = json.loads((folder / "landmarks.json").read_text())
    detected = json.loads((folder / "detected.json").read_text())
    points = [np.array(landmarks[file], dtype=np.float32) * [width, height] if landmarks.get(file) else None for file in files]
    try:
        track = crop_track(points, fps)
    except ValueError as error:
        raise SystemExit(f"{take}: {error}")
    surface = ESTIMATORS[estimator].surface(model, device)
    shown = set(np.linspace(0, len(files) - 1, sheet_frames).round().astype(int).tolist()) if sheet else set()
    tiles: list[np.ndarray] = []

    out.parent.mkdir(parents=True, exist_ok=True)
    encoder = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{SIZE}x{SIZE}", "-r", f"{fps}", "-i", "-",
         "-i", str(take), "-map", "0:v", "-map", "1:a?", "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", "-c:a", "aac",
         str(out)], stdin=subprocess.PIPE)
    gain, held, written, started = None, None, 0, time.perf_counter()
    for frame, (center_x, center_y, side) in zip(read_frames(take, width, height), track):
        image = window(frame, center_x, center_y, side, surface.width, surface.height)
        normal = middle(surface(image))
        normal /= np.linalg.norm(normal, axis=-1, keepdims=True) + 1e-8
        shade = clay(normal)
        crop = middle(image)
        gray = cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY).astype(np.float32) / 255
        if points[written] is not None:
            held = (points[written] - [center_x - side / 2, center_y - side / 2]) * (SIZE / side)
        weights = region_weights(held if held is not None else np.zeros((478, 2), np.float32))
        face = weights[0] > 0.5
        if face.any():
            # The take's exposure is not the clay's. One slow gain brings its gray to the clay's level.
            level = float(np.clip(np.median(shade[face]) / max(float(np.median(gray[face])), 1e-3), 0.5, 4.0))
            gain = level if gain is None else gain + 0.1 * (level - gain)
        mask = mask_frame(np.clip(gray * (gain or 1.0), 0, 1), shade, weights)
        encoder.stdin.write(mask.tobytes())
        if written in shown:
            tiles.append(np.concatenate([crop, np.round((normal / 2 + 0.5) * 255).astype(np.uint8), np.repeat(mask[..., None], 3, -1)], 0))
        written += 1
    encoder.stdin.close()
    if encoder.wait() != 0:
        raise SystemExit("ffmpeg could not write the mask.")
    if written != len(files):
        raise SystemExit(f"The take decoded to {written} frames, but {folder} has {len(files)}. Run `frames` again.")
    seconds = time.perf_counter() - started

    if sheet:
        sheet.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(sheet), cv2.cvtColor(np.concatenate(tiles, 1), cv2.COLOR_RGB2BGR))
    track_file = out.with_name(out.stem + "-face-track.json")
    track_file.write_text(json.dumps(face_track([detected.get(file) for file in files], fps)))
    record = {
        "take": str(take), "take_sha256": index["sha256"], "frames": written, "fps": fps, "size": SIZE,
        "faces_found": sum(face is not None for face in points) / len(points),
        "surface_model": {"estimator": estimator, "source": ESTIMATORS[estimator].source, "license": ESTIMATORS[estimator].license,
                          "weights": str(surface.weights), "sha256": sha256(surface.weights), "reads": [surface.width, surface.height]},
        "landmarks": "MediaPipe face landmarker (Apache 2.0), expression_landmarker.mjs",
        "device": surface.device, "seconds": seconds, "seconds_per_frame": seconds / written,
        "regions": {region.name: region.clay for region in REGIONS},
        "shading": {"light": LIGHT.round(3).tolist(), "ambient": AMBIENT, "diffuse": DIFFUSE, "specular": SPECULAR, "shininess": SHININESS},
        "crop": {"margin": FACE_MARGIN, "smooth_seconds": CROP_SMOOTH_S, "track": track.round(1).tolist()},
        "video": out.name, "face_track": track_file.name, "sheet": sheet.name if sheet else None,
    }
    out.with_suffix(".json").write_text(json.dumps(record, indent=1))
    return record


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    frames_command = commands.add_parser("frames")
    frames_command.add_argument("take", type=Path)
    frames_command.add_argument("folder", type=Path)
    render_command = commands.add_parser("render")
    render_command.add_argument("take", type=Path)
    render_command.add_argument("folder", type=Path)
    render_command.add_argument("--out", type=Path, required=True)
    render_command.add_argument("--surface", choices=list(ESTIMATORS), default="sapiens2", help="The model that reads the face's normals.")
    render_command.add_argument("--model", type=Path, help="Its weights. Default: where setup_performance_mask.sh puts them under .local/face.")
    render_command.add_argument("--device", choices=["cuda", "cpu"], default="cuda", help="Where the model runs. It does not fall back.")
    render_command.add_argument("--sheet", type=Path, help="Contact sheet: the crop, the normals and the mask of evenly spaced frames.")
    render_command.add_argument("--sheet-frames", type=int, default=6)
    args = parser.parse_args()

    if args.command == "frames":
        index = write_frames(args.take, args.folder)
        print(json.dumps({"frames": len(index["crops"]), "fps": index["fps"], "size": [index["width"], index["height"]]}))
    else:
        model = args.model or Path(__file__).parents[3] / ".local/face" / ESTIMATORS[args.surface].weights
        record = render(args.take, args.folder, args.out, args.surface, model, args.device, args.sheet, args.sheet_frames)
        print(json.dumps({key: record[key] for key in ("frames", "fps", "faces_found", "device", "seconds_per_frame", "video")}))


if __name__ == "__main__":
    main()
