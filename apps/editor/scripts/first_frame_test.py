import unittest

import numpy as np

from first_frame import check


def scene(shift: int) -> np.ndarray:
    """A 144x256 RGB frame of wide vertical stripes, moved right by `shift` pixels."""
    columns = (np.arange(256) + shift) // 64 % 2 * 200 + 20
    return np.repeat(np.repeat(columns[None, :, None], 144, 0), 3, 2).astype(np.uint8)


ROOM = np.full((144, 256, 3), 230, np.uint8)


class FirstFrameTest(unittest.TestCase):
    def test_a_clip_that_opens_on_the_room_photo_is_a_room_copy(self):
        frames = [ROOM] + [scene(index) for index in range(1, 30)]
        result = check(frames, ROOM)
        self.assertTrue(result["room_copy"])
        self.assertLess(result["room0"], result["room1"])

    def test_a_smooth_clip_is_not(self):
        result = check([scene(index) for index in range(30)], ROOM)
        self.assertFalse(result["room_copy"])
        self.assertLess(result["cut"], 10)

    def test_a_cut_to_another_picture_is_not_a_room_copy(self):
        other = np.full((144, 256, 3), 5, np.uint8)
        result = check([other] + [scene(index) for index in range(1, 30)], ROOM)
        self.assertGreaterEqual(result["cut"], 10)
        self.assertFalse(result["room_copy"])


if __name__ == "__main__":
    unittest.main()
