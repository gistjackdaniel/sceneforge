import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

from camera_metrics import Bundle
from edit_locality import composite, differences, edit_mask, grow, seam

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

class SeamTest(unittest.TestCase):
    """A 1-frame 6x8 clip whose mask is the left half."""

    mask = np.zeros((1, 6, 8), dtype=bool)
    mask[:, :, :4] = True

    @staticmethod
    def flat(level: int) -> np.ndarray:
        return np.full((1, 6, 8, 3), level, dtype=np.uint8)

    def test_a_composite_of_two_clips_that_disagree_at_the_edge_has_a_seam(self):
        anchor, regenerated = self.flat(50), self.flat(150)
        edited = composite(anchor, regenerated, self.mask)
        numbers = seam(anchor, regenerated, edited, self.mask)
        self.assertAlmostEqual(numbers["seam_excess"], 50.0, places=3)
        self.assertEqual(numbers["seam_share"], 1.0)

    def test_clips_that_agree_at_the_edge_leave_no_seam(self):
        anchor = self.flat(80)
        regenerated = anchor.copy()
        regenerated[:, 1:3, 1:3] = 200  # the edit, away from the edge
        numbers = seam(anchor, regenerated, composite(anchor, regenerated, self.mask), self.mask)
        self.assertEqual(numbers["seam_excess"], 0.0)

    def test_a_natural_edge_along_the_mask_is_not_a_seam(self):
        anchor = self.flat(40)
        anchor[:, :, 4:] = 220  # a wall corner on the mask's edge, in both clips
        numbers = seam(anchor, anchor.copy(), composite(anchor, anchor.copy(), self.mask), self.mask)
        self.assertEqual(numbers["seam_excess"], 0.0)

    def test_a_mask_without_an_edge_has_no_seam_number(self):
        clip = self.flat(10)
        self.assertIsNone(seam(clip, clip, clip, np.zeros((1, 6, 8), dtype=bool))["seam_excess"])


if __name__ == "__main__":
    unittest.main()
