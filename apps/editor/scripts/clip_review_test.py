import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image

from camera_metrics import Bundle
from clip_review import (CHECKS, Asked, Case, Claude, ClaudeCode, ReviewError, brief, case_of, close_up, evidence, head_box, keep_best, loop, moments,
                         review, review_schema, reviewer_here, validate)

SCRIPTS = Path(__file__).resolve().parent
CAST = [{"subject": "A", "file": "", "description": "the woman in teal"},
        {"subject": "B", "file": "", "description": "the man in orange"},
        {"subject": "room", "file": "", "description": "a classroom"}]


def yaw(degrees: float) -> list[list[float]]:
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    return [[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]]


def keypoints(x: float) -> list[dict]:
    return [{"pixel": [x + k, 10.0 + k], "world": [0, 0, 0], "depth": 1, "visible": True} for k in range(3)]


def manifest(frames: int, turn_at: int | None = None, run_at: int | None = None) -> dict:
    """Cameras that hold still except one sharp turn, and one person who stands except one jump."""
    angles = np.cumsum([5.0 if index == turn_at else 0.0 for index in range(frames)])
    return {"fps": 24, "shotId": "eval-e-move", "cameras": [
        {"c2w": yaw(float(angles[index])), "people": [{"persistentId": "inst_b", "body": keypoints(30.0 if run_at and index >= run_at else 0.0)}]}
        for index in range(frames)]}


class EvidenceTest(unittest.TestCase):
    def test_eight_spread_frames_then_the_turn_the_run_and_the_edit(self):
        mask = np.zeros(107)
        mask[60] = 0.3
        chosen = evidence(manifest(107, turn_at=40, run_at=75), 107, mask, {"inst_b": "B"})
        self.assertEqual(chosen["frames"], sorted({0, 15, 30, 45, 61, 76, 91, 106, 40, 75, 60}))
        self.assertEqual(chosen["reasons"]["40"], ["camera turns fastest"])
        self.assertEqual(chosen["reasons"]["75"], ["B moves fastest"])
        self.assertEqual(chosen["reasons"]["60"], ["edited region largest"])
        self.assertEqual(evidence(manifest(107, turn_at=40, run_at=75), 107, mask, {"inst_b": "B"}), chosen)

    def test_a_still_shot_gets_the_spread_frames_only(self):
        self.assertEqual(evidence(manifest(20), 20)["frames"], [0, 3, 5, 8, 11, 14, 16, 19])


class ValidateTest(unittest.TestCase):
    case = Case(shot="s", fps=24, cast=CAST)
    passing = {name: "PASS" for name in CHECKS}

    def defect(self, **change):
        return {"video_frame": 0, "proxy_frame": 0, "subject": "B", "error_type": "facing_flip", "check": "performance",
                "reason": "B faces the camera where the proxy shows his back.", **change}

    def test_a_pass_names_no_defect_and_a_rework_names_its_failed_checks(self):
        validate({"verdict": "PASS", "checks": self.passing, "defects": []}, self.case, [0, 5])
        failing = {**self.passing, "performance": "REWORK"}
        validate({"verdict": "REWORK", "checks": failing, "defects": [self.defect()]}, self.case, [0, 5])

    def test_an_inconsistent_verdict_is_a_failed_review(self):
        failing = {**self.passing, "performance": "REWORK"}
        bad = [
            {"verdict": "PASS", "checks": self.passing, "defects": [self.defect()]},
            {"verdict": "REWORK", "checks": failing, "defects": []},
            {"verdict": "REWORK", "checks": failing, "defects": [self.defect(video_frame=3)]},
            {"verdict": "REWORK", "checks": failing, "defects": [self.defect(check="camera")]},
            {"verdict": "REWORK", "checks": {**failing, "camera": "REWORK"}, "defects": [self.defect()]},
            {"verdict": "REWORK", "checks": {"camera": "PASS"}, "defects": [self.defect()]},
        ]
        for result in bad:
            with self.subTest(result=result), self.assertRaises(ReviewError):
                validate(result, self.case, [0, 5])

    def test_an_edit_adds_the_blend_check(self):
        self.assertIn("edit_blend", Case(shot="s", fps=24, cast=CAST, edited=("B",)).checks)
        self.assertNotIn("edit_blend", self.case.checks)


