import unittest
from pathlib import Path

import numpy as np

from edit_job import api_command, generate_command, receipt


class ReceiptTest(unittest.TestCase):
    def test_a_clip_that_keeps_the_anchor_outside_the_mask_has_no_leak(self):
        anchor = np.zeros((2, 4, 4, 3), dtype=np.uint8)
        mask = np.zeros((2, 4, 4), dtype=bool)
        mask[:, :2, :2] = True
        edited = anchor.copy()
        edited[mask] = 200
        record = receipt(anchor, edited, edited, mask)
        self.assertEqual(record["maskShare"], 0.25)
        self.assertEqual(record["leakOut"], 0.0)
        self.assertEqual(record["madOut"], 0.0)
        self.assertEqual(record["madIn"], 200.0)
        self.assertEqual(set(record), {"maskShare", "leakOut", "madOut", "madIn", "lpipsOut", "seamExcess", "seamShare"})
        self.assertEqual(record["seamExcess"], 0.0)

    def test_a_change_outside_the_mask_shows_as_leak(self):
        anchor = np.zeros((1, 2, 2, 3), dtype=np.uint8)
        mask = np.array([[[True, False], [False, False]]])
        edited = anchor.copy()
        edited[0, 1, 1] = 50
        self.assertAlmostEqual(receipt(anchor, edited, edited, mask)["leakOut"], 1 / 3)


class GenerateCommandTest(unittest.TestCase):
    def test_the_masked_way_gives_the_model_the_anchor_and_the_mask(self):
        command = generate_command(Path("F/queue.json"), Path("F"), "masked", Path("A/anchor.mp4"), ["--comfy-dir", "C"])
        self.assertEqual(command[-3:], ["--edit", "A/anchor.mp4", str(Path("F/mask.mp4"))])
        self.assertIn("--comfy-dir", command)

    def test_the_paste_way_regenerates_the_whole_shot(self):
        command = generate_command(Path("F/queue.json"), Path("F"), "paste", Path("A/anchor.mp4"), [])
        self.assertNotIn("--edit", command)

    def test_an_api_backend_regenerates_the_whole_shot_with_the_cast(self):
        command = api_command("muse-video-2", Path("F/shot.tar"), Path("F/cast.json"), Path("F"), 3)
        self.assertTrue(command[2].endswith("api_render.py"))
        self.assertEqual(command[3:], ["--backend", "muse-video-2", "--bundle", str(Path("F/shot.tar")), "--cast", str(Path("F/cast.json")),
                                       "--out", str(Path("F/regenerated.mp4")), "--seed", "3"])


    def test_a_review_correction_reaches_either_generator(self):
        api = api_command("muse-video-2", Path("F/shot.tar"), Path("F/cast.json"), Path("F"), 3, "B turns away at 2 s.")
        self.assertEqual(api[-2:], ["--correction", "B turns away at 2 s."])
        h3 = generate_command(Path("F/queue.json"), Path("F"), "masked", Path("A/anchor.mp4"), [], "B turns away at 2 s.")
        self.assertEqual(h3[-2:], ["--correction", "B turns away at 2 s."])


if __name__ == "__main__":
    unittest.main()
