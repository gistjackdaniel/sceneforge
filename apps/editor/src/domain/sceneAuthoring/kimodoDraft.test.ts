import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  addConstraint, addSegment, addWaypoint, capturePose, constraintPoint, draftFromSource, draftRequest, emptyDraft,
  removeConstraint, removeSegment, resizeSegment, retimeConstraint, retimeWaypoint, setConstraintTarget, setSegmentPrompt,
  toClipGround, toShotGround, type ClipPlacement, type KimodoDraft,
} from "./kimodoDraft";
import type { MotionSource } from "../shot/motionConditions";
import { addVec3, quatFromAxisAngle, quatMul, quatRotate, type Vec3 } from "./math";
import { placeSomaSample } from "./sampleTimelineMotion";
import { KIMODO_SOMA_MODEL, somaGenerationRequestSchema, somaJointPose, somaMotionSchema, type SomaFrame, type SomaMotion } from "./somaMotion";

// An actor at (1, 0, 2) turned to face +X.
const facingX: ClipPlacement = { position: [1, 0, 2], rotation: quatFromAxisAngle([0, 1, 0], Math.PI / 2) };
const prompted = (draft: KimodoDraft) => draft.segments.reduce((next, _, index) => setSegmentPrompt(next, index, "A person walks."), draft);

describe("Kimodo draft", () => {
  it("measures waypoints from the actor, in the direction it faces", () => {
    expect(toClipGround(facingX, 3, 2).x).toBeCloseTo(0);
    expect(toClipGround(facingX, 3, 2).z).toBeCloseTo(2);
    const back = toShotGround(facingX, 0.5, 1.5);
    expect(toClipGround(facingX, back.x, back.z).x).toBeCloseTo(0.5);
    expect(toClipGround(facingX, back.x, back.z).z).toBeCloseTo(1.5);
  });

  it("times a clicked point at a walking pace and grows the clip to reach it", () => {
    const draft = addWaypoint(emptyDraft(30, 60), facingX, { x: 3.4, z: 2 }, 120);
    expect(draft.waypoints).toEqual([{ frame: 90, x: 3.4, z: 2 }]);
    expect(draft.segments[draft.segments.length - 1].endFrame).toBe(105);
  });

  it("builds a request in the clip's frame that the generator accepts", () => {
    const draft = prompted(addWaypoint(emptyDraft(30, 60), facingX, { x: 3.4, z: 2 }, 120));
    const built = draftRequest(draft, facingX);
    if ("blocker" in built) throw new Error(built.blocker);
    expect(built).toMatchObject({ startFrame: 30, endFrame: 105 });
    expect(built.request.segments).toEqual([{ prompt: "A person walks.", frames: 75 }]);
    expect(built.request.waypoints).toEqual([{ frame: 60, x: 0, z: 2.4 }]);
    expect(somaGenerationRequestSchema.safeParse(built.request).success).toBe(true);
  });

  it("names what blocks generation", () => {
    expect(draftRequest(emptyDraft(0, 60), facingX)).toEqual({ blocker: "모든 프롬프트 구간에 지시를 입력하세요." });
    expect(draftRequest(prompted(emptyDraft(0, 10)), facingX)).toEqual({ blocker: "프롬프트 구간은 0.5초 이상이어야 합니다." });
    expect(draftRequest(prompted(emptyDraft(0, 301)), facingX)).toEqual({ blocker: "Kimodo는 한 번에 10초까지 생성합니다." });
  });

  it("keeps prompts back to back while they are added, resized, and removed", () => {
    let draft = addSegment(emptyDraft(0, 60), 100, 120);
    expect(draft.segments.map((segment) => [segment.startFrame, segment.endFrame])).toEqual([[0, 60], [60, 100]]);
    draft = resizeSegment(draft, 0, 95, 120);
    expect(draft.segments.map((segment) => [segment.startFrame, segment.endFrame])).toEqual([[0, 85], [85, 100]]);
    draft = removeSegment(draft, 1);
    expect(draft.segments.map((segment) => [segment.startFrame, segment.endFrame])).toEqual([[0, 100]]);
    expect(removeSegment(draft, 0)).toBe(draft);
  });

  it("keeps waypoints in order when one is moved in time", () => {
    const draft: KimodoDraft = { segments: [{ prompt: "", startFrame: 0, endFrame: 120 }], waypoints: [{ frame: 30, x: 0, z: 1 }, { frame: 60, x: 0, z: 2 }], constraints: [] };
    expect(retimeWaypoint(draft, 0, 90).waypoints[0].frame).toBe(59);
    expect(retimeWaypoint(draft, 1, 200).waypoints[1].frame).toBe(119);
  });

  it("restores the draft that made a clip", () => {
    const source: MotionSource = {
      uri: `/api/kimodo/clips/${"a".repeat(64)}.json`, sha256: "a".repeat(64), model: KIMODO_SOMA_MODEL, prompt: "walk · wave", seed: 0, fps: 30,
      frameCount: 90, segments: [{ prompt: "walk", frames: 60 }, { prompt: "wave", frames: 30 }], waypoints: [{ frame: 45, x: 0, z: 2.4, heading: 0.5 }],
    };
    const draft = draftFromSource(source, { startFrame: 10, endFrame: 100 }, facingX);
    expect(draft.segments).toEqual([{ prompt: "walk", startFrame: 10, endFrame: 70 }, { prompt: "wave", startFrame: 70, endFrame: 100 }]);
    expect(draft.waypoints[0].frame).toBe(55);
    expect(draft.waypoints[0].x).toBeCloseTo(3.4);
    expect(draft.waypoints[0].z).toBeCloseTo(2);
    // The actor starts out facing +X, so the shot's heading is a quarter turn more than the clip's.
    expect(draft.waypoints[0].heading).toBeCloseTo(Math.PI / 2 + 0.5, 2);
    const again = draftRequest(draft, facingX);
    expect("request" in again && again.request.waypoints[0].heading).toBeCloseTo(0.5, 2);
  });

  it("drops waypoints and poses outside the clip's frames", () => {
    const pose = capturePose(placeSomaSample(actorAt, clip, clip.frames[0]));
    const draft = addConstraint(addConstraint(prompted(emptyDraft(10, 70)), "fullBody", 5, pose), "fullBody", 70, pose);
    const built = draftRequest(draft, facingX);
    if ("blocker" in built) throw new Error(built.blocker);
    expect(built.request.constraints).toEqual([]);
  });
});