def body(neck: tuple[float, float], trunk: float) -> list[dict]:
    points = [{"pixel": [neck[0], neck[1]]} for _ in range(18)]
    for hip in (8, 11):
        points[hip] = {"pixel": [neck[0], neck[1] + trunk]}
    return points


class DirectionTest(unittest.TestCase):
    """A clip may follow the proxy and still miss what the director wrote."""

    smile = Asked("{A}'s smile fades away.", "A", (0.5, 0.9))
    look = Asked("A strip of moonlight lies on the floor.")
    case = Case(shot="s", fps=24, cast=CAST, asked=(smile, look))

    def test_a_beat_is_seen_at_its_first_middle_and_last_frame(self):
        self.assertEqual(moments(self.smile, 200, 24), [12, 16, 21])
        self.assertEqual(moments(Asked("x", "A", (7.4, 8)), 191, 24), [178, 184, 190])
        self.assertEqual(moments(Asked("x", "A", (9, 10)), 100, 24), [99])

    def test_the_square_is_around_the_head_and_chest_where_the_scene_says(self):
        self.assertEqual(head_box({"body": body((600, 300), 100)}, (1344, 768)), (490, 162, 710, 382))
        self.assertEqual(head_box({"body": body((10, 300), 100)}, (1344, 768))[0], 0)
        self.assertIsNone(head_box({"body": [None] * 18}, (1344, 768)))
        self.assertIsNone(head_box(None, (1344, 768)))

    def test_the_check_exists_only_when_the_director_asked_for_something(self):
        self.assertNotIn("direction", Case(shot="s", fps=24, cast=CAST).checks)
        self.assertNotIn("asked", review_schema(Case(shot="s", fps=24, cast=CAST), [0])["properties"]["defects"]["items"]["properties"])
        text = brief(self.case, [0])
        self.assertIn("0. 0.5 to 0.9 s: A's smile fades away.", text)
        self.assertIn("1. Look: A strip of moonlight", text)
        self.assertIn("direction_missed", text)

    def test_a_direction_defect_names_its_line_and_no_other_does(self):
        checks = {name: "PASS" for name in self.case.checks}
        defect = {"video_frame": 12, "proxy_frame": None, "subject": "A", "error_type": "direction_missed", "check": "direction", "asked": 0, "reason": "A still smiles."}
        failing = lambda check, **change: {"verdict": "REWORK", "checks": {**checks, check: "REWORK"}, "defects": [{**defect, "check": check, **change}]}
        validate(failing("direction"), self.case, [12])
        for bad in (failing("direction", asked=None), failing("direction", asked=2), failing("performance", asked=0)):
            with self.subTest(bad=bad), self.assertRaises(ReviewError):
                validate(bad, self.case, [12])

    def test_the_reviewer_sees_the_close_up_and_the_defect_carries_the_line(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "rgb").mkdir()
            for index in range(24):
                Image.fromarray(np.full((96, 160, 3), index * 10, np.uint8)).save(root / "rgb" / f"{index:04d}.png")
            people = [{"persistentId": "inst_a", "body": body((80, 50), 20)}]
            decided = {"beats": [{"from": 0.5, "to": 0.9, "en": self.smile.text, "subject": "A"}], "look": [{"craft": "light", "by": ["grade"], "en": self.look.text}]}
            (root / "manifest.json").write_text(json.dumps({"fps": 24, "shotId": "s", "width": 160, "height": 96, "brief": decided, "cameras": [{"people": people}] * 24}))
            (root / "scene.json").write_text(json.dumps({"subjects": [{"id": "inst_a", "name": "A"}]}))
            picture = root / "a.png"
            Image.new("RGB", (16, 24)).save(picture)
            (root / "cast.json").write_text(json.dumps([{**CAST[0], "file": str(picture)}]))
            case = case_of(root, root / "cast.json", None)
            self.assertEqual(case.asked, (self.smile, self.look))

            clip = np.zeros((24, 192, 320, 3), np.uint8)  # the clip is twice the proxy's size
            clip[21, 60:140, 120:200] = 255  # A's face at the end of the beat, in the clip's pixels
            view = close_up(clip, Bundle(root), case.asked[0], "inst_a", 24)
            self.assertEqual(view.frames, (12, 16, 21))
            top = np.asarray(view.image)[18:378]
            self.assertLess(top[:, :720].mean(), 5)
            self.assertGreater(top[:, 720:].mean(), 120)

            asked = []
            def answer(_, content, schema):
                asked.append(content)
                if "verdict" not in schema["properties"]:
                    return {"notes": [{"defect": 0, "en": "At 0.9 s {A} closes her mouth and looks at the floor.", "ko": "A가 입을 닫고 바닥을 본다.",
                                       "look": {"at": "floor", "from": 0.5, "to": 0.9}}]}
                self.assertIn(21, schema["properties"]["defects"]["items"]["properties"]["video_frame"]["enum"])
                return {"verdict": "REWORK", "summary": "", "checks": {**{name: "PASS" for name in case.checks}, "direction": "REWORK"},
                        "defects": [{"video_frame": 21, "proxy_frame": None, "subject": "A", "error_type": "direction_missed", "check": "direction", "asked": 0, "reason": "She still smiles."}]}
            reviewer = Claude(client=object())
            with mock.patch.object(reviewer, "_json", answer), mock.patch("clip_review.read_frames", return_value=clip):
                verdict, views = review(reviewer, case, Bundle(root), root / "clip.mp4")
                [note] = reviewer.propose(case, verdict, views)
            self.assertEqual(verdict["defects"][0]["about"], self.smile.text)
            self.assertNotIn("asked", verdict["defects"][0])
            self.assertTrue(any("Close-up of A at frames [12, 16, 21]" in block.get("text", "") for block in asked[0]))
            self.assertIn("The director's line: A's smile fades away.", asked[1][-1]["text"])
            self.assertEqual((note["check"], note["seconds"], note["look"]), ("direction", 0.88, {"at": "floor", "from": 0.5, "to": 0.9}))


