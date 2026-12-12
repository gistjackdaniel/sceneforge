import tempfile
import unittest
from pathlib import Path

import numpy as np

from run_h3_ref2va import MODELS, conformed, graph, put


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


class ConformedTest(unittest.TestCase):
    def test_a_30_fps_take_keeps_its_clock_at_24_fps(self):
        take = np.arange(60)
        picked = conformed(take, source_fps=30, fps=24, length=48)
        self.assertEqual(picked[24], 30)  # One second in.
        self.assertEqual(picked[-1], 59)
        self.assertTrue((np.diff(picked) >= 1).all())

    def test_a_take_that_ends_early_holds_its_last_frame(self):
        self.assertEqual(conformed(np.arange(10), source_fps=24, fps=24, length=14).tolist(), [*range(10), 9, 9, 9, 9])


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
