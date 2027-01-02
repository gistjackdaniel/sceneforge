"""Does a reference voice reach the voice H3 gives an actor? (actor identity plan, I7)

Two clips of one shot and seed differ only by a reference voice (`run_h3_ref2va.py --voice`). The measure is pitch:
the median fundamental frequency (F0) of the voiced frames of each clip's sound and of the reference. If the reference
carries, the clip with it moves from the clip without it toward the reference; `moved` is that share (1: all the way,
0: not at all, negative: away). Pitch is one part of a voice; it is the part a stand-in reference can change on purpose.

F0 is read per 40 ms frame, 10 ms apart, by autocorrelation between 60 and 400 Hz. A frame counts as voiced when it is
loud enough (`GATE` of the sound's RMS) and its autocorrelation peak passes `CLARITY` of its energy. A clip's room tone
also has such frames (90 in 8 s of a clip with no line, 2026-12-18), so `--window` keeps the seconds the lines take.

    python voice_following.py --reference voice.wav --with with.mp4 --without without.mp4 --window 4.0,8.0 --out voice.json
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

LOW, HIGH = 60.0, 400.0
GATE = 0.3
CLARITY = 0.4


def pitch(sound: np.ndarray, rate: int) -> np.ndarray:
    """F0 in Hz of each voiced frame of a mono sound."""
    size, hop = int(0.04 * rate), int(0.01 * rate)
    floor = GATE * np.sqrt(np.mean(sound**2))
    window = np.hanning(size)
    shortest, longest = int(rate / HIGH), int(rate / LOW)
    found = []
    for start in range(0, len(sound) - size, hop):
        frame = sound[start:start + size] * window
        if np.sqrt(np.mean(frame**2)) < floor:
            continue
        correlation = np.correlate(frame, frame, "full")[size - 1:]
        lag = shortest + int(np.argmax(correlation[shortest:longest]))
        if correlation[lag] > CLARITY * correlation[0]:
            found.append(rate / lag)
    return np.array(found)


def read_sound(path: Path) -> tuple[np.ndarray, int]:
    """The sound of a video or audio file as mono floats, and its rate."""
    import av

    with av.open(str(path)) as container:
        stream = container.streams.audio[0]
        chunks = [frame.to_ndarray().astype(np.float64) for frame in container.decode(stream)]
        rate = stream.rate
    sound = np.concatenate(chunks, axis=-1)
    if sound.dtype.kind == "i" or np.abs(sound).max() > 1.5:
        sound = sound / 32768.0
    return sound.mean(axis=0) if sound.ndim == 2 else sound, rate


def follow_voice(reference: np.ndarray, with_voice: np.ndarray, without: np.ndarray) -> dict:
    """Median F0 of each, and the share of the way the clip with the reference moved toward it."""
    medians = {name: float(np.median(values)) if len(values) else None
               for name, values in (("reference", reference), ("with", with_voice), ("without", without))}
    gap = None if None in medians.values() else medians["reference"] - medians["without"]
    moved = None if not gap else (medians["with"] - medians["without"]) / gap
    return {"medianF0": medians, "voicedFrames": {"reference": len(reference), "with": len(with_voice), "without": len(without)},
            "moved": moved}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--with", dest="with_voice", type=Path, required=True)
    parser.add_argument("--without", type=Path, required=True)
    parser.add_argument("--window", help="START,END seconds of the clips to read, where the lines are.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    start, end = (float(value) for value in args.window.split(",")) if args.window else (0.0, float("inf"))

    def clip(path: Path) -> np.ndarray:
        sound, rate = read_sound(path)
        return pitch(sound[int(start * rate):int(min(end * rate, len(sound)))], rate)

    report = follow_voice(pitch(*read_sound(args.reference)), clip(args.with_voice), clip(args.without))
    report["window"] = [start, end]
    args.out.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
