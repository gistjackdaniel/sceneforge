import unittest

from h3_prompt import CastPicture, back_spans, reference_prompt

SCENE = {
    "time": {"fps": 16, "durationFrames": 128},
    "subjects": [{"id": "inst_a", "name": "A"}, {"id": "inst_b", "name": "B"}],
    "headRevisionId": "r1",
    "revisions": [{"id": "r0"}, {"id": "r1", "motionSpans": [
        {"subjectId": "inst_b", "sourceId": "walk", "startFrame": 32, "endFrame": 128},
        {"subjectId": "inst_a", "sourceId": "wave", "startFrame": 0, "endFrame": 200},
    ]}],
    "motionSources": {
        "wave": {"prompt": "A person stands in place and warmly waves their right hand.", "fps": 30, "frameCount": 120},
        "walk": {"prompt": "A person waves with the left hand and walks forward."},
    },
}
CAST = [CastPicture("A", "a.png", "the woman in the teal t-shirt"), CastPicture("B", "b.png", "the man in the orange t-shirt"),
        CastPicture("room", "room.png", "an old wooden classroom")]


class ReferencePromptTest(unittest.TestCase):
    def test_has_the_six_sections_in_order(self):
        keys = [line.split(":", 1)[0] for line in reference_prompt(SCENE, CAST, has_video=False).splitlines()]
        self.assertEqual(keys, ["subject_definitions", "summary", "retention_analysis", "detailed_description",
                                "overall_soundscape", "non_diegetic_music"])

    def test_binds_each_picture_to_its_subject(self):
        prompt = reference_prompt(SCENE, CAST, has_video=False)
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1>.", prompt)
        self.assertIn("<Subject 3> is an old wooden classroom, whose look comes from <Picture 3>.", prompt)

    def test_times_each_clip_by_its_length_and_clamps_to_the_shot(self):
        prompt = reference_prompt(SCENE, CAST, has_video=False)
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> stands in place and warmly waves their right hand, then holds still.", prompt)
        self.assertIn("From 2.0 s to 8.0 s, <Subject 2> waves with the left hand and walks forward.", prompt)
        self.assertLess(prompt.index("<Subject 1> stands"), prompt.index("<Subject 2> waves"))

    def test_mentions_the_reference_video_only_when_there_is_one(self):
        self.assertNotIn("<Video 1>", reference_prompt(SCENE, CAST, has_video=False))
        with_video = reference_prompt(SCENE, CAST, has_video=True)
        self.assertIn("<Video 1> (camera movement and subject positions): weak_reference", with_video)
        self.assertTrue(with_video.splitlines()[1].startswith("summary: [reference generation]"))

    def test_says_when_an_actor_shows_the_back(self):
        prompt = reference_prompt(SCENE, CAST, has_video=False, back={"B": [(0.0, 3.5)]})
        self.assertIn("<Subject 2> has their back to the camera from 0.0 s to 3.5 s", prompt.splitlines()[3])
        self.assertIn("<Subject 2> has their back to the camera for the whole shot",
                      reference_prompt(SCENE, CAST, has_video=False, back={"B": [(0.0, 8.0)]}))
        self.assertNotIn("back to the camera", reference_prompt(SCENE, CAST, has_video=False))

    def test_leaves_the_body_timing_to_a_pose_control(self):
        description = reference_prompt(SCENE, CAST, has_video=False, back={"B": [(0.0, 8.0)]},
                                       delegated=frozenset({"body_timing"})).splitlines()[3]
        self.assertEqual(description, "detailed_description: [Shot 1] <Subject 1> is the woman in the teal t-shirt. "
                         "<Subject 2> is the man in the orange t-shirt. "
                         "<Subject 2> has their back to the camera for the whole shot: the camera sees the back of their head and body, "
                         "not their face. Arms, hands and fingers move naturally and the people shift their weight as real people do. "
                         "The scene stays inside <Subject 3>.")

    def test_leaves_the_camera_to_a_depth_control(self):
        prompt = reference_prompt(SCENE, CAST, has_video=False, delegated=frozenset({"camera"}))
        self.assertTrue(prompt.splitlines()[1].endswith("move with natural, weighted body motion."))
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> stands in place", prompt)
        self.assertIn("while the camera moves along a set path.", reference_prompt(SCENE, CAST, has_video=False))


def manifest(facings: list[str], fps: int = 10, width: int = 1000) -> dict:
    """One actor; per frame its shoulders and hips face `toward` the camera, `away`, or `side` (too narrow to vote)."""
    offset = {"toward": 50, "away": -50, "side": 5}
    cameras = []
    for index, facing in enumerate(facings):
        body = [None] * 18
        for left, right in ((5, 2), (11, 8)):
            body[left] = {"pixel": [500 + offset[facing], 300]}
            body[right] = {"pixel": [500 - offset[facing], 300]}
        cameras.append({"seconds": index / fps, "people": [{"persistentId": "b", "body": body}]})
    return {"width": width, "fps": fps, "cameras": cameras}


class BackSpansTest(unittest.TestCase):
    def test_finds_the_span_where_the_back_faces_the_camera(self):
        self.assertEqual(back_spans(manifest(["away"] * 20 + ["toward"] * 20)), {"b": [(0.0, 2.0)]})

    def test_a_side_on_frame_keeps_the_state_before_it(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["side"] * 10 + ["toward"] * 10)), {"b": [(0.0, 2.0)]})

    def test_a_short_flicker_is_not_a_turn(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["toward"] * 2 + ["away"] * 10)), {"b": [(0.0, 2.2)]})
        self.assertEqual(back_spans(manifest(["toward"] * 10 + ["away"] * 2 + ["toward"] * 10)), {"b": []})


if __name__ == "__main__":
    unittest.main()
