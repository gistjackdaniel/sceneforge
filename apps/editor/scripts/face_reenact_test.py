import unittest

import numpy as np

from face_reenact import on_shot_clock, openness, smooth_track


def face(mouth_gap: float = 0.0) -> np.ndarray:
    """68 points of a face 100 px wide whose inner lips (62 above 66) are `mouth_gap` px apart and eyes 10 px open."""
    points = np.zeros((68, 2))
    points[0], points[16] = (0, 50), (100, 50)
    points[62], points[66] = (50, 80), (50, 80 + mouth_gap)
    for top, bottom in ((37, 41), (38, 40), (43, 47), (44, 46)):
        points[top], points[bottom] = (30, 40), (30, 50)
    return points


class FaceReenactTest(unittest.TestCase):
    def test_puts_the_take_on_the_shot_clock_from_its_start(self):
        times = [k / 15 for k in range(30)]  # a 15 fps webcam
        self.assertEqual(on_shot_clock(times, 1.0, 5), [15, 15, 16, 16, 17])

    def test_reads_how_open_the_mouth_and_eyes_are_over_the_face_width(self):
        self.assertEqual(openness(face(0)), (0.0, 0.1))
        self.assertAlmostEqual(openness(face(12))[0], 0.12)

    def test_fills_frames_without_a_face_from_their_neighbours(self):
        track = np.stack([face(0), np.full((68, 2), np.nan), face(10)])
        filled = smooth_track(track, sigma=0.01)
        self.assertAlmostEqual(filled[1, 66, 1], 85.0)


if __name__ == "__main__":
    unittest.main()