// The demo clip moved to start on the origin facing +Z, as Kimodo makes a clip whose first frame is pinned there.
const startAtOrigin = (motion: SomaMotion): SomaMotion => {
  const [x, , z] = motion.frames[0].rootPosition;
  const turn = quatFromAxisAngle([0, 1, 0], -motion.frames[0].rootHeading);
  return {
    ...motion,
    frames: motion.frames.map((frame) => {
      const rootRotation = quatMul(turn, frame.rootRotation);
      return {
        rootPosition: quatRotate(turn, [frame.rootPosition[0] - x, frame.rootPosition[1], frame.rootPosition[2] - z]),
        rootRotation,
        rootHeading: frame.rootHeading - motion.frames[0].rootHeading,
        localRotations: [rootRotation, ...frame.localRotations.slice(1)],
      };
    }),
  };
};
const clip = startAtOrigin(somaMotionSchema.parse(JSON.parse(readFileSync(new URL("../../../public/motions/step-and-wave.json", import.meta.url), "utf8"))));
// The facingX actor as the shot stores it.
const actorAt = { position: [1, 0, 2] as Vec3, rotationEuler: [0, Math.PI / 2, 0] as Vec3, scale: [1, 1, 1] as Vec3 };
const leftHand = (frame: SomaFrame) => somaJointPose(clip, frame)[clip.joints.indexOf("LeftHand")].position;
const expectPoint = (actual: readonly number[] | undefined, expected: readonly number[], digits = 3) =>
  expected.forEach((value, axis) => expect(actual?.[axis]).toBeCloseTo(value, digits));

