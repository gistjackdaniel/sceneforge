import json
import sys
import tempfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from PIL import Image

from h3_prompt import read_brief
from api_render import (KlingO1Edit, MuseVideo2, cover, from_backend, muse_ratio, prompt, read_mp4, references, render, retime,
                        to_backend, write_mp4)
from camera_metrics import Bundle

CAST = [
    {"subject": "A", "file": "a.png", "description": "the woman in teal"},
    {"subject": "B", "file": "b.png", "description": "the man in orange"},
    {"subject": "B", "file": "b-back.png", "description": "the man in orange", "view": "back"},
    {"subject": "room", "file": "room.png", "description": "a wooden classroom"},
]


def gradient(width: int, height: int) -> np.ndarray:
    x = np.linspace(0, 255, width)[None, :, None]
    y = np.linspace(0, 255, height)[:, None, None]
    return np.broadcast_to(np.concatenate([np.broadcast_to(x, (height, width, 1)), np.broadcast_to(y, (height, width, 1)),
                                           np.full((height, width, 1), 90.0)], -1), (height, width, 3)).astype(np.uint8)


def write_bundle(root: Path, frames: int, size: tuple[int, int], fps: int = 24) -> Bundle:
    (root / "rgb").mkdir(parents=True)
    for index in range(frames):
        frame = gradient(*size).copy()
        frame[:8, :8] = (index * 2) % 256  # a frame counter in the corner
        Image.fromarray(frame).save(root / "rgb" / f"{index:04d}.png")
    (root / "manifest.json").write_text(json.dumps({"fps": fps, "width": size[0], "height": size[1], "cameras": [{} for _ in range(frames)]}))
    return Bundle(root)


class GeometryTest(unittest.TestCase):
    def test_muse_takes_the_bundle_frame_as_16_9_and_gives_it_back_in_place(self):
        self.assertEqual(muse_ratio(1344, 768), "16:9")
        placement = cover((1344, 768), (1280, 720))
        self.assertEqual((placement.width, placement.height), (1280, 720))
        frame = gradient(1344, 768)[None]
        sent = to_backend(frame, placement)
        self.assertEqual(sent.shape, (1, 720, 1280, 3))
        back = from_backend(sent, placement, (1344, 768))
        self.assertEqual(back.shape, frame.shape)
        # Away from the cropped margins the round trip keeps the picture, up to resampling.
        self.assertLess(np.abs(back[0, 40:-40, 40:-40].astype(int) - frame[0, 40:-40, 40:-40]).mean(), 2.0)

    def test_retime_keeps_the_count_and_holds_the_last_frame(self):
        frames = np.arange(10)[:, None, None, None].repeat(2, 1)
        self.assertEqual(retime(frames, 24, 24, 10)[:, 0, 0, 0].tolist(), list(range(10)))
        self.assertEqual(retime(frames, 24, 12, 5)[:, 0, 0, 0].tolist(), [0, 2, 4, 6, 8])
        self.assertEqual(retime(frames, 24, 24, 12)[-1, 0, 0, 0], 9)


class PromptTest(unittest.TestCase):
    def test_actors_come_first_and_the_room_stays_within_the_limit(self):
        self.assertEqual([entry["file"] for entry in references(CAST, 20)], ["a.png", "b.png", "b-back.png", "room.png"])
        self.assertEqual([entry["file"] for entry in references(CAST, 3)], ["a.png", "b.png", "room.png"])

    def test_the_prompt_names_each_picture_by_its_tag(self):
        text = prompt(references(CAST, 20), "@Video1", "@Video1's")
        self.assertIn("Restyle @Video1", text)
        self.assertIn("A is the woman in teal, who looks as in @Image1; where A is and how they move follow @Video1.", text)
        self.assertIn("@Video1's flat colours, plain shapes and mannequin bodies are placeholders", text)
        self.assertIn("seen from the back", text)
        self.assertIn("as in @Image4", text)
        self.assertNotIn("Correction:", text)

    def test_a_correction_ends_the_prompt_on_one_line(self):
        text = prompt(references(CAST, 20), "the input video", "its", "At 2.0 s {B}  faces\nthe camera.",
                      read_brief({"brief": {"beats": [{"from": 1, "to": 2, "en": "{A} hesitates"}], "notes": [{"en": "{A} smiles."}],
                                            "look": [{"by": ["grade"], "en": "Cold window light."}]}}))
        self.assertIn("From 1.0 s to 2.0 s, A hesitates. Cold window light. Correction: A smiles. At 2.0 s", text)
        self.assertTrue(text.endswith("Correction: A smiles. At 2.0 s B faces the camera."))
        self.assertIn("Its flat colours", text)


