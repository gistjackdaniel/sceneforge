import unittest

import numpy as np

from pose_metrics import LIMBS, best_lag, match, score_clip, stance_pixels, torso_center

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

    def test_torso_center_is_right_where_the_body_stands_whatever_the_arms_do(self):
        truth = np.full((4, 60, 2), np.nan)
        truth[:, [2, 5, 8, 11]] = [[380, 200], [420, 200], [385, 400], [415, 400]]
        found = truth.copy()
        found[:, 4] = [900, 50]  # a wrist far from the shot's
        median, within, frames = torso_center(truth, found, 77.0)
        self.assertEqual((median, within, frames), (0.0, 1.0, 4))

    def test_torso_center_counts_a_body_drawn_elsewhere_and_skips_frames_without_it(self):
        truth = np.full((3, 60, 2), np.nan)
        truth[:, [2, 5, 8, 11]] = [[380, 200], [420, 200], [385, 400], [415, 400]]
        found = truth + [200.0, 0.0]
        found[2] = np.nan
        median, within, frames = torso_center(truth, found, 77.0)
        self.assertAlmostEqual(median, 200.0)
        self.assertEqual((within, frames), (0.0, 2))

    def standing(self, frames: int, turn: float = 0.0) -> np.ndarray:
        """(F, 18, 3) world joints of a person standing 5 m in front of the camera, the right wrist raised in frames 10-19."""
        body = np.zeros((frames, 18, 3))
        body[:, :, 1] = np.linspace(-1.7, -0.1, 18)
        body[:, 8], body[:, 11] = [-0.15, -1.0, 0], [0.15, -1.0, 0]
        body[:, 4] = [-0.25, -0.9, 0]
        body[10:20, 4] = [-0.25, -1.9, 0]
        rotated = body.copy()
        rotated[..., 0] = body[..., 0] * np.cos(turn) - body[..., 2] * np.sin(turn)
        rotated[..., 2] = body[..., 0] * np.sin(turn) + body[..., 2] * np.cos(turn)
        return rotated + [0.0, 0.0, 5.0]

    CAMERA = {"K": [[1000, 0, 672], [0, 1000, 384], [0, 0, 1]], "c2w": np.eye(4).tolist()}

    def project(self, world: np.ndarray) -> np.ndarray:
        return world[..., :2] / world[..., 2:] * 1000 + [672, 384]

    def test_the_stance_keeps_the_raised_wrist_down_whichever_way_the_body_faces(self):
        for turn in (0.0, 0.6):
            world = self.standing(40, turn)
            stance = stance_pixels(world, [self.CAMERA] * 40)
            np.testing.assert_allclose(stance[15, 4], self.project(world[5, 4]), atol=1e-6)
            np.testing.assert_allclose(stance[15, 2], self.project(world[15, 2]), atol=1e-6)

    def scored(self, at_stance: bool) -> dict:
        world = self.standing(40)
        shot, rest = self.project(world), self.project(world[5])
        people, detections = [], []
        for f in range(40):
            p = person("a", 0)
            for index in range(18):
                p["body"][index] = {"pixel": list(shot[f, index]), "visible": True, "world": list(world[f, index])}
            people.append([p])
            drawn = dict(p, body=[dict(k, pixel=list(rest[i])) if at_stance and i == 4 else k for i, k in enumerate(p["body"])])
            detections.append([as_detection(drawn)])
        return score_clip(people, detections, WIDTH, HEIGHT, cameras=[self.CAMERA] * 40)["actors"]["a"]

    def test_a_clip_that_only_stands_does_not_follow_the_action_and_one_that_acts_does(self):
        stands, acts = self.scored(at_stance=True), self.scored(at_stance=False)
        self.assertEqual((stands["action_followed"], stands["action_keypoints"], stands["action_frames"]), (0.0, 10, 10))
        self.assertEqual(acts["action_followed"], 1.0)
        self.assertGreater(stands["pck_body"], 0.9)

    def test_a_low_actor_counts_every_joint_in_the_frame_as_visible(self):
        people = []
        for f in range(FRAMES):
            p = person("a", f)
            p["body"][4] = dict(p["body"][4], visible=False)
            people.append([p])
        detections = [[as_detection(person("a", f))] for f in range(FRAMES)]
        manifest_says = score_clip(people, detections, WIDTH, HEIGHT)["actors"]["a"]
        in_frame = score_clip(people, detections, WIDTH, HEIGHT, frozenset({"a"}))["actors"]["a"]
        self.assertEqual(in_frame["visible_body"] - manifest_says["visible_body"], FRAMES)
        self.assertEqual((manifest_says["visibility"], in_frame["visibility"]), ("manifest", "in frame"))


if __name__ == "__main__":
    unittest.main()
