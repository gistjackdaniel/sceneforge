import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadKimodoMotion } from "../../application/services/kimodoMotion";
import { applyCommand } from "../../application/commands/apply";
import { AMBIENT_IDLE_SOURCES, sliceSomaMotion } from "../performance/ambient";
import { actorDirection, actorStage, composeActorPose } from "../performance/compose";
import type { Project } from "../project/types";
import { CONDITION_SPECS, conditionSize } from "../render/conditionPasses";
import { openposeKeypoints, projectPoint } from "../render/poseKeypoints";
import { applyShotCommand, generateHash, resolveCameraTakeFrames, selectedTake } from "../shot";
import { motionConditionGraph } from "../shot/motionConditions";
import { parseShot } from "../shot/schema";
import type { Shot } from "../shot/types";
import { createEvalShot, EVAL_MOTIONS, EVAL_SHOTS, EVAL_VARIANTS, type EvalShotId, type EvalVariantId } from "./evalShots";
import { addVec3, distance, quatFromAxisAngle, quatMul, quatRotate, type Vec3 } from "./math";
import { PHASE1_ACTORS, PHASE1_WORLD_ID } from "./phase1Demo";
import { sampleTimelineMotion } from "./sampleTimelineMotion";
import { somaHeading, somaJointPose, somaMotionSchema, type SomaMotion } from "./somaMotion";

const timestamp = "2026-12-01T00:00:00.000Z";
const empty: Project = {
  id: "project", name: "Project", createdAt: timestamp, updatedAt: timestamp,
  metrics: { editLatencyMs: 0, regenerationCount: 0, nodeReuseRate: 0, cacheHitRate: 0 },
  activeSequenceId: "seq", sequences: {}, clips: {}, clipGraphs: {}, nodes: {}, references: {},
  dependencyMap: { downstreamByNodeId: {}, clipsByNodeId: {}, referencesByNodeId: {}, cacheHashesByClipId: {} },
  worlds: {}, assets: {}, caches: {}, connectors: {}, libraryNodeIds: [],
};
const ids = Object.keys(EVAL_SHOTS) as EvalShotId[];
afterEach(() => vi.unstubAllGlobals());

describe("moving-camera evaluation shots", () => {
  it("lists the five moving-camera shots of the protocol's evaluation set", () => {
    expect(ids.sort()).toEqual(["eval-both-orbit", "eval-e-cross", "eval-e-move", "eval-h-cross", "eval-p-occlude"]);
  });

  it.each(ids)("%s installs as a parsed 8 s shot in the classroom with a moving manual camera", (id) => {
    const installed = applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: id }, { timestamp });
    expect(installed.result.ok).toBe(true);
    const shot = installed.project.shots?.[id];
    if (!shot) throw new Error(`${id} was not installed.`);
    expect(parseShot(JSON.parse(JSON.stringify(shot)))).toEqual(shot);
    expect(shot.time).toEqual({ fps: 16, durationFrames: 128, origin: "clip_local" });
    expect(shot.environment?.worldId).toBe(PHASE1_WORLD_ID);
    expect(installed.project.worlds[PHASE1_WORLD_ID]).toBeDefined();
    const take = selectedTake(shot);
    expect(take?.source).toBe("manual");
    const poses = new Set(take?.keys.map((key) => JSON.stringify([key.position, key.rotation])));
    expect(poses.size).toBeGreaterThanOrEqual(2);
  });

  it.each(ids)("%s gives every actor a clip that lasts the whole shot, so nobody holds a pose because a clip ended", (id) => {
    const shot = createEvalShot(id);
    const spans = headSpans(shot);
    expect(new Set(spans.map((span) => span.subjectId))).toEqual(new Set(Object.values(PHASE1_ACTORS)));
    for (const span of spans) {
      const source = shot.motionSources?.[span.sourceId];
      expect(span.startFrame).toBe(0);
      expect((source?.frameCount ?? 0) / (source?.fps ?? 1)).toBeGreaterThanOrEqual(shot.time.durationFrames / shot.time.fps);
    }
  });

  it.each(Object.entries(EVAL_MOTIONS))("clip %s passes the editor's own check of the file it names", async (_, source) => {
    const bytes = readFileSync(new URL(`../../../public${source.uri}`, import.meta.url));
    vi.stubGlobal("fetch", async () => new Response(bytes));
    await expect(loadKimodoMotion(source)).resolves.toBeDefined();
  });

  it("refuses a shot id that is not built in", () => {
    expect(applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: "eval-h-static" }, { timestamp }).result.ok).toBe(false);
  });
});

