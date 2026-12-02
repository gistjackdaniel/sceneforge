import { describe, expect, it } from "vitest";
import { CONDITION_SPECS, conditionFrameSchedule, conditionSize, instanceColor } from "./conditionPasses";

const h3 = CONDITION_SPECS["h3-ref2va"];
const wan22 = CONDITION_SPECS["wan2.2-fun-5b-camera"];
const protocolShot = { fps: 16, durationFrames: 128 };

describe("condition bundle shape", () => {
  it("samples a 16 fps shot at 24 fps by time, without repeating a shot frame", () => {
    const times = conditionFrameSchedule(h3, protocolShot);
    expect(times.length).toBe(192);
    expect(times[3]).toBeCloseTo(2);
    expect(times[1]).toBeCloseTo(2 / 3);
    for (let index = 1; index < times.length; index += 1) expect(times[index]).toBeGreaterThan(times[index - 1]);
    expect(times[times.length - 1]).toBeLessThan(protocolShot.durationFrames);
  });

  it("gives every shot frame its protocol pair, output frame floor(1.5 i + 0.5), within 1/48 s", () => {
    const times = conditionFrameSchedule(h3, protocolShot);
    for (let frame = 0; frame < protocolShot.durationFrames; frame += 1) {
      const paired = times[Math.floor(1.5 * frame + 0.5)];
      expect(Math.abs(paired - frame) / protocolShot.fps).toBeLessThanOrEqual(1 / 48 + 1e-9);
    }
  });

  it("keeps frame counts on the backbone's VAE grid", () => {
    expect(conditionFrameSchedule(wan22, protocolShot)).toHaveLength(121);
    expect(conditionFrameSchedule(h3, { fps: 24, durationFrames: 200 })).toHaveLength(192);
    expect(conditionFrameSchedule(h3, { fps: 24, durationFrames: 191 })).toHaveLength(175);
  });

  it("refuses a shot shorter than the spec's minimum", () => {
    expect(() => conditionFrameSchedule(h3, { fps: 30, durationFrames: 120 })).toThrow(RangeError);
  });

  it("returns one frame for a one-frame shot", () => {
    expect(conditionFrameSchedule(wan22, { fps: 24, durationFrames: 1 })).toEqual([0]);
  });

  it("picks the spec's bucket nearest the output aspect", () => {
    expect(conditionSize(h3, 16 / 9)).toEqual({ width: 1344, height: 768 });
    expect(conditionSize(h3, 9 / 16)).toEqual({ width: 768, height: 1344 });
    expect(conditionSize(wan22, 16 / 9)).toEqual({ width: 1280, height: 704 });
  });

  it("gives each instance a distinct color that is not the miss color", () => {
    const colors = Array.from({ length: 12 }, (_, index) => instanceColor(index + 1).join(","));
    expect(new Set(colors).size).toBe(12);
    expect(colors).not.toContain("0,0,0");
  });
});
