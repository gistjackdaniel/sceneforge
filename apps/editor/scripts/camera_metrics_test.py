"""Metric checks for camera_metrics.py with synthetic paths. Run: python -m unittest camera_metrics_test"""
import unittest

import numpy as np
from scipy.spatial.transform import Rotation

from camera_metrics import Estimate, camera_errors

FRAMES = 49
SECONDS = np.arange(FRAMES) / 24


def true_path() -> np.ndarray:
    """A dolly that also pans: 1.2 m along x and 30 degrees of yaw over two seconds."""
    c2w = np.tile(np.eye(4), (FRAMES, 1, 1))
    for index in range(FRAMES):
        amount = index / (FRAMES - 1)
        c2w[index, :3, :3] = Rotation.from_euler("y", 30 * amount, degrees=True).as_matrix()
        c2w[index, :3, 3] = [1.2 * amount, 1.4, 4.0 - 0.6 * amount]
    return c2w


def as_estimator_sees(c2w: np.ndarray, scale: float) -> np.ndarray:
    """The same cameras in an unrelated world frame, at `1 / scale` of the true size."""
    frame = np.eye(4)
    frame[:3, :3] = Rotation.from_euler("xyz", [20, -70, 5], degrees=True).as_matrix()
    frame[:3, 3] = [3.0, -1.0, 7.5]
    out = np.linalg.inv(frame) @ c2w
    out[:, :3, 3] /= scale
    return out


def shifted(c2w: np.ndarray, offsets: np.ndarray) -> np.ndarray:
    out = c2w.copy()
    out[:, :3, 3] += offsets
    return out


def run(est_c2w: np.ndarray, scale: float, valid: np.ndarray | None = None) -> dict:
    gt_depth0 = np.full((30, 40), 2.5)
    est = Estimate(c2w=est_c2w, depth0=gt_depth0 / scale, valid=np.ones(FRAMES, bool) if valid is None else valid)
    return camera_errors(true_path(), est, SECONDS, gt_depth0)


class CameraErrorsTest(unittest.TestCase):
    def test_exact_path_in_another_frame_and_scale_scores_zero(self):
        result = run(as_estimator_sees(true_path(), scale=3.7), scale=3.7)
        self.assertAlmostEqual(result["cam_trans_m"], 0, places=9)
        self.assertAlmostEqual(result["rot_median_deg"], 0, places=5)
        self.assertAlmostEqual(result["depth_scale"], 3.7, places=9)

    def test_a_five_centimeter_offset_after_frame_zero_reads_five_centimeters(self):
        offsets = np.zeros((FRAMES, 3))
        offsets[1:] = [0.03, 0.0, 0.04]
        result = run(as_estimator_sees(shifted(true_path(), offsets), scale=0.8), scale=0.8)
        self.assertAlmostEqual(result["cam_trans_m"], 0.05, places=9)
        self.assertAlmostEqual(result["trans_p95_m"], 0.05, places=9)
        self.assertAlmostEqual(result["rot_median_deg"], 0, places=5)
        self.assertFalse(result["drift"]["flag"])

    def test_a_wrong_depth_scale_shows_up_as_translation_error(self):
        result = run(as_estimator_sees(true_path(), scale=2.0), scale=1.0)
        self.assertGreater(result["cam_trans_m"], 0.3)
        self.assertLess(result["sim3_trans_median_m"], 1e-6)

    def test_growing_error_is_flagged_as_drift(self):
        offsets = np.zeros((FRAMES, 3))
        offsets[:, 0] = 0.1 * SECONDS / SECONDS[-1]
        result = run(as_estimator_sees(shifted(true_path(), offsets), scale=1.0), scale=1.0)
        self.assertTrue(result["drift"]["flag"])
        self.assertGreaterEqual(result["drift"]["last_second_mean_m"] - result["drift"]["first_second_mean_m"], 0.02)

    def test_missing_frames_are_counted_and_left_out(self):
        offsets = np.zeros((FRAMES, 3))
        offsets[1:] = [0.05, 0, 0]
        offsets[10:20] = [5.0, 0, 0]
        valid = np.ones(FRAMES, bool)
        valid[10:20] = False
        result = run(as_estimator_sees(shifted(true_path(), offsets), scale=1.0), scale=1.0, valid=valid)
        self.assertAlmostEqual(result["missing_rate"], 10 / FRAMES)
        self.assertAlmostEqual(result["cam_trans_m"], 0.05, places=9)


if __name__ == "__main__":
    unittest.main()