describe("Kimodo pose constraints", () => {
  // The actor's clip span starts at frame 10, so its clip frame 40 plays at shot frame 50.
  const captured = capturePose(placeSomaSample(actorAt, clip, clip.frames[40]));
  const draft = prompted(emptyDraft(10, 130));

  it("sends a captured pose as the clip frame it came from", () => {
    const built = draftRequest(addConstraint(draft, "fullBody", 50, captured), facingX);
    if ("blocker" in built) throw new Error(built.blocker);
    const [sent] = built.request.constraints;
    expect(sent).toMatchObject({ type: "fullbody", frame: 40 });
    expectPoint(sent.rootPosition, clip.frames[40].rootPosition);
    sent.localRotations.forEach((rotation, joint) => expectPoint(rotation, clip.frames[40].localRotations[joint], 5));
    expect(somaGenerationRequestSchema.safeParse(built.request).success).toBe(true);
  });

  it("captures the hips where the viewport shows the actor, at their height in the clip", () => {
    // facingX turns the clip's +Z to the shot's +X and its +X to the shot's -Z.
    const [x, y, z] = clip.frames[40].rootPosition;
    expectPoint(constraintPoint(clip, { track: "fullBody", frame: 50, pose: captured }), [1 + z, y, 2 - x], 6);
  });

  it("moves a hand target in the clip's frame and restores it in the shot", () => {
    const hand = constraintPoint(clip, { track: "leftHand", frame: 50, pose: captured });
    const raised = setConstraintTarget(addConstraint(draft, "leftHand", 50, captured), 0, addVec3(hand, [0, 0.25, 0]));
    const built = draftRequest(raised, facingX);
    if ("blocker" in built) throw new Error(built.blocker);
    expectPoint(built.request.constraints[0].target, addVec3(leftHand(clip.frames[40]), [0, 0.25, 0]));

    const source: MotionSource = {
      ...built.request, uri: `/api/kimodo/clips/${"b".repeat(64)}.json`, sha256: "b".repeat(64), model: KIMODO_SOMA_MODEL,
      prompt: "A person walks.", fps: 30, frameCount: 120,
    };
    const [restored] = draftFromSource(source, { startFrame: 10, endFrame: 130 }, facingX).constraints;
    expect(restored).toMatchObject({ track: "leftHand", frame: 50 });
    expectPoint(restored.pose.rootPosition, captured.rootPosition);
    expectPoint(restored.target, addVec3(hand, [0, 0.25, 0]));
    expectPoint(constraintPoint(clip, { ...restored, target: undefined }), hand);
  });

  it("keeps one pose per track and frame, inside the draft", () => {
    let next = addConstraint(addConstraint(draft, "fullBody", 50, captured), "leftFoot", 60, captured);
    next = addConstraint(next, "fullBody", 50, { ...captured, rootPosition: [0, 1, 0] });
    expect(next.constraints.map(({ track, frame }) => [track, frame])).toEqual([["leftFoot", 60], ["fullBody", 50]]);
    expect(next.constraints[1].pose.rootPosition).toEqual([0, 1, 0]);
    expect(retimeConstraint(next, 1, 500).constraints[1].frame).toBe(129);
    expect(retimeConstraint(next, 1, -4).constraints[1].frame).toBe(10);
    const twoFeet = addConstraint(next, "leftFoot", 90, captured);
    expect(retimeConstraint(twoFeet, 2, 60)).toBe(twoFeet);
    expect(setConstraintTarget(next, 1, [0, 2, 0])).toBe(next);
    expect(removeConstraint(next, 0).constraints.map(({ track }) => track)).toEqual(["fullBody"]);
  });

  it("rejects malformed pose constraints", () => {
    const valid = draftRequest(addConstraint(draft, "rightHand", 50, captured), facingX);
    if ("blocker" in valid) throw new Error(valid.blocker);
    const [pose] = valid.request.constraints;
    const parse = (change: object) => somaGenerationRequestSchema.safeParse({ ...valid.request, constraints: [{ ...pose, ...change }] }).success;
    expect(parse({})).toBe(true);
    expect(parse({ target: [0, 1.5, 0.3] })).toBe(true);
    expect(parse({ type: "fullbody", target: [0, 1.5, 0.3] })).toBe(false);
    expect(parse({ type: "head" })).toBe(false);
    expect(parse({ frame: 120 })).toBe(false);
    expect(parse({ localRotations: pose.localRotations.slice(1) })).toBe(false);
    expect(parse({ localRotations: [[0, 0, 0, 2], ...pose.localRotations.slice(1)] })).toBe(false);
    expect(parse({ rootPosition: [0, Number.NaN, 0] })).toBe(false);
    expect(somaGenerationRequestSchema.safeParse({ ...valid.request, constraints: [pose, pose] }).success).toBe(false);
    const { constraints: _, ...older } = valid.request;
    expect(somaGenerationRequestSchema.parse(older).constraints).toEqual([]);
  });
});

