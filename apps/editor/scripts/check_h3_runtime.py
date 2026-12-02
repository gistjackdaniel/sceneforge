"""Check that this machine runs MiniMax H3 Ref2VA with the 8-step PDD distillation at full speed.

Each line is PASS, WARN or FAIL with what was found and what to change. The script exits with 1 when a line fails.
Run it with the Python that runs ComfyUI, because it probes that environment's torch and comfy-kitchen:

    .local/comfyui/venv/Scripts/python apps/editor/scripts/check_h3_runtime.py

Pass the same `--models` and `--pdd` values that you pass to run_h3_ref2va.py. See h3_setup.md.
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import comfy_kitchen
import torch

sys.path.insert(0, str(Path(__file__).parent))
from run_h3_ref2va import MODELS, model_override  # noqa: E402

PDD_NODE_PACK = "ComfyUI-MiniMax-H3-PDD-Acc"
# The PDD node pack needs the carried-audio mechanics of ComfyUI 0.33.0.
MIN_COMFYUI = (0, 33, 0)
MODEL_FOLDERS = {"unet": ("diffusion_models", "unet"), "clip": ("text_encoders", "clip"), "video_vae": ("vae",), "audio_vae": ("vae",)}
BLACKWELL = 12


def sage_failure() -> str | None:
    """Why `--use-sage-attention` cannot run here, or None when a forward pass works on this GPU."""
    try:
        from sageattention import sageattn
    except ImportError:
        return "the sageattention package is not installed"
    q = torch.randn(1, 2, 64, 64, device="cuda", dtype=torch.float16)
    try:
        sageattn(q, q, q, tensor_layout="HND", is_causal=False)
    except Exception as error:  # A wheel built for another GPU architecture fails here in kernel-specific ways.
        return f"sageattention imports but fails on this GPU: {str(error).splitlines()[0]}"
    return None


def find(roots: list[Path], folders: tuple[str, ...], name: str) -> Path | None:
    return next((root / folder / name for root in roots for folder in folders if (root / folder / name).is_file()), None)


def checks(comfy_dir: Path, roots: list[Path], models: dict, pdd: str):
    if not torch.cuda.is_available():
        yield "FAIL", "gpu", "torch sees no CUDA device."
        return
    major, minor = torch.cuda.get_device_capability(0)
    vram = torch.cuda.get_device_properties(0).total_memory
    yield "PASS", "gpu", f"{torch.cuda.get_device_name(0)}, {vram / 2**30:.1f} GB, sm_{major}{minor}"

    # ComfyUI disables the comfy-kitchen CUDA backend below CUDA 13.0 (comfy/quant_ops.py). The check does the same.
    cuda_kernels = tuple(map(int, torch.version.cuda.split("."))) >= (13,)
    if not cuda_kernels:
        comfy_kitchen.registry.disable("cuda")
    yield ("PASS" if cuda_kernels else "FAIL", "cuda kernels",
           f"torch {torch.__version__}." + ("" if cuda_kernels else " ComfyUI turns its quantized CUDA kernels off below cu130, so INT8 and NVFP4 weights run "
                                            "through plain torch ops. Install a cu130 torch build. It needs NVIDIA driver 580 or newer."))

    nvfp4 = [models[key] for key in ("unet", "clip") if "nvfp4" in models[key].lower()]
    if nvfp4 and major < BLACKWELL:
        yield "WARN", "nvfp4", f"{', '.join(nvfp4)}: NVFP4 has no native kernel before Blackwell (RTX 50). Use the int8_convrot file."

    ck_attention = cuda_kernels and comfy_kitchen.int8_attention_is_available(torch.device("cuda"))
    sage = sage_failure()
    usable = [flag for flag, ok in (("--attention ck", ck_attention), ("--attention sage", sage is None)) if ok]
    yield (("PASS", "attention", f"Usable: {', '.join(usable)}.") if usable else
           ("FAIL", "attention", f"No quantized attention. Comfy Kitchen INT8 attention is unavailable, and {sage}. ComfyUI falls back to PyTorch attention."))

    version = re.search(r'__version__ = "(\d+)\.(\d+)\.(\d+)', (comfy_dir / "comfyui_version.py").read_text())
    found = tuple(map(int, version.groups()))
    yield "PASS" if found >= MIN_COMFYUI else "FAIL", "comfyui", f"{'.'.join(map(str, found))}, the PDD node pack needs {'.'.join(map(str, MIN_COMFYUI))} or newer."

    pack = comfy_dir / "custom_nodes" / PDD_NODE_PACK
    yield ("PASS", "pdd node pack", str(pack)) if (pack / "nodes.py").is_file() else ("FAIL", "pdd node pack", f"Clone {PDD_NODE_PACK} into {pack.parent}.")
    pdd_path = comfy_dir / "models" / "pdd_acc" / pdd
    yield ("PASS", "pdd file", str(pdd_path)) if pdd_path.is_file() else ("FAIL", "pdd file", f"Put {pdd} in {pdd_path.parent}.")

    for key, folders in MODEL_FOLDERS.items():
        path = find(roots, folders, models[key])
        yield ("PASS", key, str(path)) if path else ("FAIL", key, f"{models[key]} is not in {' or '.join(folders)} under {', '.join(map(str, roots))}.")
        if key == "unet" and path and path.stat().st_size > vram:
            yield ("WARN", "trunk fits vram", f"{path.stat().st_size / 2**30:.1f} GB trunk on a {vram / 2**30:.1f} GB card. ComfyUI offloads part of it and "
                   f"re-applies the PDD LoRA to the offloaded modules on every step. Bake the trunk with the node pack's bake_pdd_trunk.py.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--comfy-dir", type=Path, default=Path(__file__).parents[3] / ".local/comfyui/ComfyUI")
    parser.add_argument("--models-dir", type=Path, nargs="*", default=[], help="Model roots from extra_model_paths.yaml. ComfyUI's own models folder is always searched.")
    parser.add_argument("--models", nargs="*", default=[], type=model_override, metavar="KEY=FILE", help=f"Model files that replace the defaults. Keys: {', '.join(MODELS)}.")
    parser.add_argument("--pdd", default="MiniMax-H3-Ref2VA-Acc-8Step.safetensors")
    args = parser.parse_args()

    models = MODELS | dict(args.models)
    results = list(checks(args.comfy_dir, [args.comfy_dir / "models", *args.models_dir], models, args.pdd))
    for status, name, detail in results:
        print(f"{status:<5} {name:<16} {detail}")
    raise SystemExit(any(status == "FAIL" for status, _, _ in results))


if __name__ == "__main__":
    main()
