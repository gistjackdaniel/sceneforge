import unittest

from h3_prompt import (OWNERS, CastPicture, Line, ambient_spans, back_spans, delegated_signals, expression_beats, expression_spans, facing_spans, joined,
                       read_brief, reference_prompt, sheet, shot_parts)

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
        keys = [line.split(":", 1)[0] for line in reference_prompt(SCENE, CAST, previz=None).splitlines()]
        self.assertEqual(keys, ["subject_definitions", "summary", "retention_analysis", "detailed_description",
                                "overall_soundscape", "non_diegetic_music"])

    def test_binds_each_picture_to_its_subject(self):
        prompt = reference_prompt(SCENE, CAST, previz=None)
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1>.", prompt)
        self.assertIn("<Subject 3> is an old wooden classroom, whose look comes from <Picture 3>.", prompt)

    def test_binds_every_view_of_an_actor_to_one_subject(self):
        cast = [CastPicture("A", "a.png", "the woman in the teal t-shirt", "front"), CastPicture("A", "a-back.png", "the woman in the teal t-shirt", "back"),
                CastPicture("B", "b.png", "the man in the orange t-shirt"), CastPicture("room", "room.png", "an old wooden classroom")]
        prompt = reference_prompt(SCENE, cast, previz=None)
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1> (front view) and "
                      "<Picture 2> (back view).", prompt)
        self.assertIn("<Subject 2> is the man in the orange t-shirt, whose appearance comes from <Picture 3>.", prompt)
        self.assertIn("<Subject 3> is an old wooden classroom, whose look comes from <Picture 4>.", prompt)
        self.assertEqual(prompt.count("<Subject 1> (appears in [Shot 1])"), 1)
        self.assertEqual(prompt.count("<Subject 1> is the woman"), 2)  # its definition and its first sighting in the shot

    def test_an_expression_picture_shows_the_face_while_making_it_and_nothing_else(self):
        cast = [CastPicture("A", "a.png", "the woman"), CastPicture("A", "a-smile.png", "the woman", expression="smiling"),
                CastPicture("B", "b.png", "the man")]
        prompt = reference_prompt(SCENE, cast, previz=None)
        self.assertIn("<Subject 1> is the woman, whose appearance comes from <Picture 1> and whose face when smiling looks as in "
                      "<Picture 2>.", prompt)
        self.assertIn("<Subject 2> is the man, whose appearance comes from <Picture 3>.", prompt)
        self.assertIn("<Picture 2> (<Subject 1> smiling): attribute_transfer", prompt)
        with self.assertRaises(ValueError):
            reference_prompt(SCENE, [CastPicture("A", "a.png", "the woman", "front", "smiling")], previz=None)

    def test_a_voice_recording_gives_its_timbre_to_the_actor_who_speaks(self):
        lines = (Line("B", 2.0, "Hello there."),)
        prompt = reference_prompt(SCENE, CAST, previz=None, lines=lines, voices=("B",))
        self.assertIn("<Audio 1> is the voice-timbre reference for <Subject 2> (S1).", prompt)
        self.assertIn("summary: [reference generation + audio reference]", prompt)
        self.assertIn("<Audio 1>: reference - <Subject 2> (S1) speaks with the voice timbre and delivery of <Audio 1>", prompt)
        self.assertIn("<Subject 2> (S1) says: <d>[English] Hello there.</d>", prompt)
        with self.assertRaises(ValueError):
            reference_prompt(SCENE, CAST, previz=None, lines=lines, voices=("A",))

    def test_refuses_a_view_the_prompt_cannot_name(self):
        for picture in (CastPicture("A", "a.png", "the woman", "top"), CastPicture("room", "room.png", "a classroom", "back")):
            with self.assertRaises(ValueError):
                reference_prompt(SCENE, [picture, CastPicture("B", "b.png", "the man")], previz=None)

    def test_times_each_clip_by_its_length_and_clamps_to_the_shot(self):
        prompt = reference_prompt(SCENE, CAST, previz=None)
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> stands in place and warmly waves their right hand, then holds still.", prompt)
        self.assertIn("From 2.0 s to 8.0 s, <Subject 2> waves with the left hand and walks forward.", prompt)
        self.assertLess(prompt.index("<Subject 1> stands"), prompt.index("<Subject 2> waves"))

    def test_times_each_segment_of_a_multi_segment_clip(self):
        scene = {**SCENE, "motionSources": {**SCENE["motionSources"], "wave": {
            "prompt": "wave · idle", "fps": 30, "frameCount": 240, "segments": [
                {"prompt": "A person waves their right hand.", "frames": 120}, {"prompt": "A person stands relaxed.", "frames": 120}]}}}
        prompt = reference_prompt(scene, CAST, previz=None)
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> waves their right hand. From 4.0 s to 8.0 s, <Subject 1> stands relaxed. ", prompt)
        self.assertNotIn("holds still", prompt)

    def test_leaves_out_a_clip_that_a_later_one_covers_whole(self):
        spans = SCENE["revisions"][1]["motionSpans"]
        scene = {**SCENE, "revisions": [{"id": "r1", "motionSpans": [*spans, {"subjectId": "inst_b", "sourceId": "wave", "startFrame": 0, "endFrame": 128}]}]}
        prompt = reference_prompt(scene, CAST, previz=None)
        self.assertIn("From 0.0 s to 4.0 s, <Subject 2> stands in place and warmly waves their right hand, then holds still.", prompt)
        self.assertNotIn("walks forward", prompt)

    def test_says_when_a_face_track_shows_an_expression_even_with_a_pose_control(self):
        scene = {**SCENE, "subjects": [{"id": "inst_a", "name": "A", "face": SMILE}, SCENE["subjects"][1]]}
        prompt = reference_prompt(scene, CAST, previz=None, delegated=frozenset({"body_timing"}))
        self.assertIn("From 1.2 s to 2.2 s, <Subject 1> smiles.", prompt)
        self.assertNotIn("<Subject 2> smiles", prompt)

    def test_micro_style_names_the_face_parts_that_move_in_each_beat(self):
        scene = {**SCENE, "time": {"fps": 24, "durationFrames": 192},
                 "subjects": [{"id": "inst_a", "name": "A", "face": X1_FACE}, SCENE["subjects"][1]]}
        prompt = reference_prompt(scene, CAST, previz=None, expression="micro")
        self.assertIn("From 1.6 s to 3.5 s, on <Subject 1>'s face the cheeks lift slightly and the lip corners rise, then the face relaxes. "
                      "From 5.1 s to 6.5 s, on <Subject 1>'s face the inner brows lift, the eyes widen and the jaw drops open, "
                      "then the face relaxes. Between these moments <Subject 1>'s face stays relaxed and neutral.", prompt)
        self.assertNotIn("smiles", prompt)
        self.assertIn("<Subject 1> smiles", reference_prompt(scene, CAST, previz=None))

    def test_none_style_leaves_the_face_track_out_of_the_text(self):
        scene = {**SCENE, "subjects": [{"id": "inst_a", "name": "A", "face": SMILE}, SCENE["subjects"][1]]}
        self.assertEqual(reference_prompt(scene, CAST, previz=None, expression="none"), reference_prompt(SCENE, CAST, previz=None))

    def test_spoken_lines_go_in_d_tags_with_speaker_ids_in_the_order_they_talk(self):
        lines = (Line("B", 5.2, "<gasp> Wait, <pause> what?"),
                 Line("A", 1.6, "<laughs> Hey, <i>there</i> you are.", delivery="in a warm, bright voice"))
        prompt = reference_prompt(SCENE, CAST, previz=None, lines=lines)
        self.assertIn("At 1.6 s, <Subject 1> (S1) says in a warm, bright voice: <d>[English] <laughs> Hey, <i>there</i> you are.</d> "
                      "At 5.2 s, <Subject 2> (S2) says: <d>[English] <gasp> Wait, <pause> what?</d>", prompt)
        self.assertEqual(prompt.splitlines()[4],
                         "overall_soundscape: Quiet indoor room tone with soft footsteps and clothing rustle, continuing throughout the video.")
        self.assertIn("with no speech", reference_prompt(SCENE, CAST, previz=None).splitlines()[4])

    def test_a_line_must_name_an_actor_of_the_cast(self):
        for subject in ("C", "room"):
            with self.assertRaises(ValueError):
                reference_prompt(SCENE, CAST, previz=None, lines=(Line(subject, 0, "Hello."),))

    def test_a_performance_video_gives_the_actor_its_expressions_and_is_numbered_after_the_previz(self):
        prompt = reference_prompt(SCENE, CAST, previz=None, performances=("B",))
        self.assertIn("<Subject 2> is the man in the orange t-shirt, whose appearance comes from <Picture 2> and whose facial "
                      "expressions, lip movement and head movement come from <Video 1>.", prompt)
        self.assertIn("<Video 1> (facial performance of <Subject 2>): attribute_transfer - the expressions,", prompt)
        self.assertIn("its gray clay look, black background and close framing are not kept.", prompt)
        self.assertIn("Through the whole shot, <Subject 2>'s face performs what <Video 1> shows, moment by moment.", prompt)
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1>.", prompt)
        with_previz = reference_prompt(SCENE, CAST, previz="layout", performances=("B",))
        self.assertIn("<Video 2> (facial performance of <Subject 2>)", with_previz)
        self.assertIn("<Video 1> (camera movement and subject positions)", with_previz)

    def test_a_performance_with_its_sound_reuses_the_performer_s_voice(self):
        prompt = reference_prompt(SCENE, CAST, previz="layout", performances=("B",), performance_sound=True)
        self.assertIn("<Audio 1> is the synchronized audio track of <Video 2>: the sound of <Subject 2>'s performance.", prompt)
        self.assertIn("summary: [reference generation + audio reuse] ", prompt)
        self.assertIn("<Audio 1>: partially_copy - only the voice and breath of <Subject 2>,", prompt)
        self.assertNotIn("with no speech", prompt)
        self.assertIn("with the voice of <Subject 2> from <Audio 1>, ", prompt.splitlines()[4])
        silent = reference_prompt(SCENE, CAST, previz="layout", performances=("B",))
        self.assertNotIn("<Audio", silent)
        self.assertIn("summary: [reference generation] ", silent)

    def test_a_performance_must_name_an_actor_of_the_cast(self):
        for subject in ("C", "room"):
            with self.assertRaises(ValueError):
                reference_prompt(SCENE, CAST, previz=None, performances=(subject,))

    def test_names_each_object_of_the_scene_even_with_the_controls_delegated(self):
        scene = {**SCENE, "subjects": [*SCENE["subjects"], {"id": "box", "kind": "object", "name": "Box"},
                                       {"id": "egg", "kind": "object", "name": "Egg"}]}
        prompt = reference_prompt(scene, CAST, previz=None, delegated=frozenset({"camera", "body_timing"}))
        self.assertIn("A box stands in <Subject 3> and does not move. An egg stands in <Subject 3> and does not move.", prompt)
        self.assertNotIn("stands in <Subject 3> and does not move", reference_prompt(SCENE, CAST, previz=None))

    def test_mentions_the_reference_video_only_when_there_is_one(self):
        self.assertNotIn("<Video 1>", reference_prompt(SCENE, CAST, previz=None))
        with_video = reference_prompt(SCENE, CAST, previz="layout")
        self.assertIn("<Video 1> (camera movement and subject positions): weak_reference", with_video)
        self.assertTrue(with_video.splitlines()[1].startswith("summary: [reference generation]"))

    def test_a_motion_previz_gives_each_person_its_body_movement_and_a_layout_previz_does_not(self):
        motion = reference_prompt(SCENE, CAST, previz="motion", performances=("B",))
        self.assertIn("<Subject 1> is the woman in the teal t-shirt, whose appearance comes from <Picture 1> and whose body movement "
                      "comes from their gray figure in <Video 1>.", motion)
        self.assertIn("whose appearance comes from <Picture 2>, whose body movement comes from their gray figure in <Video 1> and "
                      "whose facial expressions, lip movement and head movement come from <Video 2>.", motion)
        self.assertIn("how each person's body moves come from <Video 1>.", motion.splitlines()[1])
        self.assertIn("<Video 1> (camera movement, subject positions and body movement): attribute_transfer", motion)
        self.assertIn("each person's body performs what their gray figure in <Video 1> does, moment by moment.", motion.splitlines()[3])
        self.assertNotIn("stiff movement", motion)
        layout = reference_prompt(SCENE, CAST, previz="layout")
        self.assertNotIn("body movement", layout)
        self.assertIn("its gray untextured look and stiff movement are not kept.", layout)

    def test_an_unknown_previz_role_is_refused(self):
        with self.assertRaises(ValueError):
            reference_prompt(SCENE, CAST, previz="pose")

    def test_a_gray_control_carries_what_a_depth_and_a_pose_control_carry_together(self):
        self.assertEqual(delegated_signals(["depth"]), {"camera"})
        self.assertEqual(delegated_signals(["gray"]), delegated_signals(["depth", "pose_visible"]))
        prompt = reference_prompt(SCENE, CAST, previz=None, delegated=delegated_signals(["gray"]))
        self.assertNotIn("the camera moves along a set path", prompt)
        self.assertNotIn("waves their right hand", prompt)

    def test_a_plate_keeps_the_layout_of_the_room_and_a_photo_gives_only_its_look(self):
        plate = reference_prompt(SCENE, CAST, previz=None, room_picture="plate")
        self.assertIn("<Subject 3> is an old wooden classroom, whose layout, furniture and wall contents come from <Picture 3>, "
                      "a 3D previz render of this room without the people.", plate)
        self.assertIn("<Subject 3> (appears in [Shot 1]): fully_preserved - the layout, the furniture and everything on the walls", plate)
        self.assertIn("its flat lighting and plain materials become those of a real photographed room.", plate)
        self.assertNotIn("partially_preserved", plate)
        photo = reference_prompt(SCENE, CAST, previz=None)
        self.assertIn("whose look comes from <Picture 3>.", photo)
        self.assertIn("<Subject 3> (appears in [Shot 1]): partially_preserved - materials, colors and lighting", photo)
        with self.assertRaises(ValueError):
            reference_prompt(SCENE, CAST, previz=None, room_picture="sketch")

    def test_an_actor_left_out_of_the_cast_gets_no_picture_and_no_sentence(self):
        prompt = reference_prompt(SCENE, [CAST[0], CAST[2]], previz=None)
        self.assertIn("<Subject 2> is an old wooden classroom, whose look comes from <Picture 2>.", prompt)
        self.assertIn("<Subject 1> stands in place and warmly waves their right hand", prompt)
        self.assertIn("in <Subject 2>: <Subject 1> moves with natural, weighted body motion", prompt)
        self.assertNotIn("orange t-shirt", prompt)
        self.assertNotIn("walks forward", prompt)
        self.assertNotIn("<Subject 3>", prompt)

    def test_an_undirected_actor_with_an_ambient_performance_idles_instead_of_staying_in_place(self):
        unled = {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1", "motionSpans": [SCENE["revisions"][1]["motionSpans"][1]]}]}
        self.assertIn("<Subject 2> stays in place.", reference_prompt(unled, CAST, previz=None))
        alive = {**unled, "subjects": [unled["subjects"][0], {**unled["subjects"][1], "ambient": {"version": 1, "seed": 1, "energy": 0.5, "gaze": "auto"}}]}
        prompt = reference_prompt(alive, CAST, previz=None)
        self.assertNotIn("stays in place", prompt)
        self.assertIn("<Subject 2> stands where they are through the whole shot, breathing, shifting their weight and glancing "
                      "around now and then.", prompt)
        self.assertNotIn("glancing around", reference_prompt(alive, CAST, previz=None, delegated=frozenset({"body_timing"})))

    def test_an_actor_idles_after_their_span_ends(self):
        scene = {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1", "motionSpans": [
            {"subjectId": "inst_b", "sourceId": "step", "startFrame": 0, "endFrame": 64}, SCENE["revisions"][1]["motionSpans"][1]]}],
                 "motionSources": {**SCENE["motionSources"], "step": {"prompt": "A person takes a step forward.", "fps": 30, "frameCount": 60}}}
        prompt = reference_prompt(scene, CAST, previz=None, ambient={"B": [(4.0, 8.0)]})
        self.assertIn("From 0.0 s to 2.0 s, <Subject 2> takes a step forward, then holds still. From 0.0 s to 4.0 s, <Subject 1> stands "
                      "in place and warmly waves their right hand, then holds still. From 4.0 s to 8.0 s, <Subject 2> stands where they "
                      "are, breathing, shifting their weight and glancing around. ", prompt)
        self.assertNotIn("through the whole shot", prompt)
        self.assertNotIn("stays in place", prompt)
        self.assertNotIn("stands where they are", reference_prompt(scene, CAST, previz=None, ambient={"B": [(4.0, 8.0)]},
                                                                   delegated=frozenset({"body_timing"})))

    def test_an_actor_idles_until_their_span_starts(self):
        prompt = reference_prompt(SCENE, CAST, previz=None, ambient={"B": [(0.0, 2.0)]})
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> stands in place and warmly waves their right hand, then holds still. "
                      "From 0.0 s to 2.0 s, <Subject 2> stands where they are, breathing, shifting their weight and glancing around. "
                      "From 2.0 s to 8.0 s, <Subject 2> waves with the left hand and walks forward. ", prompt)

    def test_with_idle_stretches_every_timed_sentence_is_in_time_order(self):
        # A's clip has two segments, so A's second one starts after B's span: B's idle must still follow B's step.
        scene = {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1", "motionSpans": [
            {"subjectId": "inst_a", "sourceId": "two", "startFrame": 0, "endFrame": 128},
            {"subjectId": "inst_b", "sourceId": "step", "startFrame": 16, "endFrame": 48}]}],
                 "motionSources": {"two": {"prompt": "", "fps": 16, "frameCount": 128, "segments": [
                     {"prompt": "A person waves.", "frames": 64}, {"prompt": "A person bows.", "frames": 64}]},
                     "step": {"prompt": "A person takes a step forward.", "fps": 16, "frameCount": 32}}}
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> waves. From 1.0 s to 3.0 s, <Subject 2> takes a step forward. From 3.0 s to "
                      "8.0 s, <Subject 2> stands where they are, breathing, shifting their weight and glancing around. From 4.0 s to "
                      "8.0 s, <Subject 1> bows. ", reference_prompt(scene, CAST, previz=None, ambient={"B": [(3.0, 8.0)]}))
        # Without one, the clips keep the order of their spans, as before ambient performances.
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> waves. From 4.0 s to 8.0 s, <Subject 1> bows. From 1.0 s to 3.0 s, "
                      "<Subject 2> takes a step forward, then holds still. ", reference_prompt({**scene, "revisions": [
                          SCENE["revisions"][0], {"id": "r1", "motionSpans": [*scene["revisions"][1]["motionSpans"][:1],
                                                                              {**scene["revisions"][1]["motionSpans"][1], "endFrame": 128}]}]},
                                                                                         CAST, previz=None, ambient={}))

    def test_idling_through_the_whole_shot_allows_a_tenth_of_a_second_at_each_end(self):
        unled = {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1", "motionSpans": [SCENE["revisions"][1]["motionSpans"][1]]}]}
        self.assertIn("<Subject 2> stands where they are through the whole shot,",
                      reference_prompt(unled, CAST, previz=None, ambient={"B": [(0.05, 7.95)]}))
        partly = reference_prompt(unled, CAST, previz=None, ambient={"B": [(0.0, 7.5)]})
        self.assertIn("From 0.0 s to 7.5 s, <Subject 2> stands where they are, breathing, shifting their weight and glancing around.", partly)
        self.assertNotIn("through the whole shot", partly)
        self.assertNotIn("stands where they are", reference_prompt(unled, CAST, previz=None, ambient={}))

    def test_an_applied_take_with_a_body_directs_an_actor_with_an_ambient_performance(self):
        def taken(applied: bool, body: bool) -> dict:
            take = {"id": "take-1", "applied": applied, "span": {"startFrame": 0, "endFrame": 128}, "face": {},
                    **({"body": {"frames": []}} if body else {})}
            ambient = {"version": 1, "seed": 1, "energy": 0.5, "gaze": "auto"}
            return {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1", "motionSpans": [SCENE["revisions"][1]["motionSpans"][1]]}],
                    "subjects": [SCENE["subjects"][0], {**SCENE["subjects"][1], "ambient": ambient, "performanceTakes": [take]}]}
        self.assertNotIn("stands where they are", reference_prompt(taken(applied=True, body=True), CAST, previz=None))
        self.assertIn("<Subject 2> stands where they are through the whole shot,", reference_prompt(taken(applied=True, body=False), CAST, previz=None))
        self.assertIn("<Subject 2> stands where they are through the whole shot,", reference_prompt(taken(applied=False, body=True), CAST, previz=None))

    def test_the_gaze_of_an_ambient_performance_sets_what_the_actor_looks_at(self):
        def idle(gaze_a, gaze_b) -> dict:
            return {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1"}], "subjects": [
                {**SCENE["subjects"][0], "ambient": {"version": 1, "seed": 1, "energy": 0.5, "gaze": gaze_a}},
                {**SCENE["subjects"][1], "ambient": {"version": 1, "seed": 2, "energy": 0.5, "gaze": gaze_b}}]}
        self.assertIn("<Subject 1> and <Subject 2> stand where they are through the whole shot, breathing, shifting their weight and "
                      "glancing around now and then. ", reference_prompt(idle("auto", "auto"), CAST, previz=None))
        self.assertIn("<Subject 1> and <Subject 2> stand where they are through the whole shot, breathing and shifting their weight. ",
                      reference_prompt(idle("none", "none"), CAST, previz=None))
        watching = reference_prompt(idle("auto", {"subjectId": "inst_a"}), CAST, previz=None)
        self.assertIn("<Subject 1> stands where they are through the whole shot, breathing, shifting their weight and glancing around "
                      "now and then. <Subject 2> stands where they are through the whole shot, breathing, shifting their weight and "
                      "watching <Subject 1>. ", watching)
        self.assertIn("From 4.0 s to 8.0 s, <Subject 2> stands where they are, breathing, shifting their weight and watching <Subject 1>. ",
                      reference_prompt(idle("auto", {"subjectId": "inst_a"}), CAST, previz=None, ambient={"A": [(0.0, 8.0)], "B": [(4.0, 8.0)]}))
        self.assertIn("From 4.0 s to 8.0 s, <Subject 2> stands where they are, breathing and shifting their weight. ",
                      reference_prompt(idle("auto", "none"), CAST, previz=None, ambient={"A": [(0.0, 8.0)], "B": [(4.0, 8.0)]}))
        # A subject without a label cannot be named, so the actor glances around, as with `auto`.
        self.assertIn("<Subject 1> and <Subject 2> stand where they are through the whole shot, breathing, shifting their weight and "
                      "glancing around now and then. ", reference_prompt(idle({"subjectId": "inst_gone"}, "auto"), CAST, previz=None))
        alone = reference_prompt(idle({"subjectId": "inst_b"}, "auto"), [CAST[0], CAST[2]], previz=None)
        self.assertIn("<Subject 1> stands where they are through the whole shot, breathing, shifting their weight and glancing around "
                      "now and then. ", alone)

    def test_two_actors_who_stay_in_place_stay_in_place_together(self):
        unled = {**SCENE, "revisions": [SCENE["revisions"][0], {"id": "r1"}]}
        self.assertIn("<Subject 1> and <Subject 2> stay in place. ", reference_prompt(unled, CAST, previz=None))

    def test_a_hand_shake_layer_on_the_selected_take_makes_the_camera_handheld(self):
        def shot(handheld: dict | None) -> dict:
            takes = [{"id": "t0"}, {"id": "t1", **({"handheld": handheld} if handheld else {})}]
            return {**SCENE, "camera": {"selectedTakeId": "t1", "takes": takes}}
        self.assertIn("while the camera moves along a set path.", reference_prompt(shot(None), CAST, previz=None))
        self.assertIn("while a handheld camera carried by someone walking, bobbing slightly with each step, moves along a set path.",
                      reference_prompt(shot({"kind": "procedural", "profile": "walk", "seed": 1, "gain": 1}), CAST, previz=None))
        self.assertIn("while a handheld camera, with the sway and shake of the hands that hold it, moves along a set path.",
                      reference_prompt(shot({"kind": "recorded", "cutoffHz": 0.5, "gain": 1}), CAST, previz=None))
        self.assertIn("while the camera moves along a set path.",
                      reference_prompt(shot({"kind": "procedural", "profile": "run", "seed": 1, "gain": 0}), CAST, previz=None))
        unselected = {**SCENE, "camera": {"selectedTakeId": "t0", "takes": [{"id": "t0"}, {"id": "t1", "handheld": {"profile": "run", "gain": 1}}]}}
        self.assertIn("while the camera moves along a set path.", reference_prompt(unselected, CAST, previz=None))

    def test_a_phone_take_without_a_layer_carries_the_hands_that_held_it(self):
        def shot(source: str, handheld: dict | None = None, capture: str | None = "phone-1") -> dict:
            take = {"id": "t1", "source": source, **({"captureId": capture} if capture else {}), **({"handheld": handheld} if handheld else {})}
            return {**SCENE, "camera": {"selectedTakeId": "t1", "takes": [take]}}
        hands = "while a handheld camera, with the sway and shake of the hands that hold it, moves along a set path."
        self.assertIn(hands, reference_prompt(shot("record"), CAST, previz=None))
        self.assertEqual(reference_prompt(shot("record"), CAST, previz=None),
                         reference_prompt(shot("record", {"kind": "recorded", "cutoffHz": 0.5, "gain": 1}), CAST, previz=None))
        self.assertIn("while the camera moves along a set path.",
                      reference_prompt(shot("record", {"kind": "recorded", "cutoffHz": 0.5, "gain": 0}), CAST, previz=None))
        self.assertIn("while the camera moves along a set path.", reference_prompt(shot("manual", capture=None), CAST, previz=None))
        # A take recorded with the mouse in the viewport has no capture id and no hands.
        self.assertIn("while the camera moves along a set path.", reference_prompt(shot("record", capture=None), CAST, previz=None))

    def test_says_when_an_actor_shows_the_back(self):
        prompt = reference_prompt(SCENE, CAST, previz=None, back={"B": [(0.0, 3.5)]})
        self.assertIn("<Subject 2> has their back to the camera from 0.0 s to 3.5 s", prompt.splitlines()[3])
        self.assertIn("<Subject 2> has their back to the camera for the whole shot",
                      reference_prompt(SCENE, CAST, previz=None, back={"B": [(0.0, 8.0)]}))
        self.assertNotIn("back to the camera", reference_prompt(SCENE, CAST, previz=None))
        # Turned a little past side-on, the back is to the camera and the face is still in view.
        turned = reference_prompt(SCENE, CAST, previz=None, back={"B": [(5.0, 8.0, "left")], "A": [(0.0, 3.0, None)]})
        self.assertIn("<Subject 2> stands side-on to the camera from 5.0 s to 8.0 s, facing the left side of the picture: the camera sees their "
                      "face in profile.", turned)
        self.assertIn("<Subject 1> has their back to the camera from 0.0 s to 3.0 s", turned)

    def test_leaves_the_body_timing_to_a_pose_control(self):
        description = reference_prompt(SCENE, CAST, previz=None, back={"B": [(0.0, 8.0)]},
                                       delegated=frozenset({"body_timing"})).splitlines()[3]
        self.assertEqual(description, "detailed_description: [Shot 1] <Subject 1> is the woman in the teal t-shirt. "
                         "<Subject 2> is the man in the orange t-shirt. "
                         "<Subject 2> has their back to the camera for the whole shot: the camera sees the back of their head and body, "
                         "not their face. Arms, hands and fingers move naturally and the people shift their weight as real people do. "
                         "The scene stays inside <Subject 3>.")

    def test_leaves_the_camera_to_a_depth_control(self):
        prompt = reference_prompt(SCENE, CAST, previz=None, delegated=frozenset({"camera"}))
        self.assertTrue(prompt.splitlines()[1].endswith("move with natural, weighted body motion."))
        self.assertIn("From 0.0 s to 4.0 s, <Subject 1> stands in place", prompt)
        self.assertIn("while the camera moves along a set path.", reference_prompt(SCENE, CAST, previz=None))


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


