import { describe, expect, it } from "vitest";
import { conditionFrameSchedule, conditionSize, instanceColor } from "./conditionPasses";

describe("condition bundle shape", () => {
  it("samples a 30 fps shot at 16 fps and keeps 4k + 1 frames", () => {
    const schedule = conditionFrameSchedule({ fps: 30, durationFrames: 90 });
    expect(schedule.length).toBe(45);
    expect(schedule[0]).toBe(0);
    expect(schedule[8]).toBe(15);
    expect(Math.max(...schedule)).toBeLessThan(90);
  });

  it("caps a long shot at 81 frames", () => {
    expect(conditionFrameSchedule({ fps: 16, durationFrames: 128 })).toHaveLength(81);
  });

  it("returns one frame for a one-frame shot", () => {
    expect(conditionFrameSchedule({ fps: 24, durationFrames: 1 })).toEqual([0]);
  });

  it("picks the bucket nearest the output aspect", () => {
    expect(conditionSize(16 / 9)).toEqual({ width: 832, height: 480 });
    expect(conditionSize(9 / 16)).toEqual({ width: 480, height: 832 });
    expect(conditionSize(1)).toEqual({ width: 624, height: 624 });
  });

  it("gives each instance a distinct color that is not the miss color", () => {
    const colors = Array.from({ length: 12 }, (_, index) => instanceColor(index + 1).join(","));
    expect(new Set(colors).size).toBe(12);
    expect(colors).not.toContain("0,0,0");
  });
});
