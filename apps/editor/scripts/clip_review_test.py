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
from clip_review import CHECKS, Case, Claude, ReviewError, evidence, keep_best, loop, validate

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
            answer = {"feedback": "From 0.20 s, B keeps his back to the camera while he walks to the left of the frame."}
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
                self.assertEqual(result["attempts"][1]["correction"], correction)
                self.assertEqual(json.loads(record.read_text())["correction"], correction)
                self.assertEqual(json.loads((root / "job" / "review.json").read_text())["kept"], 2)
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