BRIEF = {
    "beats": [{"from": 5, "to": 8, "en": "{B} slows down and does not look back", "subject": "B"}],
    "look": [{"craft": "light", "by": ["grade", "animation"], "en": "As {B} walks off, the light on {A} cools."}],
    "sound": [{"by": ["master"], "en": "The room tone drops out for one second as {B} stops."}],
    "lines": [{"subject": "A", "at": 1.5, "text": "잘 가.", "delivery": "quietly", "language": "Korean"}],
    "notes": [{"en": "{B} keeps his back to the camera from 2.0 s", "subject": "B"}],
}


class BriefTest(unittest.TestCase):
    MANIFEST = {"fps": 10, "width": 1000, "shotFps": 16, "shotDurationFrames": 128, "cameras": [{"seconds": 0, "people": []}]}

    def test_a_bundle_without_a_brief_keeps_the_prompt_it_had(self):
        self.assertEqual(joined(shot_parts(SCENE, self.MANIFEST, CAST, previz=None)), reference_prompt(SCENE, CAST, previz=None))

    def test_puts_each_decision_in_its_section_with_the_subjects_labels(self):
        lines = joined(shot_parts(SCENE, {**self.MANIFEST, "brief": BRIEF}, CAST, previz=None)).splitlines()
        section = dict(line.split(": ", 1) for line in lines)
        self.assertIn("From 5.0 s to 8.0 s, <Subject 2> slows down and does not look back.", section["detailed_description"])
        self.assertIn("As <Subject 2> walks off, the light on <Subject 1> cools.", section["detailed_description"])
        self.assertIn("At 1.5 s, <Subject 1> (S1) says quietly: <d>[Korean] 잘 가.</d>", section["detailed_description"])
        self.assertIn("as <Subject 2> stops.", section["overall_soundscape"])
        self.assertNotIn("no speech", section["overall_soundscape"])
        self.assertEqual(lines[-1], "Correction: <Subject 2> keeps his back to the camera from 2.0 s.")

    def test_a_head_the_scene_turns_is_a_look_in_the_words(self):
        cues = [{"startFrame": 24, "endFrame": 40, "at": {"subjectId": SCENE["subjects"][1]["id"]}}, {"startFrame": 112, "endFrame": 500, "at": "floor"},
                {"startFrame": 50, "endFrame": 60, "at": {"subjectId": "gone"}}]
        scene = {**SCENE, "time": {"fps": 16, "durationFrames": 128}, "subjects": [{**SCENE["subjects"][0], "gazeCues": cues}, *SCENE["subjects"][1:]]}
        prompt = reference_prompt(scene, CAST, previz=None)
        self.assertIn("From 1.5 s to 2.5 s, <Subject 1>'s head is turned to <Subject 2>, their eyes on them. "
                      "From 7.0 s to 8.0 s, <Subject 1>'s head is lowered, their eyes on the floor.", prompt)
        self.assertEqual(prompt.count("their eyes on"), 2)

    def test_a_beat_reads_on_from_its_seconds(self):
        beats = [{"from": 1, "to": 2, "en": text} for text in ("The shoulders of {B} rise.", "A long breath leaves {A}.", "{A} waits.")]
        prompt = joined(shot_parts(SCENE, {**self.MANIFEST, "brief": {**BRIEF, "beats": beats}}, CAST, previz=None))
        for said in ("the shoulders of <Subject 2> rise.", "a long breath leaves <Subject 1>.", "<Subject 1> waits."):
            self.assertIn(f"From 1.0 s to 2.0 s, {said}", prompt)

    def test_the_loops_correction_follows_the_notes(self):
        prompt = joined(shot_parts(SCENE, {**self.MANIFEST, "brief": BRIEF}, CAST, correction="{A}  waves\nonce.", previz=None))
        self.assertTrue(prompt.endswith("from 2.0 s. <Subject 1> waves once."))
        self.assertTrue(joined(shot_parts(SCENE, self.MANIFEST, CAST, correction="At 2 s B turns.", previz=None)).endswith("\nCorrection: At 2 s B turns."))

    def test_a_name_outside_the_cast_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "'C'"):
            shot_parts(SCENE, {**self.MANIFEST, "brief": {"beats": [{"from": 0, "to": 1, "en": "{C} enters"}]}}, CAST, previz=None)

    def test_every_sentence_has_a_known_owner(self):
        parts = shot_parts(SCENE, {**self.MANIFEST, "brief": BRIEF}, CAST, previz="layout")
        owned = {(name, owner) for name, said in parts.items() for owner, _ in said}
        self.assertLessEqual({owner for _, owner in owned}, set(OWNERS))
        self.assertLessEqual({("detailed_description", "director"), ("detailed_description", "grade"), ("detailed_description", "animation"),
                              ("detailed_description", "voice"), ("overall_soundscape", "master"), ("Correction", "cleanup")}, owned)

    def test_the_sheet_is_the_runners_prompt(self):
        cast = [{"subject": picture.subject, "file": picture.file, "description": picture.description} for picture in CAST]
        recipe = ["--tag", "r", "--video", "none", "--control", "depth:1.0", "--room-plate", "0", "--facing"]
        shown = sheet({"scene": SCENE, "manifest": {**self.MANIFEST, "brief": BRIEF}, "cast": cast, "recipe": recipe})
        self.assertEqual(shown["prompt"], joined(shot_parts(SCENE, {**self.MANIFEST, "brief": BRIEF}, CAST, facing=True, previz=None, room_picture="plate")))
        self.assertEqual(shown["sections"][-1], {"name": "Correction", "said": [{"owner": "cleanup", "text": "<Subject 2> keeps his back to the camera from 2.0 s."}]})

    def test_reads_nothing_from_a_bundle_without_one(self):
        self.assertEqual(read_brief({}), read_brief({"brief": {}}))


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

    def test_the_nose_past_the_ears_is_a_profile(self):
        for nose, side in ((470, "left"), (530, "right"), (505, None)):
            shot = manifest(["away"] * 20)
            for camera in shot["cameras"]:
                body = camera["people"][0]["body"]
                body[0], body[16], body[17] = ({"pixel": [x, 200]} for x in (nose, 490, 510))
            self.assertEqual(facing_spans(shot), {"b": [(0.0, 2.0, side)]})
        self.assertEqual(facing_spans(manifest(["away"] * 20)), {"b": [(0.0, 2.0, None)]})

    def test_a_side_on_frame_keeps_the_state_before_it(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["side"] * 10 + ["toward"] * 10)), {"b": [(0.0, 2.0)]})

    def test_a_short_flicker_is_not_a_turn(self):
        self.assertEqual(back_spans(manifest(["away"] * 10 + ["toward"] * 2 + ["away"] * 10)), {"b": [(0.0, 2.2)]})
        self.assertEqual(back_spans(manifest(["toward"] * 10 + ["away"] * 2 + ["toward"] * 10)), {"b": []})


