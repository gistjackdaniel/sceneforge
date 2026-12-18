import { describe, expect, it } from "vitest";
import { quatFromAxisAngle, quatMul, quatRotate } from "../sceneAuthoring/math";
import {
  HANDHELD_PROFILES,
  HANDHELD_PROFILE_TABLE,
  SHAKE_BANDS_HZ,
  applyShake,
  bandRms,
  handheldLayerSchema,
  lowpassPoses,
  proceduralShake,
  residualOffsets,
  sampleOffsets,
  scaleOffset,
  type CameraPose,
  type ShakeOffset,
} from "./handheld";

const RADIANS = Math.PI / 180;
const ZERO: ShakeOffset = { yaw: 0, pitch: 0, roll: 0, translation: [0, 0, 0] };
const closeTo = (values: readonly number[], digits: number) => values.map((value) => expect.closeTo(value, digits));

describe("procedural handheld shake", () => {
  // 240 s so the 0.05 Hz band sees twelve cycles and a band edge is several DFT bins from the nearest sine; 30 Hz still
  // resolves the 12 Hz band. Walk's 0.5-1 Hz band beats its 0.9 Hz gait against one noise sine, up to about 13% by seed.
  it.each(HANDHELD_PROFILES)("%s has the table's yaw RMS, and half of it in roll, in every band", (profile) => {
    const fps = 30;
    const samples = Array.from({ length: 240 * fps }, (_, frame) => proceduralShake(profile, 1, 1, frame / fps));
    const yaw = samples.map((offset) => offset.yaw);
    const roll = samples.map((offset) => offset.roll);
    SHAKE_BANDS_HZ.forEach((band, index) => {
      const table = HANDHELD_PROFILE_TABLE[profile].rotationRmsDeg[index] * RADIANS;
      expect(bandRms(yaw, fps, band) / table).toBeGreaterThan(0.85);
      expect(bandRms(yaw, fps, band) / table).toBeLessThan(1.15);
      expect(bandRms(roll, fps, band) / (table / 2)).toBeGreaterThan(0.85);
      expect(bandRms(roll, fps, band) / (table / 2)).toBeLessThan(1.15);
    });
  });

  it("gives the same shake for the same seed and a different one for another seed", () => {
    const times = [0.1, 0.7, 2.3, 9.9];
    for (const profile of HANDHELD_PROFILES) {
      const take = (seed: number) => times.map((seconds) => proceduralShake(profile, seed, 1, seconds));
      expect(take(3)).toEqual(take(3));
      expect(take(3)).not.toEqual(take(4));
    }
    // Forty other seeds push seed 3 out of the kept sines; it comes back the same.
    const first = proceduralShake("walk", 3, 1, 2.3);
    for (let seed = 100; seed < 140; seed += 1) proceduralShake("walk", seed, 1, 2.3);
    expect(proceduralShake("walk", 3, 1, 2.3)).toEqual(first);
  });

  it("is exactly zero at 0 s and at gain 0", () => {
    for (const profile of HANDHELD_PROFILES) {
      expect(proceduralShake(profile, 11, 1, 0)).toEqual(ZERO);
      expect(proceduralShake(profile, 11, 4, 0)).toEqual(ZERO);
      for (const seconds of [0.04, 1.5, 7.25]) expect(proceduralShake(profile, 11, 0, seconds)).toEqual(ZERO);
    }
  });

  it("gives a 24 fps take and a 60 fps take the same shake at the instants they share", () => {
    for (let instant = 0; instant <= 48; instant += 1) {
      expect(proceduralShake("walk", 5, 1, (2 * instant) / 24)).toEqual(proceduralShake("walk", 5, 1, (5 * instant) / 60));
    }
  });
});

