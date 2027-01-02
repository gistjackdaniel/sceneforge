"""python -m unittest gnm_head_test. Needs numpy only: the head here is made up, not GNM's."""
import json
import struct
import unittest

import numpy as np

from gnm_head import CHANNELS, glb, head

SHAPES = sorted({shape for shapes in CHANNELS.values() for shape in shapes})
LEFT_EYE = np.array([0.03, 0.30, 0.10])
SKIN, IRIS, CORNEA = 0, 3, 6  # One vertex of each part of the made-up head.


def made_up_model(shapes: list[str] = SHAPES) -> dict[str, np.ndarray]:
    """Three triangles: skin, the left eye's interior in front of its joint, and the cornea over it. Shape i moves the skin by i + 1 mm along x."""
    vertices = np.array([[0, 0.2, 0.1], [0.01, 0.2, 0.1], [0, 0.21, 0.1],
                         LEFT_EYE + [0, 0, 0.013], LEFT_EYE + [0.004, 0, 0.012], LEFT_EYE + [0, 0.004, 0.012],
                         LEFT_EYE + [0, 0, 0.016], LEFT_EYE + [0.004, 0, 0.015], LEFT_EYE + [0, 0.004, 0.015]], dtype=np.float32)
    basis = np.zeros((len(shapes), len(vertices), 3), np.float32)
    basis[:, SKIN, 0] = (np.arange(len(shapes)) + 1) * 1e-3
    groups = {"left_eye": [3, 4, 5, 6, 7, 8], "right_eye": [], "eye_exteriors": [6, 7, 8], "irises": [IRIS], "pupils": []}
    membership = np.zeros((len(groups), len(vertices)), np.float32)
    for row, members in enumerate(groups.values()):
        membership[row, members] = 1
    return {"expression_names": np.array(shapes), "template_vertex_positions": vertices, "expression_basis": basis,
            "joint_names": np.array(["neck", "head", "left_eye", "right_eye"]),
            "template_joint_positions": np.array([[0, 0.13, 0], [0, 0.21, 0.02], LEFT_EYE, LEFT_EYE * [-1, 1, 1]], dtype=np.float32),
            "vertex_group_names": np.array(list(groups)), "vertex_groups": membership,
            "triangles": np.array([[0, 1, 2], [3, 4, 5], [6, 7, 8]], dtype=np.int32)}


def parts(data: bytes) -> tuple[dict, bytes]:
    """The JSON document and the binary buffer of a GLB."""
    magic, version, length = struct.unpack_from("<4sII", data)
    assert (magic, version, length) == (b"glTF", 2, len(data))
    json_length = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20:20 + json_length]), data[28 + json_length:]


def values(document: dict, buffer: bytes, accessor: int) -> np.ndarray:
    """An accessor's (count, 3) float values, with its sparse entries filled in."""
    entry = document["accessors"][accessor]

    def read(view: int, dtype, columns: int, count: int) -> np.ndarray:
        offset = document["bufferViews"][view]["byteOffset"]
        return np.frombuffer(buffer, dtype, count * columns, offset).reshape(count, columns)

    if "bufferView" in entry:
        return read(entry["bufferView"], np.float32, 3, entry["count"])
    out = np.zeros((entry["count"], 3), np.float32)
    sparse = entry["sparse"]
    out[read(sparse["indices"]["bufferView"], np.uint32, 1, sparse["count"])[:, 0]] = read(sparse["values"]["bufferView"], np.float32, 3, sparse["count"])
    return out


class ChannelTest(unittest.TestCase):
    def test_a_channel_moves_the_head_by_its_shape_scaled_by_the_weight(self):
        model = head(made_up_model())
        moved = model.posed({"jawOpen": 0.5})[SKIN] - model.vertices[SKIN]
        np.testing.assert_allclose(moved, [0.5 * (SHAPES.index("jaw_drop") + 1) * 1e-3, 0, 0], atol=1e-7)

    def test_a_channel_with_several_shapes_adds_them(self):
        model = head(made_up_model())
        funnel = sum(SHAPES.index(shape) + 1 for shape in CHANNELS["mouthFunnel"]) * 1e-3
        self.assertAlmostEqual(float(model.posed({"mouthFunnel": 1})[SKIN, 0] - model.vertices[SKIN, 0]), funnel, places=6)

    def test_the_landmarkers_neutral_score_moves_nothing(self):
        model = head(made_up_model())
        np.testing.assert_array_equal(model.posed({"_neutral": 0.9}), model.vertices)

    def test_a_channel_the_head_does_not_have_is_refused(self):
        with self.assertRaisesRegex(ValueError, "earWiggle"):
            head(made_up_model()).posed({"earWiggle": 1})

    def test_a_model_without_the_named_shapes_is_refused(self):
        with self.assertRaisesRegex(ValueError, "jaw_drop"):
            head(made_up_model([shape for shape in SHAPES if shape != "jaw_drop"]))


class GazeTest(unittest.TestCase):
    def test_looking_out_turns_the_left_iris_toward_the_heads_left(self):
        model = head(made_up_model())
        self.assertGreater(model.posed({"eyeLookOutLeft": 1})[IRIS, 0], model.vertices[IRIS, 0] + 0.005)
        self.assertLess(model.posed({"eyeLookInLeft": 1})[IRIS, 0], model.vertices[IRIS, 0] - 0.005)

    def test_looking_up_raises_the_iris_and_leaves_the_skin(self):
        model = head(made_up_model())
        up = model.posed({"eyeLookUpLeft": 1})
        self.assertGreater(up[IRIS, 1], model.vertices[IRIS, 1] + 0.005)
        self.assertAlmostEqual(float(up[SKIN, 1]), float(model.vertices[SKIN, 1]))


class GlbTest(unittest.TestCase):
    def setUp(self):
        self.model = head(made_up_model())
        self.document, self.buffer = parts(glb(self.model))
        self.mesh = self.document["meshes"][0]

    def test_each_channel_is_a_morph_target_under_its_own_name(self):
        self.assertEqual(self.mesh["extras"]["targetNames"], list(CHANNELS))
        self.assertEqual(len(self.mesh["primitives"][0]["targets"]), len(CHANNELS))

    def test_a_morph_target_reads_back_as_the_channels_move(self):
        target = self.mesh["primitives"][0]["targets"][list(CHANNELS).index("jawOpen")]
        np.testing.assert_allclose(values(self.document, self.buffer, target["POSITION"]), self.model.moves["jawOpen"], atol=1e-7)

    def test_the_cornea_is_left_out_and_the_iris_is_darker_than_the_skin(self):
        primitive = self.mesh["primitives"][0]
        self.assertEqual(self.document["accessors"][primitive["indices"]]["count"], 6)  # Two triangles of three.
        tones = values(self.document, self.buffer, primitive["attributes"]["COLOR_0"])
        self.assertLess(tones[IRIS, 0], tones[SKIN, 0])


if __name__ == "__main__":
    unittest.main()
