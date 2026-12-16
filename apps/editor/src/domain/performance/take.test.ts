import { describe, expect, it } from "vitest";
import { loadPublicMotion } from "../../presentation/scene/phase1ActorFixture";
import { quatMul, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { sampleSomaMotion, somaJointPose } from "../sceneAuthoring/somaMotion";
import type { FaceTrack } from "./faceTrack";
import {
  actorPerformanceAt,
  bodyTrackFromFrames,
  layBodyTrack,
  nextTakeLabel,
  performanceTakeSchema,
  performanceTakesSchema,
  rotationsFromAims,
  setTakeApplied,
  takeFromBodyTrack,
  takeFromRecording,
  type BodyTrack,
  type BoneAims,
  type PerformanceTake,
  type RecordedFrame,
} from "./take";

const wave = loadPublicMotion("step-and-wave");
const skeleton = { joints: wave.joints, jointParents: wave.jointParents, jointOffsets: wave.jointOffsets };
const index = (joint: string) => wave.joints.indexOf(joint);
const unit = (v: readonly number[]): Vec3 => {
  const length = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / length, v[1] / length, v[2] / length];
};
const up: Vec3 = [0, 1, 0];
const forward: Vec3 = [0, 0, 1];
const down: Vec3 = [0, -1, 0];
const outLeft = unit([1, 0.4, 0.3]);

/** The direction of a bone in a SOMA pose, by the same forward kinematics the rig is posed from. */
const boneDirection = (localRotations: readonly (readonly number[])[], from: string, to: string) => {
  const joints = somaJointPose(skeleton, { rootPosition: [0, 0, 0], rootRotation: localRotations[0] as Quat, localRotations: localRotations as Quat[] });
  return unit(joints[index(to)].position.map((value, axis) => value - joints[index(from)].position[axis]));
};
const bindPose = () => wave.joints.map((): Quat => [0, 0, 0, 1]);
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const trackOf = (startFrame: number, rows: Array<Record<string, Quat>>): BodyTrack => {
  const decides = Object.keys(rows[0]);
  return {
    ...skeleton, decides, covers: "upper", hands: false, fps: 30, sourceFps: 30, startFrame,
    frames: rows.map((row) => ({ rotations: decides.map((joint) => row[joint]), observed: { body: true, leftHand: false, rightHand: false } })),
    provenance: { reader: "test" },
  };
};

const take = (id: string, startFrame: number, endFrame: number, applied: boolean): PerformanceTake => ({
  id, name: id, span: { startFrame, endFrame }, source: "webcam", createdAt: "2026-12-14T00:00:00.000Z", applied,
  body: trackOf(startFrame, [{ LeftArm: [0, 0, 0, 1] }]),
  checks: { lostBody: 0, frozen: 0, jitterDegrees: 0 },
});