describe("recorded handheld split", () => {
  const fps = 24;
  const base = quatMul(quatFromAxisAngle([0, 1, 0], 30 * RADIANS), quatFromAxisAngle([1, 0, 0], -10 * RADIANS));
  const forward = quatRotate(base, [0, 0, -1]);
  const dolly = (seconds: number) => [1, 1.6, 4].map((start, axis) => start + 0.5 * seconds * forward[axis]);
  const wobble = (seconds: number) => 0.5 * RADIANS * Math.sin(2 * Math.PI * 6 * seconds);
  const raw: CameraPose[] = Array.from({ length: 6 * fps + 1 }, (_, frame) => {
    const [x, y, z] = dolly(frame / fps);
    return { position: [x, y, z], rotation: quatMul(base, quatFromAxisAngle([0, 1, 0], wobble(frame / fps))) };
  });
  const intent = lowpassPoses(raw, fps, 1);
  const residual = residualOffsets(raw, intent);
  const middle = raw.map((_, frame) => frame).filter((frame) => frame / fps >= 0.5 && frame / fps <= 6 - 0.5);

  it("lays the residual back on the intent to give the recorded path", () => {
    raw.forEach((pose, frame) => {
      const rebuilt = applyShake(intent[frame], residual[frame]);
      expect(rebuilt.position).toEqual(closeTo(pose.position, 9));
      expect(rebuilt.rotation).toEqual(closeTo(pose.rotation, 9));
    });
  });

  it("keeps a dolly in the intent and a 6 Hz yaw wobble in the residual", () => {
    for (const frame of middle) {
      const [x, y, z] = dolly(frame / fps);
      expect(Math.hypot(intent[frame].position[0] - x, intent[frame].position[1] - y, intent[frame].position[2] - z)).toBeLessThan(0.002);
    }
    const amplitude = Math.sqrt((2 * middle.reduce((sum, frame) => sum + residual[frame].yaw ** 2, 0)) / middle.length);
    expect(amplitude / (0.5 * RADIANS)).toBeGreaterThan(0.9);
    expect(amplitude / (0.5 * RADIANS)).toBeLessThan(1.1);
  });

  it("finds no hand motion in a steady dolly and pan, up to the first and last frame", () => {
    const steady: CameraPose[] = Array.from({ length: 6 * fps + 1 }, (_, frame) => {
      const [x, y, z] = dolly(frame / fps);
      return { position: [x, y, z], rotation: quatMul(quatFromAxisAngle([0, 1, 0], 30 * RADIANS * (frame / fps)), base) };
    });
    for (const offset of residualOffsets(steady, lowpassPoses(steady, fps, 1))) {
      for (const value of [offset.yaw, offset.pitch, offset.roll, ...offset.translation]) expect(Math.abs(value)).toBeLessThan(1e-9);
    }
  });

  it("leaves a camera that does not move where it is", () => {
    const still: CameraPose = { position: [2, 1.5, -3], rotation: base };
    for (const pose of lowpassPoses(Array.from({ length: 40 }, () => still), fps, 0.3)) {
      expect(pose.position).toEqual(closeTo(still.position, 12));
      expect(pose.rotation).toEqual(closeTo(still.rotation, 12));
    }
  });

  it("samples per-frame offsets linearly between frames and holds them past either end", () => {
    const first: ShakeOffset = { yaw: 0.01, pitch: -0.02, roll: 0, translation: [0.001, 0, -0.002] };
    const second: ShakeOffset = { yaw: 0.03, pitch: 0, roll: 0.01, translation: [0.003, 0.002, 0] };
    expect(sampleOffsets([first, second], 10, 0.05)).toEqual({
      yaw: expect.closeTo(0.02, 12),
      pitch: expect.closeTo(-0.01, 12),
      roll: expect.closeTo(0.005, 12),
      translation: closeTo([0.002, 0.001, -0.001], 12),
    });
    expect(sampleOffsets([first, second], 10, -1)).toEqual(first);
    expect(sampleOffsets([first, second], 10, 5)).toEqual(second);
    expect(scaleOffset(second, 2)).toEqual({ yaw: 0.06, pitch: 0, roll: 0.02, translation: [0.006, 0.004, 0] });
  });
});

describe("handheld layer", () => {
  it("accepts the three kinds and refuses a gain above 4 or a borrowed layer without a source take", () => {
    expect(handheldLayerSchema.parse({ kind: "procedural", profile: "walk", seed: 2, gain: 1 })).toEqual({
      kind: "procedural",
      profile: "walk",
      seed: 2,
      gain: 1,
    });
    expect(handheldLayerSchema.safeParse({ kind: "recorded", cutoffHz: 1, gain: 0 }).success).toBe(true);
    expect(handheldLayerSchema.safeParse({ kind: "borrowed", sourceTakeId: "take-2", cutoffHz: 1, gain: 1, offsetSeconds: 0.5 }).success).toBe(true);
    expect(handheldLayerSchema.safeParse({ kind: "recorded", cutoffHz: 1, gain: 5 }).success).toBe(false);
    expect(handheldLayerSchema.safeParse({ kind: "borrowed", cutoffHz: 1, gain: 1, offsetSeconds: 0 }).success).toBe(false);
  });
});
