"""Finish an approved clip: clean-up, colour grade, comp, upscale and master, with a report that proves each with numbers.

The clip goes through five departments in this order. A department whose recipe section is missing or neutral does
nothing, and the report says so (`did` false, and `why`).

- `clean`: removes flicker. The light of a frame is its mean luma in linear light. Flicker is what is left of that
  series after a smooth curve (a local quadratic, about a third of a second wide), so a fade or a camera move is not
  flicker, and neither is a lamp that goes on or a cut. Each frame gets one gain, nothing local. `auto` acts only when
  the flicker is over `AUTO_FLICKER` percent.
- `grade`: white balance, exposure (real stops), contrast around mid grey and saturation, in linear light. When these
  push white over 1, a shoulder rolls the highlights back so that they do not clip: a value over `KNEE` then moves by
  less than the setting says. The `shadows` and `highlights` offsets are added to display values, because 0.1 of linear
  light would lift black to a mid grey.
- `comp`: vignette and halation at the clip's size and in linear light. Grain goes on last, at the output size.
- `upscale`: Lanczos. It adds pixels, not detail. The picture is never stretched: when the exact width is not an even
  number, a sliver of the source is cropped. It never shrinks a clip.
- `master`: one gain for the whole track to the loudness target, a true-peak limiter only where that gain needs it, then
  H.264 and AAC. No gain is over `MAX_GAIN_DB`, and a track under `NEAR_SILENT_LUFS` is left as it is.

Each number has up to three places. `before` is the clip, decoded (for `comp`, the graded picture that it was handed).
`departmentOut` is the picture in memory as that department handed it on. `after` is the finished file, decoded again, so
it also holds what the later departments and the encoder did. Luma, contrast, saturation and RGB are in 0-255 display values.

The finished file has the clip's frame count, frame rate and sound, in sync. Every frame's grain comes from `GRAIN_SEED`
and the frame's number, so the same clip and recipe give the same frames. Display values are read with the sRGB curve,
and are written as they are under the BT.709 tag. A clip with no colour matrix tag is read as BT.601, which is what
`write_mp4` in run_h3_ref2va.py writes.

    python finish.py --clip in.mp4 --recipe recipe.json --out master.mp4 --report report.json
"""
from __future__ import annotations

import argparse
import contextlib
import dataclasses
import hashlib
import io
import json
import math
import os
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from pathlib import Path
from typing import Callable, Iterable, Iterator

import numpy as np

SCHEMA = "sceneforge-finish-v1"
WORKERS = 4
WORKER_PIXELS = 25_000_000  # Output pixels in work at a time. A worker holds a few float copies of its frame, 100 MB each at 2160 lines.
ENCODER_THREADS = 8  # Fixed: x264's result depends on it.
DECODER_THREADS = 4  # Each holds a frame.
PLACES = ("before", "departmentOut", "after")
SAMPLES = 5  # Frames on which the comp is compared pixel by pixel.

LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
WHITE = 255 * 256  # swscale's 16-bit white is the 8-bit one shifted, not 65535.
MID_GREY = 0.18

AUTO_FLICKER = 0.5
KNEE = 0.6
BALANCE_STOPS = 0.35  # What a temperature or tint of 1 does to a channel.
VIGNETTE_STOPS = 1.5  # What a vignette of 1 takes from the corner.
HALATION_TINT = np.array([1.0, 0.3, 0.08], dtype=np.float32)
HALATION_LIGHT = 0.5
HALATION_FROM = 0.4  # Linear luma from which a highlight scatters.
GRAIN_CODE = 0.055  # Standard deviation at mid grey for a grain of 1, as a share of white.
GRAIN_SEED = 20261225

NEAR_SILENT_LUFS = -50.0
MAX_GAIN_DB = 12.0
DEFAULT_PEAK_DB = -1.0
AAC_BITS_PER_CHANNEL = 128_000


@dataclasses.dataclass(frozen=True)
class Number:
    low: float
    high: float
    neutral: object
    count: int = 1

    def refusal(self, value) -> str | None:
        values = value if self.count > 1 and isinstance(value, list) else [value]
        fits = len(values) == self.count and all(
            isinstance(one, (int, float)) and not isinstance(one, bool) and self.low <= one <= self.high for one in values)
        what = "a number" if self.count == 1 else f"a list of {self.count} numbers"
        return None if fits else f"{what} from {self.low:g} to {self.high:g}"


@dataclasses.dataclass(frozen=True)
class Choice:
    options: tuple
    neutral: object

    def refusal(self, value) -> str | None:
        fits = any(type(value) is type(option) and value == option for option in self.options)
        return None if fits else "one of " + ", ".join(json.dumps(option) for option in self.options)


RECIPE = {
    "clean": {"deflicker": Choice(("auto", "on", "off"), "off")},
    "comp": {"grain": Number(0, 1, 0), "vignette": Number(0, 1, 0), "halation": Number(0, 1, 0)},
    "grade": {
        "exposure": Number(-1, 1, 0), "contrast": Number(0.7, 1.4, 1), "saturation": Number(0, 1.5, 1),
        "temperature": Number(-1, 1, 0), "tint": Number(-1, 1, 0),
        "shadows": Number(-0.1, 0.1, [0, 0, 0], 3), "highlights": Number(-0.1, 0.1, [0, 0, 0], 3),
    },
    "upscale": {"height": Choice((1080, 1440, 2160), None), "method": Choice(("lanczos",), "lanczos")},
    "master": {"lufs": Number(-24, -12, None), "truePeakDb": Number(-3, 0, None), "crf": Number(8, 23, 16)},
}


