import unittest

from joint_pass import markdown, verdicts


def camera(label, shot, error, seed=0, missing=0.0):
    return {"label": label, "shot": shot, "seed": seed, "cam_trans_m": error, "missing_rate": missing}


def pose(label, shot, pck, lags, seed=0):
    return {"label": label, "shot": shot, "seed": seed, "pck_body": pck,
            "actors": {f"actor{index}": {"lag_frames": lag, "lag_r": r} for index, (lag, r) in enumerate(lags)}}


FLOOR = [camera("floor", "a", 0.01, seed=None), pose("floor", "a", 0.97, [(0, 0.99)], seed=None)]


class JointPassTest(unittest.TestCase):
    def test_a_clip_inside_every_line_passes(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.05), pose("R", "a", 0.90, [(1, 0.9), (-2, 0.8)])], "floor")
        self.assertEqual(table[("R", "a", 0)], {"camera": True, "timing": True, "position": True, "joint": True})

    def test_one_family_over_its_line_fails_the_clip_and_is_named(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.07), pose("R", "a", 0.90, [(0, 0.9)])], "floor")
        self.assertEqual(table[("R", "a", 0)], {"camera": False, "timing": True, "position": True, "joint": False})
        self.assertIn("실패: camera |", markdown(table))

    def test_timing_fails_when_no_actor_correlates(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.02), pose("R", "a", 0.95, [(0, 0.2), (None, None)])], "floor")
        self.assertFalse(table[("R", "a", 0)]["timing"])

    def test_an_untrusted_lag_does_not_count_against_timing(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.02), pose("R", "a", 0.95, [(0, 0.9), (-12, 0.2)])], "floor")
        self.assertTrue(table[("R", "a", 0)]["timing"])

    def test_a_clip_missing_too_many_camera_frames_fails_camera(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.02, missing=0.2), pose("R", "a", 0.95, [(0, 0.9)])], "floor")
        self.assertFalse(table[("R", "a", 0)]["camera"])

    def test_a_clip_without_a_pose_result_is_not_measured_and_leaves_the_count(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.02), camera("R", "b", 0.02)], "floor")
        self.assertIsNone(table[("R", "a", 0)]["joint"])
        self.assertIn("| 0/0 |", markdown(table))

    def test_other_result_files_in_the_folder_are_skipped(self):
        leak = {"label": "R", "shot": "a", "seed": 0, "hue_share": 0.0, "right_minus_left": 0.1}
        table = verdicts(FLOOR + [camera("R", "a", 0.02), pose("R", "a", 0.95, [(0, 0.9)]), leak], "floor")
        self.assertTrue(table[("R", "a", 0)]["joint"])

    def test_results_that_name_no_clip_label_are_skipped(self):
        shake = {"shot": "a", "spec": "h3-ref2va", "bands": []}
        live = {"bundle": "a.tar", "shot": "a", "people": {}, "groups": {}}
        table = verdicts(FLOOR + [camera("R", "a", 0.02), pose("R", "a", 0.95, [(0, 0.9)]), shake, live], "floor")
        self.assertEqual(list(table), [("R", "a", 0)])
        self.assertTrue(table[("R", "a", 0)]["joint"])

    def test_seeds_are_separate_clips(self):
        table = verdicts(FLOOR + [camera("R", "a", 0.02), pose("R", "a", 0.95, [(0, 0.9)]),
                                  camera("R", "a", 0.30, seed=1), pose("R", "a", 0.95, [(0, 0.9)], seed=1)], "floor")
        self.assertTrue(table[("R", "a", 0)]["joint"])
        self.assertFalse(table[("R", "a", 1)]["joint"])


if __name__ == "__main__":
    unittest.main()
