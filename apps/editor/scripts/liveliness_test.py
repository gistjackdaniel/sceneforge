import unittest

import numpy as np

from liveliness import head_turns, image_yaw, measured_turns, measures, relative_yaw, score, torso_length, window_means, world_yaw
from pose_metrics import HEAD, LIMBS

FPS = 24
FRAMES = 192
# OpenPose COCO-18 points of a person standing at the origin and facing +z, in meters, y up. The head's centre is at
# (0, 1.64, 0): the ears 7 cm to each side, the nose 10 cm in front.
REST = np.array([[0, 1.60, 0.10], [0, 1.45, 0], [-0.2, 1.45, 0], [-0.25, 1.15, 0], [-0.25, 0.9, 0], [0.2, 1.45, 0],
                 [0.25, 1.15, 0], [0.25, 0.9, 0], [-0.12, 0.95, 0], [-0.12, 0.5, 0], [-0.12, 0.08, 0], [0.12, 0.95, 0],
                 [0.12, 0.5, 0], [0.12, 0.08, 0], [-0.035, 1.67, 0.08], [0.035, 1.67, 0.08], [-0.07, 1.64, 0], [0.07, 1.64, 0]])
UPPER = [0, 1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17]
HEAD_POINTS = [0, 14, 15, 16, 17]


def frozen() -> np.ndarray:
    return np.repeat(REST[None], FRAMES, 0)


def idle(amplitude: float = 1.0) -> np.ndarray:
    """(F, 18, 3) world points of a person who breathes (the upper body rises 1.2 cm) and sways over the ankles (2.5 cm
    side to side, 1.5 cm back and forth at the head)."""
    seconds = np.arange(FRAMES) / FPS
    body = frozen()
    body[:, UPPER, 1] += amplitude * 0.012 * (1 - np.cos(2 * np.pi * seconds / 4))[:, None] / 2
    height = REST[:, 1] / 1.65
    body[..., 0] += amplitude * 0.025 * np.sin(2 * np.pi * 0.2 * seconds)[:, None] * height
    body[..., 2] += amplitude * 0.015 * np.sin(2 * np.pi * 0.13 * seconds + 1)[:, None] * height
    return body


def turning(degrees: np.ndarray) -> np.ndarray:
    """(F, 18, 3) world points of a still body whose head turns by `degrees` at each frame."""
    body = frozen()
    centre = np.array([0, 1.64, 0])
    angle = np.radians(degrees)[:, None]
    offset = body[:, HEAD_POINTS] - centre
    body[:, HEAD_POINTS, 0] = centre[0] + offset[..., 0] * np.cos(angle) + offset[..., 2] * np.sin(angle)
    body[:, HEAD_POINTS, 2] = centre[2] - offset[..., 0] * np.sin(angle) + offset[..., 2] * np.cos(angle)
    return body


def project(world: np.ndarray) -> np.ndarray:
    """Pixels of world points seen by a 1000 px camera 4 m in front of the origin at 1 m height, looking back at it."""
    depth = 4 - world[..., 2:]
    return np.concatenate([672 + 1000 * world[..., :1] / depth, 384 - 1000 * (world[..., 1:2] - 1) / depth], -1)


def both_views(world: np.ndarray) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    pixels = project(world)
    return {"world": (world, world_yaw(world)), "image": (pixels, image_yaw(pixels))}


