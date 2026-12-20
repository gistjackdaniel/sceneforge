"""Generate clips from condition bundles with MiniMax H3 Ref2VA through ComfyUI, one per shot and seed.

`--video` gives the editor render as `<Video 1>`: the bundle's `rgb` channel turned gray (the gray previz) or its
depth, encoded at 24 fps, or nothing. `--cast` adds a `<Picture N>` per actor and the room and switches the prompt to
H3's reference format, built from the shot record (`h3_prompt.py`). `--video-role motion` says in that prompt that
each person's body movement comes from `<Video 1>`; the default `layout` takes only the camera path and where people
stand from it. Each `--control CHANNEL:STRENGTH[:END]` feeds a
bundle channel to the Fun ControlNet Union 2.0 control branch (`MiniMaxH3FunControlNetApply`). The `gray` channel is
the gray previz, frame for frame: Union's Gray condition. The graph is ComfyUI's official "MiniMax H3 Reference to Video" template without
the turbo LoRA: UNETLoader, CLIPLoader (minimax), MiniMaxH3ReferenceToVideo, res_multistep with the simple
scheduler, BasicGuider (the checkpoints are CFG-distilled). Each seed writes `<shot>-h3-<channel>-s<seed>.mp4`
and a run record. A clip whose video and record exist is skipped.

`--room-plate FRAME` gives as the room's picture the bundle's clean plate at that frame (`rgb_background`: the previz
room with the actors hidden) and not the cast's room file, and the prompt then keeps the room's layout and contents.

The reference-format prompt always says when an ambient performance moves an actor, read from the manifest's
`direction`: it is the scene's state, not a recipe's choice.

`--proxy-prompt` leaves out of the reference-format prompt what the control videos carry: the camera clause with a
depth control, the timed actions with a pose control. The text then does not restate the proxy.

`--expression` picks how an actor's face track becomes text: `named` (a sentence per named expression), `micro` (a
sentence per beat that names the face parts that move) or `none`. `--lines FILE` adds spoken lines, which may carry
delivery tags such as `<sighs>`. Both need `--cast`.

`--performance SUBJECT=FILE` gives an actor's face performance as one more reference video: a clay face from
`performance_mask.py`, put on the shot's clock, with a prompt that says the actor's expressions come from it. H3
takes three reference videos, the previz included. Needs `--cast`. `--performance-audio` also gives each file's sound,
the take's, as the soundtrack of its reference video: H3 then shows it as an `<Audio j>` before that `<Video k>`.

`--edit ANCHOR MASK` regenerates only the white region of a mask video from `edit_locality.py` and gives the control
branch the anchor clip behind it. Composite and measure the result with `edit_locality.py`.

`--pdd` samples with the 8-step PDD distillation instead. It needs the ComfyUI-MiniMax-H3-PDD-Acc node pack and
writes `<shot>-h3-<channel>-pdd<steps>-s<seed>.mp4`. See h3_setup.md.

The script starts ComfyUI from `--comfy-dir` unless a server already answers at `--server`. Run it with the
Python that runs ComfyUI (it needs numpy, Pillow and PyAV, which ComfyUI already requires):

    .local/comfyui/venv/Scripts/python apps/editor/scripts/run_h3_ref2va.py \
        --bundle bundles/*-h3-ref2va-conditions.tar --out runs/h3 --seeds 0,1,2
"""
from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
from h3_prompt import EXPRESSION_TEXT, PREVIZ_ROLES, CastPicture, Line, ambient_spans, back_spans, delegated_signals, reference_prompt  # noqa: E402
from run_wan_camera import PROMPT  # noqa: E402  One scene prompt for every backbone.

REFERENCE = ("<Video 1> is a gray previsualization of this exact shot. Follow its camera motion exactly, and keep the room "
             "layout and the two characters' positions and movements from <Video 1>. Render it in full color.")
MODELS = {
    "unet": "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    "clip": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "video_vae": "minimax_h3_video_vae_int8_convrot.safetensors",
    "audio_vae": "minimax_h3_audio_vae_fp32.safetensors",
}
# Model evaluations the PDD heads were trained for. Any other count evaluates them off their grid.
PDD_STEPS = (8, 6, 4)
ATTENTION = {"pytorch": [], "ck": ["--use-ck-attention"], "sage": ["--use-sage-attention"]}
CONTROL_PATCH = "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"
CONTROL_CHANNELS = ("depth", "depth_background", "pose", "pose_visible", "gray")
REFERENCE_VIDEOS = 3  # MiniMaxH3ReferenceToVideo's ref_videos.