const headSpans = (shot: ReturnType<typeof createEvalShot>) =>
  shot.revisions?.find((revision) => revision.id === shot.headRevisionId)?.motionSpans ?? [];

describe("one-change variants of the eval shots", () => {
  const variants = Object.keys(EVAL_VARIANTS) as EvalVariantId[];

  it.each(variants)("%s installs as a parsed shot on its base's camera, unless it brings its own", (id) => {
    const installed = applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: id }, { timestamp });
    const shot = installed.project.shots?.[id];
    if (!shot) throw new Error(`${id} was not installed.`);
    expect(parseShot(JSON.parse(JSON.stringify(shot)))).toEqual(shot);
    const [own, base] = [selectedTake(shot), selectedTake(createEvalShot(EVAL_VARIANTS[id].base))];
    if ("camera" in EVAL_VARIANTS[id]) {
      expect(own?.id).not.toBe(base?.id);
      expect(own?.keys).not.toEqual(base?.keys);
    } else {
      expect(own?.keys).toEqual(base?.keys);
    }
  });

  it("changes only B's clip for the action edit", () => {
    const base = headSpans(createEvalShot("eval-e-move"));
    const edited = headSpans(createEvalShot("eval-e1-wave"));
    const clipOf = (spans: typeof base, actor: string) => spans.find((span) => span.subjectId === actor)?.sourceId;
    expect(clipOf(edited, PHASE1_ACTORS.a)).toBe(clipOf(base, PHASE1_ACTORS.a));
    expect(clipOf(edited, PHASE1_ACTORS.b)).not.toBe(clipOf(base, PHASE1_ACTORS.b));
  });

  it("adds one box with the same instance id every time it is built", () => {
    const objects = (shot: ReturnType<typeof createEvalShot>) => shot.subjects.flatMap((subject) => subject.kind === "object" ? [subject] : []);
    const first = objects(createEvalShot("eval-e1-box", "2026-12-08T00:00:00.000Z"));
    expect(first).toHaveLength(1);
    expect(objects(createEvalShot("eval-e1-box", "2026-12-09T00:00:00.000Z"))[0]).toMatchObject({ instanceId: first[0].instanceId, representation: "box" });
    expect(objects(createEvalShot("eval-e-move"))).toHaveLength(0);
  });

  it("gives actor A alone a face track that smiles, then looks surprised", () => {
    const shot = createEvalShot("eval-x1-face");
    const faces = shot.subjects.flatMap((subject) => subject.kind === "human" && subject.face ? [[subject.id, subject.face] as const] : []);
    expect(faces.map(([id]) => id)).toEqual([PHASE1_ACTORS.a]);
    const [, face] = faces[0];
    const at = (seconds: number, channel: string) => face.samples[Math.round(seconds * face.fps)][face.channels.indexOf(channel)];
    expect(at(2.5, "mouthSmileLeft")).toBeCloseTo(0.9);
    expect(at(5.75, "jawOpen")).toBeCloseTo(0.6);
    expect(at(4.5, "mouthSmileLeft") + at(4.5, "jawOpen")).toBe(0);
  });

  it.each([
    ["eval-e-move", "eval-k1"],
    ["eval-h-cross", "eval-k1-h-cross"],
  ] as const)("sets one condition detail on both actors of the K1 shots of %s and changes nothing else", (baseId, prefix) => {
    const base = createEvalShot(baseId);
    const shots = (["low", "mid", "high"] as const).map((detail) => {
      const shot = createEvalShot(`${prefix}-${detail}`);
      expect(EVAL_VARIANTS[`${prefix}-${detail}`].base).toBe(baseId);
      expect(shot.subjects.map((subject) => subject.kind === "human" && subject.proxyDetail)).toEqual([detail, detail]);
      const staged = (subjects: typeof shot.subjects) => subjects.map(({ id, uri, placement, visible }) => ({ id, uri, placement, visible }));
      expect(staged(shot.subjects)).toEqual(staged(base.subjects));
      expect(headSpans(shot)).toEqual(headSpans(base));
      return shot;
    });
    expect(new Set([...shots.map(generateHash), generateHash(base)]).size).toBe(4);
    // Each shot's own ids reach the hash too, so the detail is checked inside one shot: changing it alone changes the hash.
    const withDetail = (shot: Shot, detail: "low" | "mid" | "high") => generateHash({ ...shot, subjects: shot.subjects.map((subject) => ({ ...subject, proxyDetail: detail })) });
    for (const shot of shots) {
      const hashes = (["low", "mid", "high"] as const).map((detail) => withDetail(shot, detail));
      expect(new Set(hashes).size).toBe(3);
      expect(hashes).toContain(generateHash(shot));
    }
    // A shot saved before the detail existed keeps its hash.
    expect(generateHash({ ...base, subjects: base.subjects.map((subject) => ({ ...subject, proxyDetail: undefined })) })).toBe(generateHash(base));
  });
});

