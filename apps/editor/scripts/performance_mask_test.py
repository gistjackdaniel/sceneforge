"""python -m unittest performance_mask_test, with the Python of setup_performance_mask.sh (numpy and opencv)."""
import unittest

import numpy as np

from h3_prompt import EXPRESSION_TEXT
from performance_mask import LIGHT, REGIONS, SIZE, clay, crop_track, face_track, mask_frame, middle, region_weights, window

# Where each region sits in a made-up face: (center x, center y, radius) in crop pixels.
PLACES = {"skin": (256, 256, 200), "lips": (256, 360, 40), "right eye": (190, 200, 25), "left eye": (322, 200, 25),
          "right brow": (190, 140, 14), "left brow": (322, 140, 14)}


def made_up_face() -> np.ndarray:
    points = np.full((478, 2), 256, dtype=np.float32)
    for region in REGIONS:
        x, y, radius = PLACES[region.name]
        angles = np.linspace(0, 2 * np.pi, len(region.loop), endpoint=False)
        points[list(region.loop)] = np.stack([x + radius * np.cos(angles), y + radius * np.sin(angles)], 1)
    return points


class ClayTest(unittest.TestCase):
    def test_a_surface_that_faces_the_light_is_brighter_than_one_that_faces_the_camera(self):
        shade = clay(np.array([[LIGHT, [0, 0, 1]]], dtype=np.float32))
        self.assertGreater(shade[0, 0], shade[0, 1])
        self.assertLessEqual(shade.max(), 1)

    def test_a_surface_turned_away_from_the_light_keeps_only_the_ambient_level(self):
        shade = clay(np.array([[-LIGHT]], dtype=np.float32))
        self.assertAlmostEqual(float(shade[0, 0]), 0.16, places=5)


class CropTrackTest(unittest.TestCase):
    def face(self, x: float) -> np.ndarray:
        return np.array([[x - 50, 100], [x + 50, 200]], dtype=np.float32)

    def test_a_frame_without_a_face_takes_its_square_from_the_frames_around_it(self):
        track = crop_track([self.face(300), None, self.face(300)], fps=30)
        np.testing.assert_allclose(track, [[300, 150, 135]] * 3, atol=1e-3)

    def test_one_frame_of_jitter_moves_the_crop_far_less_than_the_jitter(self):
        faces = [self.face(300)] * 30
        faces[15] = self.face(330)
        track = crop_track(faces, fps=30)
        self.assertLess(track[15, 0] - 300, 3)

    def test_the_crop_follows_a_head_that_travels(self):
        track = crop_track([self.face(300 + 10 * frame) for frame in range(60)], fps=30)
        self.assertAlmostEqual(track[30, 0], 600, delta=1)

    def test_a_take_with_no_face_is_refused(self):
        with self.assertRaises(ValueError):
            crop_track([None, None], fps=30)


class WindowTest(unittest.TestCase):
    def frame(self) -> np.ndarray:
        frame = np.zeros((1080, 1920, 3), np.uint8)
        frame[500:520, 900:920] = 255  # A mark at (910, 510).
        return frame

    def test_the_center_of_the_window_is_the_center_it_was_asked_for(self):
        square = window(self.frame(), 910, 510, 400, SIZE, SIZE)
        self.assertEqual(square[SIZE // 2, SIZE // 2, 0], 255)
        self.assertEqual(square[SIZE // 2, 40, 0], 0)

    def test_a_portrait_window_holds_the_same_square_in_its_middle_rows(self):
        square = window(self.frame(), 910, 510, 400, SIZE, SIZE)
        portrait = window(self.frame(), 910, 510, 400, 768, 1024)
        self.assertEqual(portrait.shape, (1024, 768, 3))
        self.assertLess(np.abs(middle(portrait).astype(int) - square).mean(), 1)

    def test_outside_the_frame_is_black(self):
        self.assertEqual(window(self.frame(), 0, 0, 400, SIZE, SIZE)[:200, :200].max(), 0)


class MaskFrameTest(unittest.TestCase):
    def test_skin_is_mostly_clay_the_eye_is_mostly_the_take_and_outside_the_face_is_black(self):
        weights = region_weights(made_up_face())
        ones = np.ones((SIZE, SIZE), np.float32)
        white_clay = mask_frame(gray=0 * ones, shade=ones, weights=weights)
        self.assertAlmostEqual(white_clay[256, 256], 0.84 * 255, delta=1)  # Cheek.
        self.assertAlmostEqual(white_clay[200, 190], 0.10 * 255, delta=1)  # Right eye.
        self.assertAlmostEqual(white_clay[360, 256], 0.10 * 255, delta=1)  # Lips.
        self.assertEqual(white_clay[5, 5], 0)
        white_take = mask_frame(gray=ones, shade=0 * ones, weights=weights)
        self.assertAlmostEqual(white_take[200, 190], 0.90 * 255, delta=1)


class FaceTrackTest(unittest.TestCase):
    def test_the_takes_blendshapes_become_a_track_that_the_prompt_reads(self):
        smile = {"_neutral": 0.1, "mouthSmileLeft": 0.8, "mouthSmileRight": 0.8, "jawOpen": 0.0}
        rest = dict.fromkeys(smile, 0.0)
        track = face_track([rest] * 30 + [smile] * 30 + [rest] * 30, fps=30)
        self.assertEqual(track["channels"], ["jawOpen", "mouthSmileLeft", "mouthSmileRight"])
        self.assertEqual(EXPRESSION_TEXT["micro"](track, 24, "<Subject 1>")[0],
                         "From 1.0 s to 2.0 s, on <Subject 1>'s face the lip corners rise, then the face relaxes.")

    def test_a_frame_without_a_face_holds_the_last_weights(self):
        track = face_track([{"jawOpen": 0.4}, None, {"jawOpen": 0.0}], fps=30)
        self.assertEqual(track["samples"], [[0.4], [0.4], [0.0]])


if __name__ == "__main__":
    unittest.main()
