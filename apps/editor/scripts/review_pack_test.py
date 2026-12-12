import contextlib
import csv
import io
import json
import re
import tempfile
import unittest
from pathlib import Path

import av
import numpy as np

from review_pack import RUBRIC, make, score

PROTOCOL = Path(__file__).resolve().parents[3] / "docs" / "phase0" / "02-evaluation-protocol.md"
RECIPES = ("lowbody", "midbody", "highbody")


def clip(folder: Path, shot: str, recipe: str, seed: int, frames: int = 6) -> Path:
    """A tiny mp4 tagged the way ComfyUI's SaveVideo tags one: the graph, recipe included, in the container."""
    path = folder / f"{shot}-h3-{recipe}-s{seed}.mp4"
    with av.open(str(path), "w", format="mp4", options={"movflags": "use_metadata_tags"}) as writer:
        writer.metadata["prompt"] = json.dumps({"tag": recipe, "shot": shot})
        writer.metadata["workflow"] = json.dumps({"nodes": [recipe]})
        stream = writer.add_stream("mpeg4", rate=8)
        stream.width, stream.height, stream.pix_fmt = 32, 32, "yuv420p"
        for index in range(frames):
            image = np.full((32, 32, 3), 40 * index, np.uint8)
            for packet in stream.encode(av.VideoFrame.from_ndarray(image, format="rgb24")):
                writer.mux(packet)
        for packet in stream.encode():
            writer.mux(packet)
    return path


def frame_count(path: Path) -> int:
    with av.open(str(path)) as reader:
        return sum(1 for _ in reader.decode(video=0))


def sheet_rows(pack: Path) -> list[dict]:
    with open(pack / "sheet.csv", newline="", encoding="utf-8-sig") as handle:
        return list(csv.DictReader(handle))


class ReviewPackTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "runs").mkdir()
        self.clips = [clip(self.root / "runs", shot, recipe, 0) for shot in ("shot-a", "shot-b") for recipe in RECIPES]

    def tearDown(self):
        self.temp.cleanup()

    def make(self, name: str, seed: int = 0, clips=None) -> tuple[Path, Path]:
        pack, key = self.root / name, self.root / f"{name}-key.json"
        with contextlib.redirect_stdout(io.StringIO()):
            make(clips or self.clips, pack, key, seed)
        return pack, key

    def codes(self, key: Path) -> dict[str, str]:
        return {Path(row["source"]).name: row["code"] for row in json.loads(key.read_text(encoding="utf-8"))["clips"]}

    def test_same_seed_gives_the_same_codes_and_sheet_whatever_the_argument_order(self):
        first_pack, first_key = self.make("first", seed=7)
        second_pack, second_key = self.make("second", seed=7, clips=list(reversed(self.clips)))
        self.assertEqual(self.codes(first_key), self.codes(second_key))
        self.assertEqual((first_pack / "sheet.csv").read_bytes(), (second_pack / "sheet.csv").read_bytes())
        _, other_key = self.make("other", seed=8)
        self.assertNotEqual(self.codes(first_key), self.codes(other_key))

    def test_the_pack_holds_only_coded_clips_and_the_sheet_and_names_no_recipe(self):
        for source in self.clips:
            self.assertIn(b"workflow", source.read_bytes(), "the fixture must carry the metadata the pack strips")
        pack, key = self.make("pack")
        codes = set(self.codes(key).values())
        self.assertEqual({path.name for path in pack.iterdir()}, {f"{code}.mp4" for code in codes} | {"sheet.csv"})
        for path in pack.iterdir():
            data = path.read_bytes()
            for term in (*RECIPES, "prompt", "workflow", "-h3-"):
                self.assertNotIn(term.encode(), data.lower(), f"{term} in {path.name}")
            self.assertNotIn("lowbody", path.name)
        self.assertEqual(len({path.stat().st_mtime for path in pack.iterdir()}), 1)

    def test_a_copy_keeps_every_frame_of_its_source(self):
        pack, key = self.make("pack")
        for source, code in self.codes(key).items():
            self.assertEqual(frame_count(pack / f"{code}.mp4"), frame_count(self.root / "runs" / source))

    def test_the_arms_of_a_shot_sit_together_in_an_order_the_recipe_does_not_set(self):
        rows = sheet_rows(self.make("pack")[0])
        self.assertEqual([row["shot"] for row in rows], ["shot-a"] * 3 + ["shot-b"] * 3)
        first_arms = set()
        for seed in range(30):
            pack, key = self.make(f"pack{seed}", seed=seed)
            recipe_of = {row["code"]: row["recipe"] for row in json.loads(key.read_text(encoding="utf-8"))["clips"]}
            first_arms.add(recipe_of[sheet_rows(pack)[0]["code"]])
        self.assertEqual(first_arms, set(RECIPES))

    def test_the_sheet_has_one_column_per_protocol_rubric_row(self):
        section = PROTOCOL.read_text(encoding="utf-8").split("## 8.")[1].split("\n## ")[0]
        protocol_items = re.findall(r"^\| ([^|]+?) \| (?!1 \|)(?!---)", section, re.MULTILINE)
        self.assertEqual(tuple(protocol_items), RUBRIC)
        header = list(sheet_rows(self.make("pack")[0])[0])
        self.assertEqual(header[2:2 + len(RUBRIC)], list(RUBRIC))

    def test_a_key_inside_the_pack_is_refused(self):
        with self.assertRaises(SystemExit):
            make(self.clips, self.root / "pack", self.root / "pack" / "key.json", 0)

    def fill(self, pack: Path, key: Path, reviewer: str, scores: dict[str, dict[str, str]]) -> Path:
        """scores: recipe -> item -> cell for shot-a; other rows stay blank."""
        arm = {row["code"]: (row["shot"], row["recipe"]) for row in json.loads(key.read_text(encoding="utf-8"))["clips"]}
        rows = sheet_rows(pack)
        for row in rows:
            shot, recipe = arm[row["code"]]
            if shot == "shot-a":
                row.update(scores.get(recipe, {}))
        path = self.root / f"{reviewer}.csv"
        with open(path, "w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
        return path

    def test_score_joins_several_reviewers_and_skips_blanks(self):
        pack, key = self.make("pack")
        alice = self.fill(pack, key, "alice", {"lowbody": {"자연스러움": "2", "포즈": "5", "태그": "카메라 드리프트"}, "highbody": {"자연스러움": "4"}})
        bob = self.fill(pack, key, "bob", {"lowbody": {"자연스러움": "1", "포즈": ""}, "highbody": {"자연스러움": "5"}})
        result = score(key, [alice, bob])
        self.assertEqual(result["cells"][("shot-a", "lowbody")]["자연스러움"], [2, 1])
        self.assertEqual(result["cells"][("shot-a", "lowbody")]["포즈"], [5])
        self.assertEqual(result["cells"][("shot-a", "highbody")]["자연스러움"], [4, 5])
        self.assertNotIn(("shot-a", "midbody"), result["cells"])
        self.assertNotIn(("shot-b", "lowbody"), result["cells"])
        self.assertEqual(result["tags"][("shot-a", "lowbody")], {"카메라 드리프트": 1})
        self.assertEqual(result["agreement"]["자연스러움"], (1.0, 2))
        self.assertEqual(result["agreement"]["포즈"], (None, 0))

    def test_a_score_off_the_scale_or_an_unknown_code_is_refused(self):
        pack, key = self.make("pack")
        with self.assertRaises(SystemExit):
            score(key, [self.fill(pack, key, "carol", {"lowbody": {"신원": "6"}})])
        with self.assertRaises(SystemExit):
            score(key, [self.fill(pack, key, "dave", {"lowbody": {"신원": "3.5"}})])
        path = self.fill(pack, key, "erin", {})
        path.write_text(path.read_text(encoding="utf-8-sig") + "ZZZZ,shot-a" + "," * (len(RUBRIC) + 1) + "\n", encoding="utf-8-sig")
        with self.assertRaises(SystemExit):
            score(key, [path])


if __name__ == "__main__":
    unittest.main()
