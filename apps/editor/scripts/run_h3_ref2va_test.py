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

    def test_gguf_files_load_through_the_gguf_loaders(self):
        nodes = build(models=MODELS | {"unet": "trunk.gguf", "clip": "encoder.gguf"})
        self.assertEqual(nodes["unet"], {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": "trunk.gguf"}})
        self.assertEqual(nodes["clip"]["class_type"], "CLIPLoaderGGUF")


if __name__ == "__main__":
    unittest.main()