describe("performance take body", () => {
  it("turns the webcam's bone directions into SOMA rotations that point those bones the same way", () => {
    const aims: BoneAims = { Chest: unit([0, 1, 0.3]), LeftArm: up, LeftForeArm: forward, RightArm: down, RightForeArm: outLeft };
    const rotations = rotationsFromAims(skeleton, aims);
    expect(Object.keys(rotations).sort()).toEqual(["Chest", "LeftArm", "LeftForeArm", "RightArm", "RightForeArm"]);
    const pose = bindPose().map((rotation, joint) => rotations[wave.joints[joint]] ?? rotation);
    expect(dot(boneDirection(pose, "Chest", "Neck1"), aims.Chest)).toBeGreaterThan(0.99999);
    expect(dot(boneDirection(pose, "LeftArm", "LeftForeArm"), up)).toBeGreaterThan(0.99999);
    expect(dot(boneDirection(pose, "LeftForeArm", "LeftHand"), forward)).toBeGreaterThan(0.99999);
    expect(dot(boneDirection(pose, "RightArm", "RightForeArm"), down)).toBeGreaterThan(0.99999);
    expect(dot(boneDirection(pose, "RightForeArm", "RightHand"), outLeft)).toBeGreaterThan(0.99999);
  });

  it("records webcam frames as a 30 fps track that plays the recorded arms back at those shot frames", () => {
    const frames = new Map<number, RecordedFrame>([
      [10, { body: { LeftArm: up, LeftForeArm: up }, face: { jawOpen: 0.5 } }],
      [11, {}],
      [12, { body: { LeftArm: forward, LeftForeArm: forward }, face: { jawOpen: 1 } }],
      [13, { body: { LeftArm: outLeft, LeftForeArm: outLeft } }],
    ]);
    // A 30 fps shot, so each shot frame is one sample of the track.
    const recorded = takeFromRecording({ span: { startFrame: 10, endFrame: 14 }, shotFps: 30, skeleton, frames, createdAt: "now" });
    if (!recorded?.body || !recorded.face) throw new Error("Expected a body and a face track.");
    expect(performanceTakeSchema.safeParse({ ...recorded, id: "take-1", name: "Take 1", applied: true }).success).toBe(true);
    const body = recorded.body;
    expect({ decides: body.decides, fps: body.fps, startFrame: body.startFrame, frames: body.frames.length })
      .toEqual({ decides: ["LeftArm", "LeftForeArm"], fps: 30, startFrame: 10, frames: 4 });
    // Frame 11 saw no body: it is not observed, and the arm turns from frame 10's pose to frame 12's through it.
    expect(body.frames.map((frame) => frame.observed.body)).toEqual([true, false, true, true]);
    expect(recorded.checks.lostBody).toBe(0.25);
    const at = (shotFrame: number) => layBodyTrack(undefined, body, shotFrame, 30).sample.localRotations;
    expect(dot(boneDirection(at(10), "LeftArm", "LeftForeArm"), up)).toBeGreaterThan(0.9999);
    const halfway = boneDirection(at(11), "LeftArm", "LeftForeArm");
    expect(Math.acos(dot(halfway, up))).toBeCloseTo(Math.acos(dot(halfway, forward)), 4);
    expect(dot(halfway, up)).toBeGreaterThan(0.5);
    expect(dot(boneDirection(at(12), "LeftArm", "LeftForeArm"), forward)).toBeGreaterThan(0.9999);
    expect(dot(boneDirection(at(12), "LeftForeArm", "LeftHand"), forward)).toBeGreaterThan(0.9999);
    expect(dot(boneDirection(at(13), "LeftForeArm", "LeftHand"), outLeft)).toBeGreaterThan(0.9999);
    expect(actorPerformanceAt({ performanceTakes: [{ ...recorded, id: "take-1", name: "Take 1", applied: true }] }, 12, 30).face).toEqual({ jawOpen: 1 });
  });

  it("resamples a 24 fps shot's webcam frames to 30 fps and keeps the shot's rate as the source rate", () => {
    const frames = new Map(Array.from({ length: 5 }, (_, frame): [number, BoneAims] => [frame, { LeftArm: frame < 4 ? up : down }]));
    const track = bodyTrackFromFrames(skeleton, frames, 24);
    if (!track) throw new Error("Expected a track.");
    // Four shot frames at 24 fps are 1/6 s: six samples at 30 fps, the last on shot frame 4.
    expect({ fps: track.fps, sourceFps: track.sourceFps, frames: track.frames.length }).toEqual({ fps: 30, sourceFps: 24, frames: 6 });
    const at = (shotFrame: number) => layBodyTrack(undefined, track, shotFrame, 24).sample.localRotations;
    expect(dot(boneDirection(at(0), "LeftArm", "LeftForeArm"), up)).toBeGreaterThan(0.9999);
    expect(dot(boneDirection(at(4), "LeftArm", "LeftForeArm"), down)).toBeGreaterThan(0.9999);
  });

  it("fills shot frames that playback skipped by turning between the frames it reached, without calling them lost", () => {
    const frames = new Map<number, RecordedFrame>([[0, { body: { LeftArm: up } }], [4, { body: { LeftArm: forward } }]]);
    const recorded = takeFromRecording({ span: { startFrame: 0, endFrame: 5 }, shotFps: 30, skeleton, frames, createdAt: "now" });
    if (!recorded?.body) throw new Error("Expected a body track.");
    expect(recorded.checks.lostBody).toBe(0);
    expect(recorded.body.frames.every((frame) => frame.observed.body)).toBe(true);
    const halfway = boneDirection(layBodyTrack(undefined, recorded.body, 2, 30).sample.localRotations, "LeftArm", "LeftForeArm");
    expect(Math.acos(dot(halfway, up))).toBeCloseTo(Math.acos(dot(halfway, forward)), 4);
    expect(recorded.checks.frozen).toBe(0);
  });

  it("saves nothing when the camera saw nothing inside the span", () => {
    const frames = new Map<number, RecordedFrame>([[4, { body: { LeftArm: up } }], [6, {}]]);
    expect(takeFromRecording({ span: { startFrame: 5, endFrame: 10 }, shotFps: 24, skeleton, frames, createdAt: "now" })).toBeUndefined();
  });

  it("lays an upper-body take over the shot's clip: hips, legs and root stay the clip's, the arms take the take's rotations", () => {
    const below = { motion: wave, sample: sampleSomaMotion(wave, 1.2) };
    const arm = rotationsFromAims(skeleton, { LeftArm: up, LeftForeArm: forward });
    const laid = layBodyTrack(below, trackOf(0, [arm]), 10, 24);
    for (const joint of ["Hips", "Spine1", "LeftShoulder", "LeftLeg", "LeftShin", "LeftFoot", "RightLeg", "RightFoot", "RightArm"]) {
      expect(laid.sample.localRotations[index(joint)], joint).toEqual(below.sample.localRotations[index(joint)]);
    }
    expect(laid.sample.localRotations[index("LeftArm")]).toEqual(arm.LeftArm);
    expect(laid.sample.localRotations[index("LeftForeArm")]).toEqual(arm.LeftForeArm);
    expect([laid.sample.rootPosition, laid.sample.rootHeading]).toEqual([below.sample.rootPosition, below.sample.rootHeading]);
  });

  it("turns the clip's chest only by how far the performer's chest leaves its first second", () => {
    const below = { motion: wave, sample: sampleSomaMotion(wave, 1.2) };
    const seated = rotationsFromAims(skeleton, { Chest: unit([0, 1, 0.5]) }).Chest;
    const leaning = rotationsFromAims(skeleton, { Chest: unit([0.3, 1, 0.5]) }).Chest;
    const track = trackOf(0, [...Array.from({ length: 30 }, () => ({ Chest: seated })), ...Array.from({ length: 30 }, () => ({ Chest: leaning }))]);
    const chest = (shotFrame: number) => layBodyTrack(below, track, shotFrame, 30).sample.localRotations[index("Chest")];
    const clipChest = below.sample.localRotations[index("Chest")] as Quat;
    chest(10).forEach((value, axis) => expect(value).toBeCloseTo(clipChest[axis], 6));
    const turned = quatMul(quatMul(leaning, [-seated[0], -seated[1], -seated[2], seated[3]]), clipChest);
    chest(45).forEach((value, axis) => expect(value).toBeCloseTo(turned[axis], 6));
  });

  it("reports a still body as frozen and a shaking one as jittery", () => {
    const span = { startFrame: 0, endFrame: 6 };
    const recorded = (aim: (frame: number) => Vec3) => takeFromRecording({ span, shotFps: 30, skeleton, createdAt: "now",
      frames: new Map(Array.from({ length: 6 }, (_, frame): [number, RecordedFrame] => [frame, { body: { LeftArm: aim(frame) } }])) });
    expect(recorded(() => [1, 0, 0])?.checks).toEqual({ lostBody: 0, frozen: 1, jitterDegrees: 0 });
    // 0.4° a frame at 30 fps is a slow gesture, 12°/s, not a frozen arm.
    const slow = (frame: number): Vec3 => [Math.cos(frame * 0.4 * Math.PI / 180), Math.sin(frame * 0.4 * Math.PI / 180), 0];
    expect(recorded(slow)?.checks.frozen).toBe(0);
    // 0.02° a frame is 0.6°/s: still.
    expect(recorded((frame) => [Math.cos(frame * 0.02 * Math.PI / 180), Math.sin(frame * 0.02 * Math.PI / 180), 0])?.checks.frozen).toBe(1);
    const shaking = recorded((frame) => (frame % 2 ? [Math.cos(0.2), Math.sin(0.2), 0] : [1, 0, 0]));
    expect(shaking?.checks.frozen).toBe(0);
    // Each inner sample sits 0.2 rad from the midpoint of its neighbours.
    expect(shaking?.checks.jitterDegrees).toBeCloseTo(0.2 * 180 / Math.PI, 1);
  });

  it("starts a file take's body at the span's first frame and counts frames the reader filled in as lost", () => {
    const read = trackOf(0, [{ Hips: [0, 0, 0, 1] }, { Hips: [0, 0, 0, 1] }, { Hips: [0, 0, 0, 1] }, { Hips: [0, 0, 0, 1] }]);
    read.frames[1].observed.body = false;
    const recorded = takeFromBodyTrack({ span: { startFrame: 24, endFrame: 28 }, body: { ...read, covers: "full" }, createdAt: "now" });
    expect([recorded.source, recorded.body?.startFrame, recorded.checks.lostBody]).toEqual(["file", 24, 0.25]);
    expect(performanceTakeSchema.safeParse({ ...recorded, id: "take-1", name: "Take 1", applied: true }).success).toBe(true);
  });

  it("lays a full-body take over the shot's clip: the take turns the hips and legs, the shot keeps the root where it stands", () => {
    const below = { motion: wave, sample: sampleSomaMotion(wave, 1.2) };
    const bent: Quat = [Math.sin(0.4), 0, 0, Math.cos(0.4)];
    const laid = layBodyTrack(below, trackOf(0, [{ Hips: bent, LeftLeg: bent, RightShin: bent }]), 10, 24);
    expect(["Hips", "LeftLeg", "RightShin"].map((joint) => laid.sample.localRotations[index(joint)])).toEqual([bent, bent, bent]);
    expect(laid.sample.rootRotation).toEqual(bent);
    expect([laid.sample.rootPosition, laid.sample.rootHeading]).toEqual([below.sample.rootPosition, below.sample.rootHeading]);
  });

  it("starts the track at the first frame that saw the body and keeps unseen frames after it", () => {
    const frames = new Map<number, BoneAims>([[3, {}], [4, { LeftArm: up }], [5, {}], [6, {}]]);
    const track = bodyTrackFromFrames(skeleton, frames, 30);
    expect(track?.startFrame).toBe(4);
    expect(track?.frames.map((frame) => frame.observed.body)).toEqual([true, false, false]);
  });
});

