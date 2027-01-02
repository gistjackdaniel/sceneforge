"""Generate and measure a queue of H3 Ref2VA clips, on any machine. (H3 adapter plan, lab handover)

A queue file names recipes and the clips to make with them:

    {"recipes": {"R3s1": {"cast": "artifacts/h3-a5/cast.json",
                          "args": ["--video", "none", "--control", "depth:1.0", "--control", "pose_visible:0.7",
                                   "--pdd", "MiniMax-H3-Ref2VA-Acc-8Step.safetensors"]}},
     "runs": [{"recipe": "R3s1", "shot": "eval-h-cross", "seeds": [0, 1, 2]}]}

An optional `"pairs": {"eval-amb-alive": "eval-amb-still"}` names a control shot for a shot: the `live` family then
measures each clip against the control's clip of the same recipe and seed (`liveliness.py --paired`).

A clip is `<shot>-h3-<recipe>-s<seed>`, the name `run_h3_ref2va.py --tag <recipe>` gives it. Both steps skip what is
already on disk, so a stopped queue is resumed by running the same command again.

`generate` runs with the Python that runs ComfyUI. It starts one `run_h3_ref2va.py` process per clip: on a 16 GB card a
second clip in one ComfyUI process failed 4 times out of 14. A failed clip is tried once more with `--reserve-vram 1.5`.
Options it does not know, such as `--comfy-dir`, `--models` and `--attention`, go to `run_h3_ref2va.py` unchanged.

`measure` runs with the Python of the estimator environment (`setup_estimators.sh`). Per clip it writes
`cam-`, `pose-` and `first-<clip>.json` into the metrics folder, and `leak-`, `shake-` (camera_shake_metrics.py) and
`live-` (liveliness.py) with `--families` naming them. A clip whose first frame copies the room photo gets a patched copy
in `<runs>/patched` and a `cam-<shot>-h3-<recipe>f1-s<seed>.json`. The floor of each shot (the bundle's own `rgb`, label
`floor-photoreal`) is measured once; the shake floor is `shake-floor-<shot>.json`, and each clip's shake is judged on it.

    python h3_queue.py generate artifacts/h3-lab/queue-facing.json --bundles B --runs R --comfy-dir /opt/runtimes/ComfyUI
    python h3_queue.py measure artifacts/h3-lab/queue-facing.json --bundles B --runs R --metrics M
    python joint_pass.py M
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tarfile
from dataclasses import dataclass
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
FLOOR = "floor-photoreal"
FAMILIES = ("camera", "pose", "first", "leak", "shake", "live")


@dataclass(frozen=True)
class Clip:
    recipe: str
    shot: str
    seed: int
    cast: Path
    args: tuple[str, ...]
    paired: str | None = None  # the control shot whose clip of the same recipe and seed `live` divides by

    @property
    def name(self) -> str:
        return f"{self.shot}-h3-{self.recipe}-s{self.seed}"


def load(queue: Path) -> list[Clip]:
    """The queue's clips in file order. Raises `ValueError` for a run whose recipe the file does not define."""
    data = json.loads(queue.read_text(encoding="utf-8"))
    clips = []
    for run in data["runs"]:
        recipe = data["recipes"].get(run["recipe"])
        if recipe is None:
            raise ValueError(f"{queue}: no recipe {run['recipe']!r}.")
        for seed in run["seeds"]:
            clips.append(Clip(run["recipe"], run["shot"], seed, Path(recipe["cast"]), tuple(recipe["args"]),
                              data.get("pairs", {}).get(run["shot"])))
    return clips


def bundle(bundles: Path, shot: str) -> Path:
    return bundles / f"{shot}-h3-ref2va-conditions.tar"


def shake_floor(shot: str, metrics: Path) -> Path:
    """camera_shake_metrics.py --rgb of the shot's bundle, the floor every clip of the shot is judged on."""
    return metrics / f"shake-floor-{shot}.json"


def generate_command(clip: Clip, bundles: Path, runs: Path, extra: list[str]) -> list[str]:
    return [sys.executable, "-u", str(SCRIPTS / "run_h3_ref2va.py"), "--bundle", str(bundle(bundles, clip.shot)),
            "--out", str(runs), "--seeds", str(clip.seed), "--tag", clip.recipe, "--cast", str(clip.cast), *clip.args, *extra]


