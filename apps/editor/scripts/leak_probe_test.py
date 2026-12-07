import unittest

import numpy as np

from leak_probe import background, frame_numbers

HEIGHT, WIDTH = 96, 192
ACTOR = [10, 200, 30]
MAGENTA = (290.0, 340.0)


def scene() -> tuple[np.ndarray, np.ndarray]:
    """A gray frame, darker on the left, and an instance image with one actor in the middle."""
    frame = np.full((HEIGHT, WIDTH, 3), 150, np.uint8)
    frame[:, : WIDTH // 2] = 100
    instance = np.zeros((HEIGHT, WIDTH, 3), np.uint8)
    instance[32:64, 80:112] = ACTOR
    return frame, instance


class LeakProbeTest(unittest.TestCase):
    def test_the_background_leaves_out_the_actor_and_a_margin_around_it(self):
        _, instance = scene()
        tight, wide = background(instance, [ACTOR], 0), background(instance, [ACTOR], 1)
        self.assertFalse(tight[2:4, 5:7].any())  # the actor's own cells
        self.assertTrue(tight[1, 5] and tight[2, 4])
        self.assertFalse(wide[1, 5] or wide[2, 4])  # one cell further out
        self.assertTrue(wide[0, 0])

    def test_hue_share_counts_the_probe_color_only_away_from_the_actor(self):
        frame, instance = scene()
        keep = background(instance, [ACTOR], 1)
        self.assertEqual(frame_numbers(frame, keep, MAGENTA)[0], 0.0)
        frame[32:64, 80:112] = [230, 20, 180]  # magenta on the actor is not a leak
        self.assertEqual(frame_numbers(frame, keep, MAGENTA)[0], 0.0)
        frame[:16, :] = [230, 20, 180]  # a magenta band across the top: one row of cells out of six
        self.assertAlmostEqual(frame_numbers(frame, keep, MAGENTA)[0], WIDTH // 16 / keep.sum())

    def test_a_dull_or_dark_pixel_in_the_hue_range_does_not_count(self):
        frame, instance = scene()
        keep = background(instance, [ACTOR], 1)
        frame[:16, :] = [130, 110, 125]  # magenta-ish gray, saturation 0.15
        frame[80:, :] = [40, 4, 30]  # dark magenta, value 0.16
        self.assertEqual(frame_numbers(frame, keep, MAGENTA)[0], 0.0)

    def test_right_minus_left_follows_the_brighter_side(self):
        frame, instance = scene()
        keep = background(instance, [ACTOR], 1)
        self.assertAlmostEqual(frame_numbers(frame, keep, MAGENTA)[1], 50 / 255, places=4)
        self.assertAlmostEqual(frame_numbers(frame[:, ::-1], keep, MAGENTA)[1], -50 / 255, places=4)


if __name__ == "__main__":
    unittest.main()
