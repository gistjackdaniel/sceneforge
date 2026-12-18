import time
import unittest
from unittest import mock

import numpy as np

import pose_metrics
from joint_pass import LAG_R_MIN
from pose_metrics import LIMBS, best_lag, match, score_clip, stance_pixels, torso_center

FRAMES = 96
WIDTH, HEIGHT = 1344, 768
# OpenPose COCO-18 joints of a person standing at the origin, in meters, OpenCV axes (y down). The feet are at y 0.
REST = np.array([[0, -1.65, 0], [0, -1.45, 0], [-0.2, -1.45, 0], [-0.25, -1.15, 0], [-0.25, -0.9, 0], [0.2, -1.45, 0],
                 [0.25, -1.15, 0], [0.25, -0.9, 0], [-0.12, -0.95, 0], [-0.12, -0.5, 0], [-0.12, -0.08, 0], [0.12, -0.95, 0],
                 [0.12, -0.5, 0], [0.12, -0.08, 0], [-0.04, -1.68, 0], [0.04, -1.68, 0], [-0.08, -1.66, 0], [0.08, -1.66, 0]])
UPPER = [0, 1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17]


def waving(t: np.ndarray) -> np.ndarray:
    """(F, 18, 3) joints of a person who waves the right hand above the head."""
    body = np.repeat(REST[None], len(t), 0)
    body[:, 3] = np.stack([-0.35 + 0 * t, -1.6 + 0 * t, 0 * t], 1)
    body[:, 4] = np.stack([-0.4 + 0.15 * np.sin(t / 6), -1.85 + 0.1 * np.cos(t / 9), 0 * t], 1)
    return body


def bowing(t: np.ndarray) -> np.ndarray:
    """(F, 18, 3) joints of a person who bows toward the camera once, around frame 48. The torso shortens on screen."""
    body = np.repeat(REST[None], len(t), 0)
    angle = 0.9 * np.exp(-(((t - 48) / 14) ** 2))[:, None]
    hips = (REST[8] + REST[11]) / 2
    offset = body[:, UPPER] - hips
    body[:, UPPER, 1] = hips[1] + offset[..., 1] * np.cos(angle) - offset[..., 2] * np.sin(angle)
    body[:, UPPER, 2] = hips[2] + offset[..., 1] * np.sin(angle) + offset[..., 2] * np.cos(angle)
    return body


def dolly(frames: int, start: float = 7.0, end: float = 3.5) -> list[dict]:
    """Shot cameras that move straight toward people standing at z 0, from `start` to `end` meters, at chest height."""
    return [{"K": [[1000, 0, 672], [0, 1000, 384], [0, 0, 1]],
             "c2w": [[1, 0, 0, 0], [0, 1, 0, -1.0], [0, 0, 1, -distance], [0, 0, 0, 1]]} for distance in np.linspace(start, end, frames)]


