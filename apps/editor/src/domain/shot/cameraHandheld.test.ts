import { describe, expect, it } from "vitest";
import { buildRigPreset } from "../graph/cameraRig";
import { upstreamPassHash, upstreamPassRecord } from "../render/passHash";
import { defaultRenderPassSpec } from "../render/types";
import { quatRotate } from "../sceneAuthoring/math";
import { applyShotCommand } from "./evolve";
import {
  HAND_CUTOFF_HZ,
  RECORDED_HAND,
  applyShake,
  handRecorded,
  handheldChoice,
  handheldForChoice,
  handheldSeed,
  intentCutoffHz,
  lowpassPoses,
  proceduralShake,
  residualOffsets,
  takeHandheld,
  type CameraPose,
  type HandheldLayer,
  type ShakeOffset,
} from "./handheld";
import { generateHash, resolveCameraTakeFrames, sampleCameraPathPositions, selectedTake, type ResolveCameraTakeOptions } from "./queries";
import { parseShot } from "./schema";
import { takeId, type CameraSample, type CameraTake, type Shot, type ShotCommand, type Vec3 } from "./types";

const now = "2026-12-18T00:00:00.000Z";
const FPS = 24;
const FRAMES = 48;
const RADIANS = Math.PI / 180;
const spec = defaultRenderPassSpec(64, 36);

const empty = (): Shot => parseShot({
  schemaVersion: 1,
  id: "clip-hand",
  name: "Hand",
  time: { fps: FPS, durationFrames: FRAMES, origin: "clip_local" },
  subjects: [],
  camera: { status: "empty", lens: { focalLengthMm: 35 }, interpolation: "linear" },
  renders: [],
});

const step = (shot: Shot, command: ShotCommand) => {
  const edit = applyShotCommand(shot, command, now);
  if (!edit.ok) throw new Error(edit.reason);
  return edit;
};

/** Written out so no component is -0, which JSON would save as 0. */
const yawKey = (frame: number, position: Vec3, yawDeg = 0) =>
  ({ frame, position, rotation: [0, Math.sin((yawDeg * RADIANS) / 2), 0, Math.cos((yawDeg * RADIANS) / 2)] as const, focalLengthMm: 35 });

/** A manual dolly 1 m toward -Z over the shot. */
const withDolly = (shot: Shot): Shot => step(shot, {
  type: "COMMIT_CAMERA_TAKE",
  shotId: shot.id,
  source: "manual",
  keys: [yawKey(0, [0, 1.5, 4]), yawKey(FRAMES - 1, [0, 1.5, 3])],
}).shot;

/** A phone take (its capture id follows `hand`): a 0.5 m/s dolly with a 6 Hz, 0.5 degree yaw wobble and a 4 Hz, 5 mm sideways one, both times `hand`. */
const withRecorded = (shot: Shot, hand = 1): Shot => {
  const samples: CameraSample[] = Array.from({ length: FRAMES }, (_, frame) => {
    const seconds = frame / FPS;
    return {
      ...yawKey(frame, [hand * 0.005 * Math.sin(2 * Math.PI * 4 * seconds), 1.5, 4 - 0.5 * seconds], hand * 0.5 * Math.sin(2 * Math.PI * 6 * seconds)),
      trackingState: "normal",
    };
  });
  return step(shot, { type: "COMMIT_CAMERA_TAKE", shotId: shot.id, source: "record", captureId: `phone-capture-${hand}`, keys: [yawKey(0, [0, 1.5, 4])], samples }).shot;
};

const takesOf = (shot: Shot): readonly CameraTake[] => (shot.camera.status === "ready" ? shot.camera.takes : []);

const setLayer = (shot: Shot, handheld: HandheldLayer | undefined, take = selectedTake(shot)) =>
  step(shot, { type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: take?.id, ...(handheld ? { handheld } : {}) });