describe("the J1 hand shake variants", () => {
  const none = createEvalShot("eval-j1-none");
  const takeOf = (shot: Shot) => {
    const take = selectedTake(shot);
    if (!take) throw new Error(`${shot.id} has no take.`);
    return take;
  };
  /** Largest angle in degrees between the camera with its shake and its intent over the shot. */
  const shakeDegrees = (shot: Shot) => {
    const intent = resolveCameraTakeFrames(takeOf(shot), shot, { layers: "intent" });
    return Math.max(...resolveCameraTakeFrames(takeOf(shot), shot).map((frame, index) => {
      const [left, right] = [frame.rotation, intent[index].rotation];
      const gap = Math.min(Math.hypot(...left.map((value, axis) => value - right[axis])), Math.hypot(...left.map((value, axis) => value + right[axis])));
      return 4 * Math.asin(gap / 2) * (180 / Math.PI);
    }));
  };

  it.each([["eval-j1-steady", "steady"], ["eval-j1-active", "active"], ["eval-j1-walk", "walk"]] as const)(
    "%s lays %s shake at seed 1 and gain 1 on the control's camera and changes nothing else",
    (id, profile) => {
      const shot = createEvalShot(id);
      expect(EVAL_VARIANTS[id].base).toBe(EVAL_VARIANTS["eval-j1-none"].base);
      expect(takeOf(shot).handheld).toEqual({ kind: "procedural", profile, seed: 1, gain: 1 });
      expect(takeOf(shot).keys).toEqual(takeOf(none).keys);
      const staged = (subjects: Shot["subjects"]) => subjects.map(({ uri, placement, visible, ...rest }) => ({ uri, placement, visible, detail: "proxyDetail" in rest && rest.proxyDetail }));
      expect(staged(shot.subjects)).toEqual(staged(none.subjects));
      expect(headSpans(shot)).toEqual(headSpans(none));
      const control = resolveCameraTakeFrames(takeOf(none), none);
      expect(resolveCameraTakeFrames(takeOf(shot), shot, { layers: "intent" })).toEqual(control);
      const shaken = resolveCameraTakeFrames(takeOf(shot), shot);
      expect(shaken[0]).toEqual(control[0]);
      expect(shaken.slice(1).every((frame, index) => JSON.stringify(frame.c2w) !== JSON.stringify(control[index + 1].c2w))).toBe(true);
      const cleared = applyShotCommand(shot, { type: "SET_CAMERA_HANDHELD", shotId: shot.id });
      if (!cleared.ok) throw new Error(cleared.reason);
      expect(generateHash(cleared.shot)).not.toBe(generateHash(shot));
    },
  );

  it("shakes steady least and active most, with walk between", () => {
    expect(selectedTake(none)?.handheld).toBeUndefined();
    const [steady, walk, active] = (["eval-j1-steady", "eval-j1-walk", "eval-j1-active"] as const).map((id) => shakeDegrees(createEvalShot(id)));
    console.info(`J1 largest shake over the shot: steady ${steady.toFixed(2)}°, walk ${walk.toFixed(2)}°, active ${active.toFixed(2)}°`);
    expect(steady).toBeGreaterThan(0);
    expect(steady).toBeLessThan(walk);
    expect(walk).toBeLessThan(active);
  });
});