class FakeMuse(BaseHTTPRequestHandler):
    """Meta Model API's files and videos endpoints, enough for one render. The clip it returns is `clip`."""

    clip: bytes = b""
    seen: list = []
    polls = 0

    def log_message(self, *args):
        pass

    def reply(self, code: int, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        FakeMuse.seen.append((self.path, self.headers["Authorization"], self.headers["Content-Type"], body))
        if self.path == "/v1/files":
            return self.reply(200, {"id": f"file-{len(FakeMuse.seen)}", "status": "uploaded"})
        if self.path == "/v1/videos":
            return self.reply(200, {"id": "video-1", "status": "queued"})
        self.reply(404, {"error": "no"})

    def do_GET(self):
        if self.path == "/v1/videos/video-1":
            FakeMuse.polls += 1
            return self.reply(200, {"id": "video-1", "status": "completed" if FakeMuse.polls > 1 else "in_progress"})
        if self.path == "/v1/videos/video-1/content":
            return self.reply(200, FakeMuse.clip, "video/mp4")
        self.reply(404, {"error": "no"})


class MuseRenderTest(unittest.TestCase):
    def test_a_render_uploads_the_preview_and_pictures_and_fits_the_clip_back_to_the_bundle(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle = write_bundle(root / "bundle", frames=96, size=(336, 192))
            cast = [dict(entry, file=str(root / entry["file"])) for entry in CAST[:2] + CAST[3:]]
            for entry in cast:
                Image.fromarray(gradient(64, 64)).save(entry["file"])
            # What Muse sends back: 5 s (it rounds the duration up) of 24 fps 1280x720.
            write_mp4(root / "returned.mp4", np.repeat(gradient(1280, 720)[None], 120, 0), 24)
            FakeMuse.clip, FakeMuse.seen, FakeMuse.polls = (root / "returned.mp4").read_bytes(), [], 0
            server = ThreadingHTTPServer(("127.0.0.1", 0), FakeMuse)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                backend = MuseVideo2(base=f"http://127.0.0.1:{server.server_port}/v1", key="test-key", poll_seconds=0)
                record = render(backend, bundle, cast, root / "out" / "clip.mp4")
            finally:
                server.shutdown()
                server.server_close()
            clip, fps = read_mp4(root / "out" / "clip.mp4")
            self.assertEqual(clip.shape, (96, 192, 336, 3))
            self.assertEqual(fps, 24)
            self.assertEqual(record["request_id"], "video-1")
            self.assertEqual(record["returned_frames"], 120)
            uploads = [entry for entry in FakeMuse.seen if entry[0] == "/v1/files"]
            self.assertEqual(len(uploads), 4)  # the preview and three pictures
            self.assertTrue(all(entry[1] == "Bearer test-key" for entry in FakeMuse.seen))
            self.assertIn(b'name="purpose"\r\n\r\nuser_data', uploads[0][3])
            created = json.loads(next(entry for entry in FakeMuse.seen if entry[0] == "/v1/videos")[3])
            self.assertEqual(created["model"], "muse-video-2.0")
            self.assertEqual((created["duration"], created["ratio"], created["resolution"]), (4, "16:9", "720p"))
            self.assertEqual(created["reference_videos"], [{"file_id": "file-1"}])
            self.assertEqual(len(created["reference_images"]), 3)
            self.assertTrue((root / "out" / "clip.json").exists())
            sent, sent_fps = read_mp4(root / "out" / "clip-driving.mp4")
            self.assertEqual((sent.shape[1:3], sent_fps, len(sent)), ((720, 1280), 24, 96))

    def test_a_shot_muse_cannot_take_stops_before_any_upload(self):
        with tempfile.TemporaryDirectory() as folder:
            bundle = write_bundle(Path(folder) / "bundle", frames=48, size=(64, 36))
            with self.assertRaisesRegex(Exception, "4–30"):
                render(MuseVideo2(base="http://127.0.0.1:9", key="k"), bundle, [], Path(folder) / "clip.mp4")

    def test_without_a_key_it_says_so(self):
        self.assertIn("META_API_KEY", MuseVideo2(key="").unavailable())


class KlingRenderTest(unittest.TestCase):
    def test_a_render_goes_through_fal_with_at_most_four_pictures(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle = write_bundle(root / "bundle", frames=72, size=(320, 180))
            write_mp4(root / "returned.mp4", np.repeat(gradient(320, 180)[None], 72, 0), 24)
            calls = {}
            fal = types.ModuleType("fal_client")
            fal.upload_file = lambda path: f"https://fal.media/{Path(path).name}"

            def subscribe(model, arguments):
                calls["model"], calls["arguments"] = model, arguments
                return {"video": {"url": (root / "returned.mp4").as_uri()}, "request_id": "req-1"}

            fal.subscribe = subscribe
            sys.modules["fal_client"] = fal
            try:
                cast = CAST + [{"subject": "C", "file": "c.png", "description": "a child"}]
                record = render(KlingO1Edit(), bundle, cast, root / "clip.mp4")
            finally:
                del sys.modules["fal_client"]
            self.assertEqual(calls["model"], "fal-ai/kling-video/o1/video-to-video/edit")
            self.assertEqual(len(calls["arguments"]["image_urls"]), 4)
            self.assertEqual(calls["arguments"]["image_urls"][-1], "https://fal.media/room.png")
            self.assertTrue(calls["arguments"]["video_url"].endswith("clip-driving.mp4"))
            self.assertEqual(record["request_id"], "req-1")
            self.assertEqual(read_mp4(root / "clip.mp4")[0].shape, (72, 180, 320, 3))

    def test_kling_keeps_a_bundle_that_fits_its_sides_at_its_size(self):
        placement = KlingO1Edit().placement(1344, 768)
        self.assertEqual((placement.width, placement.height, placement.scale), (1344, 768, 1.0))


if __name__ == "__main__":
    unittest.main()
