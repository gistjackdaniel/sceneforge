import { describe, expect, it } from "vitest";
import { liveCameraPose, markAnchor, markCalibration, mobileCameraTakeCommand, type SessionMark } from "./mobileCameraTake";
import { devicePoseToScenePose, poseFromColumnMajor } from "../../domain/shot/deviceFrame";
import { resolveCameraTakeFrames } from "../../domain/shot/queries";
import { applyShotCommand, nextTakeNumber } from "../../domain/shot/evolve";
import { heldTakeSchema, type HeldTake, type Slate } from "../../domain/shot/mobileCaptureProtocol";
import { parseShot } from "../../domain/shot/schema";
import type { CameraTake, Shot } from "../../domain/shot/types";

const now = "2026-11-30T00:00:00.000Z";

const shotWith = (fps: number, durationFrames: number): Shot => parseShot({
  schemaVersion: 1,
  id: "clip-phone",
  name: "Phone",
  time: { fps, durationFrames, origin: "clip_local" },
  subjects: [],
  camera: { status: "empty", lens: { focalLengthMm: 35 }, interpolation: "linear" },
  renders: [],
});

const slate = (takeNumber: number): Slate => ({ shotId: "clip-phone", shotName: "Phone", takeNumber, focalLengthMm: 35 });

/** The phone's pose at `seconds`: 1 m/s along x, turning 0.3 rad/s about y, with a 6 Hz hand wobble of `wobbleM` along x. */
const phoneMatrix = (seconds: number, wobbleM = 0) => {
  const c = Math.cos(seconds * 0.3);
  const s = Math.sin(seconds * 0.3);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, seconds + wobbleM * Math.sin(2 * Math.PI * 6 * seconds), 1.5, 0, 1];
};

/** A phone take sampled at 60 Hz for `seconds`, moving 1 m/s along x. Timestamps count from action. */
const phoneTake = (takeId: string, seconds: number, takeNumber = 1, wobbleM = 0): HeldTake => heldTakeSchema.parse({
  takeId,
  slate: slate(takeNumber),
  session: {
    framework: "webxr",
    frames: Array.from({ length: Math.round(seconds * 60) }, (_, index) => ({
      timestampNs: Math.round(index * 1e9 / 60),
      trackingState: "tracked",
      pose: { kind: "matrix", transform: phoneMatrix(index / 60, wobbleM) },
    })),
  },
});

const commit = (shot: Shot, take: HeldTake): Shot => {
  const edit = applyShotCommand(shot, mobileCameraTakeCommand({ take, shot, capturedAt: now }), now);
  if (!edit.ok) throw new Error(edit.reason);
  return edit.shot;
};

const takes = (shot: Shot): readonly CameraTake[] => shot.camera.status === "ready" ? shot.camera.takes : [];