def control_spec(value: str) -> tuple[str, float, float]:
    """One `--control` value, `CHANNEL:STRENGTH[:END]`. END is the sampling percent where the control stops."""
    channel, _, rest = value.partition(":")
    strength, _, end = rest.partition(":")
    if channel not in CONTROL_CHANNELS or not strength:
        raise argparse.ArgumentTypeError(f"{value!r} is not CHANNEL:STRENGTH[:END] with CHANNEL one of {', '.join(CONTROL_CHANNELS)}.")
    return channel, float(strength), float(end or 1.0)


def picture_file(picture: CastPicture, bundle: Bundle, room_plate: int | None) -> tuple[bytes, str, str]:
    """A cast picture as (bytes, file suffix, source for the run record).

    With `room_plate` the room's picture is the bundle's clean plate at that frame and not the cast's file.
    """
    if picture.subject == "room" and room_plate is not None:
        name = f"rgb_background/{room_plate:04d}.png"
        try:
            return bundle.read(name), ".png", f"{bundle.path}:{name}"
        except (KeyError, FileNotFoundError):
            raise SystemExit(f"{bundle.path} has no {name}. Export the bundle again: a bundle from before 2026-12-13 has no clean plate.")
    return Path(picture.file).read_bytes(), Path(picture.file).suffix, picture.file


def by_subject(scene: dict, spans: dict[str, list[tuple[float, float]]]) -> dict[str, list[tuple[float, float]]]:
    """Spans keyed by an actor's `persistentId`, keyed instead by its subject name. Actors the scene does not name drop."""
    names = {subject["id"]: subject["name"] for subject in scene["subjects"]}
    return {names[actor]: runs for actor, runs in spans.items() if actor in names}


def model_override(pair: str) -> tuple[str, str]:
    """One `--models` value, `KEY=FILE`."""
    key, _, file = pair.partition("=")
    if key not in MODELS or not file:
        raise argparse.ArgumentTypeError(f"{pair!r} is not KEY=FILE with KEY one of {', '.join(MODELS)}.")
    return key, file


def performance_spec(value: str) -> tuple[str, Path]:
    """One `--performance` value, `SUBJECT=FILE`."""
    subject, _, file = value.partition("=")
    if not subject or not Path(file).is_file():
        raise argparse.ArgumentTypeError(f"{value!r} is not SUBJECT=FILE with an existing video file.")
    return subject, Path(file)


def has_sound(path: Path) -> bool:
    import av

    with av.open(str(path)) as container:
        return bool(container.streams.audio)


def conformed(frames: np.ndarray, source_fps: float, fps: float, length: int) -> np.ndarray:
    """`length` frames at `fps` of a clip recorded at `source_fps`, on the same clock. A clip that ends early holds its last frame."""
    picks = np.round(np.arange(length) * source_fps / fps).astype(int)
    return frames[np.minimum(picks, len(frames) - 1)]


def read_mp4(path: Path) -> tuple[np.ndarray, float]:
    """((F, H, W, 3) uint8 frames, frames per second) of a video file."""
    import av

    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        return np.stack([frame.to_ndarray(format="rgb24") for frame in container.decode(stream)]), float(stream.average_rate)


def reference_frame(bundle: Bundle, channel: str, index: int) -> np.ndarray:
    """(H, W, 3) uint8 frame of one editor channel: gray previz, inverse depth (near white, far and miss black), or a skeleton."""
    if channel == "gray":
        luma = bundle.image("rgb", index).astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
        return np.repeat(np.round(luma).astype(np.uint8)[..., None], 3, -1)
    if channel in ("pose", "pose_visible"):
        return bundle.image(channel, index)
    z = bundle.depth(index, channel)
    hit = z > 0
    inverse = np.where(hit, 1 / np.maximum(z, 1e-3), 0)
    low, high = inverse[hit].min(), inverse[hit].max()
    gray = np.where(hit, (inverse - low) / max(high - low, 1e-9), 0)
    return np.repeat((gray * 255).round().astype(np.uint8)[..., None], 3, -1)