describe("performance takes of an actor", () => {
  it("moves the actor only inside an applied take's span, and the actor's own face plays elsewhere", () => {
    const face: FaceTrack = { fps: 24, startFrame: 0, channels: ["mouthSmileLeft"], samples: Array.from({ length: 60 }, () => [0.25]) };
    const actor = { performanceTakes: [take("take-1", 10, 20, true), take("take-2", 30, 40, false)], face };
    expect(actorPerformanceAt(actor, 9.5, 24)).toEqual({ take: undefined, face: { mouthSmileLeft: 0.25 } });
    expect(actorPerformanceAt(actor, 10, 24).take?.id).toBe("take-1");
    expect(actorPerformanceAt(actor, 19.9, 24).take?.id).toBe("take-1");
    expect(actorPerformanceAt(actor, 35, 24).take).toBeUndefined();
    expect(actorPerformanceAt(actor, 15, 24).face).toEqual({ mouthSmileLeft: 0.25 });
  });

  it("plays one take per frame: applying a take releases the applied takes it overlaps", () => {
    const takes = [take("take-1", 0, 60, true), take("take-2", 60, 120, true), take("take-3", 30, 90, false)];
    const picked = setTakeApplied(takes, "take-3", true);
    expect(picked?.map((item) => item.applied)).toEqual([false, false, true]);
    expect(setTakeApplied(takes, "take-2", false)?.map((item) => item.applied)).toEqual([true, false, false]);
    expect(setTakeApplied(takes, "missing", true)).toBeUndefined();
    expect(performanceTakesSchema.safeParse(picked).success).toBe(true);
    expect(performanceTakesSchema.safeParse([take("take-1", 0, 60, true), take("take-2", 59, 70, true)]).success).toBe(false);
    expect(performanceTakesSchema.safeParse([take("take-1", 0, 60, true), take("take-1", 60, 70, false)]).success).toBe(false);
  });

  it("names the next take past the ones the actor has", () => {
    expect(nextTakeLabel([])).toEqual({ id: "take-1", name: "Take 1" });
    expect(nextTakeLabel([take("take-2", 0, 10, true)])).toEqual({ id: "take-3", name: "Take 3" });
  });
});
