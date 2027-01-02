import { describe, expect, it } from "vitest";
import { loadPublicMotion } from "../../presentation/scene/phase1ActorFixture";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import { PHASE1_ACTORS } from "../sceneAuthoring/phase1Demo";
import type { PosedSubject } from "../shot/types";
import { compileScore, idiomFrames, type IdentityPack } from "./score";
import type { BodyTrack } from "./take";

const shot = createEvalShot("eval-k1-high");
const actor = shot.subjects.find((subject) => subject.id === PHASE1_ACTORS.a) as PosedSubject;
const { joints, jointParents, jointOffsets } = loadPublicMotion("step-and-wave");
const track = (seconds: number): BodyTrack => ({
  joints, jointParents, jointOffsets,
  decides: ["RightArm"], covers: "upper", hands: false, fps: 30, sourceFps: 15, startFrame: 0,
  frames: Array.from({ length: seconds * 30 + 1 }, () => ({ rotations: [[0, 0, Math.sin(0.15), Math.cos(0.15)]], observed: { body: true, leftHand: false, rightHand: false } })),
  provenance: { reader: "test" },
});
const pack: IdentityPack = {
  id: "actor-a",
  persona: { summary: "A teacher who fills a silence with her hands.", traits: ["self-conscious"] },
  idioms: [{ label: "touches the back of her neck", when: ["embarrassed"], body: track(2) }, { label: "raises a finger", when: ["about to explain"], body: track(1) }],
  breath: { perMinute: 14, chestDegrees: 2, shoulderDegrees: 3, startFrame: 0 },
};
const time = { fps: 16, durationFrames: 128 };

describe("compiling an actor's score", () => {
  it("plays each placed idiom as an applied take for as long as its recording lasts, and breathes as the pack does", () => {
    const score = { pitch: "Flustered by the bow.", beats: [{ startFrame: 64, endFrame: 128, subtext: "Was that for me?" }],
      idioms: [{ label: "touches the back of her neck", startFrame: 64 }, { label: "raises a finger", startFrame: 100 }], breath: { perMinute: 22 } };
    const compiled = compileScore(actor, pack, score, time, "now");
    expect(idiomFrames(pack.idioms[0], 16)).toBe(32);
    expect(compiled.performanceTakes?.map((take) => [take.name, take.span.startFrame, take.span.endFrame, take.applied, take.body?.startFrame]))
      .toEqual([["touches the back of her neck", 64, 96, true, 64], ["raises a finger", 100, 116, true, 100]]);
    expect(compiled.breath).toEqual({ perMinute: 22, chestDegrees: 2, shoulderDegrees: 3, startFrame: 0 });
  });

  it("replaces the takes of an earlier score, so the director can try one score after another", () => {
    const score = (label: string, startFrame: number) => ({ pitch: label, beats: [], idioms: [{ label, startFrame }] });
    const first = compileScore(actor, pack, score("touches the back of her neck", 64), time, "now");
    const second = compileScore(first, pack, score("raises a finger", 80), time, "later");
    expect(second.performanceTakes?.map((take) => [take.name, take.span.startFrame, take.applied])).toEqual([["raises a finger", 80, true]]);
  });

  it("refuses an idiom the pack does not have, idioms that overlap, and one that runs past the shot", () => {
    const base = { pitch: "x", beats: [] };
    expect(() => compileScore(actor, pack, { ...base, idioms: [{ label: "shrugs", startFrame: 0 }] }, time, "now")).toThrow(/does not have/);
    expect(() => compileScore(actor, pack, { ...base, idioms: [{ label: "raises a finger", startFrame: 10 }, { label: "raises a finger", startFrame: 20 }] }, time, "now")).toThrow();
    expect(() => compileScore(actor, pack, { ...base, idioms: [{ label: "touches the back of her neck", startFrame: 110 }] }, time, "now")).toThrow(/past the shot/);
  });
});
