import unittest

from run_h3_ref2va import MODELS, graph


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


if __name__ == "__main__":
    unittest.main()
