import io
import json
import subprocess
import sys
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path

import av
import numpy as np

import finish as f
from edit_locality import read_video
from run_h3_ref2va import write_mp4

RATE = 32000
NEUTRAL_GRADE = f.read_recipe({})["grade"]


def write_clip(path: Path, frames: np.ndarray, fps=24, sound: np.ndarray | None = None, stamps: list[int] | None = None) -> Path:
    """A BT.709 clip close to lossless. `sound` is (channels, samples). `stamps` are frame times in units of a frame."""
    with av.open(str(path), "w") as container:
        video = container.add_stream("libx264", rate=fps)
        video.width, video.height, video.pix_fmt = frames.shape[2], frames.shape[1], "yuv420p"
        video.options = {"crf": "2"}
        video.codec_context.colorspace = video.codec_context.color_range = 1
        audio = None if sound is None else container.add_stream("aac", rate=RATE, layout="stereo" if len(sound) == 2 else "mono")
        if audio:
            audio.bit_rate = 256_000
            for frame in f.audio_frames(sound.astype(np.float32), RATE, audio.layout.name):
                container.mux(audio.encode(frame))
            container.mux(audio.encode())
        for index, frame in enumerate(frames):
            picture = av.VideoFrame.from_ndarray(frame, format="rgb24").reformat(format="yuv420p", dst_colorspace="ITU709")
            picture.pts, picture.time_base = stamps[index] if stamps else index, 1 / Fraction(fps)
            container.mux(video.encode(picture))
        container.mux(video.encode())
    return path


def scene(light: np.ndarray, height: int = 96, width: int = 128) -> np.ndarray:
    """A still picture of smooth ramps, lit by `light` (linear, one value a frame)."""
    y, x = np.mgrid[0:height, 0:width] / [[[height]], [[width]]]
    linear = f.srgb_to_linear(np.stack([0.25 + 0.4 * x, 0.25 + 0.4 * y, 0.6 - 0.3 * x], axis=-1))
    return np.stack([(f.linear_to_srgb(np.clip(linear * one, 0, 1)) * 255).round().astype(np.uint8) for one in light])


def flat(*levels: int, height: int = 64, width: int = 96) -> np.ndarray:
    return np.stack([np.full((height, width, 3), level, dtype=np.uint8) for level in levels])


def tone(seconds: float, level_db: float, channels: int = 2) -> np.ndarray:
    """A 440 Hz tone whose level moves a little, as speech does."""
    t = np.arange(round(seconds * RATE)) / RATE
    wave = 10 ** (level_db / 20) * np.sin(2 * np.pi * 440 * t) * (0.8 + 0.2 * np.sin(2 * np.pi * 3 * t))
    return np.tile(wave, (channels, 1)).astype(np.float32)


