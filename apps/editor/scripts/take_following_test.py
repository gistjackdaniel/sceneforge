import unittest

import numpy as np

from take_following import follow_take


def track(*points: tuple[float, float]) -> np.ndarray:
    """(F, 1, 2): one joint over frames."""
    return np.array(points, float)[:, None, :]


class FollowTakeTest(unittest.TestCase):
    take = track((100, 100), (100, 160), (100, 220))
    without = track((100, 100), (100, 100), (100, 100))

    def test_a_clip_that_moves_like_the_take_follows_it(self):
        self.assertEqual(follow_take(self.take, self.without, track((101, 99), (98, 150), (103, 214)), 30), (1.0, 2))

    def test_a_clip_that_keeps_the_shots_own_motion_does_not(self):
        self.assertEqual(follow_take(self.take, self.without, track((100, 100), (102, 104), (99, 98)), 30), (0.0, 2))

    def test_frames_where_the_take_matches_the_shot_or_the_joint_is_missing_do_not_count(self):
        found = track((100, 100), (np.nan, np.nan), (100, 215))
        self.assertEqual(follow_take(self.take, self.without, found, 30), (1.0, 1))
        self.assertEqual(follow_take(self.without, self.without, found, 30), (None, 0))


if __name__ == "__main__":
    unittest.main()