const poses = (shot: Shot, options?: ResolveCameraTakeOptions, take = selectedTake(shot)): CameraPose[] => {
  if (!take) throw new Error("The shot has no take.");
  return resolveCameraTakeFrames(take, shot, options).map(({ position, rotation }) => ({ position, rotation }));
};

/** Largest difference between two rotations' components, q and -q being the same rotation. */
const rotationGap = (left: CameraPose["rotation"], right: CameraPose["rotation"]) => Math.min(
  Math.max(...left.map((value, axis) => Math.abs(value - right[axis]))),
  Math.max(...left.map((value, axis) => Math.abs(value + right[axis]))),
);

const expectSamePoses = (actual: readonly CameraPose[], expected: readonly CameraPose[], tolerance: number) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((pose, index) => {
    pose.position.forEach((value, axis) => expect(Math.abs(value - expected[index].position[axis])).toBeLessThan(tolerance));
    expect(rotationGap(pose.rotation, expected[index].rotation)).toBeLessThan(tolerance);
  });
};

const expectSameShake = (actual: readonly ShakeOffset[], expected: readonly ShakeOffset[], tolerance: number) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((offset, index) => {
    const other = expected[index];
    for (const value of [offset.yaw - other.yaw, offset.pitch - other.pitch, offset.roll - other.roll, ...offset.translation.map((item, axis) => item - other.translation[axis])]) {
      expect(Math.abs(value)).toBeLessThan(tolerance);
    }
  });
};

const STEADY: HandheldLayer = { kind: "procedural", profile: "active", seed: 7, gain: 1 };

