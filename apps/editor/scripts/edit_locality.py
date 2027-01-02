"""Edit locality of a regenerated clip (evaluation protocol section 6): the mask, the composite and the numbers.

An edit changes part of a shot. The approved clip of the shot before the edit is the anchor. The edited region is
regenerated, and outside it the anchor's pixels are kept. Three steps, one subcommand each:

- `mask`: the region to regenerate. Every pixel of the named instances in the bundle before the edit or after it,
  grown by `--grow` px. An added or removed object is in one of the two bundles only. White is the region. The video goes to `run_h3_ref2va.py --edit` and to `measure`.
- `composite`: the anchor outside the mask, the regenerated clip inside it.
- `measure`: the protocol numbers of an edited clip against the anchor. Outside the mask, the mean absolute 8-bit RGB
  difference (`mad_out`), LPIPS (`lpips_out`) and the leak ratio (`leak_out`, the share of pixels whose largest
  channel difference is over 8). Inside the mask, the same two differences. Inside smaller than outside means the
  edit did not happen. With `--regenerated`, also the seam at the mask's edge (`seam_excess`, `seam_share`).

The seam is what the composite adds at the mask's edge that neither source has: on the pixels next to the edge, the
luminance gradient of the edited clip beyond the larger of the anchor's and the regenerated clip's. A natural edge
that runs along the mask is in a source too and does not count. `seam_share` is the share of edge pixels whose excess
is over `LEAK_LEVEL`. The locality numbers cannot see a seam: outside the mask is the anchor's either way (E1).

LPIPS is AlexNet LPIPS with its spatial map averaged over the region. It runs on the CPU by default, so it never takes
GPU memory from a generation.

    python edit_locality.py mask --before before.tar --after after.tar --instances inst_fixture_actor_b --out mask.mp4
    python edit_locality.py composite --anchor anchor.mp4 --regenerated regen.mp4 --mask mask.mp4 --out edit.mp4
    python edit_locality.py measure --anchor anchor.mp4 --edited edit.mp4 --mask mask.mp4 --label E1 --out m.json
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402

GROW_PX = 8
LEAK_LEVEL = 8


def instance_mask(bundle: Bundle, instances: list[str]) -> np.ndarray:
    """(F, H, W) bool: pixels of the named instances in each frame of the bundle's `instance` channel. Names the bundle
    lacks add nothing."""
    colors = {entry["persistentId"]: entry["color"] for entry in bundle.manifest["instances"]}
    present = [colors[name] for name in instances if name in colors]
    frames = []
    for index in range(len(bundle.manifest["cameras"])):
        image = bundle.image("instance", index)
        frames.append(np.any([(image == color).all(-1) for color in present], axis=0) if present else np.zeros(image.shape[:2], dtype=bool))
    return np.stack(frames)


def edit_mask(before: Bundle, after: Bundle, instances: list[str]) -> np.ndarray:
    """Pixels of the named instances before or after the edit. Stops when neither bundle has one of them."""
    known = {entry["persistentId"] for bundle in (before, after) for entry in bundle.manifest["instances"]}
    missing = [name for name in instances if name not in known]
    if missing:
        raise SystemExit(f"Neither bundle has instance {', '.join(missing)}. They have {', '.join(sorted(known))}.")
    return instance_mask(before, instances) | instance_mask(after, instances)


def grow(mask: np.ndarray, pixels: int) -> np.ndarray:
    """Each frame's mask grown by `pixels` in every direction (a square structuring element)."""
    from scipy.ndimage import binary_dilation

    if pixels == 0:
        return mask
    return binary_dilation(mask, structure=np.ones((1, 2 * pixels + 1, 2 * pixels + 1), dtype=bool))


def read_video(path: Path) -> np.ndarray:
    import av

    with av.open(str(path)) as container:
        return np.stack([frame.to_ndarray(format="rgb24") for frame in container.decode(video=0)])


def read_mask(path: Path) -> np.ndarray:
    return read_video(path)[..., 0] >= 128


def composite(anchor: np.ndarray, regenerated: np.ndarray, mask: np.ndarray) -> np.ndarray:
    return np.where(mask[..., None], regenerated, anchor)


def differences(anchor: np.ndarray, edited: np.ndarray, mask: np.ndarray) -> dict:
    """Pixel numbers of section 6. Regions with no pixel give None."""
    diff = np.abs(anchor.astype(np.int16) - edited.astype(np.int16))
    outside, inside = ~mask, mask
    mean = lambda values, region: float(values[region].mean()) if region.any() else None  # noqa: E731
    return {
        "mad_out": mean(diff.mean(-1), outside),
        "mad_in": mean(diff.mean(-1), inside),
        "leak_out": mean((diff.max(-1) > LEAK_LEVEL).astype(np.float64), outside),
        "mask_share": float(mask.mean()),
    }


def edge_band(mask: np.ndarray) -> np.ndarray:
    """(F, H, W) bool: pixels whose 4-neighbourhood crosses the mask's edge, on both sides of it."""
    band = np.zeros_like(mask)
    vertical = mask[:, 1:, :] != mask[:, :-1, :]
    horizontal = mask[:, :, 1:] != mask[:, :, :-1]
    band[:, 1:, :] |= vertical
    band[:, :-1, :] |= vertical
    band[:, :, 1:] |= horizontal
    band[:, :, :-1] |= horizontal
    return band