def projected(world: np.ndarray, cameras: list[dict]) -> np.ndarray:
    """(F, 18, 2) pixels of (F, 18, 3) world joints."""
    out = []
    for joints, camera in zip(world, cameras):
        c2w, K = np.array(camera["c2w"], float), np.array(camera["K"], float)
        local = (joints - c2w[:3, 3]) @ c2w[:3, :3]
        out.append(local[:, :2] / local[:, 2:] * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]])
    return np.array(out)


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

    SHOT = dolly(FRAMES)
    PLACES = {"a": [-0.6, 0, 0], "b": [0.6, 0, 0]}

    def against_the_shot(self, drawn: dict[str, np.ndarray], cameras: list[dict]) -> dict:
        """score_clip's actors for a clip that draws each actor's (F, 18, 3) joints through `cameras`, against the shot,
        where A waves and B bows while the camera moves in from 7 m to 3.5 m. The clip's points jitter by about a pixel,
        as a detector's do."""
        t = np.arange(FRAMES)
        shot = {"a": projected(waving(t) + self.PLACES["a"], self.SHOT), "b": projected(bowing(t) + self.PLACES["b"], self.SHOT)}
        clip = {actor: projected(joints + self.PLACES[actor], cameras) + np.random.default_rng(0).normal(0, 1, (FRAMES, 18, 2))
                for actor, joints in drawn.items()}

        def as_person(actor: str, pixels: np.ndarray) -> dict:
            return {"persistentId": actor, "body": [{"pixel": list(p), "visible": True} for p in pixels],
                    "leftHand": [None] * 21, "rightHand": [None] * 21}

        people = [[as_person(actor, shot[actor][f]) for actor in shot] for f in range(FRAMES)]
        detections = [[as_detection(as_person(actor, clip[actor][f])) for actor in clip] for f in range(FRAMES)]
        return score_clip(people, detections, WIDTH, HEIGHT)["actors"]

    def test_a_body_that_stands_still_under_a_camera_that_moves_in_has_no_confident_lag(self):
        still = np.repeat(REST[None], FRAMES, 0)
        for actor, values in self.against_the_shot({"a": still, "b": still}, self.SHOT).items():
            self.assertTrue(values["lag_r"] is None or values["lag_r"] < LAG_R_MIN, f"{actor}: {values['lag_frames']}, {values['lag_r']}")

    def test_a_late_gesture_under_a_camera_that_moves_in_reads_as_late(self):
        t = np.arange(FRAMES) - 3
        for actor, values in self.against_the_shot({"a": waving(t), "b": bowing(t)}, self.SHOT).items():
            self.assertEqual(values["lag_frames"], 3, actor)
            self.assertGreaterEqual(values["lag_r"], LAG_R_MIN, actor)

    def test_a_late_gesture_reads_as_late_when_the_clip_camera_stays_back(self):
        t = np.arange(FRAMES) - 3
        for actor, values in self.against_the_shot({"a": waving(t), "b": bowing(t)}, [self.SHOT[0]] * FRAMES).items():
            self.assertEqual(values["lag_frames"], 3, actor)
            self.assertGreaterEqual(values["lag_r"], LAG_R_MIN, actor)

    def test_match_pairs_people_by_position_whatever_the_detector_order(self):
        a, b = np.full((60, 2), np.nan), np.full((60, 2), np.nan)
        a[list(LIMBS)] = [100, 100]
        b[list(LIMBS)] = [900, 100]
        found = match([a, b], [b + 3, a - 3])
        self.assertAlmostEqual(found[0][2, 0], 97)
        self.assertAlmostEqual(found[1][2, 0], 903)

    def test_match_finds_the_assignment_that_trying_every_one_finds(self):
        rng = np.random.default_rng(3)
        truths = [np.full((60, 2), np.nan) for _ in range(3)]
        for t, x in zip(truths, (300, 340, 900)):
            t[list(LIMBS)] = [x, 200] + rng.normal(0, 30, (12, 2))
        truths[2][[2, 3, 4]] = np.nan
        detections = [truths[1] + 25, truths[0] - 25, truths[2] + 5, truths[0] + [0, 400]]
        assigned = match(truths, detections)
        with mock.patch.object(pose_metrics, "linear_sum_assignment", None):
            searched = match(truths, detections)
        np.testing.assert_array_equal(np.stack(assigned), np.stack(searched))
        np.testing.assert_array_equal(np.stack(assigned), np.stack([detections[1], detections[0], detections[2]]))

    def test_eight_people_match_well_under_a_second(self):
        truths = [np.full((60, 2), np.nan) for _ in range(8)]
        for index, t in enumerate(truths):
            t[list(LIMBS)] = [100 + 150 * index, 300]
        started = time.perf_counter()
        found = match(truths, [t + 4 for t in reversed(truths)])
        self.assertLess(time.perf_counter() - started, 0.2)
        self.assertEqual([f[2, 0] for f in found], [104 + 150 * index for index in range(8)])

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
