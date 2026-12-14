import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

from h3_queue import Clip, generate_command, load, measure_commands, patched_camera_command

ARGS = ["--video", "none", "--control", "depth:1.0"]


class QueueTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.cast = self.dir / "cast.json"
        self.cast.write_text(json.dumps([{"subject": "A", "file": "a.png", "description": "a"},
                                         {"subject": "room", "file": "room.png", "description": "r"}]))
        self.metrics = self.dir / "metrics"
        self.metrics.mkdir()

    def queue(self, runs):
        path = self.dir / "queue.json"
        path.write_text(json.dumps({"recipes": {"R3s1": {"cast": str(self.cast), "args": ARGS}}, "runs": runs}))
        return path

    def clip(self, cast=None):
        return Clip("R3s1", "eval-h-cross", 1, cast or self.cast, tuple(ARGS))

    def test_each_seed_of_a_run_is_one_clip_named_like_the_runner(self):
        clips = load(self.queue([{"recipe": "R3s1", "shot": "eval-h-cross", "seeds": [0, 2]}]))
        self.assertEqual([clip.name for clip in clips], ["eval-h-cross-h3-R3s1-s0", "eval-h-cross-h3-R3s1-s2"])

    def test_a_run_with_an_undefined_recipe_is_refused(self):
        with self.assertRaises(ValueError):
            load(self.queue([{"recipe": "R9", "shot": "eval-h-cross", "seeds": [0]}]))

    def test_the_runner_gets_the_recipe_and_the_machine_options(self):
        command = generate_command(self.clip(), Path("B"), Path("R"), ["--comfy-dir", "/opt/runtimes/ComfyUI"])
        text = " ".join(command)
        self.assertIn("--seeds 1 --tag R3s1", text)
        self.assertIn(str(Path("B") / "eval-h-cross-h3-ref2va-conditions.tar"), text)
        self.assertTrue(text.endswith("--video none --control depth:1.0 --comfy-dir /opt/runtimes/ComfyUI"))

    def test_results_on_disk_are_not_measured_again(self):
        (self.metrics / "pose-eval-h-cross-h3-R3s1-s1.json").write_text("{}")
        outs = [out.name for out, _ in measure_commands(self.clip(), Path("B"), Path("R"), self.metrics, ("camera", "pose", "first"), [])]
        self.assertEqual(outs, ["cam-eval-h-cross-h3-R3s1-s1.json", "first-eval-h-cross-h3-R3s1-s1.json"])

    def test_the_first_frame_check_needs_a_room_picture(self):
        no_room = self.dir / "noroom.json"
        no_room.write_text(json.dumps([{"subject": "A", "file": "a.png", "description": "a"}]))
        outs = [out.name for out, _ in measure_commands(self.clip(no_room), Path("B"), Path("R"), self.metrics, ("first",), [])]
        self.assertEqual(outs, [])

    def test_a_clip_made_with_the_room_plate_is_checked_against_that_plate(self):
        bundles, runs = self.dir / "bundles", self.dir / "runs"
        bundles.mkdir()
        with tarfile.open(bundles / "eval-h-cross-h3-ref2va-conditions.tar", "w") as tar:
            for name, data in (("rgb_background/0000.png", b"frame 0"), ("rgb_background/0003.png", b"frame 3")):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                tar.addfile(member, io.BytesIO(data))
        clip = Clip("R2p", "eval-h-cross", 1, self.cast, (*ARGS, "--room-plate", "3"))
        [(out, command)] = measure_commands(clip, bundles, runs, self.metrics, ("first",), [])
        room = Path(command[command.index("--room") + 1])
        self.assertEqual(room.read_bytes(), b"frame 3")
        self.assertEqual(out.name, "first-eval-h-cross-h3-R2p-s1.json")
        [(_, photo)] = measure_commands(self.clip(), bundles, runs, self.metrics, ("first",), [])
        self.assertEqual(photo[photo.index("--room") + 1], "room.png")

    def test_the_patched_copy_is_measured_only_for_a_room_copy(self):
        first = self.metrics / "first-eval-h-cross-h3-R3s1-s1.json"
        first.write_text(json.dumps({"room_copy": False}))
        self.assertIsNone(patched_camera_command(self.clip(), Path("B"), Path("R"), self.metrics, []))
        first.write_text(json.dumps({"room_copy": True}))
        out, command = patched_camera_command(self.clip(), Path("B"), Path("R"), self.metrics, [])
        self.assertEqual(out.name, "cam-eval-h-cross-h3-R3s1f1-s1.json")
        self.assertIn("R3s1f1", command)


if __name__ == "__main__":
    unittest.main()