def reference_frames(bundle: Bundle, channel: str) -> np.ndarray:
    """(F, H, W, 3) uint8 frames of one editor channel, as the model gets them."""
    return np.stack([reference_frame(bundle, channel, index) for index in range(len(bundle.manifest["cameras"]))])


def write_mp4(path: Path, frames: np.ndarray, fps: int) -> None:
    import av

    with av.open(str(path), "w") as container:
        stream = container.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = frames.shape[2], frames.shape[1], "yuv420p"
        stream.options = {"crf": "12"}
        for frame in frames:
            container.mux(stream.encode(av.VideoFrame.from_ndarray(frame, format="rgb24")))
        container.mux(stream.encode())


def put(path: Path, write) -> None:
    """Make `path` if it is not there, whole or not at all: `write` fills a file beside it, which then takes its name.

    Runners on other GPUs share ComfyUI's input folder, and none may read a file that another is still writing. The
    caller names a file by what goes in it, so a file that is there is the same file."""
    if path.exists():
        return
    part = path.with_name(f"{path.stem}.{os.getpid()}.part{path.suffix}")
    write(part)
    os.replace(part, path)


def graph(models: dict, reference: str | None, prompt: str, width: int, height: int, length: int, seed: int, steps: int, prefix: str,
          pdd: str | None = None, pictures: tuple[str, ...] = (), controls: tuple[tuple[str, float, float], ...] = (),
          edit: tuple[str, str] | None = None, performances: tuple[str, ...] = (), soundtracks: tuple[str, ...] = (),
          voices: tuple[str, ...] = ()) -> dict:
    """API-format prompt of the official R2V template with its turbo LoRA off. `pdd` names a PDD file and swaps in the PDD sampling recipe.

    `reference`, `pictures` and `performances` are files in ComfyUI's input folder. The performance videos are the
    reference videos after `reference`, in order. Each control is (video file, strength, end percent). The
    controls chain on the trunk after the sigma shift, so their end percent reads the sampling curve that the sampler uses.
    `edit` is (anchor clip, mask video). The first control then also gets the mask, white for the region to regenerate,
    and the anchor as the video behind it.
    `soundtracks` are files in the input folder too, one per performance video in order. Each one's sound becomes the
    soundtrack of its performance video, cut to the clip's length. `voices` are sound files given on their own, each a
    standalone reference audio after the soundtracks, cut to 15 s.
    """
    if edit and not controls:
        raise ValueError("An edit rides on the control branch, so it needs a control.")
    gguf = {key: models[key].endswith(".gguf") for key in ("unet", "clip")}
    nodes = {
        "unet": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": models["unet"]}} if gguf["unet"]
        else {"class_type": "UNETLoader", "inputs": {"unet_name": models["unet"], "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoaderGGUF", "inputs": {"clip_name": models["clip"], "type": "minimax"}} if gguf["clip"]
        else {"class_type": "CLIPLoader", "inputs": {"clip_name": models["clip"], "type": "minimax", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": models["video_vae"]}},
        "audio_vae": {"class_type": "VAELoader", "inputs": {"vae_name": models["audio_vae"]}},
        "r2v": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["clip", 0], "vae": ["vae", 0], "audio_vae": ["audio_vae", 0], "prompt": prompt,
            "width": width, "height": height, "length": length, "ref_image_size": "match"}},
        "noise": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "decode": {"class_type": "VAEDecode", "inputs": {"samples": ["sample", 0], "vae": ["vae", 0]}},
        "decode_audio": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["sample", 0], "vae": ["audio_vae", 0]}},
        "video": {"class_type": "CreateVideo", "inputs": {"images": ["decode", 0], "audio": ["decode_audio", 0], "fps": 24}},
        "save": {"class_type": "SaveVideo", "inputs": {"video": ["video", 0], "filename_prefix": prefix, "format": "mp4"}},
    }
    if reference:
        nodes["load"] = {"class_type": "LoadVideo", "inputs": {"file": reference}}
        nodes["frames"] = {"class_type": "GetVideoComponents", "inputs": {"video": ["load", 0]}}
        nodes["r2v"]["inputs"]["ref_videos.ref_video_0"] = ["frames", 0]
    for index, performance in enumerate(performances):
        nodes[f"performance_load{index}"] = {"class_type": "LoadVideo", "inputs": {"file": performance}}
        nodes[f"performance_frames{index}"] = {"class_type": "GetVideoComponents", "inputs": {"video": [f"performance_load{index}", 0]}}
        nodes["r2v"]["inputs"][f"ref_videos.ref_video_{index + bool(reference)}"] = [f"performance_frames{index}", 0]
    for index, soundtrack in enumerate(soundtracks):
        nodes[f"soundtrack_load{index}"] = {"class_type": "LoadAudio", "inputs": {"audio": soundtrack}}
        # H3 spans a reference video over its frames or its sound, whichever is longer, so the sound stops with the frames.
        nodes[f"soundtrack{index}"] = {"class_type": "TrimAudioDuration", "inputs": {
            "audio": [f"soundtrack_load{index}", 0], "start_index": 0.0, "duration": length / 24}}
        nodes["r2v"]["inputs"][f"ref_video_audios.ref_video_audio_{index + bool(reference)}"] = [f"soundtrack{index}", 0]
    for index, voice in enumerate(voices):
        nodes[f"voice_load{index}"] = {"class_type": "LoadAudio", "inputs": {"audio": voice}}
        nodes[f"voice{index}"] = {"class_type": "TrimAudioDuration", "inputs": {"audio": [f"voice_load{index}", 0], "start_index": 0.0, "duration": 15.0}}
        nodes["r2v"]["inputs"][f"ref_audios.ref_audio_{index}"] = [f"voice{index}", 0]
    for index, picture in enumerate(pictures):
        nodes[f"picture{index}"] = {"class_type": "LoadImage", "inputs": {"image": picture}}
        nodes["r2v"]["inputs"][f"ref_images.ref_image_{index}"] = [f"picture{index}", 0]
    trunk = ["unet", 0]
    if pdd:
        # The PDD heads are trained with the 12/3 sigma shift, euler steps and the node's own sigmas.
        nodes["shift"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": trunk, "shift_video": 12.0, "shift_audio": 3.0}}
        trunk = ["shift", 0]
    if controls:
        nodes["control_patch"] = {"class_type": "ModelPatchLoader", "inputs": {"name": CONTROL_PATCH}}
    for index, (video, strength, end) in enumerate(controls):
        nodes[f"control_load{index}"] = {"class_type": "LoadVideo", "inputs": {"file": video}}
        nodes[f"control_frames{index}"] = {"class_type": "GetVideoComponents", "inputs": {"video": [f"control_load{index}", 0]}}
        nodes[f"control{index}"] = {"class_type": "MiniMaxH3FunControlNetApply", "inputs": {
            "model": trunk, "model_patch": ["control_patch", 0], "vae": ["vae", 0], "strength": strength,
            "start_percent": 0.0, "end_percent": end, "control_video": [f"control_frames{index}", 0]}}
        trunk = [f"control{index}", 0]
    if edit:
        anchor, mask = edit
        nodes["edit_anchor_load"] = {"class_type": "LoadVideo", "inputs": {"file": anchor}}
        nodes["edit_anchor"] = {"class_type": "GetVideoComponents", "inputs": {"video": ["edit_anchor_load", 0]}}
        nodes["edit_mask_load"] = {"class_type": "LoadVideo", "inputs": {"file": mask}}
        nodes["edit_mask_frames"] = {"class_type": "GetVideoComponents", "inputs": {"video": ["edit_mask_load", 0]}}
        nodes["edit_mask"] = {"class_type": "ImageToMask", "inputs": {"image": ["edit_mask_frames", 0], "channel": "red"}}
        nodes["control0"]["inputs"] |= {"mask": ["edit_mask", 0], "source_video": ["edit_anchor", 0]}
    if pdd:
        nodes["pdd"] = {"class_type": "MiniMaxH3PDDAccApply", "inputs": {
            "model": trunk, "pdd_file": pdd, "nfe": str(steps), "lora_strength": 1.0, "head_strength": 1.0, "on_off_grid": "error"}}
        model, sigmas, sampler = ["pdd", 0], ["pdd", 1], "euler"
    else:
        nodes["sigmas"] = {"class_type": "BasicScheduler", "inputs": {"model": ["unet", 0], "scheduler": "simple", "steps": steps, "denoise": 1.0}}
        model, sigmas, sampler = trunk, ["sigmas", 0], "res_multistep"
    nodes["sampler"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": sampler}}
    nodes["guider"] = {"class_type": "BasicGuider", "inputs": {"model": model, "conditioning": ["r2v", 0]}}
    nodes["sample"] = {"class_type": "SamplerCustomAdvanced", "inputs": {
        "noise": ["noise", 0], "guider": ["guider", 0], "sampler": ["sampler", 0], "sigmas": sigmas, "latent_image": ["r2v", 1]}}
    return nodes


def call(server: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(server + path, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read())


def alive(server: str) -> bool:
    try:
        call(server, "/system_stats")
        return True
    except OSError:
        return False


class GpuPeak:
    """Highest whole-GPU memory use seen by nvidia-smi while running. Counts every process on the GPU."""

    def __init__(self):
        self.peak_mib, self._stop = 0, threading.Event()
        self._thread = threading.Thread(target=self._poll, daemon=True)

    def _poll(self):
        # nvidia-smi lists every GPU of the machine. A runner pinned to one reads that one.
        pinned = os.environ.get("CUDA_VISIBLE_DEVICES")
        query = ["nvidia-smi", *(["-i", pinned] if pinned else []), "--query-gpu=memory.used", "--format=csv,noheader,nounits"]
        while not self._stop.wait(0.5):
            out = subprocess.run(query, capture_output=True, text=True).stdout
            if out.strip():
                self.peak_mib = max(self.peak_mib, int(out.split()[0]))

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, nargs="+", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seeds", default="0,1,2")
    parser.add_argument("--steps", type=int, help="Model evaluations. Default 20, or 8 with --pdd.")
    parser.add_argument("--pdd", metavar="FILE", help=f"PDD acceleration file in ComfyUI's models/pdd_acc. Samples in {PDD_STEPS} steps.")
    parser.add_argument("--models", nargs="*", default=[], type=model_override, metavar="KEY=FILE",
                        help=f"Model files that replace the defaults. Keys: {', '.join(MODELS)}. A .gguf file loads through ComfyUI-GGUF.")
    parser.add_argument("--attention", choices=list(ATTENTION), default="pytorch", help="Attention backend that ComfyUI starts with. ck is Comfy Kitchen INT8 attention.")
    parser.add_argument("--reserve-vram", type=float, metavar="GB", help="VRAM that ComfyUI leaves to other programs.")
    parser.add_argument("--video", choices=["gray", "depth", "none"], default="gray", help="What <Video 1> carries.")
    parser.add_argument("--video-role", choices=list(PREVIZ_ROLES), default="layout",
                        help="With --cast and a --video, what the prompt takes from <Video 1>: the camera path and where people stand, "
                             "or with motion also each person's body movement and its timing.")
    parser.add_argument("--cast", type=Path,
                        help="JSON list of {subject, file, description}: one <Picture N> per actor name and the room. Uses the reference-format prompt.")
    parser.add_argument("--room-plate", type=int, metavar="FRAME",
                        help="With --cast, the room's picture is the bundle's rgb_background at this frame, the previz room with the "
                             "actors hidden, and the prompt keeps its layout and contents.")
    parser.add_argument("--facing", action="store_true",
                        help="With --cast, the prompt says when each actor shows the back to the camera, read from the manifest's joints.")
    parser.add_argument("--control", action="append", default=[], type=control_spec, metavar="CHANNEL:STRENGTH[:END]",
                        help=f"Bundle channel fed to the control branch. Channels: {', '.join(CONTROL_CHANNELS)}.")
    parser.add_argument("--proxy-prompt", action="store_true",
                        help="With --cast, the prompt leaves out what the --control videos carry: the camera clause with a depth control, "
                             "the timed actions with a pose control.")
    parser.add_argument("--expression", choices=list(EXPRESSION_TEXT), default="named",
                        help="With --cast, how an actor's face track becomes text: a sentence per named expression, a sentence per "
                             "beat that names the face parts that move, or nothing.")
    parser.add_argument("--lines", type=Path,
                        help="With --cast, JSON list of spoken lines {subject, at, text, delivery?, language?}. `at` is seconds on the "
                             "shot clock. `text` may carry delivery tags such as <sighs> or <i>word</i>.")
    parser.add_argument("--performance", action="append", default=[], type=performance_spec, metavar="SUBJECT=FILE",
                        help="With --cast, the actor's face follows FILE, a clay face video from performance_mask.py that starts "
                             "when the shot starts.")
    parser.add_argument("--voice", action="append", default=[], type=performance_spec, metavar="SUBJECT=FILE",
                        help="With --cast and --lines, the actor speaks in the voice of FILE, a recording given as a voice-timbre "
                             "reference; its words are not kept. The first 15 s are used.")
    parser.add_argument("--performance-audio", action="store_true",
                        help="Each --performance FILE also gives its sound, the take's, as the soundtrack of its reference video.")
    parser.add_argument("--edit", nargs=2, type=Path, metavar=("ANCHOR", "MASK"),
                        help="Regenerate only the white region of MASK (edit_locality.py mask) and keep ANCHOR, the approved clip, "
                             "behind it. Rides on the first --control.")
    parser.add_argument("--tag", help="Recipe name in the output file names. Defaults to the video channel and sampler.")
    parser.add_argument("--server", default="http://127.0.0.1:8190")
    parser.add_argument("--comfy-dir", type=Path, default=Path(__file__).parents[3] / ".local/comfyui/ComfyUI")
    parser.add_argument("--prompt", default=f"{PROMPT} {REFERENCE}")
    parser.add_argument("--correction", help="clip_review.py's correction of the last attempt, the prompt's last line as "
                                             "`Correction: ...` (AuraWorld's repair line).")
    args = parser.parse_args()

    models = MODELS | dict(args.models)
    steps = args.steps or (PDD_STEPS[0] if args.pdd else 20)
    if args.pdd and steps not in PDD_STEPS:
        raise SystemExit(f"--pdd samples in {PDD_STEPS} steps, not {steps}.")
    recipe = args.tag or (f"{args.video}-pdd{steps}" if args.pdd else args.video)
    cast = [CastPicture(**entry) for entry in json.loads(args.cast.read_text())] if args.cast else []
    if not cast and (args.lines or args.performance or args.expression != "named"):
        raise SystemExit("--expression, --lines and --performance write into the reference-format prompt: give --cast.")
    actors = {picture.subject for picture in cast} - {"room"}
    if args.room_plate is not None and all(picture.subject != "room" for picture in cast):
        raise SystemExit("--room-plate replaces the room's picture: give a --cast with a room.")
    for subject, source in args.performance:
        if subject not in actors:
            raise SystemExit(f"--performance names {subject!r}, who is not an actor of {args.cast}.")
        if args.performance_audio and not has_sound(source):
            raise SystemExit(f"--performance-audio gives the sound of {source}, which has none.")
    for subject, source in args.voice:
        if subject not in actors:
            raise SystemExit(f"--voice names {subject!r}, who is not an actor of {args.cast}.")
        if not has_sound(source):
            raise SystemExit(f"--voice gives the sound of {source}, which has none.")
    if args.performance_audio and not args.performance:
        raise SystemExit("--performance-audio gives the sound of the --performance files: give --performance.")
    if len(args.performance) + (args.video != "none") > REFERENCE_VIDEOS:
        raise SystemExit(f"H3 takes {REFERENCE_VIDEOS} reference videos, the --video previz included.")
    try:
        lines = tuple(Line(**entry) for entry in json.loads(args.lines.read_text(encoding="utf-8"))) if args.lines else ()
    except (TypeError, ValueError) as error:
        raise SystemExit(f"{args.lines}: {error}")

    shots = []
    for path in args.bundle:
        bundle = Bundle(path)
        manifest = bundle.manifest
        if manifest.get("spec") != "h3-ref2va":
            raise SystemExit(f"{path} is for {manifest.get('spec')}, not h3-ref2va.")
        if len(manifest["cameras"]) % 17 != 5:
            raise SystemExit(f"H3 takes 17k+5 frames; {path} has {len(manifest['cameras'])}.")
        shots.append((path, bundle, manifest))
    args.out.mkdir(parents=True, exist_ok=True)
    name = lambda manifest, seed: f"{manifest['shotId']}-h3-{recipe}-s{seed}"  # noqa: E731
    seeds = [int(seed) for seed in args.seeds.split(",")]
    if args.edit and (not args.control or len(shots) != 1 or len(seeds) != 1):
        raise SystemExit("--edit regenerates one anchor clip: give one bundle, one seed and at least one --control.")
    # Seed-major order: every shot gets seed 0 before any shot gets seed 1, so a stopped run still covers all shots.
    todo = [(seed, shot) for seed in seeds for shot in shots
            if not ((args.out / f"{name(shot[2], seed)}.mp4").exists() and (args.out / f"{name(shot[2], seed)}.json").exists())]
    if not todo:
        print(json.dumps({"skipped": [name(shot[2], seed) for seed in seeds for shot in shots]}))
        return

    server = None
    launch_flags = ATTENTION[args.attention] + (["--reserve-vram", str(args.reserve_vram)] if args.reserve_vram is not None else [])
    if alive(args.server):
        if launch_flags:
            raise SystemExit(f"ComfyUI already runs at {args.server}, so {' '.join(launch_flags)} cannot apply. Stop it, or drop the flags.")
    else:
        port = args.server.rsplit(":", 1)[1]
        log = open(args.out / "comfyui.log", "a")
        server = subprocess.Popen([sys.executable, "main.py", "--listen", "127.0.0.1", "--port", port, "--disable-auto-launch", *launch_flags],
                                  cwd=args.comfy_dir, stdout=log, stderr=subprocess.STDOUT)
        deadline = time.time() + 600
        while not alive(args.server):
            if server.poll() is not None or time.time() > deadline:
                raise SystemExit(f"ComfyUI did not start. See {args.out / 'comfyui.log'}.")
            time.sleep(2)
    commit = subprocess.run(["git", "-C", str(args.comfy_dir), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    try:
        for seed, (path, bundle, manifest) in todo:
            shot, width, height, length = manifest["shotId"], manifest["width"], manifest["height"], len(manifest["cameras"])
            def staged(channel: str) -> str:
                """The channel's video in ComfyUI's input folder, named by the bundle file and its time so a re-export never reuses old frames."""
                key = hashlib.sha1(f"{path.resolve()}:{path.stat().st_mtime_ns}".encode()).hexdigest()[:8]
                file = f"cb-{shot}-{channel}-{key}.mp4"
                put(args.comfy_dir / "input" / file, lambda part: write_mp4(part, reference_frames(bundle, channel), manifest["fps"]))
                return file

            reference = staged(args.video) if args.video != "none" else None
            pictures, picture_records = [], []
            for picture in cast:
                data, suffix, source = picture_file(picture, bundle, args.room_plate)
                file = f"cb-picture-{hashlib.sha1(data).hexdigest()[:12]}{suffix}"
                put(args.comfy_dir / "input" / file, lambda part: part.write_bytes(data))
                pictures.append(file)
                picture_records.append({"subject": picture.subject, **({"view": picture.view} if picture.view else {}),
                                        **({"expression": picture.expression} if picture.expression else {}), "file": source,
                                        "sha256": hashlib.sha256(data).hexdigest()})
            controls = [(staged(channel), strength, end) for channel, strength, end in args.control]
            performances, soundtracks = [], []
            for _, source in args.performance:
                file = f"cb-performance-{hashlib.sha1(source.read_bytes()).hexdigest()[:12]}-{length}f{manifest['fps']}.mp4"
                put(args.comfy_dir / "input" / file,
                    lambda part: write_mp4(part, conformed(*read_mp4(source), manifest["fps"], length), manifest["fps"]))
                performances.append(file)
                if args.performance_audio:
                    # The file as it is: LoadAudio reads the sound of a video file, which starts with its first frame.
                    sound = f"cb-sound-{hashlib.sha1(source.read_bytes()).hexdigest()[:12]}{source.suffix}"
                    put(args.comfy_dir / "input" / sound, lambda part: part.write_bytes(source.read_bytes()))
                    soundtracks.append(sound)
            voices = []
            for _, source in args.voice:
                file = f"cb-voice-{hashlib.sha1(source.read_bytes()).hexdigest()[:12]}{source.suffix}"
                put(args.comfy_dir / "input" / file, lambda part: part.write_bytes(source.read_bytes()))
                voices.append(file)
            edit = None
            if args.edit:
                files = {source: f"cb-edit-{hashlib.sha1(source.read_bytes()).hexdigest()[:12]}.mp4" for source in args.edit}
                for source, file in files.items():
                    put(args.comfy_dir / "input" / file, lambda part: part.write_bytes(source.read_bytes()))
                edit = (files[args.edit[0]], files[args.edit[1]])
            scene = json.loads(bundle.read("scene.json"))
            back = by_subject(scene, back_spans(manifest)) if args.facing else None
            ambient = by_subject(scene, ambient_spans(manifest))
            delegated = delegated_signals(channel for channel, _, _ in args.control) if args.proxy_prompt else frozenset()
            previz = args.video_role if reference else None
            prompt = (reference_prompt(scene, cast, previz=previz, back=back, ambient=ambient, delegated=delegated,
                                       expression=args.expression, lines=lines,
                                       performances=tuple(subject for subject, _ in args.performance),
                                       performance_sound=args.performance_audio, voices=tuple(subject for subject, _ in args.voice),
                                       room_picture="plate" if args.room_plate is not None else "photo") if cast else args.prompt)
            if args.correction:
                prompt = f"{prompt}\nCorrection: {' '.join(args.correction.split())}"
            prefix = f"camera-baseline/{name(manifest, seed)}"
            nodes = graph(models, reference, prompt, width, height, length, seed, steps, prefix, args.pdd, tuple(pictures), tuple(controls), edit,
                          tuple(performances), tuple(soundtracks), tuple(voices))
            started = time.perf_counter()
            with GpuPeak() as gpu:
                prompt_id = call(args.server, "/prompt", {"prompt": nodes})["prompt_id"]
                while True:
                    history = call(args.server, f"/history/{prompt_id}").get(prompt_id)
                    if history and history["status"].get("completed") is not None and (history["status"]["completed"] or history["status"]["status_str"] == "error"):
                        break
                    time.sleep(5)
            seconds = time.perf_counter() - started
            if history["status"]["status_str"] != "success":
                raise SystemExit(f"ComfyUI failed on {name(manifest, seed)}: {json.dumps(history['status']['messages'])[:2000]}")
            # Only the SaveVideo node's file. LoadVideo also reports its input clip as a UI output.
            saved = next(item for item in history["outputs"]["save"].get("images", []) + history["outputs"]["save"].get("videos", []))
            produced = args.comfy_dir / "output" / saved["subfolder"] / saved["filename"]
            target = args.out / f"{name(manifest, seed)}.mp4"
            target.write_bytes(produced.read_bytes())
            record = {
                "backbone": "MiniMax H3 Ref2VA", "models": models, "comfyui_commit": commit,
                "graph": "video_minimax_h3_r2v template, " + ("PDD recipe" if args.pdd else "turbo LoRA off"),
                "pdd": args.pdd, "attention": args.attention if server else "set by the running server",
                "reference_video": reference, "video_channel": args.video, "video_role": previz if cast else None,
                "seed": seed, "steps": steps,
                "pictures": picture_records,
                "controls": [{"channel": channel, "strength": strength, "end_percent": end, "video": video}
                             for (channel, strength, end), (video, _, _) in zip(args.control, controls)],
                "sampler": nodes["sampler"]["inputs"]["sampler_name"], "scheduler": "pdd" if args.pdd else "simple",
                "prompt": prompt, "facing_text": args.facing, "prompt_delegates": sorted(delegated),
                "expression_text": args.expression if cast else None, "lines": [dataclasses.asdict(line) for line in lines],
                "performances": [{"subject": subject, "file": str(source), "sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "video": video,
                                  "sound": args.performance_audio}
                                 for (subject, source), video in zip(args.performance, performances)],
                "voices": [{"subject": subject, "file": str(source), "sha256": hashlib.sha256(source.read_bytes()).hexdigest()}
                           for subject, source in args.voice],
                "edit": {role: {"file": str(source), "sha256": hashlib.sha256(source.read_bytes()).hexdigest()}
                         for role, source in zip(("anchor", "mask"), args.edit)} if args.edit else None,
                "bundle": str(path), "spec": manifest["spec"], "shot": shot,
                "frames": length, "size": [width, height], "fps": manifest["fps"], "seconds": seconds,
                "peak_gpu_memory_gb_all_processes": gpu.peak_mib / 1024, "video": target.name,
            }
            (args.out / f"{name(manifest, seed)}.json").write_text(json.dumps(record, indent=1))
            print(json.dumps({key: record[key] for key in ("shot", "seed", "seconds", "peak_gpu_memory_gb_all_processes")}), flush=True)
    finally:
        if server:
            server.terminate()
            server.wait(60)


if __name__ == "__main__":
    main()
