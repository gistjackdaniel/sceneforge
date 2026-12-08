import unittest

import numpy as np

from expression_timing import head_box, lag_frames, sample_track, score_actor

FPS = 24
TRACK = {"fps": 16, "startFrame": 0, "channels": ["mouthSmileLeft", "mouthSmileRight"],
         "samples": [[0, 0]] * 32 + [[0.9, 0.9]] * 32 + [[0, 0]] * 65}


def frames(detected_shift: int = 0, found: float = 1.0) -> list[dict]:
    out = []
    for index in range(192):
        seconds = index / FPS
        truth = sample_track(TRACK, seconds * 16, 16)
        shifted = sample_track(TRACK, max(0.0, (seconds - detected_shift / FPS)) * 16, 16)
        seen = (index % 10) / 10 < found
        out.append({"seconds": seconds, "truth": truth, "detected": dict(shifted) if seen else None})
    return out


class ExpressionTimingTest(unittest.TestCase):
    def test_a_clip_that_follows_the_track_scores_full_correlation_and_no_lag(self):
        numbers = score_actor(frames(), FPS, TRACK, 16)
        smile = numbers["expressions"]["smiles"]
        self.assertAlmostEqual(smile["corr"], 1.0, places=3)
        self.assertEqual(smile["lag_s"], 0)
        self.assertGreater(smile["span_contrast"], 0.8)
        self.assertEqual(numbers["detected_share"], 1.0)

    def test_a_late_expression_shows_as_a_positive_lag(self):
        self.assertAlmostEqual(score_actor(frames(detected_shift=12), FPS, TRACK, 16)["expressions"]["smiles"]["lag_s"], 0.5)

    def test_frames_without_a_face_are_left_out_and_counted(self):
        numbers = score_actor(frames(found=0.5), FPS, TRACK, 16)
        self.assertAlmostEqual(numbers["detected_share"], 0.5, places=1)
        self.assertAlmostEqual(numbers["expressions"]["smiles"]["corr"], 1.0, places=3)

    def test_expressions_the_track_never_changes_are_not_scored(self):
        self.assertEqual(list(score_actor(frames(), FPS, TRACK, 16)["expressions"]), ["smiles"])

    def test_lag_prefers_the_shift_with_the_best_correlation(self):
        truth = np.r_[np.zeros(10), np.ones(10), np.zeros(10)]
        self.assertEqual(lag_frames(truth, np.roll(truth, 3), 5), 3)
        self.assertEqual(lag_frames(truth, np.roll(truth, -2), 5), -2)

    def test_head_box_sizes_the_crop_by_depth_and_skips_heads_behind_the_camera(self):
        point = lambda u, v, depth: {"pixel": [u, v], "depth": depth}  # noqa: E731
        person = {"body": [point(100, 50, 2.0)] + [None] * 13 + [point(90, 45, 2.0), point(110, 45, 2.0), None, None]}
        self.assertEqual(head_box(person, 1000, 640, 360), (100, 47, 250))
        behind = {"body": [point(100, 50, -1.0)] + [None] * 17}
        self.assertIsNone(head_box(behind, 1000, 640, 360))


if __name__ == "__main__":
    unittest.main()
