import unittest

import numpy as np

from motion_naturalness import ANKLES, actor_joints, naturalness

BODY = ["nose", "neck", "right_shoulder", "right_elbow", "right_wrist", "left_shoulder", "left_elbow", "left_wrist", "right_hip",
        "right_knee", "right_ankle", "left_hip", "left_knee", "left_ankle", "right_eye", "left_eye", "right_ear", "left_ear"]
FPS = 24


def standing(frames: int) -> np.ndarray:
    joints = np.zeros((frames, 18, 3))
    joints[:, :, 1] = np.linspace(1.6, 0.1, 18)
    for name in ANKLES:
        joints[:, BODY.index(name), 1] = 0.08
    return joints


class NaturalnessTest(unittest.TestCase):
    def test_a_clip_that_ends_and_holds_its_pose_is_still_after_the_end(self):
        joints = standing(97)
        joints[:49, :, 0] += np.linspace(0, 1, 49)[:, None]
        joints[49:, :, 0] += 1
        numbers = naturalness(joints, FPS, BODY)
        self.assertAlmostEqual(numbers["still"], 48 / 96)

    def test_a_planted_foot_that_slides_is_measured_and_a_lifted_one_is_not(self):
        joints = standing(25)
        right = BODY.index("right_ankle")
        joints[:, right, 0] = np.linspace(0, 0.5, 25)
        left = BODY.index("left_ankle")
        joints[:, left, 0] = np.linspace(0, 3, 25)
        joints[:, left, 1] = 0.08 + np.r_[0.0, np.full(23, 0.2), 0.0]
        numbers = naturalness(joints, FPS, BODY)
        self.assertAlmostEqual(numbers["contact_foot_speed"], 0.5)

    def test_constant_velocity_has_no_jerk_and_a_dead_stop_has_some(self):
        moving = standing(30)
        moving[:, :, 2] += np.arange(30)[:, None] * 0.02
        self.assertAlmostEqual(naturalness(moving, FPS, BODY)["jerk"], 0)
        stopping = standing(30)
        stopping[:, :, 2] += np.minimum(np.arange(30), 15)[:, None] * 0.02
        self.assertGreater(naturalness(stopping, FPS, BODY)["jerk"], 0)

    def test_reads_the_joints_of_people_that_say_what_directs_them(self):
        def person(direction: str, y: float) -> dict:
            return {"persistentId": direction, "direction": direction, "face": None,
                    "body": [{"world": [0.0, y, 0.0], "pixel": [0, 0], "depth": 1.0, "visible": True}] * 18}
        manifest = {"cameras": [{"people": [person("ambient", 1.0 + frame / 100), person("still", 1.0)]} for frame in range(3)]}
        joints = actor_joints(manifest)
        self.assertEqual(sorted(joints), ["ambient", "still"])
        self.assertEqual(joints["ambient"].shape, (3, 18, 3))
        self.assertEqual(naturalness(joints["still"], FPS, BODY)["still"], 1.0)


if __name__ == "__main__":
    unittest.main()
