import argparse
import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

import run_h3_ref2va
from camera_metrics import Bundle
from h3_prompt import CastPicture
from run_h3_ref2va import MODELS, by_subject, conformed, control_spec, graph, has_sound, picture_file, put, write_mp4


def build(**overrides) -> dict:
    return graph(**{"models": MODELS, "reference": "ref.mp4", "prompt": "p", "width": 1344, "height": 768, "length": 192, "seed": 0,
                    "steps": 20, "prefix": "out", **overrides})


class GraphTest(unittest.TestCase):
    def test_base_recipe_samples_the_plain_model_with_res_multistep(self):
        nodes = build()
        self.assertEqual(nodes["sampler"]["inputs"]["sampler_name"], "res_multistep")
        self.assertEqual(nodes["sigmas"]["inputs"], {"model": ["unet", 0], "scheduler": "simple", "steps": 20, "denoise": 1.0})
        self.assertEqual(nodes["guider"]["inputs"]["model"], ["unet", 0])
        self.assertEqual(nodes["sample"]["inputs"]["sigmas"], ["sigmas", 0])

    def test_pdd_recipe_uses_euler_on_the_pdd_sigmas_and_the_trained_shift(self):
        nodes = build(pdd="pdd.safetensors", steps=8)
        apply = nodes["pdd"]["inputs"]
        self.assertEqual((apply["pdd_file"], apply["nfe"], apply["model"]), ("pdd.safetensors", "8", ["shift", 0]))
        self.assertEqual(nodes["shift"]["inputs"], {"model": ["unet", 0], "shift_video": 12.0, "shift_audio": 3.0})
        self.assertEqual(nodes["sampler"]["inputs"]["sampler_name"], "euler")
        self.assertEqual(nodes["guider"]["inputs"]["model"], ["pdd", 0])
        self.assertEqual(nodes["sample"]["inputs"]["sigmas"], ["pdd", 1])
        self.assertNotIn("sigmas", nodes)

    def test_no_reference_video_leaves_the_video_input_out(self):
        nodes = build(reference=None)
        self.assertNotIn("load", nodes)
        self.assertNotIn("ref_videos.ref_video_0", nodes["r2v"]["inputs"])

    def test_pictures_become_numbered_reference_images(self):
        nodes = build(pictures=("a.png", "b.png"))
        self.assertEqual(nodes["r2v"]["inputs"]["ref_images.ref_image_1"], ["picture1", 0])
        self.assertEqual(nodes["picture1"], {"class_type": "LoadImage", "inputs": {"image": "b.png"}})

    def test_controls_chain_after_the_shift_and_before_pdd(self):
        nodes = build(pdd="pdd.safetensors", steps=8, controls=(("depth.mp4", 0.3, 1.0), ("pose.mp4", 0.7, 0.6)))
        self.assertEqual(nodes["control0"]["inputs"]["model"], ["shift", 0])
        self.assertEqual(nodes["control1"]["inputs"]["model"], ["control0", 0])
        self.assertEqual((nodes["control1"]["inputs"]["strength"], nodes["control1"]["inputs"]["end_percent"]), (0.7, 0.6))
        self.assertEqual(nodes["pdd"]["inputs"]["model"], ["control1", 0])
        self.assertEqual(nodes["control_load1"]["inputs"]["file"], "pose.mp4")

    def test_controls_without_pdd_feed_the_guider(self):
        nodes = build(controls=(("depth.mp4", 1.0, 1.0),))
        self.assertEqual(nodes["control0"]["inputs"]["model"], ["unet", 0])
        self.assertEqual(nodes["guider"]["inputs"]["model"], ["control0", 0])

    def test_edit_gives_the_first_control_the_mask_and_the_anchor_behind_it(self):
        nodes = build(pdd="pdd.safetensors", steps=8, controls=(("depth.mp4", 1.0, 1.0), ("pose.mp4", 0.7, 1.0)),
                      edit=("anchor.mp4", "mask.mp4"))
        first, second = nodes["control0"]["inputs"], nodes["control1"]["inputs"]
        self.assertEqual(nodes[first["source_video"][0]]["inputs"]["video"], ["edit_anchor_load", 0])
        self.assertEqual(nodes["edit_anchor_load"]["inputs"]["file"], "anchor.mp4")
        self.assertEqual(nodes[first["mask"][0]], {"class_type": "ImageToMask", "inputs": {"image": ["edit_mask_frames", 0], "channel": "red"}})
        self.assertEqual(nodes["edit_mask_load"]["inputs"]["file"], "mask.mp4")
        self.assertNotIn("mask", second)

    def test_edit_without_a_control_is_refused(self):
        with self.assertRaises(ValueError):
            build(edit=("anchor.mp4", "mask.mp4"))

    def test_gguf_files_load_through_the_gguf_loaders(self):
        nodes = build(models=MODELS | {"unet": "trunk.gguf", "clip": "encoder.gguf"})
        self.assertEqual(nodes["unet"], {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": "trunk.gguf"}})
        self.assertEqual(nodes["clip"]["class_type"], "CLIPLoaderGGUF")

    def test_a_performance_video_is_the_reference_video_after_the_previz(self):
        nodes = build(performances=("mask.mp4",))
        self.assertEqual(nodes["r2v"]["inputs"]["ref_videos.ref_video_0"], ["frames", 0])
        self.assertEqual(nodes["r2v"]["inputs"]["ref_videos.ref_video_1"], ["performance_frames0", 0])
        self.assertEqual(nodes["performance_load0"]["inputs"]["file"], "mask.mp4")

    def test_a_performance_video_is_the_first_reference_video_without_a_previz(self):
        nodes = build(reference=None, performances=("mask.mp4",))
        self.assertEqual(nodes["r2v"]["inputs"]["ref_videos.ref_video_0"], ["performance_frames0", 0])
        self.assertNotIn("ref_videos.ref_video_1", nodes["r2v"]["inputs"])

    def test_a_soundtrack_is_the_sound_of_its_performance_video_cut_to_the_clip(self):
        nodes = build(performances=("mask.mp4",), soundtracks=("take.mp4",))
        self.assertEqual(nodes["r2v"]["inputs"]["ref_video_audios.ref_video_audio_1"], ["soundtrack0", 0])
        self.assertEqual(nodes["soundtrack_load0"], {"class_type": "LoadAudio", "inputs": {"audio": "take.mp4"}})
        self.assertEqual(nodes["soundtrack0"]["inputs"], {"audio": ["soundtrack_load0", 0], "start_index": 0.0, "duration": 8.0})
        without_previz = build(reference=None, performances=("mask.mp4",), soundtracks=("take.mp4",))
        self.assertEqual(without_previz["r2v"]["inputs"]["ref_video_audios.ref_video_audio_0"], ["soundtrack0", 0])

    def test_a_voice_is_a_reference_audio_of_its_own_cut_to_fifteen_seconds(self):
        nodes = build(voices=("voice.wav",))
        self.assertEqual(nodes["r2v"]["inputs"]["ref_audios.ref_audio_0"], ["voice0", 0])
        self.assertEqual(nodes["voice0"]["inputs"], {"audio": ["voice_load0", 0], "start_index": 0.0, "duration": 15.0})
        self.assertFalse([name for name in nodes["r2v"]["inputs"] if name.startswith("ref_video_audios.")])

    def test_a_performance_without_a_soundtrack_gives_no_sound(self):
        inputs = build(performances=("mask.mp4",))["r2v"]["inputs"]
        self.assertFalse([name for name in inputs if name.startswith("ref_video_audios.")])


class HasSoundTest(unittest.TestCase):
    def test_a_file_has_sound_only_with_an_audio_stream(self):
        import av

        with tempfile.TemporaryDirectory() as temp:
            silent, voiced = Path(temp) / "mask.mp4", Path(temp) / "take.mp4"
            write_mp4(silent, np.zeros((5, 64, 64, 3), np.uint8), 24)
            with av.open(str(voiced), "w") as container:
                audio = container.add_stream("aac", rate=48000)
                frame = av.AudioFrame.from_ndarray(np.zeros((1, 4800), np.float32), format="fltp", layout="mono")
                frame.sample_rate, frame.pts = 48000, 0
                container.mux(audio.encode(frame))
                container.mux(audio.encode())
            self.assertFalse(has_sound(silent))
            self.assertTrue(has_sound(voiced))


class ControlSpecTest(unittest.TestCase):
    def test_the_gray_previz_is_a_control_channel_with_a_strength_and_an_end(self):
        self.assertEqual(control_spec("gray:0.5:0.6"), ("gray", 0.5, 0.6))
        self.assertEqual(control_spec("depth:1.0"), ("depth", 1.0, 1.0))

    def test_a_channel_the_bundle_does_not_give_the_control_branch_is_refused(self):
        for value in ("normal:1.0", "gray"):
            with self.assertRaises(argparse.ArgumentTypeError):
                control_spec(value)


class PictureFileTest(unittest.TestCase):
    def bundle(self, folder: Path, plate: bool) -> Bundle:
        (folder / "manifest.json").write_text("{}")
        if plate:
            (folder / "rgb_background").mkdir()
            (folder / "rgb_background" / "0003.png").write_bytes(b"plate")
        (folder / "room.jpg").write_bytes(b"photo")
        (folder / "a.png").write_bytes(b"actor")
        return Bundle(folder)

    def test_the_room_plate_replaces_the_room_file_and_leaves_the_actors(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            bundle = self.bundle(folder, plate=True)
            room, actor = CastPicture("room", str(folder / "room.jpg"), "a room"), CastPicture("A", str(folder / "a.png"), "a woman")
            self.assertEqual(picture_file(room, bundle, 3), (b"plate", ".png", f"{folder}:rgb_background/0003.png"))
            self.assertEqual(picture_file(room, bundle, None), (b"photo", ".jpg", str(folder / "room.jpg")))
            self.assertEqual(picture_file(actor, bundle, 3), (b"actor", ".png", str(folder / "a.png")))

    def test_a_bundle_without_a_clean_plate_is_refused(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            with self.assertRaises(SystemExit):
                picture_file(CastPicture("room", str(folder / "room.jpg"), "a room"), self.bundle(folder, plate=False), 0)


class BySubjectTest(unittest.TestCase):
    def test_spans_of_the_manifest_s_actors_go_to_the_scene_s_subject_names(self):
        scene = {"subjects": [{"id": "inst_a", "name": "A"}, {"id": "inst_b", "name": "B"}]}
        spans = {"inst_a": [(0.0, 8.0)], "inst_b": [], "inst_gone": [(1.0, 2.0)]}
        self.assertEqual(by_subject(scene, spans), {"A": [(0.0, 8.0)], "B": []})


class ConformedTest(unittest.TestCase):
    def test_a_30_fps_take_keeps_its_clock_at_24_fps(self):
        take = np.arange(60)
        picked = conformed(take, source_fps=30, fps=24, length=48)
        self.assertEqual(picked[24], 30)  # One second in.
        self.assertEqual(picked[-1], 59)
        self.assertTrue((np.diff(picked) >= 1).all())

    def test_a_take_that_ends_early_holds_its_last_frame(self):
        self.assertEqual(conformed(np.arange(10), source_fps=24, fps=24, length=14).tolist(), [*range(10), 9, 9, 9, 9])


class MainTest(unittest.TestCase):
    """The whole run against a ComfyUI that answers at once."""

    def test_a_clip_leaves_its_video_and_the_record_of_the_words_it_was_made_with(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle, comfy, out = root / "bundle", root / "comfy", root / "out"
            (bundle / "rgb_background").mkdir(parents=True)
            Image.new("RGB", (96, 64)).save(bundle / "rgb_background/0000.png")
            person = {"id": "a", "name": "민지", "kind": "human", "visible": True}
            (bundle / "manifest.json").write_text(json.dumps({
                "spec": "h3-ref2va", "shotId": "shot", "shotFps": 24, "shotDurationFrames": 22, "fps": 24, "width": 96, "height": 64, "cameras": [{"people": [], "shotFrame": 0}] * 22}), encoding="utf-8")
            (bundle / "scene.json").write_text(json.dumps({"subjects": [person], "time": {"fps": 24, "durationFrames": 22}}, ensure_ascii=False), encoding="utf-8")
            Image.new("RGB", (32, 32)).save(root / "a.png")
            cast = root / "cast.json"
            cast.write_text(json.dumps([{"subject": "민지", "file": str(root / "a.png"), "description": "the woman — in teal"},
                                        {"subject": "room", "file": str(root / "a.png"), "description": "a classroom"}], ensure_ascii=False), encoding="utf-8")
            (comfy / "output").mkdir(parents=True)
            (comfy / "input").mkdir()
            (comfy / "output" / "made.mp4").write_bytes(b"clip")
            sent = {}

            def call(_server, path, body=None):
                if path == "/prompt":
                    sent.update(body["prompt"])
                    return {"prompt_id": "1"}
                return {"1": {"status": {"completed": True, "status_str": "success"}, "outputs": {"save": {"images": [{"subfolder": "", "filename": "made.mp4"}]}}}}

            command = ["run_h3_ref2va.py", "--bundle", str(bundle), "--out", str(out), "--seeds", "0", "--comfy-dir", str(comfy), "--tag", "r", "--cast", str(cast),
                       "--video", "none", "--control", "depth:1.0", "--control", "pose:0.7:0.6", "--proxy-prompt", "--room-plate", "0", "--facing"]
            with mock.patch.object(run_h3_ref2va, "call", call), \
                    mock.patch.object(run_h3_ref2va, "reference_frames", lambda *_: np.zeros((22, 64, 96, 3), np.uint8)), mock.patch.object(sys, "argv", command), contextlib.redirect_stdout(io.StringIO()):
                run_h3_ref2va.main()
            record = json.loads((out / "shot-h3-r-s0.json").read_text())
            self.assertEqual((out / "shot-h3-r-s0.mp4").read_bytes(), b"clip")
            self.assertIn("the woman — in teal", record["prompt"])
            self.assertIn(record["prompt"], json.dumps(sent, ensure_ascii=False).replace("\\n", "\n").replace('\\"', '"'))
            self.assertEqual(record["prompt_delegates"], ["body_timing", "camera"])


class PutTest(unittest.TestCase):
    def test_a_file_is_written_once_and_has_its_name_only_when_whole(self):
        with tempfile.TemporaryDirectory() as folder:
            target, writes = Path(folder) / "cb-depth.mp4", []

            def write(part: Path) -> None:
                # The encoder reads the format from the suffix.
                writes.append((target.exists(), part.suffix))
                part.write_bytes(b"frames")

            put(target, write)
            put(target, write)
            self.assertEqual(writes, [(False, ".mp4")])
            self.assertEqual(target.read_bytes(), b"frames")
            self.assertEqual([item.name for item in Path(folder).iterdir()], ["cb-depth.mp4"])

    def test_a_failed_write_leaves_nothing_under_the_name(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / "cb-depth.mp4"

            def write(part: Path) -> None:
                part.write_bytes(b"half")
                raise RuntimeError("encoder stopped")

            with self.assertRaises(RuntimeError):
                put(target, write)
            self.assertFalse(target.exists())


if __name__ == "__main__":
    unittest.main()
