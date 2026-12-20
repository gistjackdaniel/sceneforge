"""Regenerate only what an edit changed, and write the receipt that nothing else did. (Edit preservation, 2026-12-20)

The editor's lab server runs this for a Generate video job that has an anchor: an approved clip of the same shot made
before the edit. The job folder holds the queue of one clip and the bundle after the edit, as for any job. Steps:

1. `mask`: the edited subjects' pixels before or after the edit, from both bundles' `instance` channel, grown by 8 px
   for the masked way and 32 px for the paste way (E1, 2026-12-08).
2. `generate`: with `--render h3`, `h3_queue.py generate` of the queue. The masked way adds `--edit ANCHOR MASK`, so the
   model regenerates the region with the anchor outside it. The paste way regenerates the whole shot, because masked
   regeneration fills the region from its surroundings and does not draw an added object. With `--render api`,
   `api_render.py --backend B` regenerates the whole shot on a video API; an API takes no mask, so only the paste way.
3. `composite`: the anchor outside the mask, the regenerated clip inside it, written as `edited.mp4`.
4. `measure`: section 6 numbers of `edited.mp4` against the anchor, written as `locality.json` in the shape of the
   editor's `editLocalitySchema`, with the seam at the mask's edge. LPIPS is measured where the `lpips` package is
   installed, else null.

Exit 0 only when `edited.mp4` and `locality.json` were written.

    python edit_job.py --queue F/queue.json --folder F --anchor-bundle A/shot-h3-ref2va-conditions.tar \
        --anchor-clip A/shot-h3-R2g5pf-s0.mp4 --instances actor-b --path masked --comfy-dir /opt/runtimes/ComfyUI
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from camera_metrics import Bundle  # noqa: E402
from edit_locality import composite, differences, edit_mask, frame_count_check, grow, read_mask, read_video, seam  # noqa: E402
from h3_queue import bundle, load  # noqa: E402

SCRIPTS = Path(__file__).resolve().parent
GROW = {"masked": 8, "paste": 32}
EDITED = "edited.mp4"
MASK = "mask.mp4"
LOCALITY = "locality.json"


def receipt(anchor: np.ndarray, regenerated: np.ndarray, edited: np.ndarray, mask: np.ndarray) -> dict:
    """The receipt in the editor's `editLocalitySchema` shape."""
    numbers = {**differences(anchor, edited, mask), **seam(anchor, regenerated, edited, mask)}
    lpips_out = None
    try:
        from edit_locality import lpips_maps

        maps = lpips_maps(anchor, edited, "cpu")
        lpips_out = float(maps[~mask].mean()) if (~mask).any() else None
    except ImportError:
        pass
    return {"maskShare": numbers["mask_share"], "leakOut": numbers["leak_out"], "madOut": numbers["mad_out"],
            "madIn": numbers["mad_in"], "lpipsOut": lpips_out, "seamExcess": numbers["seam_excess"], "seamShare": numbers["seam_share"]}


API_CLIP = "regenerated.mp4"


def generate_command(queue: Path, folder: Path, path: str, anchor_clip: Path, extra: list[str], correction: str | None = None) -> list[str]:
    edit = ["--edit", str(anchor_clip), str(folder / MASK)] if path == "masked" else []
    return [sys.executable, "-u", str(SCRIPTS / "h3_queue.py"), "generate", str(queue), "--bundles", str(folder),
            "--runs", str(folder), *extra, *edit, *(["--correction", correction] if correction else [])]


def api_command(backend: str, after: Path, cast: Path, folder: Path, seed: int, correction: str | None = None) -> list[str]:
    return [sys.executable, "-u", str(SCRIPTS / "api_render.py"), "--backend", backend, "--bundle", str(after), "--cast", str(cast),
            "--out", str(folder / API_CLIP), "--seed", str(seed), *(["--correction", correction] if correction else [])]


def main() -> None:
    from run_h3_ref2va import write_mp4

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--queue", type=Path, required=True)
    parser.add_argument("--folder", type=Path, required=True)
    parser.add_argument("--anchor-bundle", type=Path, required=True)
    parser.add_argument("--anchor-clip", type=Path, required=True)
    parser.add_argument("--instances", required=True, help="Comma-separated subject ids of the edited subjects.")
    parser.add_argument("--path", choices=sorted(GROW), required=True)
    parser.add_argument("--render", choices=["h3", "api"], default="h3")
    parser.add_argument("--backend", help="api_render.py backend, with --render api.")
    parser.add_argument("--correction", help="clip_review.py's correction, passed to the generator's prompt.")
    args, extra = parser.parse_known_args()
    if args.render == "api" and (args.path != "paste" or not args.backend):
        parser.error("--render api takes --backend and only --path paste: an API takes no mask.")

    clips = load(args.queue)
    if len(clips) != 1:
        raise SystemExit(f"{args.queue}: an edit job makes one clip, the queue has {len(clips)}.")
    clip = clips[0]
    before, after = Bundle(args.anchor_bundle), Bundle(bundle(args.folder, clip.shot))
    if len(before.manifest["cameras"]) != len(after.manifest["cameras"]):
        raise SystemExit("The bundles before and after the edit differ in frame count.")
    mask = grow(edit_mask(before, after, args.instances.split(",")), GROW[args.path])
    write_mp4(args.folder / MASK, np.repeat((mask * 255).astype(np.uint8)[..., None], 3, -1), after.manifest["fps"])
    print(json.dumps({"mask": MASK, "share": float(mask.mean())}), flush=True)

    if args.render == "api":
        command = api_command(args.backend, bundle(args.folder, clip.shot), clip.cast, args.folder, clip.seed, args.correction)
        regenerated = args.folder / API_CLIP
    else:
        command = generate_command(args.queue, args.folder, args.path, args.anchor_clip, extra, args.correction)
        regenerated = args.folder / f"{clip.name}.mp4"
    if subprocess.run(command).returncode != 0:
        raise SystemExit(f"{Path(command[2]).name} did not make the clip.")
    if not regenerated.exists():
        raise SystemExit(f"{Path(command[2]).name} wrote no {regenerated.name}.")

    anchor, fresh, mask = read_video(args.anchor_clip), read_video(regenerated), read_mask(args.folder / MASK)
    frame_count_check(anchor, fresh, mask)
    write_mp4(args.folder / EDITED, composite(anchor, fresh, mask), 24)
    # The receipt is of the file the editor plays, encoding loss included.
    edited = read_video(args.folder / EDITED)
    record = receipt(anchor, fresh, edited, mask)
    (args.folder / LOCALITY).write_text(json.dumps(record, indent=1))
    print(json.dumps({"edited": EDITED, **record}), flush=True)


if __name__ == "__main__":
    main()
