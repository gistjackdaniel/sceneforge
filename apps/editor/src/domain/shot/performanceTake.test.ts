import { describe, expect, it } from "vitest";
import { loadPublicMotion } from "../../presentation/scene/phase1ActorFixture";
import { actorPerformanceAt, rotationsFromAims, type RecordedTake } from "../performance/take";
import { applyShotCommand } from "./evolve";
import { generateHash } from "./queries";
import { parseShot } from "./schema";
import { shotId, subjectId, type PosedSubject, type Shot, type ShotCommand } from "./types";

const now = "2026-12-14T00:00:00.000Z";
const actorId = subjectId("actor-1");

const step = (shot: Shot, command: ShotCommand) => {
  const edited = applyShotCommand(shot, command, now);
  if (!edited.ok) throw new Error(edited.reason);
  return edited;
};

const withActor = (): Shot => step(parseShot({
  schemaVersion: 1,
  id: "clip-001",
  name: "Shot",
  time: { fps: 24, durationFrames: 48, origin: "clip_local" },
  subjects: [],
  camera: { status: "empty", lens: { focalLengthMm: 35, focusDistanceM: 3, aperture: 2.8 }, interpolation: "linear" },
  renders: [],
}), { type: "ADD_SUBJECT", shotId: shotId("clip-001"), draft: { kind: "human", id: actorId, name: "Mina", fileUri: "file:mina.glb" } }).shot;

const { joints, jointParents, jointOffsets } = loadPublicMotion("step-and-wave");

/** A webcam take whose left arm points along `aim` for the whole span. */
const recorded = (startFrame: number, endFrame: number, aim: [number, number, number]): RecordedTake => ({
  span: { startFrame, endFrame },
  source: "webcam",
  createdAt: now,
  video: { hash: "a".repeat(64), mime: "video/webm", durationMs: 5000, preRollMs: 3000, audio: true },
  body: {
    joints, jointParents, jointOffsets, decides: ["LeftArm"], covers: "upper", hands: false, fps: 30, sourceFps: 24, startFrame,
    frames: [{ rotations: [rotationsFromAims({ joints, jointParents, jointOffsets }, { LeftArm: aim }).LeftArm], observed: { body: true, leftHand: false, rightHand: false } }],
    provenance: { reader: "test" },
  },
  checks: { lostBody: 0, frozen: 1, jitterDegrees: 0 },
});

const actor = (shot: Shot) => shot.subjects.find((subject) => subject.id === actorId) as PosedSubject;
const playing = (shot: Shot, frame: number) => actorPerformanceAt(actor(shot), frame, 24).take?.id;
const record = (shot: Shot, take: RecordedTake) => step(shot, { type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: actorId, take });

describe("performance takes on the shot", () => {
  it("records a take onto its actor, plays it in its span, and survives a save and load", () => {
    const shot = withActor();
    const edited = record(shot, recorded(12, 36, [0, 1, 0]));
    const loaded = parseShot(JSON.parse(JSON.stringify(edited.shot)));
    // Saving writes JSON, which also turns the clip offsets' -0 into 0.
    expect(JSON.stringify(loaded)).toBe(JSON.stringify(edited.shot));
    const [take] = actor(loaded).performanceTakes ?? [];
    expect(take).toMatchObject({ id: "take-1", name: "Take 1", applied: true, span: { startFrame: 12, endFrame: 36 } });
    expect(playing(loaded, 20)).toBe("take-1");
    expect(playing(loaded, 36)).toBeUndefined();
    // Undo takes the take back off.
    expect(step(edited.shot, edited.inverse!).shot).toEqual(shot);
  });

  it("keeps an earlier take of the same span and lets the user pick which one plays", () => {
    const first = record(withActor(), recorded(0, 24, [1, 0, 0])).shot;
    const second = record(first, recorded(0, 24, [0, -1, 0])).shot;
    expect(actor(second).performanceTakes?.map(({ id, applied }) => [id, applied])).toEqual([["take-1", false], ["take-2", true]]);
    expect(playing(second, 10)).toBe("take-2");
    const picked = step(second, { type: "APPLY_PERFORMANCE_TAKE", shotId: second.id, subjectId: actorId, takeId: "take-1", applied: true });
    expect(playing(picked.shot, 10)).toBe("take-1");
    const released = step(picked.shot, { type: "APPLY_PERFORMANCE_TAKE", shotId: second.id, subjectId: actorId, takeId: "take-1", applied: false }).shot;
    expect(playing(released, 10)).toBeUndefined();
    expect(step(released, { type: "APPLY_PERFORMANCE_TAKE", shotId: second.id, subjectId: actorId, takeId: "take-1", applied: false }).changed).toBe(false);
    expect(applyShotCommand(second, { type: "APPLY_PERFORMANCE_TAKE", shotId: second.id, subjectId: actorId, takeId: "take-9", applied: true }).ok).toBe(false);
  });

  it("refuses a take past the end of the shot or on a subject that is not an actor", () => {
    const shot = step(withActor(), { type: "ADD_SUBJECT", shotId: shotId("clip-001"), draft: { kind: "object", id: "box-1", name: "Crate", primitive: "box" } }).shot;
    expect(applyShotCommand(shot, { type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: actorId, take: recorded(40, 49, [0, 1, 0]) }).ok).toBe(false);
    expect(applyShotCommand(shot, { type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: subjectId("box-1"), take: recorded(0, 10, [0, 1, 0]) }).ok).toBe(false);
  });

  it("changes the generate hash with the applied body and keeps it for a shot without takes", () => {
    const shot = withActor();
    const before = generateHash(shot);
    const { performanceTakes: _none, ...plain } = actor(shot);
    expect(generateHash({ ...shot, subjects: [plain] })).toBe(before);
    const taken = record(shot, recorded(0, 24, [1, 0, 0])).shot;
    expect(generateHash(taken)).not.toBe(before);
    const released = step(taken, { type: "APPLY_PERFORMANCE_TAKE", shotId: taken.id, subjectId: actorId, takeId: "take-1", applied: false }).shot;
    expect(generateHash(released)).toBe(before);
  });
});
