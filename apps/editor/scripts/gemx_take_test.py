import json
import math
import unittest
from pathlib import Path

import numpy as np

from gemx_take import body_track, heading, joint_positions, quaternions

SKELETON = json.loads((Path(__file__).resolve().parents[1] / "public" / "motions" / "eval-wave.json").read_text(encoding="utf-8"))
LEFT_ARM = SKELETON["joints"].index("LeftArm")


def params(frames: int, hips=(0.0, 0.0, 0.0), arm=(0.0, 0.0, 0.0)) -> dict:
    body = np.zeros((frames, 76, 3))
    body[:, LEFT_ARM - 1] = arm
    return {"global_orient": np.tile(hips, (frames, 1)), "body_pose": body, "transl": np.zeros((frames, 3))}


def track(values: dict, covers="full") -> dict:
    count = len(values["global_orient"])
    return body_track(values, np.ones(count, dtype=bool), SKELETON, covers, 25.0, 12, {})


def column(result: dict, joint: str) -> np.ndarray:
    return np.array([frame["rotations"][result["decides"].index(joint)] for frame in result["frames"]])


class BodyTrackTest(unittest.TestCase):
    def test_a_still_performer_in_the_bind_pose_decides_identity_rotations(self):
        result = track(params(4))
        self.assertEqual((result["fps"], result["sourceFps"], result["startFrame"], len(result["frames"])), (30, 25.0, 12, 4))
        for frame in result["frames"]:
            np.testing.assert_allclose(frame["rotations"], [[0, 0, 0, 1]] * len(result["decides"]), atol=1e-9)

    def test_an_upper_take_leaves_the_hips_and_legs_to_the_shot(self):
        upper = track(params(2), covers="upper")["decides"]
        full = track(params(2), covers="full")["decides"]
        self.assertNotIn("Hips", upper)
        self.assertFalse(any("Leg" in joint or "Shin" in joint for joint in upper))
        self.assertIn("Hips", full)
        self.assertIn("RightShin", full)
        self.assertFalse(any(joint.endswith("End") or "Thumb" in joint or joint == "Jaw" for joint in full))

    def test_the_performer_faces_the_actor_forward_at_the_first_frame_and_keeps_later_turns(self):
        values = params(3, hips=(0.0, math.pi / 2, 0.0), arm=(0.3, -0.2, 0.9))
        values["global_orient"][2] = (0.0, math.pi / 2 + math.radians(30), 0.0)
        result = track(values)
        hips = column(result, "Hips")
        self.assertAlmostEqual(heading(hips[0]), 0.0, places=6)
        self.assertAlmostEqual(math.degrees(heading(hips[2])), 30.0, places=4)
        np.testing.assert_allclose(column(result, "LeftArm")[1], quaternions(np.array([0.3, -0.2, 0.9])), atol=1e-6)

    def test_a_moving_only_take_leaves_the_arm_that_holds_still_to_the_shot(self):
        values = params(30, arm=(0.0, 0.0, 1.2))  # the left arm held bent, the same every frame
        right = SKELETON["joints"].index("RightForeArm") - 1
        values["body_pose"][:, right] = [(0.0, 0.0, -1.5 * k / 29) for k in range(30)]  # the right forearm lifts
        decides = body_track(values, np.ones(30, dtype=bool), SKELETON, "upper", 30.0, 0, {}, moving_degrees=10)["decides"]
        self.assertIn("RightForeArm", decides)
        self.assertIn("RightShoulder", decides)
        self.assertFalse(any(joint.startswith("Left") for joint in decides))
        self.assertNotIn("Chest", decides)

    def test_an_arm_that_drifts_while_the_other_makes_the_gesture_stays_with_the_shot(self):
        left, right = (SKELETON["joints"].index(joint) - 1 for joint in ("LeftForeArm", "RightArm"))
        values = params(30)
        values["body_pose"][:, left] = [(0.0, 0.0, math.radians(28) * k / 29) for k in range(30)]  # a guessed arm drifts 13 degrees
        values["body_pose"][:, right] = [(0.0, 0.0, -math.radians(120) * k / 29) for k in range(30)]  # the gesture
        decides = body_track(values, np.ones(30, dtype=bool), SKELETON, "upper", 30.0, 0, {}, moving_degrees=12)["decides"]
        self.assertIn("RightArm", decides)
        self.assertFalse(any(joint.startswith("Left") for joint in decides))

    def test_two_arms_that_make_the_gesture_together_both_stay_in_the_take(self):
        left, right = (SKELETON["joints"].index(joint) - 1 for joint in ("LeftArm", "RightArm"))
        values = params(30)
        values["body_pose"][:, left] = [(0.0, 0.0, math.radians(80) * k / 29) for k in range(30)]
        values["body_pose"][:, right] = [(0.0, 0.0, -math.radians(120) * k / 29) for k in range(30)]
        decides = body_track(values, np.ones(30, dtype=bool), SKELETON, "upper", 30.0, 0, {}, moving_degrees=12)["decides"]
        self.assertIn("LeftArm", decides)
        self.assertIn("RightArm", decides)

    def test_a_turn_past_half_a_circle_plays_the_short_way_between_frames(self):
        values = params(40)
        values["global_orient"] = np.array([(0.0, angle, 0.0) for angle in np.linspace(0, 1.9 * math.pi, 40)])
        hips = column(track(values), "Hips")
        self.assertTrue(np.all(np.sum(hips[1:] * hips[:-1], axis=-1) > 0))

    def test_the_bind_pose_puts_each_joint_at_its_rest_offset_from_its_parent(self):
        positions = joint_positions(SKELETON, np.tile([0.0, 0.0, 0.0, 1.0], (1, len(SKELETON["joints"]), 1)))
        for joint, parent in enumerate(SKELETON["jointParents"]):
            if parent >= 0:
                np.testing.assert_allclose(positions[0, joint] - positions[0, parent], SKELETON["jointOffsets"][joint], atol=1e-9)


if __name__ == "__main__":
    unittest.main()
