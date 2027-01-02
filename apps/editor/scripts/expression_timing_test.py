import argparse
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from expression_timing import head_box, lag_frames, load_take, sample_track, score_actor, score_index, take_spec, with_take
from performance_mask import face_track

FPS = 24
TRACK = {"fps": 16, "startFrame": 0, "channels": ["mouthSmileLeft", "mouthSmileRight"],
         "samples": [[0, 0]] * 32 + [[0.9, 0.9]] * 32 + [[0, 0]] * 65}


def frames(detected_shift: int = 0, found: float = 1.0) -> list[dict]:
    out = []
    for index in range(192):
        seconds = index / FPS
        truth = sample_track(TRACK, seconds * 16, 16)
        shifted = sample_track(TRACK, max(0.0, (seconds - detected_shift / FPS)) * 16, 16)
        seen = (index % 10) / 10 < found
        out.append({"seconds": seconds, "truth": truth, "detected": dict(shifted) if seen else None})
    return out


class ExpressionTimingTest(unittest.TestCase):
    def test_a_clip_that_follows_the_track_scores_full_correlation_and_no_lag(self):
        numbers = score_actor(frames(), FPS, TRACK, 16)
        smile = numbers["expressions"]["smiles"]
        self.assertAlmostEqual(smile["corr"], 1.0, places=3)
        self.assertEqual(smile["lag_s"], 0)
        self.assertGreater(smile["span_contrast"], 0.8)
        self.assertEqual(numbers["detected_share"], 1.0)

    def test_a_late_expression_shows_as_a_positive_lag(self):
        self.assertAlmostEqual(score_actor(frames(detected_shift=12), FPS, TRACK, 16)["expressions"]["smiles"]["lag_s"], 0.5)

    def test_frames_without_a_face_are_left_out_and_counted(self):
        numbers = score_actor(frames(found=0.5), FPS, TRACK, 16)
        self.assertAlmostEqual(numbers["detected_share"], 0.5, places=1)
        self.assertAlmostEqual(numbers["expressions"]["smiles"]["corr"], 1.0, places=3)

    def test_expressions_the_track_never_changes_are_not_scored(self):
        self.assertEqual(list(score_actor(frames(), FPS, TRACK, 16)["expressions"]), ["smiles"])

    def test_lag_prefers_the_shift_with_the_best_correlation(self):
        truth = np.r_[np.zeros(10), np.ones(10), np.zeros(10)]
        self.assertEqual(lag_frames(truth, np.roll(truth, 3), 5), 3)
        self.assertEqual(lag_frames(truth, np.roll(truth, -2), 5), -2)

    def test_head_box_sizes_the_crop_by_depth_and_skips_heads_behind_the_camera(self):
        point = lambda u, v, depth: {"pixel": [u, v], "depth": depth}  # noqa: E731
        person = {"body": [point(100, 50, 2.0)] + [None] * 13 + [point(90, 45, 2.0), point(110, 45, 2.0), None, None]}
        self.assertEqual(head_box(person, 1000, 640, 360), (100, 47, 250))
        behind = {"body": [point(100, 50, -1.0)] + [None] * 17}
        self.assertIsNone(head_box(behind, 1000, 640, 360))


SHOT_FPS = 16  # The eval shots' clock. The bundle spans the shot at 24 fps.
SMILE = ["mouthSmileLeft", "mouthSmileRight"]
# The bundle's track: a smile from 1 s to 2.5 s.
BUNDLE_TRACK = {"fps": SHOT_FPS, "startFrame": 0, "channels": SMILE, "samples": [[0, 0]] * 16 + [[0.9, 0.9]] * 24 + [[0, 0]] * 88}
# The track `performance_mask.py render` writes for a 25 fps take: a smile from 4 s to 5.76 s, and a jaw that never moves.
TAKE = face_track([{"_neutral": 0.5, "jawOpen": 0.0, **dict.fromkeys(SMILE, 0.9 if 100 <= frame < 144 else 0.0)} for frame in range(200)], 25)


def take_index(actors: tuple[str, ...] = ("a",)) -> tuple[dict, dict]:
    """A crops folder's index and detections for 8 s at 24 fps, where every actor's face smiles from 4 s to 5.76 s."""
    crops, detected = [], {}
    for actor in actors:
        for number in range(192):
            seconds, file = number / FPS, f"{actor}-{number:04d}.png"
            crops.append({"actor": actor, "frame": number, "seconds": seconds, "file": file, "box": [0, 0, 16],
                          "truth": sample_track(BUNDLE_TRACK, seconds * SHOT_FPS, SHOT_FPS)})
            level = 0.9 if 4.0 <= seconds < 5.76 else 0.0
            detected[file] = dict.fromkeys(SMILE, level)
    index = {"bundle": "b.tar", "video": "clip.mp4", "fps": FPS, "shotFps": SHOT_FPS,
             "tracks": dict.fromkeys(actors, BUNDLE_TRACK), "crops": crops}
    return index, detected


class TakeTest(unittest.TestCase):
    def test_a_clip_that_follows_the_take_scores_against_the_take_on_the_shot_clock(self):
        index, detected = take_index()
        against_bundle = score_index(index, detected)["a"]["expressions"]["smiles"]
        against_take = score_index(with_take(index, "a", TAKE), detected)["a"]["expressions"]["smiles"]
        self.assertLess(against_bundle["corr"], 0)
        self.assertGreater(against_take["corr"], 0.95)
        self.assertEqual(against_take["lag_s"], 0)
        self.assertGreater(against_take["span_contrast"], 0.8)

    def test_crops_outside_the_take_drop_out_and_other_actors_keep_the_bundle_track(self):
        index, detected = take_index(("a", "b"))
        # The second half of the take, placed at 4 s on the shot clock: 100 samples cover 4 s to 7.96 s.
        late = {**TAKE, "startFrame": 4 * SHOT_FPS, "samples": TAKE["samples"][100:]}
        numbers = score_index(with_take(index, "a", late), detected)
        self.assertEqual(numbers["a"]["frames"], 96)
        self.assertEqual(numbers["b"], score_index(index, detected)["b"])

    def test_a_take_names_an_actor_of_the_crops(self):
        with self.assertRaises(SystemExit):
            with_take(take_index()[0], "c", TAKE)

    def test_a_take_is_an_existing_face_track_file(self):
        with tempfile.TemporaryDirectory() as temp:
            track, other = Path(temp) / "mask-face-track.json", Path(temp) / "mask.json"
            track.write_text(json.dumps(TAKE))
            other.write_text(json.dumps({"take": "take.mp4", "frames": 200}))
            self.assertEqual(take_spec(f"a={track}"), ("a", track))
            self.assertEqual(load_take(track), TAKE)
            with self.assertRaises(SystemExit):
                load_take(other)
            with self.assertRaises(argparse.ArgumentTypeError):
                take_spec(f"a={Path(temp) / 'missing.json'}")


if __name__ == "__main__":
    unittest.main()
