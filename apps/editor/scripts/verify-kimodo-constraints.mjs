import assert from "node:assert/strict";

// Regenerate a first Kimodo clip with other prompts while holding its full-body pose at frame 30 and its left hand,
// raised 0.25 m, at frame 50. The same request without constraints is the baseline. Errors are measured as the
// editor places clips: from the first frame's ground point, facing +Z.
// Usage: node apps/editor/scripts/verify-kimodo-constraints.mjs [origin] [seed...]
const [origin = "http://localhost:4173", ...seedArguments] = process.argv.slice(2);
const seeds = seedArguments.length ? seedArguments.map(Number) : [7];
const FULL_BODY_FRAME = 30;
const HAND_FRAME = 50;
const RAISE = 0.25;
const base = [{ prompt: "A person walks forward.", frames: 90 }];
const changed = [
  { prompt: "A person jogs forward.", frames: 45 },
  { prompt: "A person stops and looks around.", frames: 45 },
];

const multiply = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by,
  aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw,
  aw * bw - ax * bx - ay * by - az * bz,
];
const rotate = (q, [x, y, z]) => multiply(multiply(q, [x, y, z, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);
const yaw = (radians) => [0, Math.sin(radians / 2), 0, Math.cos(radians / 2)];
const add = (a, b) => a.map((value, axis) => value + b[axis]);
const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
const length = (v) => Math.hypot(...v);

/** A clip frame as the editor places it: the first frame's ground point at the origin, facing +Z. */
const placed = (clip, index) => {
  const first = clip.frames[0];
  const turn = yaw(-first.rootHeading);
  const frame = clip.frames[index];
  const rootRotation = multiply(turn, frame.rootRotation);
  return {
    rootPosition: rotate(turn, subtract(frame.rootPosition, [first.rootPosition[0], 0, first.rootPosition[2]])),
    localRotations: [rootRotation, ...frame.localRotations.slice(1)],
  };
};
const joints = (clip, pose) => {
  const resolved = [{ position: pose.rootPosition, rotation: pose.localRotations[0] }];
  for (let joint = 1; joint < clip.joints.length; joint += 1) {
    const parent = resolved[clip.jointParents[joint]];
    resolved.push({
      position: add(parent.position, rotate(parent.rotation, clip.jointOffsets[joint])),
      rotation: multiply(parent.rotation, pose.localRotations[joint]),
    });
  }
  return resolved.map(({ position }) => position);
};
const rounded = (values, digits) => values.map((value) => Number(value.toFixed(digits)));

const generate = async (body) => {
  const response = await fetch(new URL("/api/kimodo/generate", origin), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(610_000),
  });
  const manifest = await response.json();
  assert.equal(response.status, 200, manifest.error);
  const clip = await (await fetch(new URL(manifest.uri, origin))).json();
  return { manifest, clip };
};

const rejected = await fetch(new URL("/api/kimodo/generate", origin), {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    segments: base, waypoints: [], seed: 0,
    constraints: [{ type: "fullbody", frame: 10, rootPosition: [0, 1, 0], localRotations: Array(77).fill([0, 0, 0, 1]), target: [0, 1, 0] }],
  }),
});
assert.equal(rejected.status, 400, "A full-body constraint with an effector target must be rejected.");

const runs = [];
for (const seed of seeds) {
  const first = await generate({ segments: base, waypoints: [], seed });
  const leftHand = first.clip.joints.indexOf("LeftHand");
  const held = placed(first.clip, FULL_BODY_FRAME);
  const handPose = placed(first.clip, HAND_FRAME);
  const handBefore = joints(first.clip, handPose)[leftHand];
  const target = add(handBefore, [0, RAISE, 0]);
  const constraints = [
    { type: "fullbody", frame: FULL_BODY_FRAME, rootPosition: rounded(held.rootPosition, 3), localRotations: held.localRotations.map((q) => rounded(q, 6)) },
    {
      type: "left-hand", frame: HAND_FRAME, rootPosition: rounded(handPose.rootPosition, 3),
      localRotations: handPose.localRotations.map((q) => rounded(q, 6)), target: rounded(target, 3),
    },
  ];
  const expected = joints(first.clip, held);
  const measure = ({ clip }) => {
    const body = joints(clip, placed(clip, FULL_BODY_FRAME));
    const hand = joints(clip, placed(clip, HAND_FRAME))[leftHand];
    return {
      fullBodyRmsM: Number(Math.sqrt(body.reduce((sum, position, joint) => sum + length(subtract(position, expected[joint])) ** 2, 0) / body.length).toFixed(4)),
      fullBodyRootM: Number(length(subtract(body[0], expected[0])).toFixed(4)),
      leftHandErrorM: Number(length(subtract(hand, target)).toFixed(4)),
      leftHandRaisedM: Number((hand[1] - handBefore[1]).toFixed(4)),
    };
  };
  const constrained = await generate({ segments: changed, waypoints: [], constraints, seed });
  // Compared as JSON, which writes -0 as 0.
  assert.equal(JSON.stringify(constrained.manifest.constraints), JSON.stringify(constraints), "The clip must record the constraints that made it.");
  assert.equal(JSON.stringify(constrained.clip.constraints), JSON.stringify(constraints));
  const unconstrained = await generate({ segments: changed, waypoints: [], seed });
  runs.push({
    seed,
    clips: { first: first.manifest.uri, constrained: constrained.manifest.uri, unconstrained: unconstrained.manifest.uri },
    constrained: measure(constrained),
    unconstrained: measure(unconstrained),
  });
}

console.log(JSON.stringify({ origin, prompts: { first: base, regenerated: changed }, fullBodyFrame: FULL_BODY_FRAME, handFrame: HAND_FRAME, raiseM: RAISE, runs }, null, 2));
for (const { seed, constrained } of runs) {
  assert.ok(constrained.fullBodyRmsM < 0.05, `Seed ${seed}: the full-body pose missed by ${constrained.fullBodyRmsM} m RMS.`);
  assert.ok(constrained.leftHandErrorM < 0.08, `Seed ${seed}: the left hand missed its target by ${constrained.leftHandErrorM} m.`);
}