def room_picture(clip: Clip, bundles: Path, runs: Path) -> Path | None:
    """The room picture the clip was generated with.

    That is the cast's room file, or with `--room-plate FRAME` the bundle's clean plate at that frame, copied out under the runs folder.
    """
    if "--room-plate" in clip.args:
        frame = int(clip.args[clip.args.index("--room-plate") + 1])
        out = runs / "plates" / f"{clip.shot}-f{frame:04d}.png"
        if not out.exists():
            out.parent.mkdir(parents=True, exist_ok=True)
            with tarfile.open(bundle(bundles, clip.shot)) as tar:
                out.write_bytes(tar.extractfile(f"rgb_background/{frame:04d}.png").read())
        return out
    return next((Path(entry["file"]) for entry in json.loads(clip.cast.read_text(encoding="utf-8")) if entry["subject"] == "room"), None)


def measure_commands(clip: Clip, bundles: Path, runs: Path, metrics: Path, families: tuple[str, ...],
                     models: list[str]) -> list[tuple[Path, list[str]]]:
    """(result file, command) for each family not measured yet. The patched-copy camera is decided later."""
    shot_bundle, video = str(bundle(bundles, clip.shot)), str(runs / f"{clip.name}.mp4")
    common = ["--bundle", shot_bundle, "--video", video, "--label", clip.recipe, "--seed", str(clip.seed)]
    py = sys.executable
    wanted = {
        "camera": (metrics / f"cam-{clip.name}.json", [py, str(SCRIPTS / "camera_metrics.py"), "--estimator", "vggt", *models, *common]),
        "pose": (metrics / f"pose-{clip.name}.json", [py, str(SCRIPTS / "pose_metrics.py"), *common]),
        "leak": (metrics / f"leak-{clip.name}.json", [py, str(SCRIPTS / "leak_probe.py"), *common]),
        "shake": (metrics / f"shake-{clip.name}.json", [py, str(SCRIPTS / "camera_shake_metrics.py"), "--bundle", shot_bundle,
                                                         "--video", video, "--floor", str(shake_floor(clip.shot, metrics))]),
        "live": (metrics / f"live-{clip.name}.json", [py, str(SCRIPTS / "liveliness.py"), "--bundle", shot_bundle, "--video", video,
                                                       *(["--paired", str(runs / f"{clip.paired}-h3-{clip.recipe}-s{clip.seed}.mp4")] if clip.paired else [])]),
    }
    first = metrics / f"first-{clip.name}.json"
    room = room_picture(clip, bundles, runs) if "first" in families and not first.exists() else None
    if room is not None:
        wanted["first"] = (first, [
            py, str(SCRIPTS / "first_frame.py"), "--clip", video, "--room", str(room), "--label", clip.recipe,
            "--shot", clip.shot, "--seed", str(clip.seed), "--patch", str(runs / "patched" / f"{clip.shot}-h3-{clip.recipe}f1-s{clip.seed}.mp4")])
    return [(out, [*command, "--out", str(out)]) for family, (out, command) in wanted.items()
            if family in families and not out.exists()]


def floor_commands(shot: str, bundles: Path, metrics: Path, families: tuple[str, ...], models: list[str]) -> list[tuple[Path, list[str]]]:
    py, shot_bundle = sys.executable, str(bundle(bundles, shot))
    labelled = ["--bundle", shot_bundle, "--label", FLOOR]
    wanted = {
        "camera": (metrics / f"cam-{FLOOR}-{shot}.json", [py, str(SCRIPTS / "camera_metrics.py"), "--estimator", "vggt", *models, *labelled]),
        "pose": (metrics / f"pose-{FLOOR}-{shot}.json", [py, str(SCRIPTS / "pose_metrics.py"), *labelled]),
        "leak": (metrics / f"leak-{FLOOR}-{shot}.json", [py, str(SCRIPTS / "leak_probe.py"), *labelled]),
        # camera_shake_metrics.py takes no label.
        "shake": (shake_floor(shot, metrics), [py, str(SCRIPTS / "camera_shake_metrics.py"), "--bundle", shot_bundle, "--rgb"]),
    }
    return [(out, [*command, "--out", str(out)]) for family, (out, command) in wanted.items()
            if family in families and not out.exists()]


def run(command: list[str], log: Path) -> bool:
    with log.open("a") as stream:
        stream.write("$ " + " ".join(command) + "\n")
        stream.flush()
        return subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT).returncode == 0