class AmbientSpansTest(unittest.TestCase):
    def test_finds_where_an_ambient_performance_moves_each_actor(self):
        # 10 fps cameras over a 2 s shot: the last three are past the shot's end.
        directions = ["ambient"] * 6 + ["directed"] * 4 + ["ambient"] * 2 + ["still"] * 3 + ["ambient"] * 7 + ["directed"]
        cameras = [{"seconds": index / 10, "people": [{"persistentId": "a", "direction": "directed"},
                                                      {"persistentId": "b", "direction": direction}]}
                   for index, direction in enumerate(directions)]
        spans = ambient_spans({"fps": 10, "shotDurationFrames": 32, "shotFps": 16, "cameras": cameras})
        # The 0.2 s run from 1.0 s drops; the last run ends at the shot's end, not at the camera that ends it.
        self.assertEqual(spans, {"a": [], "b": [(0.0, 0.6), (1.5, 2.0)]})

    def test_a_person_without_a_direction_is_not_ambient(self):
        cameras = [{"seconds": index / 10, "people": [{"persistentId": "b"}]} for index in range(20)]
        self.assertEqual(ambient_spans({"fps": 10, "shotDurationFrames": 32, "shotFps": 16, "cameras": cameras}), {"b": []})


if __name__ == "__main__":
    unittest.main()