describe("a take's hand shake in the shot record", () => {
  it("survives save and load for every kind, and a load rejects a borrowed shake without a recorded source", () => {
    const shot = withDolly(withRecorded(empty()));
    const [recorded, dolly] = takesOf(shot);
    const lent = setLayer(setLayer(shot, { kind: "recorded", cutoffHz: 0.5, gain: 0 }, recorded).shot, {
      kind: "borrowed", sourceTakeId: recorded.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0.25,
    }, dolly).shot;
    expect(parseShot(JSON.parse(JSON.stringify(lent)))).toEqual(lent);
    const procedural = setLayer(shot, STEADY, dolly).shot;
    expect(parseShot(JSON.parse(JSON.stringify(procedural)))).toEqual(procedural);

    const withThird = withDolly(lent);
    const lendingTo = (sourceTakeId: string) => {
      const saved = JSON.parse(JSON.stringify(withThird));
      saved.camera.takes[1].handheld.sourceTakeId = sourceTakeId;
      return saved;
    };
    expect(parseShot(lendingTo(recorded.id))).toEqual(withThird);
    expect(() => parseShot(lendingTo(dolly.id))).toThrow("A borrowed hand shake must name another phone take of the shot.");
    expect(() => parseShot(lendingTo("cam_missing"))).toThrow("another phone take");
    expect(() => parseShot(lendingTo(takesOf(withThird)[2].id))).toThrow("another phone take");
    expect(applyShotCommand(lent, { type: "DELETE_CAMERA_TAKE", shotId: lent.id, takeId: recorded.id }, now).ok).toBe(false);
    // A take recorded with the mouse in the viewport has no hand to lend.
    const withMouse = step(shot, { type: "COMMIT_CAMERA_TAKE", shotId: shot.id, source: "record", keys: [yawKey(0, [0, 1.5, 4])] }).shot;
    const mouse = takesOf(withMouse)[2];
    expect(applyShotCommand(withMouse, {
      type: "SET_CAMERA_HANDHELD", shotId: withMouse.id, takeId: dolly.id,
      handheld: { kind: "borrowed", sourceTakeId: mouse.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0 },
    }, now).ok).toBe(false);
    expect(applyShotCommand(shot, {
      type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: recorded.id,
      handheld: { kind: "borrowed", sourceTakeId: dolly.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0 },
    }, now).ok).toBe(false);
  });

  it("follows its source take when load migrates a pre-ULID take id", () => {
    const saved = JSON.parse(JSON.stringify(withDolly(withRecorded(empty()))));
    saved.camera.takes[0].id = "take-clip-hand-1";
    saved.camera.takes[1].id = "take-clip-hand-2";
    saved.camera.selectedTakeId = "take-clip-hand-2";
    saved.camera.takes[1].handheld = { kind: "borrowed", sourceTakeId: "take-clip-hand-1", cutoffHz: 0.5, gain: 1, offsetSeconds: 0 };
    const loaded = parseShot(saved);
    const [source, borrower] = takesOf(loaded);
    expect(source.id).not.toBe("take-clip-hand-1");
    expect(borrower.handheld).toMatchObject({ kind: "borrowed", sourceTakeId: source.id });
    expect(poses(loaded)).toHaveLength(FRAMES);
  });

  it("sets and clears the layer of one take, and undo and redo restore each state", () => {
    const shot = withDolly(withRecorded(empty()));
    const [recorded] = takesOf(shot);
    const set = setLayer(shot, STEADY);
    expect(selectedTake(set.shot)?.handheld).toEqual(STEADY);
    expect(takesOf(set.shot)[0]).toEqual(recorded);
    if (!set.inverse) throw new Error("Setting the layer needs an undo.");
    const undone = step(set.shot, set.inverse);
    expect(undone.shot).toEqual(shot);
    if (!undone.inverse) throw new Error("Undo needs a redo.");
    expect(step(undone.shot, undone.inverse).shot).toEqual(set.shot);
    expect(setLayer(set.shot, STEADY).changed).toBe(false);
    expect(setLayer(shot, undefined).changed).toBe(false);

    const own = setLayer(shot, { kind: "recorded", cutoffHz: 0.5, gain: 0.5 }, recorded);
    expect(takesOf(own.shot)[0].handheld).toEqual({ kind: "recorded", cutoffHz: 0.5, gain: 0.5 });
    expect(selectedTake(own.shot)?.handheld).toBeUndefined();
    const cleared = setLayer(own.shot, undefined, takesOf(own.shot)[0]);
    expect(cleared.shot).toEqual(shot);
    expect(cleared.inverse).toEqual({ type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: recorded.id, handheld: { kind: "recorded", cutoffHz: 0.5, gain: 0.5 } });
  });

  it("gives the handheld movement preset one still key and active shake seeded from the new take's id", () => {
    const built = buildRigPreset({ preset: "handheld", durationFrames: FRAMES, start: { position: [0, 1.5, 4], rotation: [0, 0, 0] } });
    expect(built.keyframes).toHaveLength(1);
    expect(built.handheld).toBe("active");
    expect(buildRigPreset({ preset: "dolly_in", durationFrames: FRAMES, start: { position: [0, 1.5, 4], rotation: [0, 0, 0] } }).handheld).toBeUndefined();
    const [first] = built.keyframes;
    const blank = empty();
    const shot = step(blank, { type: "APPLY_CAMERA_PRESET", shotId: blank.id, keys: [first], handheld: built.handheld }).shot;
    const take = selectedTake(shot);
    expect(take?.keys).toHaveLength(1);
    expect(take?.handheld).toEqual({ kind: "procedural", profile: "active", seed: handheldSeed(take?.id ?? ""), gain: 1 });
    expect(handheldSeed("cam_a")).not.toBe(handheldSeed("cam_b"));
  });
});

