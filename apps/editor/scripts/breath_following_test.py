import unittest

import numpy as np

from breath_following import follow_breath

BREATH = -3 * (1 - np.cos(np.linspace(0, 2 * np.pi, 64))) / 2  # shoulders rise 3 px and fall back


class FollowBreathTest(unittest.TestCase):
    def test_a_clip_that_breathes_with_the_bundle_correlates_with_gain_near_one(self):
        noise = np.random.default_rng(0).normal(0, 0.3, 64)
        result = follow_breath(BREATH, BREATH + noise)
        self.assertGreater(result["r"], 0.9)
        self.assertAlmostEqual(result["gain"], 1, delta=0.15)

    def test_a_clip_that_only_jitters_does_not(self):
        result = follow_breath(BREATH, np.random.default_rng(1).normal(0, 1.0, 64))
        self.assertLess(abs(result["r"]), 0.4)
        self.assertLess(abs(result["gain"]), 0.4)

    def test_frames_without_a_detection_drop_out_and_too_few_give_no_answer(self):
        shown = BREATH.copy()
        shown[::2] = np.nan
        self.assertEqual(follow_breath(BREATH, shown)["frames"], 32)
        self.assertEqual(follow_breath(BREATH[:5], BREATH[:5])["r"], None)


if __name__ == "__main__":
    unittest.main()
