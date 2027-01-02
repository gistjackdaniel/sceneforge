import { describe, expect, it } from "vitest";
import { createTakeRecorder, type PhoneReading } from "./takeRecorder";

const at = (x: number): PhoneReading => ({ trackingState: "tracked", pose: { kind: "quaternion", position: [x, 0, 0], rotation: [0, 0, 0, 1] } });
const xOf = (frame: { pose: { kind: string; position?: number[] } }) => frame.pose.kind === "quaternion" ? frame.pose.position?.[0] : undefined;

describe("phone take recorder", () => {
  it("starts at action with the pose the phone held then, not at the first tracked reading", () => {
    const recorder = createTakeRecorder({ actionMs: 1_000, lengthMs: 4_000, before: at(7) });
    expect(recorder.observe(990, at(8)).kind).toBe("waiting");
    recorder.observe(1_016, at(9));
    expect(recorder.frames().map((frame) => [frame.timestampNs, xOf(frame)])).toEqual([[0, 8], [16_000_000, 9]]);
  });

  it("uses the pose from before the countdown when no reading came during it", () => {
    const recorder = createTakeRecorder({ actionMs: 1_000, lengthMs: 4_000, before: at(7) });
    recorder.observe(1_010, at(9));
    expect(recorder.frames().map(xOf)).toEqual([7, 9]);
  });

  it("cuts itself at the shot length", () => {
    const recorder = createTakeRecorder({ actionMs: 0, lengthMs: 100, before: at(0) });
    expect(recorder.observe(99, at(1)).kind).toBe("recording");
    expect(recorder.observe(100, at(2)).kind).toBe("complete");
    expect(recorder.frames()).toHaveLength(2);
  });

  it("records a pause in readings and a lost reading as lost tracking at the last pose", () => {
    const recorder = createTakeRecorder({ actionMs: 0, lengthMs: 10_000, before: at(0) });
    recorder.observe(500, at(1));
    recorder.observe(520, { trackingState: "lost" });
    expect(recorder.frames().map((frame) => frame.trackingState)).toEqual(["tracked", "lost", "tracked", "lost"]);
    expect(xOf(recorder.frames()[3])).toBe(1);
  });

  it("has no tracked pose when tracking never came", () => {
    const recorder = createTakeRecorder({ actionMs: 0, lengthMs: 1_000, before: { trackingState: "lost" } });
    recorder.observe(10, { trackingState: "lost" });
    expect(recorder.tracked()).toBe(false);
  });
});
