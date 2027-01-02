"""Generate clips from condition bundles with Wan2.2-Fun-5B-Control-Camera (VideoX-Fun), one per shot and seed.

The model loads once for all bundles. The camera comes from each bundle: every manifest camera's `K` and
OpenCV `c2w` become one CameraCtrl pose row (normalized fx fy cx cy, then the 3x4 world-to-camera matrix).
The start image is the bundle's first `rgb` frame. Each clip writes `<shot>-wan22cam-s<seed>.mp4`, the pose
rows it used, and a run record. A clip whose video and record exist is skipped.

Run it with the Python of a VideoX-Fun checkout (`.local/videox/`). The pipeline holds about 26 GB in CPU
memory, so it runs on Windows; WSL's 30 GB limit pushed other jobs into the OOM killer.

    .local/videox/venv/Scripts/python apps/editor/scripts/run_wan_camera.py \
        --bundle bundles/*-wan2.2-fun-5b-camera-conditions.tar --out runs/wan --seeds 0,1,2
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import types
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402

PROMPT = ("Two stylized 3D animated cartoon characters, a girl in a teal shirt and a boy in an orange shirt, in a vintage "
          "wooden classroom with a blackboard, desks and tall windows. Cinematic lighting, detailed textures, high quality animated film.")
NEGATIVE = "blurry, low quality, distorted, deformed, extra limbs, text, watermark, static, flickering"


def pose_rows(manifest: dict) -> list[list[float]]:
    """CameraCtrl rows: index, fx/W, fy/H, cx/W, cy/H, 0, 0, then w2c[:3, :4] row-major."""
    width, height = manifest["width"], manifest["height"]
    rows = []
    for camera in manifest["cameras"]:
        (fx, _, cx), (_, fy, cy), _ = camera["K"]
        w2c = np.linalg.inv(np.array(camera["c2w"], dtype=np.float64))
        rows.append([float(camera["index"]), fx / width, fy / height, cx / width, cy / height, 0.0, 0.0, *w2c[:3, :4].reshape(-1).tolist()])
    return rows


def stub_sparse_attention() -> None:
    """VideoX-Fun imports its Triton sparse-attention kernels unconditionally, but Wan2.2 never calls them.
    Without Triton (Windows Smart App Control blocks triton-windows' compiled DLL) they become stubs that fail if called."""
    try:
        import triton  # noqa: F401
    except ImportError:
        stub = types.ModuleType("videox_fun.models.attention_kernel")

        def missing(*_args, **_kwargs):
            raise RuntimeError("Sparse linear attention needs Triton.")

        for name in ("_sparse_linear_attention", "get_block_map", "mean_pool", "sparse_linear_attention_varlen"):
            setattr(stub, name, missing)
        sys.modules[stub.__name__] = stub


def load_pipeline(videox: Path, model: Path, memory_mode: str):
    import torch
    from omegaconf import OmegaConf

    sys.path.insert(0, str(videox))
    stub_sparse_attention()
    from diffusers import FlowMatchEulerDiscreteScheduler
    from videox_fun.models import AutoencoderKLWan3_8, AutoTokenizer, Wan2_2Transformer3DModel, WanT5EncoderModel
    from videox_fun.pipeline import Wan2_2FunControlPipeline
    from videox_fun.utils import apply_gpu_memory_mode, filter_kwargs

    config = OmegaConf.load(videox / "config/wan2.2/wan_civitai_5b.yaml")
    dtype = torch.bfloat16
    transformer = Wan2_2Transformer3DModel.from_pretrained(
        str(model / config["transformer_additional_kwargs"].get("transformer_low_noise_model_subpath", "transformer")),
        transformer_additional_kwargs=OmegaConf.to_container(config["transformer_additional_kwargs"]), torch_dtype=dtype)
    vae = AutoencoderKLWan3_8.from_pretrained(str(model / config["vae_kwargs"]["vae_subpath"]),
                                              additional_kwargs=OmegaConf.to_container(config["vae_kwargs"])).to(dtype)
    tokenizer = AutoTokenizer.from_pretrained(str(model / config["text_encoder_kwargs"]["tokenizer_subpath"]))
    text_encoder = WanT5EncoderModel.from_pretrained(
        str(model / config["text_encoder_kwargs"]["text_encoder_subpath"]),
        additional_kwargs=OmegaConf.to_container(config["text_encoder_kwargs"]), low_cpu_mem_usage=True, torch_dtype=dtype).eval()
    scheduler = FlowMatchEulerDiscreteScheduler(**filter_kwargs(FlowMatchEulerDiscreteScheduler, OmegaConf.to_container(config["scheduler_kwargs"])))
    pipeline = Wan2_2FunControlPipeline(transformer=transformer, transformer_2=None, vae=vae, tokenizer=tokenizer,
                                        text_encoder=text_encoder, scheduler=scheduler)
    apply_gpu_memory_mode(pipeline, memory_mode, torch.device("cuda"), dtype)
    return pipeline, config["transformer_additional_kwargs"].get("boundary", 0.875)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", type=Path, nargs="+", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seeds", default="0,1,2")
    parser.add_argument("--steps", type=int, default=50)
    parser.add_argument("--guidance", type=float, default=6.0)
    parser.add_argument("--shift", type=float, default=5.0)
    # On 16 GB, model_cpu_offload peaked at 13.6 GB dedicated plus 4.7 GB spilled into shared memory and crawled.
    # Sequential offload streams the bf16 weights layer by layer, so the numbers stay those of the model.
    parser.add_argument("--memory-mode", default="sequential_cpu_offload")
    parser.add_argument("--videox", type=Path, default=Path(__file__).parents[3] / ".local/videox/VideoX-Fun")
    parser.add_argument("--model", type=Path, default=Path(__file__).parents[3] / ".local/videox/models/Wan2.2-Fun-5B-Control-Camera")
    parser.add_argument("--prompt", default=PROMPT)
    args = parser.parse_args()

    shots = []
    for path in args.bundle:
        bundle = Bundle(path)
        manifest = bundle.manifest
        if manifest.get("spec") != "wan2.2-fun-5b-camera":
            raise SystemExit(f"{path} is for {manifest.get('spec')}, not wan2.2-fun-5b-camera.")
        shots.append((path, bundle, manifest))
    args.out.mkdir(parents=True, exist_ok=True)
    name = lambda manifest, seed: f"{manifest['shotId']}-wan22cam-s{seed}"  # noqa: E731
    seeds = [int(seed) for seed in args.seeds.split(",")]
    # Seed-major order: every shot gets seed 0 before any shot gets seed 1, so a stopped run still covers all shots.
    todo = [(seed, shot) for seed in seeds for shot in shots
            if not ((args.out / f"{name(shot[2], seed)}.mp4").exists() and (args.out / f"{name(shot[2], seed)}.json").exists())]
    if not todo:
        print(json.dumps({"skipped": [name(shot[2], seed) for seed in seeds for shot in shots]}))
        return

    import imageio
    import torch
    from PIL import Image

    pipeline, boundary = load_pipeline(args.videox, args.model, args.memory_mode)
    from videox_fun.data.utils import process_pose_params
    from videox_fun.utils import get_image_to_video_latent

    commit = subprocess.run(["git", "-C", str(args.videox), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    for seed, (path, bundle, manifest) in todo:
        width, height, frames, shot = manifest["width"], manifest["height"], len(manifest["cameras"]), manifest["shotId"]
        rows = pose_rows(manifest)
        (args.out / f"{shot}-wan22cam-poses.txt").write_text("\n" + "\n".join(" ".join(repr(v) for v in row) for row in rows) + "\n")
        # Original size = sample size, so the loader keeps the normalized intrinsics as they are and K comes back exact.
        plucker = process_pose_params(rows, width=width, height=height, original_pose_width=width, original_pose_height=height)
        control_camera = plucker[:frames].permute([3, 0, 1, 2]).unsqueeze(0)
        video, mask, _ = get_image_to_video_latent([Image.fromarray(bundle.image("rgb", 0))], None, video_length=frames, sample_size=[height, width])
        torch.cuda.reset_peak_memory_stats()
        started = time.perf_counter()
        with torch.no_grad():
            sample = pipeline(
                args.prompt, num_frames=frames, negative_prompt=NEGATIVE, height=height, width=width,
                generator=torch.Generator(device="cuda").manual_seed(seed), guidance_scale=args.guidance,
                num_inference_steps=args.steps, video=video, mask_video=mask, control_video=None,
                control_camera_video=control_camera, ref_image=None, boundary=boundary, shift=args.shift,
            ).videos
        seconds = time.perf_counter() - started
        clip = (sample[0].permute(1, 2, 3, 0).clamp(0, 1).float().numpy() * 255).round().astype(np.uint8)
        video_path = args.out / f"{name(manifest, seed)}.mp4"
        imageio.mimsave(video_path, list(clip), fps=manifest["fps"], quality=9, macro_block_size=16)
        record = {
            "backbone": "Wan2.2-Fun-5B-Control-Camera", "model": str(args.model), "videox_fun_commit": commit,
            "weights": "bf16", "memory_mode": args.memory_mode, "teacache": False, "seed": seed, "steps": args.steps,
            "guidance": args.guidance, "shift": args.shift, "sampler": "Flow", "prompt": args.prompt, "negative_prompt": NEGATIVE,
            "bundle": str(path), "spec": manifest["spec"], "shot": shot, "frames": int(clip.shape[0]), "size": [width, height],
            "fps": manifest["fps"], "start_image": "bundle rgb/0000.png", "seconds": seconds,
            "peak_vram_gb": torch.cuda.max_memory_allocated() / 2**30, "video": video_path.name,
        }
        (args.out / f"{name(manifest, seed)}.json").write_text(json.dumps(record, indent=1))
        print(json.dumps({key: record[key] for key in ("shot", "seed", "seconds", "peak_vram_gb", "frames")}), flush=True)


if __name__ == "__main__":
    main()
