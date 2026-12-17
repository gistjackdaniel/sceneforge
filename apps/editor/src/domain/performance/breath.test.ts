import { describe, expect, it } from "vitest";
import { loadPublicMotion } from "../../presentation/scene/phase1ActorFixture";
import type { Quat } from "../sceneAuthoring/math";
import { sampleSomaMotion, somaJointPose } from "../sceneAuthoring/somaMotion";
import { inhaled, layBreath, type Breath } from "./breath";
import type { SomaSkeleton } from "./take";

const wave = loadPublicMotion("step-and-wave");
const breath: Breath = { perMinute: 15, chestDegrees: 4, shoulderDegrees: 6, startFrame: 0 };
const position = (source: { motion: SomaSkeleton; sample: ReturnType<typeof sampleSomaMotion> }, joint: string) =>
  somaJointPose(source.motion, source.sample)[source.motion.joints.indexOf(joint)].position;
const bind = { motion: wave, sample: { ...sampleSomaMotion(wave, 0), rootPosition: [0, 0, 0] as [number, number, number],
  rootRotation: [0, 0, 0, 1] as Quat, localRotations: wave.joints.map((): Quat => [0, 0, 0, 1]) } };

describe("breath", () => {
  it("fills over half a breath and empties over the other half", () => {
    expect([0, 30, 60, 90, 120].map((frame) => inhaled(breath, frame, 30))).toEqual([0, 0.5, 1, 0.5, 0].map((value) => expect.closeTo(value, 9)));
  });

  it("lifts both shoulders and leans the chest back at the top of a breath, and nothing below the chest moves", () => {
    const full = layBreath(bind, breath, 60, 30);
    for (const shoulder of ["LeftArm", "RightArm"]) expect(position(full, shoulder)[1]).toBeGreaterThan(position(bind, shoulder)[1] + 0.005);
    expect(position(full, "Head")[2]).toBeLessThan(position(bind, "Head")[2] - 0.005);
    for (const joint of ["Hips", "Spine1", "LeftLeg", "RightFoot"]) expect(position(full, joint)).toEqual(position(bind, joint));
  });

  it("leaves the pose as it was with empty lungs and on a moving clip keeps the clip's root", () => {
    expect(layBreath(bind, breath, 0, 30).sample.localRotations).toEqual(bind.sample.localRotations);
    const moving = { motion: wave, sample: sampleSomaMotion(wave, 1.3) };
    const laid = layBreath(moving, breath, 60, 30);
    expect([laid.sample.rootPosition, laid.sample.rootHeading]).toEqual([moving.sample.rootPosition, moving.sample.rootHeading]);
    expect(laid.sample.localRotations[wave.joints.indexOf("RightShin")]).toEqual(moving.sample.localRotations[wave.joints.indexOf("RightShin")]);
  });
});