def detection(pixels: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """COCO-WholeBody keypoints and scores that place each limb and head point at (18, 2) `pixels`."""
    keypoints, scores = np.zeros((133, 2)), np.zeros(133)
    for openpose, coco in (LIMBS | HEAD).items():
        keypoints[coco], scores[coco] = pixels[openpose], 0.9
    return keypoints, scores


class LivelinessTest(unittest.TestCase):
    TORSO_M = torso_length(REST[None])

    def test_a_frozen_person_is_still_and_has_no_energy(self):
        for view, (points, yaw) in both_views(frozen()).items():
            numbers = measures(points, yaw, FPS, self.TORSO_M)
            self.assertEqual((numbers["still"], numbers["still_thirds"], numbers["head_turns"]), (1.0, [1.0, 1.0, 1.0], 0), view)
            self.assertAlmostEqual(numbers["energy"], 0.0, places=9, msg=view)

    def test_a_person_who_breathes_and_sways_reads_as_alive(self):
        for view, (points, yaw) in both_views(idle()).items():
            numbers = measures(points, yaw, FPS, self.TORSO_M)
            self.assertLess(numbers["still"], 0.5, view)
            self.assertGreater(numbers["energy"], 0.005, view)

    def test_a_camera_that_pans_and_shakes_leaves_the_energy_on_screen_as_it_was(self):
        points, yaw = both_views(idle())["image"]
        pan = np.stack([np.linspace(0, 300, FRAMES), np.linspace(0, -40, FRAMES)], 1)
        shake = np.random.default_rng(0).normal(0, 3, (FRAMES, 2))
        still, moved = measures(points, yaw, FPS, self.TORSO_M), measures(points + (pan + shake)[:, None], yaw, FPS, self.TORSO_M)
        self.assertAlmostEqual(moved["energy"], still["energy"], places=9)
        self.assertEqual(moved["still"], still["still"])

    def test_a_thirty_degree_head_turn_counts_once_and_a_turn_back_twice(self):
        ramp = np.clip((np.arange(FRAMES) - 80) / 24, 0, 1)
        jitter = 3 * np.sin(np.arange(FRAMES) / 3)
        for name, degrees, turns in (("turn", 30 * ramp, 1), ("there and back", 30 * (ramp - np.clip((np.arange(FRAMES) - 140) / 24, 0, 1)), 2),
                                     ("jitter", jitter, 0)):
            for view, (points, yaw) in both_views(turning(degrees)).items():
                self.assertEqual(measures(points, yaw, FPS, self.TORSO_M)["head_turns"], turns, f"{name}, {view}")

    def test_head_turns_over_a_paired_clip_leave_out_the_turn_the_camera_makes(self):
        def unit(degrees: np.ndarray) -> np.ndarray:
            return np.stack([np.cos(np.radians(degrees)), np.sin(np.radians(degrees))], 1)

        frame = np.arange(FRAMES)
        camera = 25 * np.clip((frame - 40) / 48, 0, 1)  # an orbit turns a frozen head 25 degrees on screen
        head = 30 * (np.clip((frame - 100) / 24, 0, 1) - np.clip((frame - 160) / 24, 0, 1))
        window = round(0.5 * FPS)
        self.assertEqual(head_turns(window_means(unit(camera), window)), 1)
        self.assertEqual(head_turns(window_means(relative_yaw(unit(camera + head), unit(camera)), window)), 2)
        self.assertEqual(head_turns(window_means(relative_yaw(unit(camera), unit(camera)), window)), 0)

    def test_a_head_the_detector_misses_has_no_turn_count_rather_than_none_turns(self):
        missing = np.full((40, 2), np.nan)
        self.assertIsNone(measured_turns(missing))
        half = np.concatenate([np.tile([1.0, 0.0], (20, 1)), missing[:20]])
        self.assertEqual(measured_turns(half), 0)
        self.assertIsNone(measured_turns(half[1:]))  # 19 of 39 windows have a yaw

    def manifest(self, labels: dict[str, str] | None) -> dict:
        """Two people: A breathes and sways at x -0.8 m, B stands frozen at x 0.8 m."""
        worlds = {"a": idle() + [-0.8, 0, 0], "b": frozen() + [0.8, 0, 0]}

        def person(actor: str, frame: int) -> dict:
            body = [{"world": list(w), "pixel": list(p), "visible": True} for w, p in zip(worlds[actor][frame], project(worlds[actor][frame]))]
            return {"persistentId": actor, "body": body, "leftHand": [None] * 21, "rightHand": [None] * 21} | (
                {"direction": labels[actor]} if labels else {})

        return {"fps": FPS, "cameras": [{"people": [person(actor, frame) for actor in worlds]} for frame in range(FRAMES)]}

    def test_the_bundle_alone_gives_each_person_and_each_direction(self):
        result = score(self.manifest({"a": "ambient", "b": "still"}))
        self.assertEqual(set(result["people"]["a"]), {"direction", "torso_m", "bundle"})
        self.assertEqual((result["people"]["a"]["direction"], result["people"]["b"]["direction"]), ("ambient", "still"))
        self.assertEqual({label: group["people"] for label, group in result["groups"].items()}, {"ambient": ["a"], "still": ["b"]})
        self.assertLess(result["groups"]["ambient"]["bundle"]["still"], 0.5)
        self.assertEqual(result["groups"]["still"]["bundle"]["still"], 1.0)
        self.assertEqual(list(score(self.manifest(None))["groups"]), ["unlabeled"])

    def test_clips_are_matched_to_the_bundle_people_and_paired_clips_give_the_energy_gain(self):
        manifest = self.manifest({"a": "ambient", "b": "still"})
        place = {"a": [-0.8, 0, 0], "b": [0.8, 0, 0]}

        def clip(a_amplitude: float) -> list:
            pixels = {"a": project(idle(a_amplitude) + place["a"]), "b": project(frozen() + place["b"])}
            return [[detection(pixels["b"][frame]), detection(pixels["a"][frame])] for frame in range(FRAMES)]

        result = score(manifest, clip(1.0), clip(0.5))
        a, b = result["people"]["a"], result["people"]["b"]
        self.assertEqual((a["clip"]["detected_frames"], a["paired"]["detected_frames"]), (FRAMES, FRAMES))
        self.assertLess(a["clip"]["still"], 0.5)
        self.assertEqual(b["clip"]["still"], 1.0)
        self.assertAlmostEqual(a["energy_gain"], 2.0, delta=0.1)
        self.assertAlmostEqual(b["clip"]["energy"], 0.0, places=9)
        self.assertAlmostEqual(result["groups"]["ambient"]["energy_gain"], a["energy_gain"])
        self.assertEqual(b["head_turns_over_paired"], 0)


if __name__ == "__main__":
    unittest.main()
