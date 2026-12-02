import unittest

from camera_baseline_table import paired, shot_scores


def result(label, shot, seed, error, missing=0.0):
    return {"label": label, "shot": shot, "seed": seed, "cam_trans_m": error, "missing_rate": missing, "drift": {"flag": False}}


class CameraBaselineTableTest(unittest.TestCase):
    def test_shot_score_is_the_seed_mean_and_keeps_the_worst_seed(self):
        table = shot_scores([result("wan", "a", 0, 0.1), result("wan", "a", 1, 0.2), result("wan", "a", 2, 0.6)])
        self.assertAlmostEqual(table["wan"]["a"]["score"], 0.3)
        self.assertAlmostEqual(table["wan"]["a"]["worst"], 0.6)

    def test_a_constant_gap_has_a_zero_width_interval(self):
        rows = [result("floor", shot, None, 0.01) for shot in "abcde"] + [result("wan", shot, 0, 0.11) for shot in "abcde"]
        pair = paired(shot_scores(rows), "wan", "floor")
        self.assertAlmostEqual(pair["mean_difference_m"], 0.1)
        self.assertAlmostEqual(pair["ci95_m"][0], 0.1)
        self.assertAlmostEqual(pair["ci95_m"][1], 0.1)

    def test_a_shot_missing_over_ten_percent_leaves_the_sample(self):
        rows = [result("floor", shot, None, 0.01) for shot in "ab"] + [result("wan", "a", 0, 0.5, missing=0.2), result("wan", "b", 0, 0.03)]
        table = shot_scores(rows)
        self.assertTrue(table["wan"]["a"]["failed"])
        self.assertEqual(paired(table, "wan", "floor")["shots"], ["b"])


if __name__ == "__main__":
    unittest.main()
