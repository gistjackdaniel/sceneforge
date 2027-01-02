import { describe, expect, it } from "vitest";
import { bodyLength, mannequin, proxyDetail, standing, type Joints } from "./conditionBody";
import { createEvalShot } from "../sceneAuthoring/evalShots";

type Vec3 = [number, number, number];

/** A 1.6 m figure that faces +Z, bound with the arms straight out to the sides. */
const T_POSE: Record<string, Vec3> = {
  Hips: [0, 0.9, 0], Neck1: [0, 1.4, 0], Head: [0, 1.5, 0], HeadEnd: [0, 1.7, 0], LeftEye: [0.03, 1.58, 0.08], RightEye: [-0.03, 1.58, 0.08],
  LeftArm: [0.2, 1.35, 0], LeftForeArm: [0.5, 1.35, 0], LeftHand: [0.75, 1.35, 0], LeftHandMiddle4: [0.9, 1.35, 0],
  RightArm: [-0.2, 1.35, 0], RightForeArm: [-0.5, 1.35, 0], RightHand: [-0.75, 1.35, 0], RightHandMiddle4: [-0.9, 1.35, 0],
  LeftLeg: [0.1, 0.85, 0], LeftShin: [0.1, 0.45, 0], LeftFoot: [0.1, 0.08, 0], LeftToeBase: [0.1, 0, 0.13],
  RightLeg: [-0.1, 0.85, 0], RightShin: [-0.1, 0.45, 0], RightFoot: [-0.1, 0.08, 0], RightToeBase: [-0.1, 0, 0.13],
};
const rest: Joints = (name) => T_POSE[name];
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("condition body", () => {
  it("measures leg, spine and head, and gives nothing for a rig without them", () => {
    expect(bodyLength(rest)).toBeCloseTo(0.4 + 0.37 + 0.5 + 0.1 + 0.2);
    expect(bodyLength((name) => (name === "Head" ? undefined : T_POSE[name]))).toBeUndefined();
  });

  it("builds every part of the mannequin on the joints, with radii that grow with the body", () => {
    const size = bodyLength(rest)!;
    const capsules = mannequin(rest, size);
    expect(capsules).toHaveLength(20);
    const thigh = (parts: typeof capsules) => parts.find((capsule) => capsule.from === T_POSE.LeftLeg && capsule.to === T_POSE.LeftShin);
    expect(thigh(capsules)?.radius).toBeCloseTo(0.05 * size);
    expect(thigh(mannequin(rest, size * 2))?.radius).toBeCloseTo(0.1 * size);
  });

  it("marks the front: the nose is ahead of the eyes and the heel behind the toes, on the floor", () => {
    const size = bodyLength(rest)!;
    const capsules = mannequin(rest, size);
    const nose = capsules.find((capsule) => capsule.radius === 0.012 * size)!;
    expect(nose.to[2]).toBeGreaterThan(nose.from[2]);
    expect(nose.to[1]).toBeLessThan(nose.from[1]);
    const foot = capsules.find((capsule) => capsule.to === T_POSE.LeftToeBase)!;
    expect(foot.from[2]).toBeLessThan(foot.to[2]);
    expect(foot.from[1] - foot.radius).toBeCloseTo(0, 1);
  });

  it("leaves out a part whose joint the rig lacks", () => {
    const noHands: Joints = (name) => (name.includes("HandMiddle") || name.includes("Eye") ? undefined : T_POSE[name]);
    expect(mannequin(noHands, 1.5)).toHaveLength(17);
  });

  it("stands a T pose with the arms down, bone lengths kept, legs and head untouched", () => {
    const stood = standing(rest);
    for (const side of ["Left", "Right"] as const) {
      const chain = [`${side}Arm`, `${side}ForeArm`, `${side}Hand`, `${side}HandMiddle4`];
      const points = chain.map((name) => stood(name)!);
      for (let index = 1; index < chain.length; index += 1) {
        expect(distance(points[index], points[index - 1])).toBeCloseTo(distance(T_POSE[chain[index]], T_POSE[chain[index - 1]]));
        expect(points[index][1]).toBeLessThan(points[index - 1][1]);
      }
      // The hand hangs just outside the shoulder, not at arm's length.
      const out = Math.abs(points[3][0]) - Math.abs(points[0][0]);
      expect(out).toBeGreaterThan(0.05);
      expect(out).toBeLessThan(0.2);
    }
    expect(stood("LeftArm")).toEqual(T_POSE.LeftArm);
    expect(stood("LeftShin")).toEqual(T_POSE.LeftShin);
    expect(stood("HeadEnd")).toEqual(T_POSE.HeadEnd);
  });

  it("reads the hand-set detail of an actor and takes high without one", () => {
    const actors = (id: Parameters<typeof createEvalShot>[0]) => createEvalShot(id).subjects.filter((subject) => subject.kind === "human");
    expect(actors("eval-e-move").map(proxyDetail)).toEqual(["high", "high"]);
    expect(actors("eval-k1-low").map(proxyDetail)).toEqual(["low", "low"]);
    expect(proxyDetail(undefined)).toBe("high");
  });
});