/** World SOMA joints of actor A at a shot frame: the clip's skeleton placed the way the viewport rig follows it. */
const actorJoints = (shot: Shot, frame: number) => {
  const clips = new Map(Object.entries(shot.motionSources ?? {}).map(([id, source]) =>
    [id, somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${source.uri}`, import.meta.url), "utf8")))]));
  const actor = shot.subjects.find((subject) => subject.id === PHASE1_ACTORS.a);
  if (actor?.kind !== "human") throw new Error("Actor A is missing.");
  const placed = sampleTimelineMotion(shot, actor, frame, motionConditionGraph(shot), clips);
  if (!placed.source) throw new Error(`Actor A has no clip at frame ${frame}.`);
  const { motion, sample } = placed.source;
  const poses = somaJointPose(motion, sample);
  const fromSource = quatMul(placed.rotation, quatFromAxisAngle([0, 1, 0], -somaHeading(sample)));
  const floor: Vec3 = [placed.position[0], placed.position[1] + motion.frames[0].rootPosition[1], placed.position[2]];
  return (name: string): Vec3 | undefined => {
    const pose = poses[motion.joints.indexOf(name)];
    if (!pose) return undefined;
    const local: Vec3 = [pose.position[0] - sample.rootPosition[0], pose.position[1] - sample.rootPosition[1], pose.position[2] - sample.rootPosition[2]];
    return addVec3(floor, quatRotate(fromSource, local));
  };
};
type ActorJoints = ReturnType<typeof actorJoints>;

const H3_SIZE = conditionSize(CONDITION_SPECS["h3-ref2va"], 16 / 9);
/** Nose, eyes and ears: the head points `expression_timing.py` crops around. */
const HEAD_POINTS = [0, 14, 15, 16, 17];

/**
 * A's head in the H3 frame: the side of `expression_timing.py`'s 0.5 m head crop at the head points' mean depth (the
 * measure that gave X1's 116 px), that depth, and whether the head points and the crown are all in frame.
 */
const headInFrame = (shot: Shot, frame: number) => {
  const take = selectedTake(shot);
  if (!take) throw new Error("The shot has no take.");
  const [camera] = resolveCameraTakeFrames(take, shot, { frames: [frame], imageSize: [H3_SIZE.width, H3_SIZE.height] });
  const joint = actorJoints(shot, frame);
  const project = (point: readonly [number, number, number] | undefined) => {
    const projected = point && projectPoint(point, camera.intrinsics.K, camera.c2w);
    if (!projected) throw new Error(`A head joint is missing or behind the camera at frame ${frame}.`);
    return projected;
  };
  const body = openposeKeypoints(joint).body;
  const head = HEAD_POINTS.map((index) => project(body[index]));
  const crown = project(joint("HeadEnd"));
  const depth = head.reduce((sum, [, , z]) => sum + z, 0) / head.length;
  return {
    box: (camera.intrinsics.fx * 0.5) / depth,
    depth,
    inFrame: [...head, crown].every(([u, v]) => u >= 0 && v >= 0 && u < H3_SIZE.width && v < H3_SIZE.height),
  };
};

const faceOfA = (shot: Shot) => {
  const actor = shot.subjects.find((subject) => subject.id === PHASE1_ACTORS.a);
  if (actor?.kind !== "human" || !actor.face) throw new Error("Actor A has no face track.");
  return actor.face;
};

/** A's expressions as runs of consecutive shot frames where any channel is above zero. */
const expressionSpans = (shot: Shot) => faceOfA(shot).samples.reduce<number[][]>((all, levels, frame) => {
  if (!levels.some((level) => level > 0)) return all;
  const last = all[all.length - 1];
  if (last && last[last.length - 1] === frame - 1) last.push(frame);
  else all.push([frame]);
  return all;
}, []);

/** How far A's head travels, and each hand relative to the hips, over the frames (m). */
const travel = (shot: Shot, frames: readonly number[]) => {
  const joints = frames.map((frame) => actorJoints(shot, frame));
  const spread = (point: (joint: ActorJoints) => Vec3) => {
    const points = joints.map(point);
    return Math.max(...points.flatMap((a) => points.map((b) => distance(a, b))));
  };
  const at = (joint: ActorJoints, name: string): Vec3 => {
    const point = joint(name);
    if (!point) throw new Error(`Joint ${name} is missing.`);
    return point;
  };
  const fromHips = (name: string) => (joint: ActorJoints): Vec3 => {
    const [point, hips] = [at(joint, name), at(joint, "Hips")];
    return [point[0] - hips[0], point[1] - hips[1], point[2] - hips[2]];
  };
  return { head: spread((joint) => at(joint, "Head")), rightHand: spread(fromHips("RightHand")), leftHand: spread(fromHips("LeftHand")) };
};

describe("the close X2 shot", () => {
  const close = createEvalShot("eval-x2-close");
  const x1 = createEvalShot("eval-x1-face");

  it("gives A alone the expressions of X1, on the same channels and peaks, in two spans", () => {
    expect(close.subjects.flatMap((subject) => subject.kind === "human" && subject.face ? [subject.id] : [])).toEqual([PHASE1_ACTORS.a]);
    const peaks = (shot: Shot) => {
      const { channels, samples } = faceOfA(shot);
      return Object.fromEntries(channels.map((channel, index) => [channel, Math.max(...samples.map((levels) => levels[index]))]));
    };
    expect(peaks(close)).toEqual(peaks(x1));
    expect(expressionSpans(close)).toHaveLength(2);
  });

  it("frames A's head over 250 px and wholly inside the 1344x768 H3 frame through every expression", () => {
    expect(H3_SIZE).toEqual({ width: 1344, height: 768 });
    const heads = expressionSpans(close).flat().map((frame) => headInFrame(close, frame));
    const range = (values: number[], digits: number) => `${Math.min(...values).toFixed(digits)}-${Math.max(...values).toFixed(digits)}`;
    console.info(`eval-x2-close, expression frames: head crop ${range(heads.map((head) => head.box), 0)} px at ${range(heads.map((head) => head.depth), 3)} m`);
    expect(heads.every((head) => head.inFrame)).toBe(true);
    expect(Math.min(...heads.map((head) => head.box))).toBeGreaterThan(250);
  });

  it("measures X1's head crop well under 250 px, near the 116 px of its 12-08 bundle", () => {
    const boxes = expressionSpans(x1).flat().map((frame) => headInFrame(x1, frame).box);
    console.info(`eval-x1-face, expression frames: head crop ${Math.min(...boxes).toFixed(0)}-${Math.max(...boxes).toFixed(0)} px`);
    expect(Math.max(...boxes)).toBeLessThan(250);
  });

  it("holds A's head and hands still through each expression, where X1's smile rides on the wave", () => {
    for (const span of expressionSpans(close)) {
      const moved = travel(close, span);
      expect(moved.head).toBeLessThan(0.05);
      expect(moved.rightHand).toBeLessThan(0.12);
      expect(moved.leftHand).toBeLessThan(0.12);
    }
    const [smile] = expressionSpans(x1);
    expect(travel(x1, smile).rightHand).toBeGreaterThan(0.5);
  });
});

describe("the I2 breath variants", () => {
  it("differ from their pair only by A's breath, and the breath changes what the bundle renders", () => {
    for (const [breathing, still] of [["eval-i2-breath", "eval-k1-high"], ["eval-i2-breath-medium", "eval-i2-medium"]] as const) {
      const [a, b] = [createEvalShot(breathing), createEvalShot(still)];
      // Ids and legacy refs carry the shot's own id.
      const bare = (shot: Shot) => shot.subjects.map((subject) => {
        const { breath: _breath, instanceId: _id, legacyRefs: _refs, ...rest } = subject as typeof subject & { breath?: unknown; instanceId?: unknown; legacyRefs?: unknown };
        return rest;
      });
      expect(bare(a)).toEqual(bare(b));
      expect(a.subjects.filter((subject) => "breath" in subject && subject.breath).map((subject) => subject.name)).toEqual([b.subjects[0].name]);
      expect(parseShot(a).subjects.find((subject) => "breath" in subject && subject.breath)).toBeDefined();
      expect(generateHash(a)).not.toBe(generateHash({ ...b, id: a.id, name: a.name }));
    }
  });
});

describe("the AMB ambient variants", () => {
  const [still, alive] = [createEvalShot("eval-amb-still"), createEvalShot("eval-amb-alive")];
  const load = (uri: string) => somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${uri}`, import.meta.url), "utf8")));
  const idle = AMBIENT_IDLE_SOURCES.map(({ uri, fromSeconds, toSeconds }) => sliceSomaMotion(load(uri), fromSeconds, toSeconds));
  const ambientOf = (shot: Shot) => shot.subjects.flatMap((subject) => (subject.kind === "human" && subject.ambient ? [[subject.id, subject.ambient] as const] : []));

  it("take B's clip away from eval-e-move, and differ from each other only by B's ambient performance", () => {
    const base = createEvalShot("eval-e-move");
    expect(headSpans(still)).toEqual(headSpans(base).filter((span) => span.subjectId !== PHASE1_ACTORS.b));
    expect(headSpans(alive)).toEqual(headSpans(still));
    const bare = (shot: Shot) => shot.subjects.map((subject) => {
      const { ambient: _ambient, instanceId: _id, legacyRefs: _refs, ...rest } = subject as typeof subject & { ambient?: unknown; instanceId?: unknown; legacyRefs?: unknown };
      return rest;
    });
    expect(bare(alive)).toEqual(bare(still));
    expect(ambientOf(still)).toEqual([]);
    expect(ambientOf(alive)).toEqual([[PHASE1_ACTORS.b, { version: 1, seed: 1, energy: 0.5, gaze: "auto" }]]);
    expect(generateHash(alive)).not.toBe(generateHash({ ...still, id: alive.id, name: alive.name }));
  });

  it("holds B in one pose through eval-amb-still and moves B every frame of eval-amb-alive, while A plays its wave in both", () => {
    const poses = (shot: Shot, id: string) => {
      const clips = new Map<string, SomaMotion>(Object.entries(shot.motionSources ?? {}).map(([sourceId, source]) => [sourceId, load(source.uri)]));
      const stage = actorStage(shot, motionConditionGraph(shot), clips, ambientOf(shot).length > 0 ? idle : undefined);
      const actor = shot.subjects.find((subject) => subject.id === id);
      if (actor?.kind !== "human") throw new Error(`${id} is not an actor.`);
      return Array.from({ length: shot.time.durationFrames }, (_, frame) => ({ direction: actorDirection(stage, actor, frame), pose: composeActorPose(stage, actor, frame) }));
    };
    const frozen = poses(still, PHASE1_ACTORS.b);
    expect(frozen.every(({ direction, pose }) => direction === "still" && !pose.source)).toBe(true);
    expect(new Set(frozen.map(({ pose }) => JSON.stringify(pose))).size).toBe(1);
    const living = poses(alive, PHASE1_ACTORS.b);
    expect(living.every(({ direction, pose }) => direction === "ambient" && pose.source)).toBe(true);
    const rotations = living.map(({ pose }) => JSON.stringify(pose.source?.sample.localRotations));
    expect(rotations.slice(1).every((rotation, index) => rotation !== rotations[index])).toBe(true);
    for (const shot of [still, alive]) expect(poses(shot, PHASE1_ACTORS.a).every(({ direction, pose }) => direction === "directed" && pose.source)).toBe(true);
  });
});