describe("resolving a take with a hand shake", () => {
  it("lays procedural shake on the keyed path from second 0, at fractional frames too, and leaves the intent untouched", () => {
    const plain = withDolly(empty());
    const shaken = setLayer(plain, STEADY).shot;
    const take = selectedTake(shaken);
    if (!take) throw new Error("The shot has no take.");
    expect(poses(shaken, { layers: "intent" })).toEqual(poses(plain));
    const [start] = poses(shaken);
    expect(start).toEqual(poses(plain)[0]);
    const moved = poses(shaken).map((pose, frame) => Math.hypot(...pose.position.map((value, axis) => value - poses(plain)[frame].position[axis])));
    expect(Math.max(...moved)).toBeGreaterThan(0.001);

    const [between] = resolveCameraTakeFrames(take, shaken, { frames: [10.5] });
    const [intent] = resolveCameraTakeFrames(take, shaken, { frames: [10.5], layers: "intent" });
    expectSamePoses([between], [applyShake(intent, proceduralShake("active", 7, 1, 10.5 / FPS))], 1e-12);
    expect(between.c2w.map((row) => row[3]).slice(0, 3)).toEqual(between.position);
    const look = quatRotate([between.rotation[0], between.rotation[1], between.rotation[2], between.rotation[3]], [0, 0, -1]);
    between.c2w.slice(0, 3).forEach((row, axis) => expect(row[2]).toBeCloseTo(look[axis], 12));
  });

  it("keeps the same shake when a key of the path moves", () => {
    const shaken = setLayer(withDolly(empty()), STEADY).shot;
    const moved = step(shaken, { type: "KEY_CAMERA", shotId: shaken.id, key: yawKey(FRAMES - 1, [1, 1.7, 2], 20) }).shot;
    expect(selectedTake(moved)?.handheld).toEqual(STEADY);
    expect(poses(moved, { layers: "intent" })).not.toEqual(poses(shaken, { layers: "intent" }));
    expectSameShake(
      residualOffsets(poses(moved), poses(moved, { layers: "intent" })),
      residualOffsets(poses(shaken), poses(shaken, { layers: "intent" })),
      1e-9,
    );
  });

  it("gives a recorded take back as recorded at gain 1 and steadies it to its low-passed path at gain 0", () => {
    const raw = withRecorded(empty());
    const intent = lowpassPoses(poses(raw), FPS, 0.5);
    const kept = setLayer(raw, { kind: "recorded", cutoffHz: 0.5, gain: 1 }).shot;
    expectSamePoses(poses(kept), poses(raw), 1e-9);
    expectSamePoses(poses(kept, { layers: "intent" }), intent, 1e-12);
    const steadied = setLayer(raw, { kind: "recorded", cutoffHz: 0.5, gain: 0 }).shot;
    expectSamePoses(poses(steadied), intent, 1e-12);
    // The low-pass keeps the first and last recorded poses, so the wobble is judged outside the first and last half second.
    const middle = poses(steadied).slice(FPS / 2, FRAMES - FPS / 2);
    expect(Math.max(...middle.map((pose) => Math.abs(pose.position[0])))).toBeLessThan(0.0005);
    expect(Math.max(...middle.map((pose) => Math.abs(2 * Math.asin(pose.rotation[1])) / RADIANS))).toBeLessThan(0.05);
    expect(sampleCameraPathPositions(kept, FRAMES)).toEqual(poses(kept, { layers: "intent" }).map((pose) => pose.position));
  });

  it("lays another recorded take's hand motion on this take's own path, shifted by the offset", () => {
    const shot = withDolly(withRecorded(empty()));
    const [recorded, dolly] = takesOf(shot);
    const raw = poses(shot, undefined, recorded);
    const lent = residualOffsets(raw, lowpassPoses(raw, FPS, 0.5));
    const borrowed = (offsetSeconds: number) =>
      setLayer(shot, { kind: "borrowed", sourceTakeId: recorded.id, cutoffHz: 0.5, gain: 1, offsetSeconds }, dolly).shot;
    const shake = (borrower: Shot) => residualOffsets(poses(borrower), poses(borrower, { layers: "intent" }));
    expect(poses(borrowed(0), { layers: "intent" })).toEqual(poses(shot));
    expectSameShake(shake(borrowed(0)), lent, 1e-9);
    expectSameShake(shake(borrowed(0.25)), lent.map((_, frame) => lent[Math.min(FRAMES - 1, frame + 6)]), 1e-9);
  });

  it("lays a profile on a record take's path low-passed at 0.5 Hz, so the profile replaces the recorded hand", () => {
    const raw = withRecorded(empty());
    const intent = lowpassPoses(poses(raw), FPS, HAND_CUTOFF_HZ);
    const profiled = setLayer(raw, STEADY).shot;
    expectSamePoses(poses(profiled, { layers: "intent" }), intent, 1e-12);
    // What is left over the 0.5 Hz intent is the profile alone: none of the 6 Hz, 0.5 degree recorded wobble stays.
    expectSameShake(residualOffsets(poses(profiled), intent), intent.map((_, frame) => proceduralShake("active", 7, 1, frame / FPS)), 1e-9);
    expectSamePoses(poses(setLayer(raw, { ...STEADY, gain: 0 }).shot), intent, 1e-12);
    expect(sampleCameraPathPositions(profiled, FRAMES)).toEqual(poses(profiled, { layers: "intent" }).map((pose) => pose.position));
  });

  it("lays a borrowed hand on a record take's low-passed path in place of the take's own hand", () => {
    const shot = withRecorded(withRecorded(empty()), 2);
    const [lender, borrower] = takesOf(shot);
    const own = poses(shot, undefined, borrower);
    const lentRaw = poses(shot, undefined, lender);
    const lent = residualOffsets(lentRaw, lowpassPoses(lentRaw, FPS, 0.5));
    const borrowed = setLayer(shot, { kind: "borrowed", sourceTakeId: lender.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0 }, borrower).shot;
    const intent = lowpassPoses(own, FPS, 0.5);
    expectSamePoses(poses(borrowed, { layers: "intent" }), intent, 1e-12);
    expectSameShake(residualOffsets(poses(borrowed), intent), lent, 1e-9);
  });

  it("splits a take again under another shot clock instead of reusing the first clock's split", () => {
    const shot = setLayer(withRecorded(empty()), { kind: "recorded", cutoffHz: 0.5, gain: 0.5 }).shot;
    const take = selectedTake(shot);
    if (!take) throw new Error("The shot has no take.");
    const shorter: Shot = { ...shot, time: { ...shot.time, durationFrames: FRAMES / 2 } };
    const whole = resolveCameraTakeFrames(take, shot);
    const half = resolveCameraTakeFrames(take, shorter);
    expect(half).toEqual(resolveCameraTakeFrames(structuredClone(take), shorter));
    expect(half).not.toEqual(whole.slice(0, FRAMES / 2));
    expect(resolveCameraTakeFrames(take, shot)).toEqual(whole);
    expect(resolveCameraTakeFrames(structuredClone(take), shot)).toEqual(whole);
  });
});