class KeepBestTest(unittest.TestCase):
    def test_the_first_pass_else_the_fewest_failed_checks_latest_on_a_tie(self):
        rework = lambda n: {"verdict": "REWORK", "checks": {f"c{i}": "REWORK" for i in range(n)}}
        self.assertEqual(keep_best([{"attempt": 1, "review": rework(1)}, {"attempt": 2, "review": {"verdict": "PASS", "checks": {}}}])["attempt"], 2)
        self.assertEqual(keep_best([{"attempt": 1, "review": rework(1)}, {"attempt": 2, "review": rework(2)}])["attempt"], 1)
        self.assertEqual(keep_best([{"attempt": 1, "review": rework(1)}, {"attempt": 2, "review": rework(1)}])["attempt"], 2)
        self.assertEqual(keep_best([{"attempt": 1, "error": "x"}])["attempt"], 1)


class FakeClaude(BaseHTTPRequestHandler):
    """The Messages API, enough for the loop: a REWORK first, then a PASS; a correction when asked for one."""

    requests: list = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        FakeClaude.requests.append({"path": self.path, "beta": self.headers.get("anthropic-beta"), "body": body})
        properties = body["output_config"]["format"]["schema"]["properties"]
        if "verdict" in properties:
            frames = properties["defects"]["items"]["properties"]["video_frame"]["enum"]
            checks = {name: "PASS" for name in properties["checks"]["required"]}
            reviews = sum("verdict" in r["body"]["output_config"]["format"]["schema"]["properties"] for r in FakeClaude.requests)
            answer = ({"verdict": "REWORK", "summary": "B faces the wrong way.", "checks": {**checks, "performance": "REWORK"},
                       "defects": [{"video_frame": frames[2], "proxy_frame": frames[2], "subject": "B", "error_type": "facing_flip",
                                    "check": "performance", "reason": "B faces the camera; the proxy shows his back."}]}
                      if reviews == 1 else {"verdict": "PASS", "summary": "Follows the proxy.", "checks": checks, "defects": []})
        else:
            answer = {"notes": [{"defect": 0, "en": "From 0.20 s, {B} keeps his back to the camera while he walks past {the desk}.",
                                 "ko": "0.2초부터 B가 등을 보이고 걷는다."}]}
        data = json.dumps({"id": "msg_1", "type": "message", "role": "assistant", "model": body["model"],
                           "content": [{"type": "text", "text": json.dumps(answer)}], "stop_reason": "end_turn",
                           "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


GENERATOR = f"""
import json, sys
sys.path.insert(0, {str(SCRIPTS)!r})
import numpy as np
from camera_metrics import Bundle
from run_h3_ref2va import write_mp4
args = sys.argv[1:]
bundle, out = Bundle(__import__("pathlib").Path(args[args.index("--bundle") + 1])), args[args.index("--out") + 1]
frames = np.stack([bundle.image("rgb", i) for i in range(len(bundle.manifest["cameras"]))])
write_mp4(__import__("pathlib").Path(out), frames, 24)
correction = args[args.index("--correction") + 1] if "--correction" in args else None
open(out[:-4] + ".json", "w").write(json.dumps({{"correction": correction}}))
"""


class ClaudeCodeTest(unittest.TestCase):
    def test_asks_the_signed_in_claude_with_the_pictures_and_no_tools(self):
        answer = {"notes": []}
        lines = [{"type": "system"}, {"type": "result", "is_error": False, "structured_output": answer}]
        done = subprocess.CompletedProcess([], 0, "\n".join(json.dumps(line) for line in lines), "")
        with mock.patch("clip_review.subprocess.run", return_value=done) as run, mock.patch.dict(os.environ, {"LAB_CLAUDE": "code", "CLAUDECODE": "1"}):
            self.assertEqual(reviewer_here()._json("system", [{"type": "text", "text": "hi"}], {"type": "object"}), answer)
        command = run.call_args.args[0]
        self.assertEqual(command[command.index("--tools") + 1], "")
        self.assertEqual(json.loads(run.call_args.kwargs["input"])["message"]["content"], [{"type": "text", "text": "hi"}])
        self.assertNotIn("CLAUDECODE", run.call_args.kwargs["env"])

    def test_an_error_is_a_failed_review(self):
        done = subprocess.CompletedProcess([], 1, json.dumps({"type": "result", "is_error": True, "result": "Not logged in"}), "")
        with mock.patch("clip_review.subprocess.run", return_value=done), self.assertRaisesRegex(ReviewError, "Not logged in"):
            ClaudeCode()._json("system", [], {})


class LoopTest(unittest.TestCase):
    def test_a_rework_comes_back_as_a_correction_and_the_passing_attempt_is_kept(self):
        server = HTTPServer(("127.0.0.1", 0), FakeClaude)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        FakeClaude.requests = []
        try:
            with tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                bundle = root / "bundle"
                (bundle / "rgb").mkdir(parents=True)
                for index in range(22):
                    Image.fromarray(np.full((36, 64, 3), index * 10, np.uint8)).save(bundle / "rgb" / f"{index:04d}.png")
                (bundle / "manifest.json").write_text(json.dumps(manifest(22, turn_at=10)))
                (bundle / "scene.json").write_text(json.dumps({"subjects": [{"id": "inst_b", "name": "B"}]}))
                cast = []
                for entry in CAST:
                    picture = root / f"{entry['subject']}.png"
                    Image.new("RGB", (16, 24), (200, 100, 50)).save(picture)
                    cast.append({**entry, "file": str(picture)})
                (root / "generator.py").write_text(GENERATOR)
                clip, record = root / "job" / "clip.mp4", root / "job" / "clip.json"
                clip.parent.mkdir()
                import anthropic

                reviewer = Claude(client=anthropic.Anthropic(api_key="test", base_url=f"http://127.0.0.1:{server.server_port}"))
                command = [sys.executable, str(root / "generator.py"), "--bundle", str(bundle), "--out", str(clip)]
                result = loop(reviewer, Case(shot="eval-e-move", fps=24, cast=cast), bundle, clip, command, 3,
                              root / "job" / "review.json", keep=[record])

                self.assertEqual([a["review"]["verdict"] for a in result["attempts"]], ["REWORK", "PASS"])
                self.assertEqual(result["kept"], 2)
                self.assertEqual(result["verdict"], "PASS")
                correction = result["attempts"][0]["next_correction"]
                # A name that is not in the cast loses its braces, because the generator would refuse it.
                self.assertEqual(correction, "From 0.20 s, {B} keeps his back to the camera while he walks past the desk.")
                [note] = result["attempts"][0]["notes"]
                self.assertEqual((note["subject"], note["check"], note["ko"]), ("B", "performance", "0.2초부터 B가 등을 보이고 걷는다."))
                self.assertEqual(result["attempts"][1]["correction"], correction)
                self.assertEqual(json.loads(record.read_text())["correction"], correction)
                self.assertEqual(json.loads((root / "job" / "review.json").read_text(encoding="utf-8"))["kept"], 2)
                self.assertEqual(result["attempts"][0]["review"]["reasons"]["10"], ["camera turns fastest"])

                # The command line, as the lab server runs it: the generator's options after `--` stay its own.
                done = subprocess.run([sys.executable, str(SCRIPTS / "clip_review.py"), "loop", "--bundle", str(bundle), "--clip", str(clip),
                                       "--cast", str(root / "cast.json"), "--out", str(root / "job" / "cli.json"), "--attempts", "1",
                                       "--keep", str(record), "--", *command],
                                      env={**os.environ, "ANTHROPIC_API_KEY": "test", "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}"},
                                      capture_output=True, text=True, input=None, cwd=root,
                                      check=False) if (root / "cast.json").write_text(json.dumps(cast)) else None
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(json.loads((root / "job" / "cli.json").read_text())["verdict"], "PASS")

                review, propose = FakeClaude.requests[:2]
                self.assertEqual(review["path"], "/v1/messages")
                self.assertEqual(review["body"]["model"], "claude-opus-5-5")
                self.assertEqual(review["body"]["fallbacks"], "default")
                self.assertIn("server-side-fallback-2026-07-01", review["beta"])
                self.assertEqual(review["body"]["thinking"], {"type": "adaptive"})
                content = review["body"]["messages"][0]["content"]
                images = [block for block in content if block["type"] == "image"]
                self.assertEqual(len(images), 2 + 9)  # two cast pictures and eight spread frames plus the turn
                self.assertIn("generated LEFT, proxy RIGHT", content[4]["text"])
                self.assertIn("Checks (answer each PASS or REWORK)", content[-1]["text"])
                self.assertIn("B faces the camera", propose["body"]["messages"][0]["content"][-1]["text"])
                self.assertEqual(len([b for b in propose["body"]["messages"][0]["content"] if b["type"] == "image"]), 1)
        finally:
            server.shutdown()
            server.server_close()

    def test_a_failed_review_keeps_the_clip_and_says_so(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            clip = root / "clip.mp4"
            command = [sys.executable, "-c", f"open({str(clip)!r}, 'wb').write(b'not a video')"]

            bundle = root / "b"
            bundle.mkdir()
            (bundle / "manifest.json").write_text(json.dumps({"fps": 24, "cameras": []}))
            with mock.patch("clip_review.review", side_effect=ReviewError("Claude가 503으로 답했습니다.")):
                result = loop(Claude(client=object()), Case(shot="s", fps=24, cast=CAST), bundle, clip, command, 2, root / "review.json")
            self.assertEqual(result["kept"], 1)
            self.assertIsNone(result["verdict"])
            self.assertIn("503", result["error"])
            self.assertTrue(clip.exists())


if __name__ == "__main__":
    unittest.main()
