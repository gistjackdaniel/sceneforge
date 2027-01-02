import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { distance, quatRotate, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { placeSomaSample } from "../sceneAuthoring/sampleTimelineMotion";
import { somaFrameSchema, somaJointPose, somaMotionSchema, type SomaFrame, type SomaMotion } from "../sceneAuthoring/somaMotion";
import {
  AMBIENT_IDLE_SOURCES, ambientSchema, defaultBreath, gazeYaw, idleLoop, layGaze, sliceSomaMotion, type Ambient, type GazeContext,
} from "./ambient";
import { breathSchema } from "./breath";

const load = (uri: string) => somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${uri}`, import.meta.url), "utf8")));
const library = AMBIENT_IDLE_SOURCES.map(({ uri, fromSeconds, toSeconds }) => sliceSomaMotion(load(uri), fromSeconds, toSeconds));
const ambient = (seed: number, energy = 0.5, gaze: Ambient["gaze"] = "auto"): Ambient => ({ version: 1, seed, energy, gaze });
const degrees = (radians: number) => (radians * 180) / Math.PI;
const angleBetween = (a: readonly number[], b: readonly number[]) =>
  degrees(2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))));
const position = (motion: SomaMotion, sample: SomaFrame, joint: string) => somaJointPose(motion, sample)[motion.joints.indexOf(joint)].position;
const yawOf = (rotation: Quat) => {
  const forward = quatRotate(rotation, [0, 0, 1]);
  return Math.atan2(forward[0], forward[2]);
};

describe("idle clips", () => {
  it("cuts a clip to the frames of its window, a clip that parses on its own and keeps the prompt it plays", () => {
    const wave = load("/motions/eval-wave.json");
    const slice = sliceSomaMotion(wave, 4.6, 7.8);
    expect(somaMotionSchema.safeParse(slice).success).toBe(true);
    expect(slice.frames).toHaveLength(97);
    expect(slice.frames[0]).toEqual(wave.frames[138]);
    expect(slice.prompt).toBe(wave.segments?.[1].prompt);
    expect(() => sliceSomaMotion(wave, 7, 9)).toThrow(RangeError);
  });

  it("starts each idle window after the arm has settled: wrists below the hips and slow for at least 2.5 s inside 4 to 8 s", () => {
    for (const [source, slice] of AMBIENT_IDLE_SOURCES.map((source, index) => [source, library[index]] as const)) {
      expect(source.fromSeconds).toBeGreaterThanOrEqual(4);
      expect(source.toSeconds).toBeLessThanOrEqual(8);
      expect(source.toSeconds - source.fromSeconds).toBeGreaterThanOrEqual(2.5);
      const wrists = slice.frames.map((frame) => ["LeftHand", "RightHand"].map((joint) => position(slice, frame, joint)));
      slice.frames.forEach((frame, index) => {
        for (const wrist of wrists[index]) expect(wrist[1]).toBeLessThan(frame.rootPosition[1]);
        if (index > 0) for (const side of [0, 1]) expect(distance(wrists[index][side], wrists[index - 1][side]) * slice.fps).toBeLessThan(0.25);
      });
    }
  });
});

describe("idle loop", () => {
  it("plays the same for one seed and differently for another, and different seeds reach both clips", () => {
    expect(idleLoop(library, ambient(7), 3.2)).toEqual(idleLoop(library, ambient(7), 3.2));
    expect(idleLoop(library, ambient(7), 3.2).sample).not.toEqual(idleLoop(library, ambient(8), 3.2).sample);
    expect(new Set(Array.from({ length: 20 }, (_, seed) => idleLoop(library, ambient(seed), 0).motion)).size).toBe(2);
    expect(() => idleLoop([], ambient(7), 0)).toThrow(RangeError);
  });

  it("loops for 30 s without a seam, on its mark, facing its way, arms down", () => {
    const placement = { position: [2, 0, -1] as Vec3, rotationEuler: [0, 0.7, 0] as Vec3, scale: [1, 1, 1] as Vec3 };
    for (const seed of [1, 2, 3, 4]) {
      let previous: SomaFrame | undefined;
      for (let step = 0; step <= 30 * 60; step += 1) {
        const { motion, sample } = idleLoop(library, ambient(seed, 1), step / 60);
        expect(somaFrameSchema.safeParse(sample).success).toBe(true);
        const before = previous;
        if (before) {
          expect(Math.max(...sample.localRotations.map((rotation, joint) => angleBetween(rotation, before.localRotations[joint])))).toBeLessThan(1);
          expect(distance(sample.rootPosition, before.rootPosition)).toBeLessThan(0.003);
        }
        const placed = placeSomaSample(placement, motion, sample);
        expect(distance(placed.position, placement.position)).toBeLessThan(0.15);
        expect(Math.abs(degrees(yawOf(sample.rootRotation) - yawOf(motion.frames[0].rootRotation)))).toBeLessThan(10);
        const hips = sample.rootPosition[1];
        for (const wrist of ["LeftHand", "RightHand"]) expect(position(motion, sample, wrist)[1]).toBeLessThan(hips);
        previous = sample;
      }
    }
  });
});

const self = { position: [0, 0, 0] as Vec3, heading: 0 };
const still = (context: GazeContext) => () => context;
const run = (seconds: number, yaw: (time: number) => number) => Array.from({ length: seconds * 60 + 1 }, (_, step) => yaw(step / 60));

describe("gaze", () => {
  it("turns to an active person on the actor's left with a positive yaw, and to one on its right with a negative yaw", () => {
    const left = still({ self, others: [{ id: "lead", head: [2, 1.6, 2], active: true }] });
    const right = still({ self, others: [{ id: "lead", head: [-2, 1.6, 2], active: true }] });
    for (const seconds of [0, 1, 7.5]) {
      expect(gazeYaw(ambient(3), seconds, left)).toBeCloseTo(Math.PI / 4, 9);
      expect(gazeYaw(ambient(3), seconds, right)).toBeCloseTo(-Math.PI / 4, 9);
    }
    const turnedAway = still({ self: { position: [0, 0, 0], heading: Math.PI / 2 }, others: [{ id: "lead", head: [2, 1.6, 2], active: true }] });
    expect(gazeYaw(ambient(3), 1, turnedAway)).toBeCloseTo(-Math.PI / 4, 9);
  });

  it("looks ahead with none, watches a named subject in sight, and turns no further than its reach", () => {
    const crowd = still({ self, others: [{ id: "lead", head: [1, 1.6, 2], active: true }, { id: "friend", head: [-2, 1.6, 2], active: false }] });
    expect(run(10, (time) => gazeYaw(ambient(5, 0.5, "none"), time, crowd)).every((yaw) => yaw === 0)).toBe(true);
    expect(gazeYaw(ambient(5, 0.5, { subjectId: "friend" }), 6, crowd)).toBeCloseTo(-Math.PI / 4, 9);
    const far = still({ self, others: [{ id: "lead", head: [3, 1.6, 0.2], active: true }] });
    expect(degrees(gazeYaw(ambient(5, 0), 1, far))).toBeCloseTo(40, 9);
    expect(degrees(gazeYaw(ambient(5, 1), 1, far))).toBeCloseTo(70, 9);
    const behind = still({ self, others: [{ id: "lead", head: [0, 1.6, -2], active: true }] });
    expect(gazeYaw(ambient(5, 1), 1, behind)).toBe(0);
  });

  it("keeps 15 degrees off the lens when the person it watches stands beside the camera", () => {
    const beside = still({ self, others: [{ id: "lead", head: [0.5, 1.6, 2.5], active: true }], camera: [0.3, 1.6, 3] });
    const lens = Math.atan2(0.3, 3);
    for (const seed of [0, 1, 2, 3]) {
      const yaws = run(20, (time) => gazeYaw(ambient(seed, 0.8), time, beside));
      expect(Math.min(...yaws.map((yaw) => degrees(Math.abs(yaw - lens))))).toBeGreaterThanOrEqual(15 - 1e-9);
      expect(Math.min(...yaws)).toBeGreaterThan(lens);
    }
    const ahead = still({ self, others: [], camera: [0, 1.6, 4] });
    for (const seed of [0, 1, 2, 3]) {
      expect(run(20, (time) => degrees(Math.abs(gazeYaw(ambient(seed), time, ahead)))).every((yaw) => Math.abs(yaw - 15) < 1e-9)).toBe(true);
    }
  });

  it("moves between dwell windows no faster than a 0.4 s blend allows", () => {
    const room = still({
      self,
      others: [
        { id: "a", head: [-2, 1.6, 1], active: false }, { id: "b", head: [2, 1.6, 1], active: false },
        { id: "c", head: [0.5, 1.6, 3], active: false },
      ],
    });
    const fastest = (2 * 70 * 1.5) / (0.4 * 60);
    for (const seed of [0, 1, 2, 3, 4, 5]) {
      const yaws = run(60, (time) => degrees(gazeYaw(ambient(seed, 1), time, room)));
      const steps = yaws.slice(1).map((yaw, index) => Math.abs(yaw - yaws[index]));
      expect(Math.max(...steps)).toBeLessThanOrEqual(fastest + 1e-9);
      expect(new Set(yaws.map((yaw) => yaw.toFixed(3))).size).toBeGreaterThan(3);
    }
  });

  it("turns the neck and head to the actor's left and leaves every other joint as it was", () => {
    const motion = library[0];
    const bind: SomaFrame = { ...motion.frames[0], rootRotation: [0, 0, 0, 1], localRotations: motion.joints.map((): Quat => [0, 0, 0, 1]) };
    const turned = layGaze({ motion, sample: bind }, 0.5);
    const head = somaJointPose(motion, turned.sample)[motion.joints.indexOf("Head")].rotation;
    expect(quatRotate(head, [0, 0, 1])).toEqual([Math.sin(0.5), 0, Math.cos(0.5)].map((value) => expect.closeTo(value, 9)));
    const idle = idleLoop(library, ambient(2), 1.7);
    const laid = layGaze(idle, -0.4);
    expect([laid.sample.rootPosition, laid.sample.rootRotation, laid.sample.rootHeading]).toEqual([idle.sample.rootPosition, idle.sample.rootRotation, idle.sample.rootHeading]);
    motion.joints.forEach((joint, index) => {
      if (["Neck1", "Neck2", "Head"].includes(joint)) expect(laid.sample.localRotations[index]).not.toEqual(idle.sample.localRotations[index]);
      else expect(laid.sample.localRotations[index]).toEqual(idle.sample.localRotations[index]);
    });
  });
});

describe("ambient", () => {
  it("accepts auto, none, or a subject to watch, and an energy from 0 to 1", () => {
    for (const gaze of ["auto", "none", { subjectId: "lead" }] as const) expect(ambientSchema.safeParse(ambient(1, 0.3, gaze)).success).toBe(true);
    expect(ambientSchema.safeParse(ambient(1, 1.2)).success).toBe(false);
    expect(ambientSchema.safeParse({ ...ambient(1), seed: 1.5 }).success).toBe(false);
  });

  it("draws a resting breath from the seed that the breath layer accepts", () => {
    const breaths = Array.from({ length: 20 }, (_, seed) => defaultBreath(ambient(seed)));
    for (const breath of breaths) {
      expect(breathSchema.parse(breath)).toEqual(breath);
      expect(breath.perMinute).toBeGreaterThanOrEqual(12);
      expect(breath.perMinute).toBeLessThanOrEqual(18);
      expect(breath.chestDegrees).toBeGreaterThanOrEqual(1.5);
      expect(breath.chestDegrees).toBeLessThanOrEqual(2.5);
      expect(breath.shoulderDegrees).toBeGreaterThanOrEqual(0.8);
      expect(breath.shoulderDegrees).toBeLessThanOrEqual(1.6);
    }
    expect(defaultBreath(ambient(4))).toEqual(defaultBreath(ambient(4)));
    expect(new Set(breaths.map((breath) => breath.perMinute)).size).toBeGreaterThan(1);
  });
});
