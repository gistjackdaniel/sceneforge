import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEMO_SHOTS } from "../sceneAuthoring/demoShots";
import { createEvalShot, EVAL_MOTIONS } from "../sceneAuthoring/evalShots";
import { quatFromAxisAngle, quatMul, quatRotate } from "../sceneAuthoring/math";
import { PHASE1_ACTORS } from "../sceneAuthoring/phase1Demo";
import { sampleTimelineMotion } from "../sceneAuthoring/sampleTimelineMotion";
import { somaHeading, somaJointPose, somaMotionSchema, type SomaMotion } from "../sceneAuthoring/somaMotion";
import { applyShotCommand } from "../shot/evolve";
import { motionConditionGraph } from "../shot/motionConditions";
import { subjectId, type PosedSubject, type Shot, type ShotCommand } from "../shot/types";
import { AMBIENT_IDLE_SOURCES, sliceSomaMotion, type Ambient } from "./ambient";
import { layBreath } from "./breath";
import { actorDirection, actorStage, composeActorPose, type ActorPose } from "./compose";
import { actorPerformanceAt, layBodyTrack, rotationsFromAims, type RecordedTake } from "./take";

const loaded = new Map<string, SomaMotion>();
const load = (uri: string) => {
  const motion = loaded.get(uri) ?? somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${uri}`, import.meta.url), "utf8")));
  loaded.set(uri, motion);
  return motion;
};
const library = AMBIENT_IDLE_SOURCES.map(({ uri, fromSeconds, toSeconds }) => sliceSomaMotion(load(uri), fromSeconds, toSeconds));
const clipsOf = (shot: Shot) => new Map(Object.entries(shot.motionSources ?? {}).map(([id, source]) => [id, load(source.uri)]));
const stageOf = (shot: Shot) => actorStage(shot, motionConditionGraph(shot), clipsOf(shot), library);
const actor = (shot: Shot, id: string) => {
  const subject = shot.subjects.find((item) => item.id === id);
  if (subject?.kind !== "human") throw new Error(`${id} is not an actor of ${shot.id}.`);
  return subject;
};
const frames = (shot: Shot) => Array.from({ length: shot.time.durationFrames }, (_, frame) => frame);
const step = (shot: Shot, command: ShotCommand) => {
  const edited = applyShotCommand(shot, command, "2026-12-18T00:00:00.000Z");
  if (!edited.ok) throw new Error(edited.reason);
  return edited.shot;
};
const withAmbient = (shot: Shot, id: string, ambient: Ambient | undefined) =>
  step(shot, { type: "SET_SUBJECT_AMBIENT", shotId: shot.id, subjectId: subjectId(id), ...(ambient ? { ambient } : {}) });

/** The composition StagePanel wrote inline before `composeActorPose`: the clip, an applied take's body, the breath. */
const inlined = (shot: Shot, subject: PosedSubject, frame: number): ActorPose => {
  const pose = sampleTimelineMotion(shot, subject, frame, motionConditionGraph(shot), clipsOf(shot));
  const body = actorPerformanceAt(subject, frame, shot.time.fps).take?.body;
  const taken = body ? layBodyTrack(pose.source, body, frame, shot.time.fps) : pose.source;
  return { ...pose, source: taken && subject.breath ? layBreath(taken, subject.breath, frame, shot.time.fps) : taken };
};

const skeleton = load("/motions/step-and-wave.json");
/** A webcam take whose left arm swings from the side to the front over its span. */
const armTake = (startFrame: number, endFrame: number): RecordedTake => ({
  span: { startFrame, endFrame },
  source: "webcam",
  createdAt: "2026-12-18T00:00:00.000Z",
  body: {
    joints: skeleton.joints, jointParents: skeleton.jointParents, jointOffsets: skeleton.jointOffsets,
    decides: ["LeftArm"], covers: "upper", hands: false, fps: 30, sourceFps: 16, startFrame,
    frames: ([[1, 0, 0], [0, 0, 1]] as const).map((aim) => ({
      rotations: [rotationsFromAims(skeleton, { LeftArm: aim }).LeftArm],
      observed: { body: true, leftHand: false, rightHand: false },
    })),
    provenance: { reader: "test" },
  },
  checks: { lostBody: 0, frozen: 0, jitterDegrees: 0 },
});
const withTake = (shot: Shot, id: string, startFrame: number, endFrame: number) =>
  step(shot, { type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: subjectId(id), take: armTake(startFrame, endFrame) });

const ALIVE: Ambient = { version: 1, seed: 1, energy: 0.5, gaze: "auto" };
/** The way the actor's head faces in the world, in radians about +Y, as the viewport rig turns it. */
const headYaw = (pose: ActorPose) => {
  if (!pose.source) throw new Error("The actor has no pose.");
  const { motion, sample } = pose.source;
  const fromSource = quatMul(pose.rotation, quatFromAxisAngle([0, 1, 0], -somaHeading(sample)));
  const forward = quatRotate(quatMul(fromSource, somaJointPose(motion, sample)[motion.joints.indexOf("Head")].rotation), [0, 0, 1]);
  return Math.atan2(forward[0], forward[2]);
};

describe("composing an actor's pose", () => {
  it("poses every actor of the built-in shots, with and without an applied take, exactly as the inline composition did", () => {
    const shots = [
      ...Object.values(DEMO_SHOTS).map((demo) => demo.create("2026-12-01T00:00:00.000Z")),
      withTake(createEvalShot("eval-i2-breath"), PHASE1_ACTORS.a, 20, 60),
      withTake(createEvalShot("eval-amb-still"), PHASE1_ACTORS.b, 10, 40),
    ].filter((shot) => shot.subjects.every((subject) => subject.kind !== "human" || !subject.ambient));
    expect(shots.length).toBeGreaterThan(20);
    for (const shot of shots) {
      const stage = stageOf(shot);
      for (const subject of shot.subjects) {
        if (subject.kind !== "human") continue;
        for (const frame of [...frames(shot), 12.5, 47.25]) expect(composeActorPose(stage, subject, frame)).toEqual(inlined(shot, subject, frame));
      }
    }
  });

  it("fills only the frames nothing directs with the ambient performance and leaves the directed ones as they were", () => {
    const spanned = step(createEvalShot("eval-amb-alive"), {
      type: "SET_TIMELINE_MOTION", shotId: createEvalShot("eval-amb-alive").id,
      edits: [{ subjectId: PHASE1_ACTORS.b, source: EVAL_MOTIONS.bow, startFrame: 32, endFrame: 80 }],
    });
    const alive = withTake(spanned, PHASE1_ACTORS.b, 96, 112);
    const without = withAmbient(alive, PHASE1_ACTORS.b, undefined);
    const [stage, plain] = [stageOf(alive), stageOf(without)];
    const b = actor(alive, PHASE1_ACTORS.b);
    const directed = (frame: number) => (frame >= 32 && frame < 80) || (frame >= 96 && frame < 112);
    for (const frame of frames(alive)) {
      expect(actorDirection(stage, b, frame)).toBe(directed(frame) ? "directed" : "ambient");
      expect(actorDirection(plain, actor(without, PHASE1_ACTORS.b), frame)).toBe(directed(frame) ? "directed" : "still");
      const pose = composeActorPose(stage, b, frame);
      if (directed(frame)) expect(pose).toEqual(composeActorPose(plain, actor(without, PHASE1_ACTORS.b), frame));
      else expect(pose.source).toBeDefined();
    }
    expect(actorDirection(stage, actor(alive, PHASE1_ACTORS.a), 5)).toBe("directed");
  });

  it("keeps filling the body through a take that records only the face", () => {
    const alive = createEvalShot("eval-amb-alive");
    const faced = step(alive, {
      type: "RECORD_PERFORMANCE_TAKE", shotId: alive.id, subjectId: subjectId(PHASE1_ACTORS.b),
      take: {
        span: { startFrame: 40, endFrame: 60 }, source: "webcam", createdAt: "2026-12-18T00:00:00.000Z",
        face: { fps: 16, startFrame: 40, channels: ["jawOpen"], samples: Array.from({ length: 21 }, () => [0.5]) },
        checks: { lostBody: 0, frozen: 0, jitterDegrees: 0 },
      },
    });
    const [stage, plain] = [stageOf(faced), stageOf(alive)];
    const b = actor(faced, PHASE1_ACTORS.b);
    expect(actorPerformanceAt(b, 50, faced.time.fps).face).toEqual({ jawOpen: 0.5 });
    for (const frame of [...frames(faced), 49.5]) {
      expect(actorDirection(stage, b, frame)).toBe("ambient");
      expect(composeActorPose(stage, b, frame)).toEqual(composeActorPose(plain, actor(alive, PHASE1_ACTORS.b), frame));
    }
  });

  it("stands an actor with an ambient performance still until the idle clips are there", () => {
    const alive = createEvalShot("eval-amb-alive");
    const stage = actorStage(alive, motionConditionGraph(alive), clipsOf(alive));
    const b = actor(alive, PHASE1_ACTORS.b);
    expect(actorDirection(stage, b, 40)).toBe("still");
    expect(composeActorPose(stage, b, 40).source).toBeUndefined();
  });

  it("turns the undirected actor's head toward the directed one in sight, by the angle between them", () => {
    // A waves at B's front left and B turns a little to its right, so A is about 54 degrees round, well off the lens.
    const base = createEvalShot("eval-amb-alive");
    const place = (shot: Shot, id: string, placement: Partial<PosedSubject["placement"]>) =>
      step(shot, { type: "SET_SUBJECT_PLACEMENT", shotId: shot.id, subjectId: subjectId(id), placement: { ...actor(shot, id).placement, ...placement } });
    const shot = place(place(base, PHASE1_ACTORS.a, { position: [3.0, 0, 1.0] }), PHASE1_ACTORS.b, { rotationEuler: [0, -0.2, 0] });
    const ahead = withAmbient(shot, PHASE1_ACTORS.b, { ...ALIVE, gaze: "none" });
    const [watching, still] = [stageOf(shot), stageOf(ahead)];
    for (const frame of [8, 40, 72, 104]) {
      const lead = sampleTimelineMotion(shot, actor(shot, PHASE1_ACTORS.a), frame, watching.graph, watching.clips).position;
      const own = actor(shot, PHASE1_ACTORS.b).placement.position;
      const toLead = Math.atan2(lead[0] - own[0], lead[2] - own[2]) + 0.2;
      const turn = headYaw(composeActorPose(watching, actor(shot, PHASE1_ACTORS.b), frame)) - headYaw(composeActorPose(still, actor(ahead, PHASE1_ACTORS.b), frame));
      expect(Math.abs(turn - toLead) * (180 / Math.PI)).toBeLessThan(5);
      expect(turn).toBeGreaterThan(0.6);
    }
  });

  it("keeps the head itself 15 degrees off a still lens near the way the actor faces, wherever the idle clip holds it", () => {
    // Nobody is in B's sight, so B looks ahead, and the lens 4 m away 10 degrees to B's right pushes the gaze aside.
    const alive = createEvalShot("eval-amb-alive");
    const own = actor(alive, PHASE1_ACTORS.b).placement.position;
    const lensYaw = -10 * (Math.PI / 180);
    const lens: [number, number, number] = [own[0] + 4 * Math.sin(lensYaw), 1.6, own[2] + 4 * Math.cos(lensYaw)];
    const still = step(alive, { type: "APPLY_CAMERA_PRESET", shotId: alive.id, keys: [{ frame: 0, position: lens, rotation: [0, 0, 0, 1], focalLengthMm: 35 }] });
    for (const seed of [1, 3]) {
      const shot = withAmbient(still, PHASE1_ACTORS.b, { ...ALIVE, seed });
      const stage = stageOf(shot);
      for (const frame of [...frames(shot), 12.5, 47.25]) {
        const off = headYaw(composeActorPose(stage, actor(shot, PHASE1_ACTORS.b), frame)) - lensYaw;
        expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) * (180 / Math.PI)).toBeGreaterThan(14.5);
      }
    }
  });

  it("reads the lens without its hand shake, so a shaking camera does not move the head", () => {
    const alive = createEvalShot("eval-amb-alive");
    const shaken = step(alive, { type: "SET_CAMERA_HANDHELD", shotId: alive.id, handheld: { kind: "procedural", profile: "run", seed: 4, gain: 2 } });
    const [steady, running] = [stageOf(alive), stageOf(shaken)];
    for (const frame of frames(alive)) {
      expect(composeActorPose(running, actor(shaken, PHASE1_ACTORS.b), frame)).toEqual(composeActorPose(steady, actor(alive, PHASE1_ACTORS.b), frame));
    }
  });
});