def gradient_magnitude(clip: np.ndarray) -> np.ndarray:
    """(F, H, W) central-difference gradient magnitude of Rec. 601 luminance, in 8-bit units."""
    luma = clip[..., :3].astype(np.float64) @ np.array([0.299, 0.587, 0.114])
    dy, dx = np.gradient(luma, axis=(1, 2))
    return np.hypot(dx, dy)


def seam(anchor: np.ndarray, regenerated: np.ndarray, edited: np.ndarray, mask: np.ndarray) -> dict:
    """The composite's own edge at the mask's boundary. None when the mask has no edge."""
    band = edge_band(mask)
    if not band.any():
        return {"seam_excess": None, "seam_share": None}
    sources = np.maximum(gradient_magnitude(anchor), gradient_magnitude(regenerated))
    excess = np.clip(gradient_magnitude(edited) - sources, 0, None)[band]
    return {"seam_excess": float(excess.mean()), "seam_share": float((excess > LEAK_LEVEL).mean())}


def lpips_maps(anchor: np.ndarray, edited: np.ndarray, device: str, batch: int = 4) -> np.ndarray:
    """(F, H, W) AlexNet LPIPS spatial maps."""
    import lpips
    import torch

    model = lpips.LPIPS(net="alex", spatial=True, verbose=False).to(device).eval()
    to_tensor = lambda frames: torch.from_numpy(frames).to(device).permute(0, 3, 1, 2).float() / 127.5 - 1  # noqa: E731
    maps = []
    with torch.no_grad():
        for start in range(0, len(anchor), batch):
            maps.append(model(to_tensor(anchor[start:start + batch]), to_tensor(edited[start:start + batch]))[:, 0].cpu().numpy())
    return np.concatenate(maps)


def frame_count_check(*clips: np.ndarray) -> None:
    shapes = {clip.shape[:3] for clip in clips}
    if len(shapes) != 1:
        raise SystemExit(f"The clips and the mask differ in frames or size: {sorted(shapes)}.")


def main() -> None:
    from run_h3_ref2va import write_mp4

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    mask_command = commands.add_parser("mask")
    mask_command.add_argument("--before", type=Path, required=True)
    mask_command.add_argument("--after", type=Path, required=True)
    mask_command.add_argument("--instances", required=True, help="Comma-separated persistent ids of the edited instances.")
    mask_command.add_argument("--grow", type=int, default=GROW_PX)
    mask_command.add_argument("--out", type=Path, required=True)
    composite_command = commands.add_parser("composite")
    composite_command.add_argument("--anchor", type=Path, required=True)
    composite_command.add_argument("--regenerated", type=Path, required=True)
    composite_command.add_argument("--mask", type=Path, required=True)
    composite_command.add_argument("--out", type=Path, required=True)
    measure_command = commands.add_parser("measure")
    measure_command.add_argument("--anchor", type=Path, required=True)
    measure_command.add_argument("--edited", type=Path, required=True)
    measure_command.add_argument("--mask", type=Path, required=True)
    measure_command.add_argument("--label", required=True)
    measure_command.add_argument("--regenerated", type=Path, help="The regenerated clip, to measure the seam at the mask's edge.")
    measure_command.add_argument("--device", default="cpu")
    measure_command.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    if args.command == "mask":
        before, after = Bundle(args.before), Bundle(args.after)
        instances = args.instances.split(",")
        if len(before.manifest["cameras"]) != len(after.manifest["cameras"]):
            raise SystemExit("The bundles before and after the edit differ in frame count.")
        mask = grow(edit_mask(before, after, instances), args.grow)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        write_mp4(args.out, np.repeat((mask * 255).astype(np.uint8)[..., None], 3, -1), before.manifest["fps"])
        print(json.dumps({"mask": str(args.out), "frames": len(mask), "share": float(mask.mean())}))
    elif args.command == "composite":
        anchor, regenerated, mask = read_video(args.anchor), read_video(args.regenerated), read_mask(args.mask)
        frame_count_check(anchor, regenerated, mask)
        write_mp4(args.out, composite(anchor, regenerated, mask), 24)
        print(json.dumps({"composite": str(args.out), "frames": len(mask)}))
    else:
        anchor, edited, mask = read_video(args.anchor), read_video(args.edited), read_mask(args.mask)
        frame_count_check(anchor, edited, mask)
        numbers = differences(anchor, edited, mask)
        maps = lpips_maps(anchor, edited, args.device)
        numbers["lpips_out"] = float(maps[~mask].mean()) if (~mask).any() else None
        numbers["lpips_in"] = float(maps[mask].mean()) if mask.any() else None
        if args.regenerated:
            regenerated = read_video(args.regenerated)
            frame_count_check(anchor, regenerated, mask)
            numbers.update(seam(anchor, regenerated, edited, mask))
        record = {"label": args.label, "anchor": str(args.anchor), "edited": str(args.edited), "mask": str(args.mask),
                  "frames": len(mask), "leak_level": LEAK_LEVEL, **numbers}
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(record, indent=1))
        print(json.dumps(record))


if __name__ == "__main__":
    main()