describe("the Handheld select", () => {
  const record = { id: takeId("cam_record"), source: "record", captureId: "phone-capture" } as const;
  const keyed = { id: takeId("cam_keyed"), source: "manual" } as const;
  const mouse = { id: takeId("cam_mouse"), source: "record" } as const;
  const still: HandheldLayer = { ...RECORDED_HAND, gain: 0 };

  it("shows a record take's own hand when it has no layer, and off when that hand is at gain 0", () => {
    expect(handheldChoice(record)).toBe("recorded");
    expect(handheldChoice({ ...record, handheld: still })).toBe("off");
    expect(handheldChoice({ ...record, handheld: { ...RECORDED_HAND, gain: 0.5 } })).toBe("recorded");
    expect(handheldChoice({ ...record, handheld: { ...STEADY, gain: 0 } })).toBe("active");
    expect(handheldChoice(keyed)).toBe("off");
    expect(handheldChoice({ ...keyed, handheld: STEADY })).toBe("active");
  });

  it("steadies a record take above 0.5 Hz for off, starts at gain 1 out of off, and clears a keyed take's layer", () => {
    expect(handheldForChoice(record, "off")).toEqual({ kind: "recorded", cutoffHz: 0.5, gain: 0 });
    expect(handheldForChoice({ ...record, handheld: still }, "recorded")).toEqual(RECORDED_HAND);
    expect(handheldForChoice({ ...record, handheld: still }, "walk")).toEqual({ kind: "procedural", profile: "walk", seed: handheldSeed(record.id), gain: 1 });
    expect(handheldForChoice({ ...record, handheld: { ...STEADY, gain: 0.4 } }, "recorded")).toEqual({ ...RECORDED_HAND, gain: 0.4 });
    expect(handheldForChoice(keyed, "off")).toBeUndefined();
    expect(handheldForChoice(keyed, "steady")).toEqual({ kind: "procedural", profile: "steady", seed: handheldSeed(keyed.id), gain: 1 });
    expect(handheldForChoice({ ...keyed, handheld: { ...STEADY, gain: 0.3 } }, "run")).toEqual({ ...STEADY, profile: "run", gain: 0.3 });
  });

  it("treats a take recorded with the mouse, which has no capture id, as a keyed take", () => {
    expect(handRecorded(record)).toBe(true);
    expect(handRecorded(mouse)).toBe(false);
    expect(handheldChoice(mouse)).toBe("off");
    expect(takeHandheld(mouse)).toBeUndefined();
    expect(handheldForChoice(mouse, "off")).toBeUndefined();
    expect(intentCutoffHz({ ...mouse, handheld: STEADY })).toBeUndefined();
    expect(intentCutoffHz({ ...record, handheld: STEADY })).toBe(0.5);
  });

  it("knows a phone take saved before capture ids by its device calibration", () => {
    const legacy = { id: takeId("cam_legacy"), source: "record", calibration: { arFramework: "arkit" } } as const;
    expect(handRecorded(legacy)).toBe(true);
    expect(handheldChoice(legacy)).toBe("recorded");
    expect(handRecorded({ ...mouse, calibration: { arFramework: "viewport" } })).toBe(false);
  });
});

