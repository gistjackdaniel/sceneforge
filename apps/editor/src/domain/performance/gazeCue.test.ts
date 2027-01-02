import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import { quatFromAxisAngle, quatMul, quatRotate } from "../sceneAuthoring/math";
import { PHASE1_ACTORS } from "../sceneAuthoring/phase1Demo";
import { somaHeading, somaJointPose, somaMotionSchema } from "../sceneAuthoring/somaMotion";
import { applyShotCommand } from "../shot/evolve";
import { motionConditionGraph } from "../shot/motionConditions";
import { generateHash } from "../shot/queries";
import { subjectId, type PosedSubject, type Shot, type ShotCommand } from "../shot/types";
import { actorStage, composeActorPose, type ActorPose } from "./compose";
import type { GazeCue } from "./gazeCue";

const shot = createEvalShot("eval-k1-high");
const [a, b] = [subjectId(PHASE1_ACTORS.a), subjectId(PHASE1_ACTORS.b)];
const clips = new Map(Object.entries(shot.motionSources ?? {}).map(([id, source]) => [id, somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${source.uri}`, import.meta.url), "utf8")))]));
const apply = (to: Shot, command: ShotCommand) => {
  const edited = applyShotCommand(to, command, "2026-12-25T00:00:00.000Z");
  if (!edited.ok) throw new Error(edited.reason);
  return edited;
};
const looking = (cues: readonly GazeCue[], id = a) => apply(shot, { type: "SET_SUBJECT_GAZE", shotId: shot.id, subjectId: id, cues }).shot;
const poseOf = (of: Shot, id: string, frame: number) =>
  composeActorPose(actorStage(of, motionConditionGraph(of), clips), of.subjects.find((subject): subject is PosedSubject => subject.id === id)!, frame);
/** Degrees: the way the head faces about up, and above level. */
const headOf = (pose: ActorPose) => {
  const { motion, sample } = pose.source!;
  const turn = quatMul(pose.rotation, quatFromAxisAngle([0, 1, 0], -somaHeading(sample)));
  const [x, y, z] = quatRotate(quatMul(turn, somaJointPose(motion, sample)[motion.joints.indexOf("Head")].rotation), [0, 0, 1]);
  return { yaw: (Math.atan2(x, z) * 180) / Math.PI, pitch: (Math.asin(y) * 180) / Math.PI };
};
const toward = (of: Shot, from: string, to: string, frame: number) => {
  const [p, q] = [poseOf(of, from, frame).position, poseOf(of, to, frame).position];
  const body = quatRotate(poseOf(of, from, frame).rotation, [0, 0, 1]);
  const heading = (Math.atan2(body[0], body[2]) * 180) / Math.PI;
  const away = (Math.atan2(q[0] - p[0], q[2] - p[2]) * 180) / Math.PI - heading;
  return heading + Math.max(-75, Math.min(75, ((away + 540) % 360) - 180));
};

describe("where the director has an actor look", () => {
  it("turns the head to the other person, moving no other joint, and gives it back after", () => {
    const seen = looking([{ startFrame: 24, endFrame: 56, at: { subjectId: b } }]);
    for (const frame of [32, 40, 55]) {
      expect(headOf(poseOf(seen, a, frame)).yaw).toBeCloseTo(toward(seen, a, b, frame), 0);
      expect(headOf(poseOf(seen, a, frame)).pitch).toBeCloseTo(0, 0);
      const [was, is] = [poseOf(shot, a, frame), poseOf(seen, a, frame)];
      const moved = is.source!.sample.localRotations.flatMap((rotation, joint) => (rotation.every((value, axis) => Math.abs(value - was.source!.sample.localRotations[joint][axis]) < 1e-9) ? [] : [is.source!.motion.joints[joint]]));
      expect(moved).toEqual(["Neck1", "Neck2", "Head"]);
      expect(is.position).toEqual(was.position);
    }
    for (const frame of [0, 24, 63, 100]) expect(poseOf(seen, a, frame)).toEqual(poseOf(shot, a, frame));
  });
  it("lifts a hanging head to a face, and lowers one to the floor", () => {
    const bowed = 40;
    expect(headOf(poseOf(shot, b, bowed)).pitch).toBeLessThan(-15);
    expect(headOf(poseOf(looking([{ startFrame: 0, endFrame: 128, at: { subjectId: a } }], b), b, bowed)).pitch).toBeCloseTo(0, 0);
    const lowered = looking([{ startFrame: 100, endFrame: 128, at: "floor" }]);
    expect(headOf(poseOf(lowered, a, 120)).pitch).toBeCloseTo(-40, 0);
    expect(headOf(poseOf(lowered, a, 120)).yaw).toBeCloseTo(headOf(poseOf(shot, a, 120)).yaw, 0);
  });
  it("never jumps, not even where one look follows another", () => {
    const seen = looking([{ startFrame: 20, endFrame: 60, at: { subjectId: b } }, { startFrame: 60, endFrame: 128, at: "floor" }]);
    let before = headOf(poseOf(seen, a, 0));
    for (let frame = 0.5; frame < 128; frame += 0.5) {
      const now = headOf(poseOf(seen, a, frame));
      expect(Math.abs(now.yaw - before.yaw)).toBeLessThan(16);
      expect(Math.abs(now.pitch - before.pitch)).toBeLessThan(16);
      before = now;
    }
  });
  it("is an edit that undoes, changes what a cut is made from, and needs an actor", () => {
    const edited = apply(shot, { type: "SET_SUBJECT_GAZE", shotId: shot.id, subjectId: a, cues: [{ startFrame: 24, endFrame: 56, at: "floor" }] });
    expect(generateHash(edited.shot)).not.toBe(generateHash(shot));
    expect(generateHash(apply(edited.shot, edited.inverse!).shot)).toBe(generateHash(shot));
    expect(applyShotCommand(shot, { type: "SET_SUBJECT_GAZE", shotId: shot.id, subjectId: a, cues: [{ startFrame: 24, endFrame: 20, at: "floor" }] }).ok).toBe(false);
  });
});
