import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

from camera_metrics import Bundle
from edit_locality import composite, differences, edit_mask, grow

ACTOR_B = [238, 43, 213]
ROOM = [43, 100, 238]


def write_bundle(root: Path, frames: list[np.ndarray], with_b: bool = True) -> Bundle:
    (root / "instance").mkdir(parents=True)
    for index, frame in enumerate(frames):
        Image.fromarray(frame).save(root / "instance" / f"{index:04d}.png")
    (root / "manifest.json").write_text(json.dumps({
        "fps": 24, "cameras": [{} for _ in frames],
        "instances": [{"persistentId": "room", "color": ROOM}, *([{"persistentId": "inst_b", "color": ACTOR_B}] if with_b else [])],
    }))
    return Bundle(root)


def frame_with_actor(columns: slice) -> np.ndarray:
    frame = np.tile(np.array(ROOM, dtype=np.uint8), (8, 12, 1))
    frame[2:5, columns] = ACTOR_B
    return frame


class MaskTest(unittest.TestCase):
    def test_mask_covers_the_instance_before_and_after_the_edit(self):
        with tempfile.TemporaryDirectory() as folder:
            before = write_bundle(Path(folder) / "before", [frame_with_actor(slice(1, 3))])
            after = write_bundle(Path(folder) / "after", [frame_with_actor(slice(8, 10))])
            mask = edit_mask(before, after, ["inst_b"])
        self.assertEqual(int(mask.sum()), 12)
        self.assertTrue(mask[0, 3, 1] and mask[0, 3, 9])
        self.assertFalse(mask[0, 3, 5])

    def test_an_added_object_counts_from_the_bundle_that_has_it(self):
        with tempfile.TemporaryDirectory() as folder:
            before = write_bundle(Path(folder) / "before", [frame_with_actor(slice(1, 3))], with_b=False)
            after = write_bundle(Path(folder) / "after", [frame_with_actor(slice(8, 10))])
            mask = edit_mask(before, after, ["inst_b"])
        self.assertEqual(int(mask.sum()), 6)
        self.assertTrue(mask[0, 3, 9])

    def test_an_instance_in_neither_bundle_stops(self):
        with tempfile.TemporaryDirectory() as folder:
            bundle = write_bundle(Path(folder) / "b", [frame_with_actor(slice(1, 3))])
            with self.assertRaises(SystemExit):
                edit_mask(bundle, bundle, ["inst_cup"])

    def test_grow_adds_the_margin_in_every_direction(self):
        mask = np.zeros((1, 9, 9), dtype=bool)
        mask[0, 4, 4] = True
        self.assertEqual(int(grow(mask, 2).sum()), 25)
        self.assertEqual(int(grow(mask, 0).sum()), 1)


class NumbersTest(unittest.TestCase):
    def setUp(self):
        self.anchor = np.full((2, 4, 4, 3), 100, dtype=np.uint8)
        self.mask = np.zeros((2, 4, 4), dtype=bool)
        self.mask[:, :2, :2] = True

    def test_change_inside_the_mask_leaves_the_outside_untouched(self):
        edited = self.anchor.copy()
        edited[self.mask] = 200
        numbers = differences(self.anchor, edited, self.mask)
        self.assertEqual(numbers["mad_out"], 0)
        self.assertEqual(numbers["leak_out"], 0)
        self.assertEqual(numbers["mad_in"], 100)
        self.assertEqual(numbers["mask_share"], 0.25)

    def test_leak_counts_outside_pixels_over_eight_levels_in_any_channel(self):
        edited = self.anchor.copy()
        edited[0, 3, 3, 1] = 109
        edited[1, 3, 3] = 108
        numbers = differences(self.anchor, edited, self.mask)
        self.assertAlmostEqual(numbers["leak_out"], 1 / 24)

    def test_composite_keeps_the_anchor_outside_the_mask(self):
        regenerated = np.full_like(self.anchor, 7)
        out = composite(self.anchor, regenerated, self.mask)
        self.assertEqual(differences(self.anchor, out, self.mask)["mad_out"], 0)
        self.assertTrue((out[self.mask] == 7).all())


if __name__ == "__main__":
    unittest.main()
