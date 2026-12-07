import unittest

import numpy as np

from pose_metrics import LIMBS, best_lag, match, score_clip

FRAMES = 96
WIDTH, HEIGHT = 1344, 768


def person(actor: str, frame: int, delay: int = 0, x0: float = 400) -> dict:
    """A truth person whose right wrist swings around the shoulder center. All points visible."""
    t = frame - delay
    body = [None] * 18
    for index in range(18):
        body[index] = {"pixel": [x0 + 10 * index, 300 + 15 * index], "visible": True}
    body[2] = {"pixel": [x0 - 40, 200], "visible": True}
    body[5] = {"pixel": [x0 + 40, 200], "visible": True}
    body[4] = {"pixel": [x0 - 60 + 50 * np.sin(t / 6), 150 + 30 * np.cos(t / 9)], "visible": True}
    return {"persistentId": actor, "body": body, "leftHand": [None] * 21, "rightHand": [None] * 21}


def as_detection(truth_person: dict, offset: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """COCO-WholeBody keypoints that place each limb joint where the truth person has it."""
    keypoints, scores = np.zeros((133, 2)), np.zeros(133)
    for openpose, coco in LIMBS.items():
        keypoints[coco] = np.array(truth_person["body"][openpose]["pixel"]) + offset
        scores[coco] = 0.9
    return keypoints, scores


class PoseMetricsTest(unittest.TestCase):
    def test_lag_finds_a_three_frame_delay(self):
        t = np.arange(FRAMES)
        truth = np.stack([40 * np.sin(t / 6), 20 * np.cos(t / 9)], 1)
        late = np.stack([40 * np.sin((t - 3) / 6), 20 * np.cos((t - 3) / 9)], 1)
        self.assertEqual(best_lag([truth], [late])[0], 3)
        self.assertEqual(best_lag([late], [truth])[0], -3)

    def test_match_pairs_people_by_position_whatever_the_detector_order(self):
        a, b = np.full((60, 2), np.nan), np.full((60, 2), np.nan)
        a[list(LIMBS)] = [100, 100]
        b[list(LIMBS)] = [900, 100]
        found = match([a, b], [b + 3, a - 3])
        self.assertAlmostEqual(found[0][2, 0], 97)
        self.assertAlmostEqual(found[1][2, 0], 903)

    def test_a_missing_detection_counts_as_wrong(self):
        people = [[person("a", f)] for f in range(FRAMES)]
        result = score_clip(people, [[] for _ in range(FRAMES)], WIDTH, HEIGHT)
        self.assertEqual(result["pck_body"], 0.0)
        self.assertEqual(result["actors"]["a"]["detection_rate"], 0.0)

    def test_scores_pck_within_the_threshold_and_the_gesture_lag(self):
        people = [[person("a", f), person("b", f, x0=1000)] for f in range(FRAMES)]
        detections = [[as_detection(person("b", f, x0=1000), 20.0), as_detection(person("a", f, delay=2), 5.0)] for f in range(FRAMES)]
        result = score_clip(people, detections, WIDTH, HEIGHT)
        self.assertEqual(result["actors"]["b"]["pck_body"], 1.0)  # 28 px off, under 0.05 x 1548 px
        self.assertEqual(result["actors"]["a"]["lag_frames"], 2)
        self.assertIsNone(result["pck_hands"])

    def test_facing_agrees_when_the_clip_shows_the_same_side_of_the_body(self):
        people = [[person("a", f)] for f in range(FRAMES)]
        result = score_clip(people, [[as_detection(person("a", f))] for f in range(FRAMES)], WIDTH, HEIGHT)
        self.assertEqual(result["actors"]["a"]["facing_agreement"], 1.0)
        self.assertEqual(result["actors"]["a"]["truth_facing_camera"], 1.0)  # the fixture's left shoulder is on the image's right

    def test_facing_disagrees_when_the_clip_shows_the_other_side(self):
        people = [[person("a", f)] for f in range(FRAMES)]
        mirrored = []
        for f in range(FRAMES):
            keypoints, scores = as_detection(person("a", f))
            keypoints[[5, 6, 11, 12]] = keypoints[[6, 5, 12, 11]]  # COCO shoulders and hips trade sides, as on a body turned around
            mirrored.append([(keypoints, scores)])
        self.assertEqual(score_clip(people, mirrored, WIDTH, HEIGHT)["actors"]["a"]["facing_agreement"], 0.0)

    def test_a_side_on_body_gives_no_facing_vote(self):
        side_on = []
        for f in range(FRAMES):
            truth_person = person("a", f)
            truth_person["body"][5] = {"pixel": [truth_person["body"][2]["pixel"][0] + 5, 200], "visible": True}
            truth_person["body"][11] = {"pixel": [truth_person["body"][8]["pixel"][0] + 5, 480], "visible": True}
            side_on.append([truth_person])
        result = score_clip(side_on, [[as_detection(frame[0])] for frame in side_on], WIDTH, HEIGHT)
        self.assertIsNone(result["actors"]["a"]["facing_agreement"])
        self.assertEqual(result["actors"]["a"]["facing_pairs"], 0)


if __name__ == "__main__":
    unittest.main()
