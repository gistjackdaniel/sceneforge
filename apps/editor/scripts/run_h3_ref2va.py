"""Generate clips from condition bundles with MiniMax H3 Ref2VA through ComfyUI, one per shot and seed.

The editor render goes in as `<Video 1>`: the bundle's `rgb` channel turned gray (the gray previz) or its
depth, encoded at 24 fps. The graph is ComfyUI's official "MiniMax H3 Reference to Video" template without
the turbo LoRA: UNETLoader, CLIPLoader (minimax), MiniMaxH3ReferenceToVideo, res_multistep with the simple
scheduler, BasicGuider (the checkpoints are CFG-distilled). Each seed writes `<shot>-h3-<channel>-s<seed>.mp4`
and a run record. A clip whose video and record exist is skipped.

`--pdd` samples with the 8-step PDD distillation instead. It needs the ComfyUI-MiniMax-H3-PDD-Acc node pack and
writes `<shot>-h3-<channel>-pdd<steps>-s<seed>.mp4`. See h3_setup.md.

The script starts ComfyUI from `--comfy-dir` unless a server already answers at `--server`. Run it with the
Python that runs ComfyUI (it needs numpy, Pillow and PyAV, which ComfyUI already requires):

    .local/comfyui/venv/Scripts/python apps/editor/scripts/run_h3_ref2va.py \
        --bundle bundles/*-h3-ref2va-conditions.tar --out runs/h3 --seeds 0,1,2
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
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


def model_override(pair: str) -> tuple[str, str]:
    """One `--models` value, `KEY=FILE`."""
    key, _, file = pair.partition("=")
    if key not in MODELS or not file:
        raise argparse.ArgumentTypeError(f"{pair!r} is not KEY=FILE with KEY one of {', '.join(MODELS)}.")
    return key, file


def reference_frames(bundle: Bundle, channel: str) -> np.ndarray:
    """(F, H, W, 3) uint8 frames of the editor render that `<Video 1>` carries."""
    frames = []
    for index in range(len(bundle.manifest["cameras"])):
        if channel == "gray":
            luma = bundle.image("rgb", index).astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
            frames.append(np.repeat(np.round(luma).astype(np.uint8)[..., None], 3, -1))
        else:
            z = bundle.depth(index)
            hit = z > 0
            inverse = np.where(hit, 1 / np.maximum(z, 1e-3), 0)
            low, high = inverse[hit].min(), inverse[hit].max()
            gray = np.where(hit, (inverse - low) / max(high - low, 1e-9), 0)
            frames.append(np.repeat((gray * 255).round().astype(np.uint8)[..., None], 3, -1))
    return np.stack(frames)


def write_mp4(path: Path, frames: np.ndarray, fps: int) -> None:
    import av

    with av.open(str(path), "w") as container:
        stream = container.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = frames.shape[2], frames.shape[1], "yuv420p"
        stream.options = {"crf": "12"}
        for frame in frames:
            container.mux(stream.encode(av.VideoFrame.from_ndarray(frame, format="rgb24")))
        container.mux(stream.encode())


def graph(models: dict, reference: str, prompt: str, width: int, height: int, length: int, seed: int, steps: int, prefix: str,
          pdd: str | None = None) -> dict:
    """API-format prompt of the official R2V template with its turbo LoRA off. `pdd` names a PDD file and swaps in the PDD sampling recipe."""
    gguf = {key: models[key].endswith(".gguf") for key in ("unet", "clip")}
    nodes = {
        "unet": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": models["unet"]}} if gguf["unet"]
        else {"class_type": "UNETLoader", "inputs": {"unet_name": models["unet"], "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoaderGGUF", "inputs": {"clip_name": models["clip"], "type": "minimax"}} if gguf["clip"]
        else {"class_type": "CLIPLoader", "inputs": {"clip_name": models["clip"], "type": "minimax", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": models["video_vae"]}},
        "audio_vae": {"class_type": "VAELoader", "inputs": {"vae_name": models["audio_vae"]}},
        "load": {"class_type": "LoadVideo", "inputs": {"file": reference}},
        "frames": {"class_type": "GetVideoComponents", "inputs": {"video": ["load", 0]}},
        "r2v": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["clip", 0], "vae": ["vae", 0], "audio_vae": ["audio_vae", 0], "prompt": prompt,
            "width": width, "height": height, "length": length, "ref_image_size": "match", "ref_videos.ref_video_0": ["frames", 0]}},
        "noise": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "decode": {"class_type": "VAEDecode", "inputs": {"samples": ["sample", 0], "vae": ["vae", 0]}},
        "decode_audio": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["sample", 0], "vae": ["audio_vae", 0]}},
        "video": {"class_type": "CreateVideo", "inputs": {"images": ["decode", 0], "audio": ["decode_audio", 0], "fps": 24}},
        "save": {"class_type": "SaveVideo", "inputs": {"video": ["video", 0], "filename_prefix": prefix, "format": "mp4"}},
    }
    if pdd:
        # The PDD heads are trained with the 12/3 sigma shift, euler steps and the node's own sigmas.
        nodes["shift"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["unet", 0], "shift_video": 12.0, "shift_audio": 3.0}}
        nodes["pdd"] = {"class_type": "MiniMaxH3PDDAccApply", "inputs": {
            "model": ["shift", 0], "pdd_file": pdd, "nfe": str(steps), "lora_strength": 1.0, "head_strength": 1.0, "on_off_grid": "error"}}
        model, sigmas, sampler = ["pdd", 0], ["pdd", 1], "euler"
    else:
        nodes["sigmas"] = {"class_type": "BasicScheduler", "inputs": {"model": ["unet", 0], "scheduler": "simple", "steps": steps, "denoise": 1.0}}
        model, sigmas, sampler = ["unet", 0], ["sigmas", 0], "res_multistep"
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
        while not self._stop.wait(0.5):
            out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True).stdout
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
    parser.add_argument("--channel", choices=["gray", "depth"], default="gray")
    parser.add_argument("--server", default="http://127.0.0.1:8190")
    parser.add_argument("--comfy-dir", type=Path, default=Path(__file__).parents[3] / ".local/comfyui/ComfyUI")
    parser.add_argument("--prompt", default=f"{PROMPT} {REFERENCE}")
    args = parser.parse_args()

    models = MODELS | dict(args.models)
    steps = args.steps or (PDD_STEPS[0] if args.pdd else 20)
    if args.pdd and steps not in PDD_STEPS:
        raise SystemExit(f"--pdd samples in {PDD_STEPS} steps, not {steps}.")
    recipe = f"{args.channel}-pdd{steps}" if args.pdd else args.channel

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
            reference = f"cb-{shot}-{args.channel}.mp4"
            if not (args.comfy_dir / "input" / reference).exists():
                write_mp4(args.comfy_dir / "input" / reference, reference_frames(bundle, args.channel), manifest["fps"])
            prefix = f"camera-baseline/{name(manifest, seed)}"
            nodes = graph(models, reference, args.prompt, width, height, length, seed, steps, prefix, args.pdd)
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
                "reference_channel": args.channel, "reference_video": reference, "seed": seed, "steps": steps,
                "sampler": nodes["sampler"]["inputs"]["sampler_name"], "scheduler": "pdd" if args.pdd else "simple",
                "prompt": args.prompt, "bundle": str(path), "spec": manifest["spec"], "shot": shot,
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
