"""Checks for camera_shake_metrics.py with a synthetic handheld camera. Run: python -m unittest camera_shake_metrics_test"""
import unittest

import numpy as np
from scipy.spatial.transform import Rotation

from camera_shake_metrics import (angular_velocity, compare_bands, frame_steps, kabsch_rotation, pair_rotation,
                                  rotation_velocity, screen_shake, shake_layer, shot_cameras)

FPS = 24.0
FRAMES = 121
WIDTH, HEIGHT = 1344, 768
K = np.array([[1045.3, 0, WIDTH / 2], [0, 1045.3, HEIGHT / 2], [0, 0, 1]])
SECONDS = np.arange(FRAMES) / FPS
SHAKEN = (1.0, 3.0)


def camera(shake_deg: float) -> np.ndarray:
    """(FRAMES, 3, 3) camera-to-world rotations: a 2 deg/s pan plus, on each axis, three sines at 1.3, 1.9 and 2.6 Hz
    whose sum peaks near `shake_deg`."""
    phases = np.array([[0.0, 1.1, 2.3], [0.7, 2.9, 4.1], [1.9, 0.4, 3.3]])
    shake = np.stack([sum(np.sin(2 * np.pi * hz * SECONDS + phase) for hz, phase in zip((1.3, 1.9, 2.6), row))
                      for row in phases], 1) * shake_deg / 3
    pan = Rotation.from_euler("y", 2.0 * SECONDS[:, None], degrees=True)
    return (pan * Rotation.from_rotvec(shake, degrees=True)).as_matrix()


def tracked_pairs(rotations: np.ndarray, noise_px: float) -> list[tuple[np.ndarray, np.ndarray]]:
    """Pixels of far scene points in each frame and the next, as a tracker would hand them over."""
    rng = np.random.default_rng(7)
    yaw, pitch = np.radians(rng.uniform(-35, 45, 400)), np.radians(rng.uniform(-20, 20, 400))
    points = 1000 * np.stack([np.sin(yaw) * np.cos(pitch), np.sin(pitch), np.cos(yaw) * np.cos(pitch)], 1)
    pixels, visible = [], []
    for rotation in rotations:
        camera_points = points @ rotation
        projected = camera_points @ K.T
        uv = projected[:, :2] / projected[:, 2:] + rng.normal(0, noise_px, (len(points), 2))
        pixels.append(uv)
        visible.append((camera_points[:, 2] > 0) & (uv >= 0).all(1) & (uv[:, 0] < WIDTH) & (uv[:, 1] < HEIGHT))
    return [(pixels[t][visible[t] & visible[t + 1]], pixels[t + 1][visible[t] & visible[t + 1]]) for t in range(len(rotations) - 1)]


def estimated(rotations: np.ndarray, noise_px: float = 0.3) -> np.ndarray:
    velocity, _ = rotation_velocity(tracked_pairs(rotations, noise_px), np.repeat(K[None], FRAMES, 0), FPS)
    return velocity


def band(bands: list[dict], hz: tuple[float, float]) -> dict:
    return next(entry for entry in bands if tuple(entry["band_hz"]) == hz)


class SolverTest(unittest.TestCase):
    def test_kabsch_recovers_a_known_rotation_from_exact_rays(self):
        rotation = Rotation.from_euler("xyz", [3.0, -11.0, 0.7], degrees=True).as_matrix()
        rays = np.random.default_rng(1).normal(size=(30, 3))
        rays /= np.linalg.norm(rays, axis=1, keepdims=True)
        self.assertLess(np.abs(kabsch_rotation(rays, rays @ rotation.T) - rotation).max(), 1e-6)

    def test_points_that_move_on_their_own_are_left_out(self):
        rotations = camera(0.3)[:2]
        start, end = tracked_pairs(rotations, noise_px=0.0)[0]
        walking = np.arange(len(start)) % 3 == 0
        end = end.copy()
        end[walking] += [14.0, -3.0]
        rotation, inliers = pair_rotation(start, end, K, K)
        self.assertLess(np.abs(rotation - frame_steps(rotations)[0]).max(), 1e-6)
        self.assertFalse(inliers[walking].any())
        self.assertTrue(inliers[~walking].all())


class BandTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.truth = angular_velocity(frame_steps(camera(0.3)), FPS)
        cls.estimate = estimated(camera(0.3))
        cls.pan_truth = angular_velocity(frame_steps(camera(0.0)), FPS)
        cls.pan_estimate = estimated(camera(0.0))

    def test_tracked_shake_follows_the_truth_in_its_band(self):
        shaken = band(compare_bands(self.truth, self.estimate, FPS), SHAKEN)
        self.assertGreater(shaken["truth_rms_deg_s"], 1.0)
        self.assertGreaterEqual(shaken["gain"], 0.9)
        self.assertLessEqual(shaken["gain"], 1.1)
        self.assertGreaterEqual(shaken["correlation"], 0.9)
        self.assertEqual(shaken["lag_frames"], 0)
        for axis in shaken["axes"].values():
            self.assertGreaterEqual(axis["correlation"], 0.9)

    def test_a_smoothed_camera_shows_almost_none_of_the_shake(self):
        shaken = band(compare_bands(self.truth, self.pan_estimate, FPS), SHAKEN)
        self.assertLess(shaken["gain"], 0.2)

    def test_a_late_estimate_reads_as_a_positive_lag(self):
        late = np.roll(self.truth, 2, axis=0)
        self.assertEqual(band(compare_bands(self.truth, late, FPS), SHAKEN)["lag_frames"], 2)

    def test_a_band_is_judgeable_only_above_three_times_the_floor_error(self):
        floor = compare_bands(self.truth, self.estimate, FPS)
        self.assertTrue(band(compare_bands(self.truth, self.estimate, FPS, floor), SHAKEN)["judgeable"])
        self.assertFalse(band(compare_bands(self.pan_truth, self.pan_estimate, FPS, floor), SHAKEN)["judgeable"])
        self.assertIsNone(band(compare_bands(self.truth, self.estimate, FPS), SHAKEN)["judgeable"])

    def test_bands_above_nyquist_are_left_out_and_truth_alone_has_only_its_rms(self):
        bands = compare_bands(self.truth, None, 16.0)
        self.assertEqual([tuple(entry["band_hz"]) for entry in bands], [(0.1, 0.5), (0.5, 1.0), (1.0, 3.0), (3.0, 6.0)])
        self.assertEqual(set(bands[0]), {"band_hz", "truth_rms_deg_s", "axes"})

    def test_a_pan_that_holds_past_the_shots_last_frame_shows_no_shake(self):
        # The 24 fps schedule of a 128-frame 16 fps shot ends at shot frame 127.33; the path holds after frame 127.
        shot_frames = np.arange(192) * 16 / FPS
        held = Rotation.from_euler("y", 2.0 * np.minimum(shot_frames, 127)[:, None] / 16, degrees=True).as_matrix()
        count = shot_cameras({"shotDurationFrames": 128, "cameras": [{"shotFrame": frame} for frame in shot_frames]})
        truth = angular_velocity(frame_steps(held[:count]), FPS)
        tracked = truth + np.random.default_rng(5).normal(0, 0.02, truth.shape)
        self.assertEqual(count, 191)
        for entry in compare_bands(truth, tracked, FPS):
            self.assertLess(entry["truth_rms_deg_s"], 1e-9)
            self.assertEqual((entry["gain"], entry["correlation"], entry["lag_frames"]), (None, None, None))


class LayerTest(unittest.TestCase):
    def test_reads_the_laid_shake_off_its_intent_in_the_band_it_was_laid(self):
        # The intent tilts 30 deg about x under its pan, so the shake's yaw and sideways sway point elsewhere in the
        # world: a residual taken in world axes shows pitch, roll and a z offset, the camera's own axes show none.
        intent = np.tile(np.eye(4), (FRAMES, 1, 1))
        pan = Rotation.from_euler("y", 2.0 * SECONDS[:, None], degrees=True)
        intent[:, :3, :3] = (pan * Rotation.from_euler("x", 30.0, degrees=True)).as_matrix()
        intent[:, :3, 3] = np.stack([0.5 * SECONDS, np.zeros(FRAMES), np.zeros(FRAMES)], 1)
        yaw = 0.4 * np.sin(2 * np.pi * 2.0 * SECONDS)
        sway = 0.006 * np.sin(2 * np.pi * 4.5 * SECONDS)
        shaken = intent.copy()
        shaken[:, :3, :3] = intent[:, :3, :3] @ Rotation.from_rotvec(np.stack([0 * yaw, yaw, 0 * yaw], 1), degrees=True).as_matrix()
        shaken[:, :3, 3] = intent[:, :3, 3] + np.einsum("nij,nj->ni", intent[:, :3, :3], np.stack([sway, 0 * sway, 0 * sway], 1))
        layer = shake_layer(shaken, intent, FPS)
        by_band = {tuple(band["band_hz"]): band["rms_deg"] for band in layer["bands"]}
        self.assertAlmostEqual(by_band[(1.0, 3.0)]["yaw"], 0.4 / np.sqrt(2), delta=0.02)
        # The brick-wall band-pass leaks about a tenth of a sine that falls between its bins into the next band.
        self.assertLess(max(by_band[band]["yaw"] for band in by_band if band != (1.0, 3.0)), 0.15 * by_band[(1.0, 3.0)]["yaw"])
        self.assertLess(max(rms["pitch"] + rms["roll"] for rms in by_band.values()), 1e-9)
        self.assertAlmostEqual(layer["translation_rms_mm"]["x"], 6 / np.sqrt(2), delta=0.2)
        self.assertLess(max(layer["translation_rms_mm"]["y"], layer["translation_rms_mm"]["z"]), 1e-6)
        self.assertAlmostEqual(layer["max_deg"], 0.4, delta=0.01)
        self.assertEqual(shake_layer(intent, intent, FPS)["max_deg"], 0.0)


class ScreenShakeTest(unittest.TestCase):
    def test_a_steady_pan_does_not_shake_the_frame(self):
        result = screen_shake(camera(0.0), np.full(FRAMES, K[0, 0]), WIDTH, SECONDS)
        self.assertLess(result["max_percent"], 1e-6)
        self.assertEqual(result["share_above_1_percent"], 0)

    def test_a_shaken_camera_moves_the_frame(self):
        result = screen_shake(camera(0.3), np.full(FRAMES, K[0, 0]), WIDTH, SECONDS)
        self.assertGreater(result["max_percent"], 0.05)
        self.assertGreater(result["roll_max_percent"], 0)
        self.assertTrue(SECONDS[2] <= result["max_seconds"] <= SECONDS[-3])


if __name__ == "__main__":
    unittest.main()