def read_recipe(data: object) -> dict:
    """The whole recipe, with the neutral value where `data` has none. Stops on a key or a value that is not in `RECIPE`."""
    if not isinstance(data, dict):
        raise SystemExit("The recipe must be a JSON object.")
    for section, settings in data.items():
        if section not in RECIPE:
            raise SystemExit(f"The recipe has an unknown section {section!r}. Sections: {', '.join(RECIPE)}.")
        if not isinstance(settings, dict):
            raise SystemExit(f"The recipe's {section} must be a JSON object.")
        for key, value in settings.items():
            if key not in RECIPE[section]:
                raise SystemExit(f"The recipe has an unknown key {section}.{key}. Keys: {', '.join(RECIPE[section])}.")
            refusal = RECIPE[section][key].refusal(value)
            if refusal:
                raise SystemExit(f"The recipe's {section}.{key} is {json.dumps(value)}. It must be {refusal}.")
    if "upscale" in data and "height" not in data["upscale"]:
        raise SystemExit("The recipe's upscale needs a height.")
    return {section: {key: data.get(section, {}).get(key, rule.neutral) for key, rule in rules.items()}
            for section, rules in RECIPE.items()}


def idle(data: dict, recipe: dict, section: str) -> str | None:
    """Why the recipe gives this department nothing to do, or None when it has work."""
    if section not in data:
        return f"The recipe has no {section} section."
    if all(recipe[section][key] == rule.neutral for key, rule in RECIPE[section].items()):
        return f"Every {section} setting is neutral."
    return None


# Light