class Folder(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def finish(self, clip: Path, recipe: dict, name: str = "master.mp4") -> tuple[dict, np.ndarray]:
        out = self.root / name
        report = f.finish(clip, recipe, out)
        return report, np.stack([f.as_code(frame) for frame in f.decoded(out)])


class RecipeTest(unittest.TestCase):
    def test_a_missing_section_gets_the_neutral_values(self):
        recipe = f.read_recipe({"grade": {"exposure": 0.5}})
        self.assertEqual(recipe["grade"]["exposure"], 0.5)
        self.assertEqual((recipe["grade"]["contrast"], recipe["comp"]["grain"], recipe["upscale"]["height"]), (1, 0, None))

    def test_a_wrong_recipe_stops_and_names_the_setting(self):
        for data, message in (
            ({"grade": {"exposure": 3}}, r"grade\.exposure is 3\. It must be a number from -1 to 1"),
            ({"grade": {"exposure": float("nan")}}, r"grade\.exposure"),
            ({"grade": {"contrast": True}}, r"grade\.contrast"),
            ({"grade": {"contrast": "1.1"}}, r"grade\.contrast"),
            ({"grade": {"shadows": [0, 0]}}, r"grade\.shadows is \[0, 0\]\. It must be a list of 3 numbers"),
            ({"grade": {"highlights": [0, 0, 0.2]}}, r"grade\.highlights"),
            ({"grade": {"gamma": 1}}, r"unknown key grade\.gamma"),
            ({"sharpen": {}}, "unknown section 'sharpen'"),
            ({"comp": {"grain": 1.1}}, r"comp\.grain"),
            ({"comp": 1}, "comp must be a JSON object"),
            ({"clean": {"deflicker": "maybe"}}, r"clean\.deflicker"),
            ({"upscale": {"height": 720}}, r"upscale\.height is 720\. It must be one of 1080, 1440, 2160"),
            ({"upscale": {"method": "lanczos"}}, "needs a height"),
            ({"upscale": {"height": 1080, "method": "magic"}}, r"upscale\.method"),
            ({"master": {"lufs": -5}}, r"master\.lufs"),
            ({"master": {"truePeakDb": 1}}, r"master\.truePeakDb"),
            ({"master": {"crf": 0}}, r"master\.crf"),
            ([], "JSON object"),
        ):
            with self.subTest(data=data), self.assertRaisesRegex(SystemExit, message):
                f.read_recipe(data)


class CleanTest(Folder):
    def test_flicker_goes_and_the_slow_fade_stays(self):
        fade = 2.0 ** (-np.arange(48) / 47)
        flicker = 1 + 0.06 * (-1.0) ** np.arange(48)
        report, frames = self.finish(write_clip(self.root / "in.mp4", scene(fade * flicker)), {"clean": {"deflicker": "auto"}})
        clean = report["departments"]["clean"]
        self.assertTrue(clean["did"])
        self.assertGreater(clean["flickerPercent"]["before"], 5)
        self.assertLess(clean["flickerPercent"]["after"], 0.3)
        light = np.array([f.light_of(frame) for frame in frames])
        np.testing.assert_allclose(light / light[24] / (fade / fade[24]), 1, atol=0.035)

    def test_auto_leaves_a_steady_fade_alone_and_says_so(self):
        clip = write_clip(self.root / "in.mp4", scene(np.linspace(1, 0.4, 30)))
        clean = self.finish(clip, {"clean": {"deflicker": "auto"}})[0]["departments"]["clean"]
        self.assertFalse(clean["did"])
        self.assertIn("under the 0.5 percent", clean["why"])

    def test_a_lamp_a_flash_and_a_fade_to_black_are_not_flicker(self):
        time = np.arange(72)
        for name, light in (("lamp", np.where(time < 30, 0.1, 0.16)), ("weak lamp", np.where(time < 30, 0.2, 0.21)),
                            ("flash", np.where(time == 30, 0.5, 0.2)), ("to black", np.clip(1 - time / 50, 0, 1) ** 2.2 * 0.3)):
            with self.subTest(name):
                self.assertLess(f.flicker_percent(light, 24), 0.05)
                np.testing.assert_allclose(light * f.flicker_gains(light, 24), light, atol=0.0005)

    def test_a_lamp_under_flicker_still_goes_on_in_one_frame(self):
        time = np.arange(72)
        lamp = np.where(time < 30, 0.1, 0.16)
        light = lamp * (1 + 0.06 * (-1.0) ** time)
        np.testing.assert_allclose(light * f.flicker_gains(light, 24) / lamp, 1, atol=0.03)

    def test_a_single_weak_pop_is_flicker(self):
        light = np.full(48, 0.2)
        light[20] *= 1.06
        self.assertLess(np.abs(light * f.flicker_gains(light, 24) / 0.2 - 1).max(), 0.012)


class GradeTest(Folder):
    def test_a_stop_of_exposure_doubles_the_light_in_the_file(self):
        clip = write_clip(self.root / "in.mp4", flat(40, 70, 100, 130))
        report, frames = self.finish(clip, {"grade": {"exposure": 1}})
        before = np.array([f.light_of(f.as_code(frame)) for frame in f.decoded(clip)])
        after = np.array([f.light_of(frame) for frame in frames])
        np.testing.assert_allclose(after / before, 2, rtol=0.03)
        self.assertGreater(report["departments"]["grade"]["after"]["meanLuma"], report["departments"]["grade"]["before"]["meanLuma"] + 20)

    def test_more_exposure_does_not_clip_highlights(self):
        ramp = np.repeat(np.linspace(0, 1, 256, dtype=np.float32)[None, :, None], 3, -1)
        graded = f.grade(ramp, {**NEUTRAL_GRADE, "exposure": 1, "contrast": 1.2})[0, :, 0]
        self.assertTrue((np.diff(graded[8:]) > 0).all())
        self.assertAlmostEqual(float(graded[-1]), 1, places=3)

    def test_contrast_turns_around_mid_grey(self):
        grey = float(f.linear_to_srgb(np.float64(f.MID_GREY)))
        picture = np.repeat(np.array([[grey / 2, grey, grey * 1.5]], dtype=np.float32)[..., None], 3, -1)
        graded = f.grade(picture, {**NEUTRAL_GRADE, "contrast": 1.3})[0, :, 0]
        self.assertAlmostEqual(float(graded[1]), grey, places=3)
        self.assertLess(graded[0], grey / 2)
        self.assertGreater(graded[2], grey * 1.5)

    def test_temperature_tint_and_saturation_go_the_named_way(self):
        grey, skin = np.full((1, 1, 3), 0.5, dtype=np.float32), np.array([[[0.7, 0.5, 0.4]]], dtype=np.float32)
        warm = f.grade(grey, {**NEUTRAL_GRADE, "temperature": 1})[0, 0]
        magenta = f.grade(grey, {**NEUTRAL_GRADE, "tint": 1})[0, 0]
        self.assertTrue(warm[0] > warm[1] > warm[2])
        self.assertTrue(magenta[1] < min(magenta[0], magenta[2]))
        for graded in (warm, magenta):
            self.assertAlmostEqual(f.light_of(graded[None, None]), f.light_of(grey), places=3)
        self.assertLess(np.ptp(f.grade(skin, {**NEUTRAL_GRADE, "saturation": 0})), 0.001)

    def test_shadow_and_highlight_offsets_stay_in_their_range(self):
        picture = np.repeat(np.array([[0.0, 0.1, 0.9, 1.0]], dtype=np.float32)[..., None], 3, -1)
        graded = f.grade(picture, {**NEUTRAL_GRADE, "shadows": [0, 0, 0.1], "highlights": [0.1, 0, 0]})[0]
        moved = graded - picture[0]
        self.assertGreater(moved[0, 2], 0.09)
        self.assertGreater(moved[1, 2], 0.07)
        self.assertLess(moved[2, 2], 0.002)
        self.assertGreater(moved[2, 0], 0.02)
        self.assertLess(moved[1, 0], 0.002)
        self.assertLessEqual(float(graded.max()), 1)

    def test_a_neutral_recipe_leaves_the_pixels(self):
        clip = write_clip(self.root / "in.mp4", scene(np.linspace(1, 0.8, 6)))
        for name, loss, recipe in (("empty", 1.2, {}), ("written out", 0.8, {"grade": NEUTRAL_GRADE, "comp": {"grain": 0}, "clean": {"deflicker": "off"}, "master": {"crf": 8}})):
            with self.subTest(name):
                report, frames = self.finish(clip, recipe)
                before = np.stack([f.as_code(frame) for frame in f.decoded(clip)])
                self.assertLess(np.abs(frames - before).mean() * 255, loss)
                self.assertLess(abs((frames - before).mean()) * 255, 0.3)
                for department in ("clean", "comp", "grade", "upscale"):
                    self.assertFalse(report["departments"][department]["did"])
                    self.assertTrue(report["departments"][department]["why"])

    def test_an_untagged_clip_of_the_house_writer_keeps_its_colours(self):
        frames = np.tile(np.array([200, 60, 40], dtype=np.uint8), (4, 64, 96, 1))
        write_mp4(self.root / "in.mp4", frames, 24)
        report, after = self.finish(self.root / "in.mp4", {})
        self.assertEqual((report["input"]["matrix"], report["input"]["matrixTagged"], report["output"]["matrix"]), ("bt601", False, "bt709"))
        np.testing.assert_allclose(after.mean((0, 1, 2)) * 255, read_video(self.root / "in.mp4").mean((0, 1, 2)), atol=1.5)


class CompTest(Folder):
    def test_grain_moves_and_repeats_and_spares_black_and_white(self):
        grey, black, white = (np.full((64, 96, 3), level, dtype=np.float32) for level in (0.5, 0, 1))
        self.assertAlmostEqual(float(f.grain_of(grey, 0.5, 0).std()), 0.5 * f.GRAIN_CODE, places=4)
        np.testing.assert_array_equal(f.grain_of(grey, 0.5, 3), f.grain_of(grey, 0.5, 3))
        self.assertLess(abs(np.corrcoef(f.grain_of(grey, 0.5, 0).ravel(), f.grain_of(grey, 0.5, 1).ravel())[0, 1]), 0.1)
        self.assertEqual(float(np.abs(f.grain_of(black, 1, 0)).max() + np.abs(f.grain_of(white, 1, 0)).max()), 0)

    def test_halation_glows_red_beside_a_lamp_and_not_on_an_even_sky(self):
        lamp = np.full((96, 128, 3), 0.2, dtype=np.float32)
        lamp[40:56, 56:72] = 1
        added = f.comp_light(lamp, None, 1) - lamp
        self.assertGreater(added[48, 74, 0], 3 * max(added[48, 74, 2], 0.001))
        self.assertGreater(added[48, 74, 0], 5 * max(added[48, 120, 0], 0.001))
        self.assertAlmostEqual(float(added[48, 64].max()), 0, places=3)
        sky = np.full((96, 128, 3), 0.9, dtype=np.float32)
        np.testing.assert_allclose(f.comp_light(sky, None, 1), sky, atol=0.001)

    def test_the_report_measures_the_comp_in_the_file(self):
        frames = np.full((6, 96, 128, 3), 90, dtype=np.uint8)
        frames[:, 40:56, 56:72] = 255
        report, _ = self.finish(write_clip(self.root / "in.mp4", frames), {"comp": {"grain": 0.6, "vignette": 1, "halation": 1}, "master": {"crf": 10}})
        comp = report["departments"]["comp"]
        self.assertTrue(comp["did"])
        self.assertLess(comp["cornerStops"]["after"], comp["cornerStops"]["before"] - 0.5)
        self.assertGreater(comp["halation"]["redness"]["after"], comp["halation"]["redness"]["before"] + 3)
        self.assertGreater(comp["grain"]["added"], 4)
        self.assertGreater(comp["grain"]["keptByEncoder"], 0.5)
        self.assertLess(comp["grain"]["keptByEncoder"], 1.1)

    def test_a_dark_clip_has_nothing_to_glow(self):
        report, _ = self.finish(write_clip(self.root / "in.mp4", flat(40, 40, 40)), {"comp": {"halation": 1}})
        self.assertIn("No highlight", report["departments"]["comp"]["halation"]["note"])


class UpscaleTest(Folder):
    def test_sizes_keep_the_shape(self):
        self.assertEqual(f.output_size(1344, 768, 1080), (1890, 1080, (0, 0, 1344, 768)))
        self.assertEqual(f.output_size(1344, 768, 2160)[:2], (3780, 2160))
        for width, height in ((1280, 704), (720, 1280), (832, 480), (853, 480)):
            out_width, out_height, (left, top, right, bottom) = f.output_size(width, height, 1440)
            with self.subTest(size=(width, height)):
                self.assertEqual((out_width % 2, out_height), (0, 1440))
                self.assertAlmostEqual((right - left) / (bottom - top), out_width / out_height, places=9)
                self.assertLess(max(width - (right - left), height - (bottom - top)), 1)

    def test_a_clip_is_never_shrunk(self):
        self.assertEqual(f.output_size(2688, 1536, 1080), (2688, 1536, (0, 0, 2688, 1536)))

    def test_the_file_has_the_asked_height_and_the_picture_stays_in_place(self):
        frames = np.full((3, 96, 168, 3), 60, dtype=np.uint8)
        frames[:, 24:48, 42:84] = 200
        report, after = self.finish(write_clip(self.root / "in.mp4", frames), {"upscale": {"height": 1080}})
        upscale = report["departments"]["upscale"]
        self.assertEqual((upscale["did"], upscale["from"], upscale["to"]), (True, [168, 96], [1890, 1080]))
        self.assertIn("adds no new detail", upscale["note"])
        bright = np.argwhere(after[1, ..., 1] > 0.51)
        np.testing.assert_allclose([*bright.min(0), *(bright.max(0) + 1)], [270, 472.5, 540, 945], atol=3)


class SoundTest(Folder):
    def clip(self, sound: np.ndarray | None, frames: int = 72) -> Path:
        return write_clip(self.root / "in.mp4", flat(*[90] * frames), sound=sound)

    def master(self, sound: np.ndarray | None, lufs: float = -14) -> dict:
        report, _ = self.finish(self.clip(sound), {"master": {"lufs": lufs, "truePeakDb": -1}})
        self.assertEqual(report["output"]["audio"], report["input"]["audio"])
        return report["departments"]["master"]["loudness"]

    def test_the_file_is_at_the_target(self):
        for level in (-6, -20):
            with self.subTest(level=level):
                loudness = self.master(tone(3, level))
                self.assertTrue(loudness["did"])
                self.assertAlmostEqual(loudness["after"]["lufs"], -14, delta=0.5)
                self.assertLessEqual(loudness["after"]["truePeakDb"], -1)

    def test_a_peak_is_limited_and_the_target_is_still_met(self):
        sound = tone(3, -20)
        sound[:, 20000:20040] = 0.8
        loudness = self.master(sound)
        self.assertGreater(loudness["limiterDb"], 3)
        self.assertLessEqual(loudness["after"]["truePeakDb"], -1)
        self.assertAlmostEqual(loudness["after"]["lufs"], -14, delta=0.5)

    def test_a_near_silent_track_is_not_raised(self):
        for name, sound in (("hiss", 0.0005 * np.random.default_rng(0).standard_normal((2, 3 * RATE))), ("silence", np.zeros((2, 3 * RATE)))):
            with self.subTest(name):
                loudness = self.master(sound)
                self.assertEqual((loudness["did"], loudness["gainDb"]), (False, 0))
                self.assertIn("silent", loudness["why"])
                before, after = (f.read_sound(self.root / file).samples for file in ("in.mp4", "master.mp4"))
                self.assertLess(np.sqrt((after ** 2).mean()), 1.1 * np.sqrt((before ** 2).mean()) + 1e-6)

    def test_a_loud_click_in_a_quiet_track_is_limited_after_the_capped_gain(self):
        sound = np.zeros((2, 10 * RATE), dtype=np.float32)
        sound[:, 50000:50003] = 0.99, -0.99, 0.99
        track, report = f.master_sound(f.Sound(sound, RATE, "stereo", "aac"), -14, -3)
        self.assertEqual(report["gainDb"], f.MAX_GAIN_DB)
        self.assertGreater(report["limiterDb"], 12)
        self.assertLessEqual(f.loudness(f.read_sound(io.BytesIO(track)))["truePeakDb"], -3)

    def test_the_gain_of_a_quiet_track_stops_at_the_cap(self):
        loudness = self.master(tone(3, -40))
        self.assertAlmostEqual(loudness["gainDb"], f.MAX_GAIN_DB)
        self.assertGreater(loudness["gainWantedDb"], f.MAX_GAIN_DB)
        self.assertIn("target is not reached", loudness["why"])
        self.assertAlmostEqual(loudness["after"]["lufs"] - loudness["before"]["lufs"], f.MAX_GAIN_DB, delta=0.3)

    def test_a_silent_film_stays_without_a_track(self):
        report, _ = self.finish(self.clip(None, 6), {"master": {"lufs": -14}})
        self.assertIsNone(report["output"]["audio"])
        self.assertIn("no audio", report["departments"]["master"]["loudness"]["why"])

    def test_sound_and_picture_stay_together(self):
        click = np.zeros((1, 2 * RATE), dtype=np.float32)
        click[0, RATE:RATE + 200] = 0.5 * np.hanning(200)
        frames = flat(*[60] * 48)
        frames[24] = 220
        clip = write_clip(self.root / "in.mp4", frames, sound=click + tone(2, -26, 1))
        _, after = self.finish(clip, {"master": {"lufs": -18}, "comp": {"grain": 0.2}})
        self.assertEqual(int(after.mean((1, 2, 3)).argmax()), 24)
        before, sound = f.read_sound(clip), f.read_sound(self.root / "master.mp4")
        self.assertEqual((sound.samples.shape, sound.rate), (before.samples.shape, RATE))
        self.assertAlmostEqual(int(sound.samples[0].argmax()), int(before.samples[0].argmax()), delta=1)

    def test_a_track_that_starts_late_or_early_is_put_beside_the_picture(self):
        clip = self.clip(tone(3, -20))
        self.assertEqual(f.read_sound(clip, -0.5).samples.shape[1], round(3.5 * RATE))
        self.assertLess(np.abs(f.read_sound(clip, -0.5).samples[:, :RATE // 2]).max(), 1e-6)
        np.testing.assert_array_equal(f.read_sound(clip, 0.5).samples, f.read_sound(clip).samples[:, RATE // 2:])


class FileTest(Folder):
    def test_frames_rate_length_and_tags(self):
        for fps in (Fraction(24), Fraction(24000, 1001), Fraction(30)):
            with self.subTest(fps=fps):
                clip = write_clip(self.root / "in.mp4", scene(np.linspace(1, 0.5, 31)), fps, tone(31 / float(fps), -20))
                report, frames = self.finish(clip, {"comp": {"grain": 0.3}, "master": {"lufs": -16}})
                self.assertEqual(len(frames), 31)
                self.assertEqual(report["output"]["audio"], report["input"]["audio"])
                with av.open(str(self.root / "master.mp4")) as container:
                    video = container.streams.video[0]
                    context = video.codec_context
                    self.assertEqual((video.average_rate, video.frames, context.name, context.pix_fmt), (fps, 31, "h264", "yuv420p"))
                    self.assertEqual([int(tag) for tag in (context.color_primaries, context.color_trc, context.colorspace, context.color_range)], [1, 1, 1, 1])
                    self.assertAlmostEqual(float(video.duration * video.time_base), 31 / float(fps), places=3)
                    self.assertEqual(video.start_time, 0)
                data = (self.root / "master.mp4").read_bytes()
                self.assertLess(data.index(b"moov"), data.index(b"mdat"))
                self.assertEqual(report["output"]["bytes"], len(data))

    def test_the_same_clip_and_recipe_give_the_same_frames(self):
        clip = write_clip(self.root / "in.mp4", scene(1 + 0.05 * (-1.0) ** np.arange(12)), sound=tone(0.5, -20))
        recipe = {"clean": {"deflicker": "on"}, "grade": {"exposure": 0.2}, "comp": {"grain": 0.5, "halation": 0.5, "vignette": 0.5}, "master": {"lufs": -16}}
        one, first = self.finish(clip, recipe, "one.mp4")
        two, second = self.finish(clip, recipe, "two.mp4")
        np.testing.assert_array_equal(first, second)
        np.testing.assert_array_equal(f.read_sound(self.root / "one.mp4").samples, f.read_sound(self.root / "two.mp4").samples)
        self.assertEqual(one["output"]["sha256"], two["output"]["sha256"])

    def test_a_clip_with_uneven_frames_stops_and_leaves_no_file(self):
        clip = write_clip(self.root / "in.mp4", flat(50, 60, 70, 80, 90, 100), stamps=[0, 1, 2, 9, 10, 11])
        with self.assertRaisesRegex(SystemExit, "evenly spaced"):
            f.finish(clip, {}, self.root / "master.mp4")
        self.assertEqual([path.name for path in self.root.iterdir()], ["in.mp4"])

    def test_the_clip_is_never_written_over(self):
        clip = write_clip(self.root / "in.mp4", flat(50, 60))
        with self.assertRaisesRegex(SystemExit, "never written over"):
            f.finish(clip, {}, clip)

    def test_the_command_writes_the_file_and_the_report(self):
        clip = write_clip(self.root / "in.mp4", flat(50, 60, 70), sound=np.zeros((1, 4000)))
        (self.root / "recipe.json").write_text('{"grade": {"saturation": 0.5}}')
        command = [sys.executable, str(Path(f.__file__)), "--clip", str(clip), "--recipe", str(self.root / "recipe.json"),
                   "--out", str(self.root / "made" / "master.mp4"), "--report", str(self.root / "made" / "report.json")]
        subprocess.run(command, check=True, capture_output=True)
        report = json.loads((self.root / "made" / "report.json").read_text(encoding="utf-8"), parse_constant=self.fail)
        self.assertEqual(report["schema"], "sceneforge-finish-v1")
        self.assertEqual(list(report["departments"]), ["clean", "comp", "grade", "upscale", "master"])
        self.assertEqual(sorted(path.name for path in (self.root / "made").iterdir()), ["master.mp4", "report.json"])
        (self.root / "recipe.json").write_text('{"grade": {"saturation": 5}}')
        refused = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("grade.saturation is 5", refused.stderr)


if __name__ == "__main__":
    unittest.main()