def generate(clips: list[Clip], bundles: Path, runs: Path, extra: list[str]) -> int:
    runs.mkdir(parents=True, exist_ok=True)
    failed = 0
    for clip in clips:
        if (runs / f"{clip.name}.json").exists():
            continue
        command = generate_command(clip, bundles, runs, extra)
        ok = run(command, runs / f"{clip.recipe}.log") or ("--reserve-vram" not in extra and run([*command, "--reserve-vram", "1.5"], runs / f"{clip.recipe}.log"))
        failed += not ok
        print(json.dumps({"clip": clip.name, "generated": ok}), flush=True)
    return failed


def patched_camera_command(clip: Clip, bundles: Path, runs: Path, metrics: Path, models: list[str]) -> tuple[Path, list[str]] | None:
    """Camera of the frame-0-replaced copy, when `first_frame.py` flagged the clip and wrote the copy."""
    first, out = metrics / f"first-{clip.name}.json", metrics / f"cam-{clip.shot}-h3-{clip.recipe}f1-s{clip.seed}.json"
    if out.exists() or not first.exists() or not json.loads(first.read_text())["room_copy"]:
        return None
    return out, [sys.executable, str(SCRIPTS / "camera_metrics.py"), "--estimator", "vggt", *models, "--bundle", str(bundle(bundles, clip.shot)),
                 "--video", str(runs / "patched" / f"{clip.shot}-h3-{clip.recipe}f1-s{clip.seed}.mp4"),
                 "--label", f"{clip.recipe}f1", "--seed", str(clip.seed), "--out", str(out)]


def measure(clips: list[Clip], bundles: Path, runs: Path, metrics: Path, families: tuple[str, ...], models: list[str]) -> int:
    metrics.mkdir(parents=True, exist_ok=True)
    (runs / "patched").mkdir(parents=True, exist_ok=True)
    log, failed = metrics / "measure.log", 0

    def run_all(jobs: list[tuple[Path, list[str]]]) -> None:
        nonlocal failed
        for out, command in jobs:
            ok = run(command, log)
            failed += not ok
            print(json.dumps({"result": out.name, "measured": ok}), flush=True)

    for shot in dict.fromkeys(clip.shot for clip in clips):
        run_all(floor_commands(shot, bundles, metrics, families, models))
    for clip in clips:
        if not (runs / f"{clip.name}.mp4").exists():
            print(json.dumps({"clip": clip.name, "measured": False, "why": "no clip"}), flush=True)
            continue
        jobs = measure_commands(clip, bundles, runs, metrics, families, models)
        paired = runs / f"{clip.paired}-h3-{clip.recipe}-s{clip.seed}.mp4" if clip.paired else None
        if paired is not None and not paired.exists():
            jobs = [job for job in jobs if job[0] != metrics / f"live-{clip.name}.json"]
            if "live" in families:
                print(json.dumps({"clip": clip.name, "family": "live", "measured": False, "why": f"no paired clip {paired.name}"}), flush=True)
        run_all(jobs)
        patched = patched_camera_command(clip, bundles, runs, metrics, models) if "camera" in families else None
        run_all([patched] if patched else [])
    return failed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=["generate", "measure"])
    parser.add_argument("queue", type=Path)
    parser.add_argument("--bundles", type=Path, default=Path(".local/camera-baseline/bundles-photoreal"))
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--metrics", type=Path, help="Result folder of `measure`.")
    parser.add_argument("--families", default="camera,pose,first", help=f"Comma list for `measure`, from {', '.join(FAMILIES)}.")
    parser.add_argument("--camera-models", type=Path, help="VGGT model folder of `camera_metrics.py --models`.")
    args, extra = parser.parse_known_args()
    clips = load(args.queue)
    missing = sorted({str(bundle(args.bundles, clip.shot)) for clip in clips if not bundle(args.bundles, clip.shot).exists()})
    if missing:
        raise SystemExit("Missing bundles: " + ", ".join(missing))
    if args.step == "generate":
        failed = generate(clips, args.bundles, args.runs, extra)
    else:
        if extra:
            parser.error(f"unknown options for measure: {' '.join(extra)}")
        if not args.metrics:
            parser.error("measure needs --metrics")
        families = tuple(family.strip() for family in args.families.split(","))
        if unknown := set(families) - set(FAMILIES):
            parser.error(f"unknown families: {', '.join(sorted(unknown))}")
        models = ["--models", str(args.camera_models)] if args.camera_models else []
        failed = measure(clips, args.bundles, args.runs, args.metrics, families, models)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