def srgb_to_linear(code: np.ndarray) -> np.ndarray:
    return np.where(code <= 0.04045, code / 12.92, ((code + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(linear: np.ndarray) -> np.ndarray:
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.maximum(linear, 0) ** (1 / 2.4) - 0.055)


STEPS = np.arange(65536) / 65535
LINEAR_TABLE = srgb_to_linear(STEPS).astype(np.float32)
CODE_TABLE = linear_to_srgb(STEPS).astype(np.float32)


def looked_up(table: np.ndarray, values: np.ndarray) -> np.ndarray:
    steps = values * 65535 + 0.5
    steps = np.clip(steps, 0, 65535, out=steps).astype(np.uint16)
    return table[steps]


def to_linear(code: np.ndarray) -> np.ndarray:
    return looked_up(LINEAR_TABLE, code)


def to_code(linear: np.ndarray) -> np.ndarray:
    return looked_up(CODE_TABLE, linear)


def luma_of(picture: np.ndarray) -> np.ndarray:
    return picture[..., 0] * LUMA[0] + picture[..., 1] * LUMA[1] + picture[..., 2] * LUMA[2]


def light_of(code: np.ndarray) -> float:
    return float(luma_of(to_linear(code)).mean(dtype=np.float64))


def picture_numbers(code: np.ndarray) -> dict:
    """The numbers of one frame of display values in 0..1. `light` is linear; the rest is in 0-255 display values."""
    luma, (red, green, blue) = luma_of(code), np.moveaxis(code, -1, 0)
    return {
        "light": light_of(code),
        "luma": float(luma.mean(dtype=np.float64)) * 255,
        "contrast": float(luma.std(dtype=np.float64)) * 255,
        "saturation": float((np.maximum(np.maximum(red, green), blue) - np.minimum(np.minimum(red, green), blue)).mean(dtype=np.float64)) * 255,
        "rgb": [float(channel.mean(dtype=np.float64)) * 255 for channel in (red, green, blue)],
        "whiteShare": float((luma >= 253.5 / 255).mean()),
        "blackShare": float((luma <= 1.5 / 255).mean()),
    }


def clip_numbers(frames: list[dict]) -> dict:
    """The mean of each number over the clip."""
    mean = lambda key: float(np.mean([frame[key] for frame in frames]))  # noqa: E731
    return {
        "meanLuma": round(mean("luma"), 2), "contrast": round(mean("contrast"), 2), "saturation": round(mean("saturation"), 2),
        "meanRgb": [round(float(value), 2) for value in np.mean([frame["rgb"] for frame in frames], axis=0)],
        "whiteShare": round(mean("whiteShare"), 5), "blackShare": round(mean("blackShare"), 5),
    }


# Clean

def light_changes(light: np.ndarray, fps: float) -> list[int]:
    """Frames at which the light really changes: a cut, a lamp that goes on, a flash. A jump counts when it stands out from
    the jumps around it, and either the new level stays or the jump is a quarter of the light. The jumps of a flicker are
    alike, and a lone weak pop falls back, so neither counts."""
    jumps = np.abs(np.diff(light))
    around = max(3, round(fps / 2))
    starts = []
    for index, jump in enumerate(jumps):
        level = max((light[index] + light[index + 1]) / 2, 1e-4)
        usual = np.median(jumps[max(0, index - around):index + around + 1])
        kept = abs(np.median(light[index + 1:index + 4]) - np.median(light[max(0, index - 2):index + 1]))
        large = jump > 0.25 * level and jump > 2.5 * usual
        if large or jump > max(5 * usual, 0.01 * level) and kept >= 0.6 * jump:
            starts.append(index + 1)
    return starts


def steady_light(light: np.ndarray, fps: float) -> np.ndarray:
    """The light without its flicker: a local quadratic fit at each frame, which does not reach over a real change."""
    spread = fps / 6
    reach = math.ceil(3 * spread)
    steady = np.empty_like(light)
    edges = [0, *light_changes(light, fps), len(light)]
    for start, stop in zip(edges, edges[1:]):
        for index in range(start, stop):
            near = np.arange(max(start, index - reach), min(stop, index + reach + 1))
            weight = np.exp(-(((near - index) / spread) ** 2) / 4)
            columns = np.vander((near - index) / spread, min(3, len(near)))
            steady[index] = np.linalg.lstsq(columns * weight[:, None], light[near] * weight, rcond=None)[0][-1]
    return steady


def flicker_percent(light: np.ndarray, fps: float) -> float:
    """RMS of the light's flicker as a percentage of the clip's RMS light."""
    steady = steady_light(light, fps)
    return 100 * float(np.sqrt(np.mean((light - steady) ** 2) / max(np.mean(steady ** 2), 1e-12)))


def flicker_gains(light: np.ndarray, fps: float) -> np.ndarray:
    """The gain in linear light that puts each frame on the steady curve. A frame that is almost black keeps its own."""
    steady = steady_light(light, fps)
    return np.where(light > 0.002, np.clip(steady / np.maximum(light, 1e-6), 0.75, 1.33), 1.0)


# Grade

def balance_gains(temperature: float, tint: float) -> np.ndarray:
    """Channel gains in linear light that keep the luma of a grey. Warm raises red and lowers blue; magenta lowers green."""
    stops = BALANCE_STOPS * np.array([temperature + tint / 2, -tint / 2, -temperature + tint / 2])
    gains = 2.0 ** stops
    return (gains / (gains @ LUMA)).astype(np.float32)


def contrasted(linear, contrast: float):
    return linear if contrast == 1 else MID_GREY * (np.maximum(linear, 0) / MID_GREY) ** contrast


def shoulder(linear: np.ndarray, white: float) -> np.ndarray:
    """Rolls `KNEE`..`white` into `KNEE`..1 with the slope kept at the knee. Nothing changes when `white` is 1 or less."""
    if white <= 1:
        return linear
    steep = (white - KNEE) / (1 - KNEE)
    over = np.clip((linear - KNEE) / (white - KNEE), 0, 1)
    return np.where(linear > KNEE, KNEE + (1 - KNEE) * steep * over / (1 + (steep - 1) * over), linear)


def tone_offset(code: np.ndarray, weight: np.ndarray, offsets: list[float]) -> np.ndarray:
    """Adds `offsets` where `weight` is high, less and less within a quarter of the limit it moves to, so it cannot clip."""
    offsets = np.array(offsets, dtype=np.float32)
    room = np.where(offsets > 0, 1 - code, code)
    return code + offsets * weight[..., None] * np.minimum(room * 4, 1)


def grade(code: np.ndarray, settings: dict) -> np.ndarray:
    gains = balance_gains(settings["temperature"], settings["tint"]) * 2.0 ** settings["exposure"]
    white = float(contrasted(gains.max(), settings["contrast"]))
    linear = contrasted(to_linear(code) * gains.astype(np.float32), settings["contrast"])
    if settings["saturation"] != 1:
        grey = luma_of(linear)[..., None]
        linear = np.maximum(grey + (linear - grey) * settings["saturation"], 0)
    code = to_code(shoulder(linear, white))
    if any(settings["shadows"]) or any(settings["highlights"]):
        luma = luma_of(code)
        code = tone_offset(code, (1 - luma) ** 2, settings["shadows"])
        code = tone_offset(code, luma ** 2, settings["highlights"])
    return code


# Comp

def radius_map(height: int, width: int) -> np.ndarray:
    """Distance from the centre of the picture, 1 at a corner."""
    y = (np.arange(height, dtype=np.float32) + 0.5) * 2 - height
    x = (np.arange(width, dtype=np.float32) + 0.5) * 2 - width
    return np.hypot(y[:, None], x[None, :]) / math.hypot(height, width)


def vignette_gain(height: int, width: int, amount: float) -> np.ndarray:
    fall = np.clip((radius_map(height, width) - 0.3) / 0.7, 0, 1) ** 2
    return (2.0 ** (-VIGNETTE_STOPS * amount * fall)).astype(np.float32)[..., None]


def highlights_of(linear: np.ndarray) -> np.ndarray:
    return np.clip((luma_of(linear) - HALATION_FROM) / (1 - HALATION_FROM), 0, 1)


def scattered(source: np.ndarray) -> np.ndarray:
    """The light of `source` that lands outside it: a tight and a wide blur, worked out at a quarter of the size."""
    from PIL import Image
    from scipy.ndimage import gaussian_filter

    height, width = source.shape
    small = np.asarray(Image.fromarray(source).resize((max(width // 4, 1), max(height // 4, 1)), Image.Resampling.BOX))
    glow = 0.65 * gaussian_filter(small, 0.012 * height / 4) + 0.35 * gaussian_filter(small, 0.04 * height / 4)
    return np.maximum(np.asarray(Image.fromarray(glow).resize((width, height), Image.Resampling.BICUBIC)) - source, 0)


def comp_light(code: np.ndarray, vignette: np.ndarray | None, halation: float) -> np.ndarray:
    """Vignette (the lens), then halation (the film behind it). The glow fills up towards white, so it cannot clip."""
    linear = to_linear(code)
    if vignette is not None:
        linear = linear * vignette
    if halation:
        glow = scattered(highlights_of(linear))[..., None] * HALATION_TINT * (HALATION_LIGHT * halation)
        linear = linear + glow * (1 - linear)
    return to_code(linear)


def grain_field(height: int, width: int, index: int) -> np.ndarray:
    """Noise of frame `index` with a standard deviation of 1. A grain is the same share of the picture at every size."""
    from scipy.ndimage import gaussian_filter

    noise = np.random.default_rng([GRAIN_SEED, index]).standard_normal((height, width), dtype=np.float32)
    noise = gaussian_filter(noise, 0.6 * height / 1080)
    return noise / noise.std()


def grain_of(code: np.ndarray, amount: float, index: int) -> np.ndarray:
    """What the grain adds to each channel: most at mid grey, nothing at black and at white."""
    luma = luma_of(code)
    return grain_field(*luma.shape, index) * (4 * luma * (1 - luma)) * (GRAIN_CODE * amount)


# Upscale

def output_size(width: int, height: int, target: int | None) -> tuple[int, int, tuple[float, float, float, float]]:
    """(width, height, source box) of the output. The box has the output's exact shape, so that nothing is stretched."""
    if target is None or target <= height:
        even = width // 2 * 2, height // 2 * 2
        return *even, (0, 0, *even)
    out_width = 2 * round(Fraction(width * target, 2 * height))
    box_width, box_height = min(width, height * out_width / target), min(height, width * target / out_width)
    left, top = (width - box_width) / 2, (height - box_height) / 2
    return out_width, target, (left, top, left + box_width, top + box_height)


def resampled(code: np.ndarray, width: int, height: int, box: tuple) -> np.ndarray:
    """Lanczos on display values: on linear light its overshoot draws dark lines around highlights."""
    from PIL import Image

    out = np.empty((height, width, 3), dtype=np.float32)
    for channel in range(3):
        out[..., channel] = Image.fromarray(code[..., channel]).resize((width, height), Image.Resampling.LANCZOS, box=box)
    return np.clip(out, 0, 1, out=out)


# Pictures in and out

def scale_graph(width: int, height: int, source: str, target: str, options: str):
    import av

    graph = av.filter.Graph()
    nodes = [graph.add_buffer(width=width, height=height, format=av.VideoFormat(source), time_base=Fraction(1, 1000)),
             graph.add("scale", options + ":flags=lanczos+accurate_rnd+full_chroma_int+full_chroma_inp"),
             graph.add("format", f"pix_fmts={target}"), graph.add("buffersink")]
    for one, following in zip(nodes, nodes[1:]):
        one.link_to(following)
    graph.configure()
    return graph


def colour_of(frame) -> dict:
    """The matrix and range that a decoded frame is read with."""
    matrices = {1: "bt709", 2: "bt601", 5: "bt601", 6: "bt601"}
    if frame.colorspace not in matrices:
        raise SystemExit(f"The clip's colour matrix (code {int(frame.colorspace)}) is not BT.709 or BT.601. This finishes standard-range clips only.")
    full = frame.color_range == 2 or frame.format.name.startswith("yuvj")
    return {"matrix": matrices[frame.colorspace], "matrixTagged": frame.colorspace != 2, "range": "pc" if full else "tv"}


def decoded(path: Path, stamps: list[float] | None = None) -> Iterator[np.ndarray]:
    """The clip's frames as 16-bit RGB in which `WHITE` is white. Their times in seconds go to `stamps`."""
    import av

    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        stream.thread_type, stream.codec_context.thread_count = "AUTO", DECODER_THREADS
        graph = None
        for frame in container.decode(stream):
            if graph is None:
                colour = colour_of(frame)
                graph = scale_graph(frame.width, frame.height, frame.format.name, "rgb48le",
                                    f"in_color_matrix={colour['matrix']}:in_range={colour['range']}:out_range=pc")
            if stamps is not None:
                stamps.append(frame.time)
            graph.push(frame)
            yield graph.pull().to_ndarray()


def as_code(frame: np.ndarray) -> np.ndarray:
    return np.minimum(frame.astype(np.float32) / WHITE, 1)


def as_frame(code: np.ndarray) -> np.ndarray:
    steps = code * WHITE + 0.5
    return np.clip(steps, 0, WHITE, out=steps).astype(np.uint16)


def in_order(workers: int, work: Callable, items: Iterable) -> Iterator:
    """`work` of each item on `workers` threads, in order. Only one more item than workers is in memory at a time."""
    waiting: deque = deque()
    with ThreadPoolExecutor(workers) as pool:
        for item in items:
            waiting.append(pool.submit(work, item))
            if len(waiting) > workers:
                yield waiting.popleft().result()
        while waiting:
            yield waiting.popleft().result()


def described(path: Path) -> dict:
    """The size, rate, colour and sound of a video file, from its headers and first frame."""
    import av

    with av.open(str(path)) as container:
        if not container.streams.video:
            raise SystemExit(f"{path} has no video.")
        video = container.streams.video[0]
        frame = next(container.decode(video), None)
        if frame is None:
            raise SystemExit(f"{path} has no frame that can be decoded.")
        rate = Fraction(video.average_rate)
        return {"width": frame.width, "height": frame.height, "fps": float(rate), "rate": rate,
                "pixelAspect": Fraction(video.sample_aspect_ratio or 1), **colour_of(frame)}


# Sound

@dataclasses.dataclass
class Sound:
    samples: np.ndarray  # (channels, samples) float32, from the first video frame on.
    rate: int
    layout: str
    codec: str

    @property
    def seconds(self) -> float:
        return self.samples.shape[1] / self.rate


def read_sound(file, video_start: float = 0.0) -> Sound | None:
    """The first audio track, with its first sample at `video_start`. A track that starts later gets silence before it, and
    one that starts earlier loses what no picture goes with. None when there is no track, or nothing in it."""
    import av

    with av.open(str(file) if isinstance(file, Path) else file) as container:
        if not container.streams.audio:
            return None
        stream = container.streams.audio[0]
        rate, layout = stream.rate, stream.layout.name
        resampler = av.AudioResampler(format="fltp", layout=layout, rate=rate)
        pieces, cursor, end = [], 0, 0
        for frame in container.decode(stream):
            at = round((frame.time - video_start) * rate)
            # Joined clips have overlaps at the joins. Below 10 ms it is only the rounding of the time stamps.
            cursor = at if not pieces or abs(at - cursor) > rate / 100 else cursor
            for piece in resampler.resample(frame):
                block = piece.to_ndarray()
                pieces.append((cursor, block))
                cursor += block.shape[1]
            end = max(end, cursor)
        if end <= 0:
            return None
        samples = np.zeros((stream.channels, end), dtype=np.float32)
        for at, block in pieces:
            block = block[:, max(-at, 0):]
            samples[:, max(at, 0):max(at, 0) + block.shape[1]] = block
        return Sound(samples, rate, layout, stream.codec_context.name)


def audio_frames(samples: np.ndarray, rate: int, layout: str) -> Iterator:
    import av

    for start in range(0, samples.shape[1], 1024):
        frame = av.AudioFrame.from_ndarray(np.ascontiguousarray(samples[:, start:start + 1024]), format="fltp", layout=layout)
        frame.sample_rate, frame.pts, frame.time_base = rate, start, Fraction(1, rate)
        yield frame


def loudness(sound: Sound) -> dict:
    """Integrated loudness (EBU R128) and true peak. None where the track is silent or too short to have one."""
    import av

    graph = av.filter.Graph()
    nodes = [graph.add_abuffer(format="fltp", sample_rate=sound.rate, layout=sound.layout, time_base=Fraction(1, sound.rate)),
             graph.add("ebur128", "metadata=1:peak=true"), graph.add("abuffersink")]
    for one, following in zip(nodes, nodes[1:]):
        one.link_to(following)
    graph.configure()
    last: dict = {}
    for frame in [*audio_frames(sound.samples, sound.rate, sound.layout), None]:
        graph.push(frame)
        while True:
            try:
                last = dict(graph.pull().metadata) or last
            except (av.BlockingIOError, av.EOFError):
                break
    lufs, peak = float(last.get("lavfi.r128.I", "nan")), float(last.get("lavfi.r128.true_peak", "nan"))
    return {"lufs": round(lufs, 2) if lufs > -70 else None, "truePeakDb": round(20 * math.log10(peak), 2) if peak > 0 else None}


def limited(samples: np.ndarray, rate: int, ceiling_db: float) -> tuple[np.ndarray, float]:
    """The samples with the true peak at the ceiling or under it, and the most dB that the limiter took. The gain falls
    before a peak and rises after it over a few milliseconds, the same for all channels."""
    from scipy.ndimage import convolve1d, minimum_filter1d
    from scipy.signal import resample_poly

    ceiling = 10 ** (ceiling_db / 20)
    count = samples.shape[1]
    peaks = np.abs(resample_poly(samples, 4, 1, axis=1)).max(0)[:4 * count].reshape(count, 4).max(1)
    peaks = np.maximum(peaks, np.abs(samples).max(0))
    allowed = np.minimum(1, ceiling / np.maximum(peaks, 1e-9))
    if allowed.min() >= 1:
        return samples, 0.0
    window = np.hanning(2 * max(round(rate * 0.004), 1) + 3)[1:-1]
    gain = convolve1d(minimum_filter1d(allowed, len(window)), window / window.sum())
    return (samples * gain).astype(np.float32), float(-20 * math.log10(gain.min()))


def aac(sound: Sound) -> bytes:
    """The sound as an AAC file in memory."""
    import av

    file = io.BytesIO()
    with av.open(file, "w", format="mp4") as container:
        stream = container.add_stream("aac", rate=sound.rate, layout=sound.layout)
        stream.bit_rate = AAC_BITS_PER_CHANNEL * sound.samples.shape[0]
        for frame in audio_frames(sound.samples, sound.rate, sound.layout):
            container.mux(stream.encode(frame))
        container.mux(stream.encode())
    return file.getvalue()


def master_sound(sound: Sound, target: float | None, peak: float | None) -> tuple[bytes, dict]:
    """The mastered track as an AAC file, and what was done to it. The encoder moves peaks, so each try is encoded and
    measured, and the next one is corrected by what it missed. The peak limit comes before the loudness target."""
    before = loudness(sound)
    if target is None and peak is None:
        return aac(sound), {"did": False, "why": "The recipe has no loudness target. The sound is encoded again, not changed.", "before": before, "gainDb": 0.0}
    limit = DEFAULT_PEAK_DB if peak is None else peak
    quiet = before["lufs"] is None or before["lufs"] < NEAR_SILENT_LUFS
    aim = None if quiet else target
    wanted = 0.0 if aim is None else aim - before["lufs"]
    gain, ceiling = min(wanted, MAX_GAIN_DB), limit
    for _ in range(8):
        samples, reduction = limited(sound.samples * np.float32(10 ** (gain / 20)), sound.rate, ceiling)
        track = aac(dataclasses.replace(sound, samples=samples))
        now = loudness(read_sound(io.BytesIO(track)))
        over = -math.inf if now["truePeakDb"] is None else now["truePeakDb"] - limit
        short = 0.0 if aim is None else min(aim - now["lufs"], MAX_GAIN_DB - gain)
        if over <= 0 and abs(short) < 0.1:
            break
        if over > 0:
            ceiling -= over + 0.05
        gain += short
    if over > 0:
        raise SystemExit(f"The sound could not be kept under {limit} dBTP: {now['truePeakDb']} after 8 tries.")

    why = []
    if quiet:
        level = "silent" if before["lufs"] is None else f"near silent at {before['lufs']} LUFS"
        why.append(f"The track is {level}, so it gets no gain, which would only raise noise.")
    elif gain > MAX_GAIN_DB - 0.1:
        why.append(f"The gain stops at {MAX_GAIN_DB:g} dB so that noise is not raised, so the target is not reached.")
    elif abs(gain) >= 0.05:
        why.append("One gain for the whole track.")
    else:
        why.append("The track needs no gain.")
    why.append(f"The limiter took up to {reduction:.1f} dB from peaks." if reduction else "The limiter had nothing to do.")
    return track, {"did": bool(abs(gain) >= 0.05 or reduction), "why": " ".join(why), "targetLufs": target, "truePeakLimitDb": limit,
                   "before": before, "gainWantedDb": round(wanted, 2), "gainDb": round(gain, 2), "limiterDb": round(reduction, 2)}


# The finished file

class Master:
    """The output file. Video frames go in one at a time, and the finished audio track goes in beside them."""

    def __init__(self, path: Path, width: int, height: int, rate: Fraction, pixel_aspect: Fraction, crf: float, track: bytes | None):
        import av

        self.container = av.open(str(path), "w", format="mp4", options={"movflags": "+faststart"})
        self.stream = self.container.add_stream("libx264", rate=rate)
        self.stream.width, self.stream.height, self.stream.pix_fmt = width, height, "yuv420p"
        self.stream.sample_aspect_ratio = pixel_aspect
        self.settings = {"preset": "slow", "crf": f"{crf:g}", "rc-lookahead": "24", "threads": str(ENCODER_THREADS)}
        self.stream.options = dict(self.settings)
        context = self.stream.codec_context
        context.color_primaries, context.color_trc, context.colorspace, context.color_range = 1, 1, 1, 1
        self.rate, self.count = rate, 0
        self.graph = scale_graph(width, height, "rgb48le", "yuv420p", "in_range=pc:out_color_matrix=bt709:out_range=tv")
        self.packets, self.waiting = iter(()), None
        if track is not None:
            source = av.open(io.BytesIO(track))
            self.sound = self.container.add_stream_from_template(source.streams.audio[0])
            self.packets = (packet for packet in source.demux(audio=0) if packet.dts is not None)

    def add(self, frame: np.ndarray) -> None:
        import av

        self.add_sound(self.count / self.rate)
        picture = av.VideoFrame.from_ndarray(frame, format="rgb48le")
        self.graph.push(picture)
        picture = self.graph.pull()
        picture.pts, picture.time_base = self.count, 1 / self.rate
        picture.color_primaries, picture.color_trc, picture.colorspace, picture.color_range = 1, 1, 1, 1
        self.container.mux(self.stream.encode(picture))
        self.count += 1

    def add_sound(self, until: float) -> None:
        while (packet := self.waiting or next(self.packets, None)) is not None:
            if packet.dts * packet.time_base > until:
                self.waiting = packet
                return
            self.waiting, packet.stream = None, self.sound
            self.container.mux(packet)

    def __enter__(self) -> Master:
        return self

    def __exit__(self, error, *_) -> None:
        if error is None:
            self.container.mux(self.stream.encode())
            self.add_sound(math.inf)
        self.container.close()


@dataclasses.dataclass
class Plan:
    """What each frame goes through. None or 0 where a department has nothing to do, with the reason in `idle_why`."""
    idle_why: dict[str, str | None]
    gains: np.ndarray | None
    grade: dict | None
    vignette: np.ndarray | None
    halation: float
    grain: float
    size: tuple[int, int, tuple]
    samples: set[int]


@dataclasses.dataclass
class Finished:
    frame: np.ndarray
    cleaned_light: float | None = None
    graded: dict | None = None
    sample: dict | None = None  # On sample frames: the picture the comp was handed, and the luma before the grain.


def finish_frame(plan: Plan, item: tuple[int, np.ndarray]) -> Finished:
    index, frame = item
    code = as_code(frame)
    result = Finished(frame)
    if plan.gains is not None:
        code = to_code(to_linear(code) * np.float32(plan.gains[index]))
        result.cleaned_light = light_of(code)
    if plan.grade:
        code = grade(code, plan.grade)
        result.graded = picture_numbers(code)
    if index in plan.samples:
        result.sample = {"graded": as_frame(code)}
    if plan.vignette is not None or plan.halation:
        code = comp_light(code, plan.vignette, plan.halation)
    width, height, box = plan.size
    if box != (0, 0, code.shape[1], code.shape[0]) or (height, width) != code.shape[:2]:
        code = resampled(code, width, height, box)
    if result.sample and plan.grain:
        result.sample["smooth"] = luma_of(code)
    if plan.grain:
        code = code + grain_of(code, plan.grain, index)[..., None]
    result.frame = as_frame(code)
    return result


# Proof

def corner_stops(code: np.ndarray) -> float:
    """How much darker the corners are than the centre, in stops of light."""
    light, radius = luma_of(to_linear(code)), radius_map(*code.shape[:2])
    corner, centre = float(light[radius > 0.8].mean()), float(light[radius < 0.35].mean())
    return math.log2(max(corner, 1e-5) / max(centre, 1e-5))


def halo_ring(code: np.ndarray) -> np.ndarray:
    """(H, W) bool: pixels next to a highlight that are not in one."""
    source = highlights_of(to_linear(code))
    return (scattered(source) > 0.05) & (source < 0.05)


def redness(code: np.ndarray, region: np.ndarray) -> float:
    inside = code[region]
    return float((inside[:, 0] - inside[:, 1:].mean(-1)).mean()) * 255


def comp_proof(plan: Plan, index: int, sample: dict, delivered: np.ndarray) -> dict:
    """The comp's numbers on one frame. `delivered` is that frame of the finished file."""
    graded, proof = as_code(sample["graded"]), {}
    same_size = resampled(delivered, graded.shape[1], graded.shape[0], (0, 0, delivered.shape[1], delivered.shape[0]))
    if plan.vignette is not None:
        proof["cornerStops"] = corner_stops(graded), corner_stops(same_size)
    ring = halo_ring(graded) if plan.halation else np.zeros(1, dtype=bool)
    if ring.any():
        proof["haloRedness"] = redness(graded, ring), redness(same_size, ring)
        proof["haloShare"] = float(ring.mean()),
    if plan.grain:
        smooth = sample["smooth"]
        rgb = np.repeat(smooth[..., None], 3, -1)
        grain, left = grain_of(rgb, plan.grain, index), luma_of(delivered) - smooth
        proof["grain"] = float(grain.std()) * 255, float(np.vdot(left - left.mean(), grain) / np.vdot(grain, grain))
    return proof


def comp_report(plan: Plan, proofs: list[dict]) -> dict:
    if plan.idle_why["comp"]:
        return {"did": False, "why": plan.idle_why["comp"]}
    column = lambda key, place: round(float(np.mean([proof[key][place] for proof in proofs if key in proof])), 3)  # noqa: E731
    parts = [name for name, on in (("vignette", plan.vignette is not None), ("halation", plan.halation), ("grain", plan.grain)) if on]
    report = {"did": True, "why": f"Added {', '.join(parts)}.", "sampleFrames": sorted(plan.samples)}
    if plan.vignette is not None:
        report["cornerStops"] = {"before": column("cornerStops", 0), "after": column("cornerStops", 1)}
    if plan.halation:
        lit = any("haloRedness" in proof for proof in proofs)
        report["halation"] = ({"redness": {"before": column("haloRedness", 0), "after": column("haloRedness", 1)}, "share": column("haloShare", 0)}
                              if lit else {"note": "No highlight in the sample frames is bright enough to glow."})
    if plan.grain:
        report["grain"] = {"added": column("grain", 0), "keptByEncoder": column("grain", 1)}
    return report


def even_stamps(stamps: list[float], fps: float) -> bool:
    ideal = stamps[0] + np.arange(len(stamps)) / fps
    return bool(np.abs(np.array(stamps) - ideal).max() < 0.5 / fps)


def sound_report(sound: Sound | None) -> dict | None:
    return sound and {"codec": sound.codec, "rate": sound.rate, "channels": sound.samples.shape[0], "seconds": round(sound.seconds, 4)}


def file_report(path: Path, facts: dict, frames: int, sound: Sound | None) -> dict:
    kept = {key: facts[key] for key in ("width", "height", "fps", "matrix", "matrixTagged", "range")}
    return {"path": str(path), **kept, "frames": frames, "seconds": round(frames / facts["fps"], 4), "audio": sound_report(sound)}


def planned(data: dict, recipe: dict, facts: dict, light: np.ndarray) -> Plan:
    """What the recipe asks of this clip. `light` is the clip's light, one value a frame."""
    comp, target = recipe["comp"], recipe["upscale"]["height"]
    idle_why = {section: idle(data, recipe, section) for section in ("clean", "comp", "grade", "upscale")}
    gains = None if idle_why["clean"] else flicker_gains(light, facts["fps"])
    flicker = flicker_percent(light, facts["fps"])
    if gains is not None and recipe["clean"]["deflicker"] == "auto" and flicker < AUTO_FLICKER:
        gains, idle_why["clean"] = None, f"The flicker is {flicker:.2f} percent of the light, under the {AUTO_FLICKER} percent at which auto acts."
    elif gains is not None and np.abs(gains - 1).max() < 0.0005:
        gains, idle_why["clean"] = None, "There is no flicker to remove."
    if target is not None and target <= facts["height"]:
        idle_why["upscale"] = f"The clip is already {facts['height']} lines high, and this never shrinks one."
    return Plan(
        idle_why=idle_why, gains=gains, grade=None if idle_why["grade"] else recipe["grade"],
        vignette=vignette_gain(facts["height"], facts["width"], comp["vignette"]) if comp["vignette"] else None,
        halation=comp["halation"], grain=comp["grain"], size=output_size(facts["width"], facts["height"], target),
        samples=set() if idle_why["comp"] else set(np.linspace(0, len(light) - 1, SAMPLES).round().astype(int).tolist()),
    )


def clean_report(plan: Plan, fps: float, *lights: np.ndarray) -> dict:
    """`lights` are the clip's light before, as this department handed it on, and in the finished file."""
    why = plan.idle_why["clean"] or f"One gain a frame, at most {100 * np.abs(plan.gains - 1).max():.1f} percent."
    flicker = [round(flicker_percent(light, fps), 3) for light in lights]
    return {"did": plan.gains is not None, "why": why, "flickerPercent": dict(zip(PLACES, flicker))}


def upscale_report(plan: Plan, facts: dict, made: dict) -> dict:
    why, (_, _, (left, top, right, bottom)) = plan.idle_why["upscale"], plan.size
    return {
        "did": not why, "why": why or "Resampled to the asked height.",
        "from": [facts["width"], facts["height"]], "to": [made["width"], made["height"]],
        "sourcePixelsCropped": [round(facts["width"] - (right - left), 3), round(facts["height"] - (bottom - top), 3)],
        **({} if why else {"method": "lanczos", "note": "resampled; adds no new detail"}),
    }


def finish(clip: Path, data: dict, out: Path) -> dict:
    """Writes the finished clip to `out`, whole or not at all, and returns the report."""
    recipe = read_recipe(data)
    if out.resolve() == clip.resolve():
        raise SystemExit("--out is the clip itself. The approved clip is never written over.")
    facts = described(clip)
    fps = facts["fps"]
    width, height, _ = output_size(facts["width"], facts["height"], recipe["upscale"]["height"])
    workers = max(1, min(WORKERS, WORKER_PIXELS // (width * height)))

    stamps: list[float] = []
    before = list(in_order(workers, lambda frame: picture_numbers(as_code(frame)), decoded(clip, stamps)))
    if not even_stamps(stamps, fps):
        raise SystemExit("The clip's frames are not evenly spaced in time. Convert it to a constant frame rate first.")
    light = np.array([frame["light"] for frame in before])
    plan = planned(data, recipe, facts, light)
    sound = read_sound(clip, stamps[0])
    track, sound_work = None, {"did": False, "why": "The clip has no audio, so the finished file has none."}
    if sound:
        track, sound_work = master_sound(sound, recipe["master"]["lufs"], recipe["master"]["truePeakDb"])

    out.parent.mkdir(parents=True, exist_ok=True)
    part = out.with_name(f"{out.stem}.{os.getpid()}.part{out.suffix}")
    try:
        cleaned, graded, samples = [], [], {}
        with Master(part, width, height, facts["rate"], facts["pixelAspect"], recipe["master"]["crf"], track) as master:
            for index, done in enumerate(in_order(workers, lambda item: finish_frame(plan, item), enumerate(decoded(clip)))):
                master.add(done.frame)
                cleaned.append(done.cleaned_light)
                graded.append(done.graded)
                if done.sample:
                    samples[index] = done.sample

        def check(item: tuple[int, np.ndarray]) -> tuple[dict, dict | None]:
            index, code = item[0], as_code(item[1])
            return picture_numbers(code), comp_proof(plan, index, samples[index], code) if index in samples else None

        after, proofs = zip(*in_order(workers, check, enumerate(decoded(part))))
        made, made_sound = described(part), read_sound(part)
        wrong = [name for name, one, other in (
            ("frame count", len(after), len(before)), ("frame rate", made["rate"], facts["rate"]),
            ("size", (made["width"], made["height"]), (width, height)), ("sound", bool(made_sound), bool(sound))) if one != other]
        if wrong:
            raise SystemExit(f"The finished file is wrong in its {' and '.join(wrong)}, so it was thrown away.")
        os.replace(part, out)
    finally:
        with contextlib.suppress(OSError):  # A file still open after an error must not hide that error.
            part.unlink(missing_ok=True)

    if made_sound:
        sound_work["after"] = loudness(made_sound)
    with out.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    grade_why, start = plan.idle_why["grade"], clip_numbers(before)
    return {
        "schema": SCHEMA,
        "input": file_report(clip, facts, len(before), sound),
        "output": {**file_report(out, made, len(after), made_sound), "bytes": out.stat().st_size, "sha256": digest},
        "recipe": recipe,
        "departments": {
            "clean": clean_report(plan, fps, light, light if plan.gains is None else np.array(cleaned), np.array([frame["light"] for frame in after])),
            "comp": comp_report(plan, [proof for proof in proofs if proof]),
            "grade": {"did": not grade_why, "why": grade_why or "Graded in linear light.",
                      **dict(zip(PLACES, (start, start if grade_why else clip_numbers(graded), clip_numbers(after))))},
            "upscale": upscale_report(plan, facts, made),
            "master": {
                "did": "master" in data,
                "why": "Encoded with the recipe's settings." if "master" in data else "The recipe has no master section. The file is encoded with the default settings.",
                "loudness": sound_work,
                "codec": {"video": "h264 yuv420p", **master.settings, "colour": "bt709, limited range", "faststart": True,
                          "audio": sound and f"aac, {AAC_BITS_PER_CHANNEL * sound.samples.shape[0] // 1000} kb/s asked"},
            },
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--clip", type=Path, required=True, help="The approved clip. It is only read.")
    parser.add_argument("--recipe", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="The finished mp4.")
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if not args.clip.is_file():
        raise SystemExit(f"There is no clip at {args.clip}.")
    try:
        data = json.loads(args.recipe.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise SystemExit(f"The recipe {args.recipe} cannot be read: {error}")
    report = finish(args.clip, data, args.out)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(report, indent=1, ensure_ascii=False, allow_nan=False)
    args.report.write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