describe("phone take commit", () => {
  it("names takes from the slate and lands each delivery once", () => {
    const empty = shotWith(30, 120);
    expect(nextTakeNumber(empty.camera)).toBe(1);
    const first = commit(empty, phoneTake("take-aaaaaaaa", 2, 1));
    const repeated = commit(first, phoneTake("take-aaaaaaaa", 2, 1));
    const second = commit(repeated, phoneTake("take-bbbbbbbb", 2, nextTakeNumber(repeated.camera)));
    expect(takes(second).map((take) => [take.name, take.captureId])).toEqual([
      ["Take 1", "take-aaaaaaaa"],
      ["Take 2", "take-bbbbbbbb"],
    ]);
    expect(second.camera.status === "ready" && second.camera.selectedTakeId).toBe(takes(second)[1]?.id);
  });

  it("reports a repeated delivery as no change, so undo history stays clean", () => {
    const first = commit(shotWith(30, 120), phoneTake("take-aaaaaaaa", 1));
    const again = applyShotCommand(first, mobileCameraTakeCommand({ take: phoneTake("take-aaaaaaaa", 1), shot: first, capturedAt: now }), now);
    expect(again).toMatchObject({ ok: true, changed: false });
  });

  it("maps device time onto the shot clock the take lands in, not the one it was shot against", () => {
    // Shot against 30 fps × 120 frames; the editor changed the shot to 24 fps × 48 frames meanwhile.
    const shot = commit(shotWith(24, 48), phoneTake("take-aaaaaaaa", 4));
    const [take] = takes(shot);
    expect(take?.samples.map((sample) => sample.frame)).toEqual(Array.from({ length: 48 }, (_, frame) => frame));
    // Frame 12 at 24 fps is half a second after action.
    const at = (frame: number) => take?.samples.find((sample) => sample.frame === frame)?.deviceTimestampNs;
    expect(at(0)).toBe(0);
    expect(at(12)).toBe(500_000_000);
    expect(take?.samples[0]?.timecode).toBe("00:00:00:00");
  });

  it("keeps a one-second take one second long on a longer shot", () => {
    const [take] = takes(commit(shotWith(30, 300), phoneTake("take-aaaaaaaa", 1)));
    expect(take?.samples.map((sample) => sample.frame)).toEqual(Array.from({ length: 30 }, (_, frame) => frame));
  });

  it("refuses a take with no tracked pose instead of saving an empty camera", () => {
    const lost = heldTakeSchema.parse({
      ...phoneTake("take-aaaaaaaa", 1),
      session: { framework: "webxr", frames: [{ timestampNs: 0, trackingState: "lost", pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.5, 0, 1] } }] },
    });
    expect(() => mobileCameraTakeCommand({ take: lost, shot: shotWith(30, 120), capturedAt: now })).toThrow("no tracked pose");
  });

  it("names a legacy upload without a slate as the next take", () => {
    const { slate: _ignored, ...legacy } = phoneTake("legacy-0123456789abcdef", 1);
    const [take] = takes(commit(shotWith(30, 120), heldTakeSchema.parse(legacy)));
    expect(take?.name).toBe("Take 1");
  });

  it("persists the capture id and take audio through a reload", () => {
    const audio = { hash: "a".repeat(64), mime: "audio/webm;codecs=opus", preRollMs: 3_120, durationMs: 7_200 };
    const shot = commit(shotWith(30, 120), phoneTake("take-aaaaaaaa", 1));
    const withAudio = applyShotCommand(shot, { ...mobileCameraTakeCommand({ take: phoneTake("take-bbbbbbbb", 1, 2), shot, capturedAt: now, audio }) }, now);
    if (!withAudio.ok) throw new Error(withAudio.reason);
    const reloaded = parseShot(JSON.parse(JSON.stringify(withAudio.shot)));
    expect(takes(reloaded).map((take) => [take.captureId, take.audio])).toEqual([["take-aaaaaaaa", undefined], ["take-bbbbbbbb", audio]]);
  });

  it("commits the operator's hand as a recorded layer at gain 1, which gives back the path as recorded", () => {
    const shot = commit(shotWith(30, 120), phoneTake("take-aaaaaaaa", 4, 1, 0.02));
    const [take] = takes(shot);
    expect(take.handheld).toEqual({ kind: "recorded", cutoffHz: 0.5, gain: 1 });
    expect(parseShot(JSON.parse(JSON.stringify(shot)))).toEqual(shot);
    const bare = applyShotCommand(shot, { type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: take.id }, now);
    if (!bare.ok) throw new Error(bare.reason);
    const path = resolveCameraTakeFrames(takes(bare.shot)[0], bare.shot);
    const layered = resolveCameraTakeFrames(take, shot);
    expect(layered).toHaveLength(120);
    const gap = (left: readonly number[], right: readonly number[]) => Math.max(...left.map((value, axis) => Math.abs(value - right[axis])));
    expect(Math.max(...layered.map((frame, index) => gap(frame.position, path[index].position)))).toBeLessThan(1e-9);
    expect(Math.max(...layered.map((frame, index) => Math.min(gap(frame.rotation, path[index].rotation), gap(frame.rotation, path[index].rotation.map((value) => -value)))))).toBeLessThan(1e-9);
    // The 2 cm, 6 Hz hand is in the layer, not in the intent the bundle ships as `intent_c2w`.
    const intent = resolveCameraTakeFrames(take, shot, { layers: "intent" });
    expect(Math.max(...intent.map((frame, index) => gap(frame.position, path[index].position)))).toBeGreaterThan(0.015);
  });

  it("places every take in a session where the live view showed the phone", () => {
    // The phone status carries the pose on scene axes, the way the phone page sends it.
    const statusPose = (seconds: number) => {
      const scene = devicePoseToScenePose("webxr", poseFromColumnMajor(phoneMatrix(seconds)));
      return { position: scene.position, rotation: scene.rotation };
    };
    const mark: SessionMark = { device: statusPose(0.25), scene: { position: [2, 1.2, 5], rotation: [0, 0.3826834, 0, 0.9238795] } };
    const live = (seconds: number) => liveCameraPose(markCalibration(mark, "other", now), statusPose(seconds));
    let shot = shotWith(30, 120);
    for (const takeId of ["take-aaaaaaaa", "take-bbbbbbbb"]) {
      const edit = applyShotCommand(shot, mobileCameraTakeCommand({ take: phoneTake(takeId, 2), shot, capturedAt: now, mark }), now);
      if (!edit.ok) throw new Error(edit.reason);
      shot = edit.shot;
    }
    for (const take of takes(shot)) {
      // Frame 30 at 30 fps is one second after action.
      const [frame] = resolveCameraTakeFrames(take, shot, { frames: [30] });
      const expected = live(1);
      frame?.position.forEach((value, axis) => expect(value).toBeCloseTo(expected.position[axis] ?? NaN, 6));
      frame?.rotation.forEach((value, axis) => expect(Math.abs(value)).toBeCloseTo(Math.abs(expected.rotation[axis] ?? NaN), 6));
    }
    expect(live(0.25).position).toEqual([2, 1.2, 5].map((value) => expect.closeTo(value, 9)));
  });

  it("lands a new mark on the selected take's intent path, not on the hand shake it borrows", () => {
    // Take 2 borrows take 1's 2 cm, 6 Hz wobble from 0.3 s on, away from rest; a take's own shake is zero at frame 0.
    const shot = commit(commit(shotWith(30, 120), phoneTake("take-aaaaaaaa", 4, 1, 0.02)), phoneTake("take-bbbbbbbb", 4, 2));
    const [shaky, smooth] = takes(shot);
    const edit = applyShotCommand(shot, {
      type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: smooth.id,
      handheld: { kind: "borrowed", sourceTakeId: shaky.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0.3 },
    }, now);
    if (!edit.ok) throw new Error(edit.reason);
    const take = takes(edit.shot)[1];
    const at = (layers: "intent" | "all") => {
      const [frame] = resolveCameraTakeFrames(take, edit.shot, { frames: [0], layers });
      return { position: frame.position, rotation: frame.rotation };
    };
    expect(markAnchor(edit.shot)).toEqual(at("intent"));
    expect(at("all").position[0]).not.toBeCloseTo(at("intent").position[0], 2);
  });
});