describe("hashes of a take's hand shake", () => {
  it("change with every layer value and come back when the layer is cleared", () => {
    const shot = withDolly(withRecorded(empty()));
    const hashes = (value: Shot) => [generateHash(value), upstreamPassHash(value, spec)];
    const layers: HandheldLayer[] = [
      STEADY,
      { ...STEADY, profile: "walk" },
      { ...STEADY, seed: 8 },
      { ...STEADY, gain: 0.5 },
      { kind: "recorded", cutoffHz: 0.5, gain: 1 },
      { kind: "recorded", cutoffHz: 1, gain: 1 },
    ];
    const all = [hashes(shot), ...layers.map((layer) => hashes(setLayer(shot, layer).shot))];
    for (const index of [0, 1]) expect(new Set(all.map((pair) => pair[index])).size).toBe(all.length);
    expect(hashes(setLayer(setLayer(shot, STEADY).shot, undefined).shot)).toEqual(hashes(shot));
    expect(upstreamPassRecord(shot, spec).camera).not.toHaveProperty("handheld");
  });

  it("of a borrowed shake follow the source take's path and keep take ids out of the pass hash", () => {
    const shot = withDolly(withRecorded(empty()));
    const [recorded, dolly] = takesOf(shot);
    const lent = setLayer(shot, { kind: "borrowed", sourceTakeId: recorded.id, cutoffHz: 0.5, gain: 1, offsetSeconds: 0 }, dolly).shot;
    if (lent.camera.status !== "ready") throw new Error("The shot has no takes.");
    const [source, ...rest] = lent.camera.takes;
    const raised = { ...lent, camera: { ...lent.camera, takes: [{ ...source, calibration: { ...source.calibration, translation: [0, 0.1, 0] as Vec3 } }, ...rest] as typeof lent.camera.takes } };
    expect(generateHash(raised)).not.toBe(generateHash(lent));
    expect(upstreamPassHash(raised, spec)).not.toBe(upstreamPassHash(lent, spec));
    const record = JSON.stringify(upstreamPassRecord(lent, spec));
    expect(record).toContain("borrowed");
    expect(record).not.toContain(recorded.id);
    expect(record).not.toContain(dolly.id);
  });
});
