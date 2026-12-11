import unittest

from h3_prompt import CastPicture, Line, back_spans, expression_beats, expression_spans, reference_prompt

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


SMILE = {"fps": 4, "startFrame": 16, "channels": ["mouthSmileLeft", "mouthSmileRight", "jawOpen"],
         "samples": [[0, 0, 0], [0.6, 0.6, 0], [0.8, 0.8, 0], [0.9, 0.9, 0], [0.5, 0.5, 0], [0, 0, 0], [0.9, 0.9, 0], [0, 0, 0]]}


def keyed_face(events: list[tuple[float, float, dict[str, float]]], fps: int = 24, seconds: float = 8.0, ramp: float = 0.25) -> dict:
    """A face track that eases each (from, to, weights) event in and out, as `keyedFace` of evalShots.ts does."""
    channels = list(dict.fromkeys(channel for _, _, weights in events for channel in weights))
    samples = [[round(max(weights.get(channel, 0) * min(1, max(0, min(frame / fps - start, end - frame / fps) / ramp))
                          for start, end, weights in events), 3) for channel in channels] for frame in range(round(seconds * fps))]
    return {"fps": fps, "startFrame": 0, "channels": channels, "samples": samples}


# The face track of the eval variant `eval-x1-face`: a smile, then surprise.
X1_FACE = keyed_face([
    (1.5, 3.5, {"mouthSmileLeft": 0.9, "mouthSmileRight": 0.9, "cheekSquintLeft": 0.4, "cheekSquintRight": 0.4}),
    (5, 6.5, {"browInnerUp": 0.9, "browOuterUpLeft": 0.8, "browOuterUpRight": 0.8, "eyeWideLeft": 0.7, "eyeWideRight": 0.7, "jawOpen": 0.6}),
])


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

    def test_times_each_segment_of_a_multi_segment_clip(self):
        scene = {**SCENE, "motionSources": {**SCENE["motionSources"], "wave": {
            "prompt": "wave · idle", "fps": 30, "frameCount": 240, "segments": [
                {"prompt": "A person waves their right hand.", "frames": 120}, {"prompt": "A person stands relaxed.", "frames": 120}]}}}
        prompt = reference_prompt(scene, CAST, has_video=False)
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> waves their right hand. From 4.0 s to 8.0 s, <Subject 1> stands relaxed. ", prompt)
        self.assertNotIn("holds still", prompt)

    def test_says_when_a_face_track_shows_an_expression_even_with_a_pose_control(self):
        scene = {**SCENE, "subjects": [{"id": "inst_a", "name": "A", "face": SMILE}, SCENE["subjects"][1]]}
        prompt = reference_prompt(scene, CAST, has_video=False, delegated=frozenset({"body_timing"}))
        self.assertIn("From 1.2 s to 2.2 s, <Subject 1> smiles.", prompt)
        self.assertNotIn("<Subject 2> smiles", prompt)

    def test_micro_style_names_the_face_parts_that_move_in_each_beat(self):
        scene = {**SCENE, "time": {"fps": 24, "durationFrames": 192},
                 "subjects": [{"id": "inst_a", "name": "A", "face": X1_FACE}, SCENE["subjects"][1]]}
        prompt = reference_prompt(scene, CAST, has_video=False, expression="micro")
        self.assertIn("From 1.6 s to 3.5 s, on <Subject 1>'s face the cheeks lift slightly and the lip corners rise, then the face relaxes. "
                      "From 5.1 s to 6.5 s, on <Subject 1>'s face the inner brows lift, the eyes widen and the jaw drops open, "
                      "then the face relaxes. Between these moments <Subject 1>'s face stays relaxed and neutral.", prompt)
        self.assertNotIn("smiles", prompt)
        self.assertIn("<Subject 1> smiles", reference_prompt(scene, CAST, has_video=False))

    def test_none_style_leaves_the_face_track_out_of_the_text(self):
        scene = {**SCENE, "subjects": [{"id": "inst_a", "name": "A", "face": SMILE}, SCENE["subjects"][1]]}
        self.assertEqual(reference_prompt(scene, CAST, has_video=False, expression="none"), reference_prompt(SCENE, CAST, has_video=False))

    def test_spoken_lines_go_in_d_tags_with_speaker_ids_in_the_order_they_talk(self):
        lines = (Line("B", 5.2, "<gasp> Wait, <pause> what?"),
                 Line("A", 1.6, "<laughs> Hey, <i>there</i> you are.", delivery="in a warm, bright voice"))
        prompt = reference_prompt(SCENE, CAST, has_video=False, lines=lines)
        self.assertIn("At 1.6 s, <Subject 1> (S1) says in a warm, bright voice: <d>[English] <laughs> Hey, <i>there</i> you are.</d> "
                      "At 5.2 s, <Subject 2> (S2) says: <d>[English] <gasp> Wait, <pause> what?</d>", prompt)
        self.assertEqual(prompt.splitlines()[4],
                         "overall_soundscape: Quiet indoor room tone with soft footsteps and clothing rustle, continuing throughout the video.")
        self.assertIn("with no speech", reference_prompt(SCENE, CAST, has_video=False).splitlines()[4])

    def test_a_line_must_name_an_actor_of_the_cast(self):
        for subject in ("C", "room"):
            with self.assertRaises(ValueError):
                reference_prompt(SCENE, CAST, has_video=False, lines=(Line(subject, 0, "Hello."),))

    def test_a_performance_video_gives_the_actor_its_expressions_and_is_numbered_after_the_previz(self):
        prompt = reference_prompt(SCENE, CAST, has_video=False, performances=("B",))
        self.assertIn("<Subject 2> is the man in the orange t-shirt, whose appearance comes from <Picture 2> and whose facial "
                      "expressions, lip movement and head movement come from <Video 1>.", prompt)
        self.assertIn("<Video 1> (facial performance of <Subject 2>): attribute_transfer - the expressions,", prompt)
        self.assertIn("its gray clay look, black background and close framing are not kept.", prompt)
        self.assertIn("Through the whole shot, <Subject 2>'s face performs what <Video 1> shows, moment by moment.", prompt)
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1>.", prompt)
        with_previz = reference_prompt(SCENE, CAST, has_video=True, performances=("B",))
        self.assertIn("<Video 2> (facial performance of <Subject 2>)", with_previz)
        self.assertIn("<Video 1> (camera movement and subject positions)", with_previz)

    def test_a_performance_must_name_an_actor_of_the_cast(self):
        for subject in ("C", "room"):
            with self.assertRaises(ValueError):
                reference_prompt(SCENE, CAST, has_video=False, performances=(subject,))

    def test_names_each_object_of_the_scene_even_with_the_controls_delegated(self):
        scene = {**SCENE, "subjects": [*SCENE["subjects"], {"id": "box", "kind": "object", "name": "Box"},
                                       {"id": "egg", "kind": "object", "name": "Egg"}]}
        prompt = reference_prompt(scene, CAST, has_video=False, delegated=frozenset({"camera", "body_timing"}))
        self.assertIn("A box stands in <Subject 3> and does not move. An egg stands in <Subject 3> and does not move.", prompt)
        self.assertNotIn("stands in <Subject 3> and does not move", reference_prompt(SCENE, CAST, has_video=False))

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
    def test_expression_spans_keep_runs_of_at_least_the_minimum(self):
        self.assertEqual(expression_spans(SMILE, 16), [("smiles", 1.25, 2.25)])
        self.assertEqual(expression_spans(SMILE, 16, min_seconds=0.2), [("smiles", 1.25, 2.25), ("smiles", 2.5, 2.75)])

    def test_expression_beats_join_the_frames_where_an_expression_builds(self):
        self.assertEqual([(words, round(start, 2), round(end, 2)) for words, start, end in expression_beats(X1_FACE, 24)], [
            (("the cheeks lift slightly", "the lip corners rise"), 1.58, 3.46),
            (("the inner brows lift", "the eyes widen", "the jaw drops open"), 5.08, 6.46)])

    def test_a_blink_is_not_a_beat(self):
        blink = keyed_face([(2.0, 2.1, {"eyeBlinkLeft": 1.0, "eyeBlinkRight": 1.0})], ramp=0.01)
        self.assertEqual(expression_beats(blink, 24), [])
        self.assertEqual(len(expression_beats(keyed_face([(2.0, 3.0, {"eyeBlinkLeft": 1.0, "eyeBlinkRight": 1.0})]), 24)), 1)

    def test_a_line_takes_only_known_delivery_tags(self):
        Line("A", 0, "<whisper>Don't tell anyone.</whisper> <smacks lips></smacks lips> Okay. <long pause> <phew>")
        for text in ("<giggle> Hi.", "Hi. </sighs>", "<> Hi."):
            with self.assertRaises(ValueError):
                Line("A", 0, text)

    def test_finds_the_span_where_the_back_faces_the_camera(self):
        self.assertEqual(back_spans(manifest(["away"] * 20 + ["toward"] * 20)), {"b": [(0.0, 2.0)]})

    def test_a_side_on_frame_keeps_the_state_before_it(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["side"] * 10 + ["toward"] * 10)), {"b": [(0.0, 2.0)]})

    def test_a_short_flicker_is_not_a_turn(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["toward"] * 2 + ["away"] * 10)), {"b": [(0.0, 2.2)]})
        self.assertEqual(back_spans(manifest(["toward"] * 10 + ["away"] * 2 + ["toward"] * 10)), {"b": []})


if __name__ == "__main__":
    unittest.main()
