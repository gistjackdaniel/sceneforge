import { describe, expect, it } from "vitest";
import { applyShotCommand } from "../shot/evolve";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import { somaGenerationRequestSchema } from "../sceneAuthoring/somaMotion";
import type { ProxyReview } from "../shot/proxyReview";
import { placementAt, toShotGround } from "../sceneAuthoring/kimodoDraft";
import type { PosedSubject, Shot, ShotCommand } from "../shot/types";
import { readBrief, unsettled } from "./brief";
import { crewShotOf } from "./crewShot";
import { movedFacts, shotFacts } from "./facts";
import { finishLines, finishReportSchema } from "./finishReport";
import { nextStep } from "./nextStep";
import { canMove, motionRequest, motionWrong, turnHead } from "./orders";
import { EMPTY_PRODUCTION, type Note } from "./production";
import { sentences, sheetDiff } from "./promptDiff";
import { promptManifest } from "./promptManifest";
import { cuesOf, hasLook, looksOf, withLook } from "./looks";
import { notesFromReview, withReview, withWriting } from "./reviewNotes";
import type { ShotProposal } from "./session";
import { habitsOf, tasteLines, tasteOf } from "./taste";
import { stageOf } from "./testStage";

const NOW = "2026-12-25T00:00:00.000Z";
const apply = (shot: Shot, command: ShotCommand) => {
  const edit = applyShotCommand(shot, command, NOW);
  if (!edit.ok) throw new Error(edit.reason);
  return edit.shot;
};
const base = createEvalShot("eval-k1-high");
const [a, b] = base.subjects;
const facts = shotFacts(stageOf(base));

const review: ProxyReview = {
  attempts: 1, verdict: "REWORK", kept: 1, tried: 1, failing: ["performance", "identity"],
  defects: [
    { subject: "B", check: "performance", errorType: "action_phase", seconds: 2, reason: "B bows late.", note: { en: "{B} is already bowing by 2.0 s.", ko: "B가 2초에는 이미 숙이고 있어야 함" } },
    { subject: "A", check: "identity", errorType: "wardrobe", seconds: 1, reason: "Her shirt is green.", note: { en: "{A} wears a teal t-shirt.", ko: "" } },
    { subject: null, check: "camera", errorType: "path", seconds: 0, reason: "It drifts." },
    { subject: "Z", check: "performance", errorType: "x", seconds: 0, reason: "?", note: { en: "x", ko: "x" } },
  ],
};

describe("from a review to the next prompt", () => {
  const notes = notesFromReview(review, "h3-1", base, facts);
  it("leaves a note for each defect the reviewer could word, about someone in the shot", () => {
    expect(notes.map(({ id, subjectId, ko, basis }) => ({ id, subjectId, ko, basis: basis.map((fact) => fact.id) }))).toEqual([
      // A late bow stands on the bow at that second. A wrong shirt is wrong whatever the scene does.
      { id: "h3-1-1", subjectId: b.id, ko: "B가 2초에는 이미 숙이고 있어야 함", basis: [`${b.id}.action.2`] },
      { id: "h3-1-2", subjectId: a.id, ko: "Her shirt is green.", basis: [] },
    ]);
    // A small face that will not hold still is a matter for the camera.
    const smeared = { ...review, defects: [{ subject: "A", check: "continuity", errorType: "temporal_discontinuity", seconds: 1, reason: "Her face smears.", note: { en: "{A} keeps one clear face.", ko: "" } }] };
    expect(notesFromReview(smeared, "h3-1", base, facts)[0].basis.map(({ id }) => id)).toEqual([`${a.id}.small-face`]);
  });
  it("puts the notes in the brief, and takes the bow's out when the bow is gone", () => {
    const noted = apply(base, { type: "SET_PRODUCTION", shotId: base.id, production: { ...EMPTY_PRODUCTION, notes } });
    expect(promptManifest(stageOf(noted))!.brief.notes).toEqual([{ en: "{B} is already bowing by 2.0 s.", subject: "B" }, { en: "{A} wears a teal t-shirt.", subject: "A" }]);
    const waving: Shot = { ...createEvalShot("eval-e1-wave"), id: base.id, production: noted.production };
    const { brief, stale } = readBrief(waving, shotFacts(stageOf(waving)));
    expect(brief.notes.map((note) => note.subject)).toEqual(["A"]);
    expect(stale.map(({ id }) => id)).toEqual(["h3-1-1"]);
  });
  it("keeps a note on the director's own line as long as the line, and what to turn in the scene", () => {
    const beat = { id: "beat-1", ko: "미소가 사라진다", en: "{A}'s smile fades away.", from: 7, to: 8, subjectId: a.id, basis: [] };
    const missed = (at: string, to = 2.4) => ({ subject: "A", check: "direction", errorType: "direction_missed", seconds: 2, reason: "She looks at the camera.", about: beat.en, note: { en: "{A} turns to {B}.", ko: "A가 B를 봄", look: { at, from: 1.4, to } } });
    const made = notesFromReview({ ...review, defects: [missed("B"), missed("floor"), missed("A"), missed("Z"), missed("B", 1.6)] }, "h3-1", base, facts);
    expect(made.map((note) => note.look)).toEqual([{ at: { subjectId: b.id }, from: 1.4, to: 2.4 }, { at: "floor", from: 1.4, to: 2.4 }, undefined, undefined, undefined]);
    const told = apply(base, { type: "SET_PRODUCTION", shotId: base.id, production: { ...EMPTY_PRODUCTION, beats: [beat], notes: made.slice(0, 1) } });
    expect(looksOf([{ at: "floor", startFrame: 30, endFrame: 90 }, { at: "floor", startFrame: 60, endFrame: 90 }], { ...base.time, fps: 30, durationFrames: 60 })).toEqual([{ at: "floor", from: 1, to: 2 }]);
    // A look that reads the same is the same look, whatever comes before it.
    const long = [{ at: { subjectId: b.id }, from: 0, to: 2.4 }];
    expect([hasLook(long, { ...long[0], from: 1.4 }), hasLook(long, { ...long[0], to: 3 }), hasLook(long, { ...long[0], at: "floor" })]).toEqual([true, false, false]);
    const third = { ...facts[0], id: `${a.id}.look.3`, en: "A 7.0 s–8.0 s: the floor", ko: "" };
    expect(movedFacts([{ ...third, id: `${a.id}.look.2` }], [third])).toEqual([]);
    expect(movedFacts([{ ...third, id: `${b.id}.look.2` }], [third])).toHaveLength(1);
    // A new look takes its seconds from a longer one, and what is too short to turn for goes.
    const [toB, floor] = [{ subjectId: b.id }, "floor" as const];
    expect(withLook([{ at: toB, from: 0, to: 6 }], { at: floor, from: 5.5, to: 8 })).toEqual([{ at: toB, from: 0, to: 5.5 }, { at: floor, from: 5.5, to: 8 }]);
    expect(withLook([{ at: toB, from: 0, to: 6 }], { at: floor, from: 0.3, to: 2 })).toEqual([{ at: floor, from: 0.3, to: 2 }, { at: toB, from: 2, to: 6 }]);
    // The look goes into the scene: the facts say so, and the beat and its note stay.
    const looks = withLook([{ at: "floor", from: 2, to: 2.8 }, { at: "floor", from: 7, to: 8 }], made[0].look!);
    expect(looks).toEqual([made[0].look, { at: "floor", from: 7, to: 8 }]);
    const turned = apply(told, { type: "SET_SUBJECT_GAZE", shotId: base.id, subjectId: a.id, cues: cuesOf(looks, base.time) });
    const known = shotFacts(stageOf(turned));
    expect(known.filter(({ id }) => id.includes(".look.")).map(({ ko }) => ko)).toEqual(["A 1.4 s–2.4 s: B 쪽을 봄", "A 7.0 s–8.0 s: 바닥을 봄"]);
    expect(readBrief(turned, known).brief.notes).toEqual([{ en: "{A} turns to {B}.", subject: "A" }]);
    const rewritten = { ...turned, production: { ...turned.production!, beats: [{ ...beat, en: "{A} keeps smiling." }] } };
    expect(readBrief(rewritten, known)).toMatchObject({ brief: { notes: [] }, stale: [{ kind: "note", id: "h3-1-1", lineGone: true }] });
    // A note goes out with a line that the scene has moved away from, not only with one that was rewritten.
    const leaning = { ...turned, production: { ...turned.production!, beats: [{ ...beat, basis: [{ id: `${a.id}.action.1`, en: "A bows." }] }] } };
    expect(readBrief(leaning, known)).toMatchObject({ brief: { beats: [], notes: [] }, stale: [{ kind: "beat" }, { kind: "note", lineGone: true }] });
    // The director settles the beat, and the note follows it.
    expect(unsettled(readBrief(leaning, known).stale)).toMatchObject([{ kind: "beat" }]);
    expect(unsettled(readBrief(rewritten, known).stale)).toEqual([]);
    // The storyboard hears which of its beats the clip did not show, and only while the director wants them.
    expect(crewShotOf(stageOf(told), [], []).missed).toEqual([beat.en]);
    const off = { ...told, production: { ...told.production!, notes: told.production!.notes.map((note) => ({ ...note, on: false })) } };
    expect(crewShotOf(stageOf(off), [], []).missed).toEqual([]);
    // The room hears of a look the same way, and only of one that is still agreed.
    const lit = { id: "c", ko: "", en: "A glow lies on the glass.", basis: [], craft: "light" as const, by: ["comp" as const], breaks: "", why: "", kept: true };
    const dim = (kept: boolean) => crewShotOf(stageOf({ ...told, production: { ...told.production!, choices: [{ ...lit, kept }], notes: [{ ...told.production!.notes[0], about: lit.en }] } }), [], []);
    expect([dim(true).missedLooks, dim(true).missed, dim(false).missedLooks]).toEqual([[lit.en], [], []]);
    // Reading the writing again takes such a note out, and keeps one whose line came back word for word.
    expect(withWriting(turned.production!, rewritten.production.beats, []).notes).toEqual([]);
    expect(withWriting(turned.production!, [{ ...beat, id: "beat-9" }], []).notes).toHaveLength(1);
  });
  it("keeps a note on how someone moved when its own look goes into the scene", () => {
    const cues = cuesOf([{ at: "floor", from: 0, to: 3 }], base.time);
    const looking = shotFacts(stageOf(apply(base, { type: "SET_SUBJECT_GAZE", shotId: base.id, subjectId: a.id, cues })));
    const late = (look?: object) => notesFromReview({ ...review, defects: [{ subject: "A", check: "performance", errorType: "x", seconds: 2, reason: "?", note: { en: "{A} turns to {B}.", ko: "", ...(look ? { look } : {}) } }] } as ProxyReview, "h3-1", base, looking)[0].basis.map(({ id }) => id.replace(/\.\d+$/, ""));
    expect(late()).toContain(`${a.id}.look`);
    expect(late({ at: "B", from: 1, to: 3 })).toEqual([`${a.id}.action`]);
  });
  it("replaces an older clip's note about the same thing and keeps the rest", () => {
    const note = (id: string, over: Partial<Note> = {}): Note => ({ ...notes[0], id, jobId: "h3-0", ...over });
    const before = { ...EMPTY_PRODUCTION, notes: [note("old"), note("other-check", { check: "layout" }), note("by-hand", { jobId: undefined }), note("newer", { jobId: "h3-2" })], reviewed: ["h3-0", "h3-2"] };
    const once = withReview(before, "h3-1", notes, ["h3-0", "h3-1", "h3-2"]);
    expect(once.notes.map(({ id }) => id)).toEqual(["other-check", "by-hand", "newer", "h3-1-1", "h3-1-2"]);
    expect(once.reviewed).toEqual(["h3-0", "h3-2", "h3-1"]);
    // Compared once more, the clip's notes are what the last look found.
    expect(withReview(once, "h3-1", notes.slice(1), ["h3-0", "h3-1", "h3-2"]).notes.map(({ id }) => id)).toEqual(["other-check", "by-hand", "newer", "h3-1-2"]);
  });
});

describe("the prompt before it is rendered", () => {
  it("carries where the bodies are and who is directed", () => {
    const manifest = promptManifest(stageOf(base))!;
    expect(manifest).toMatchObject({ fps: 12, shotFps: 16, shotDurationFrames: 128 });
    expect(manifest.cameras).toHaveLength(96);
    const [first] = manifest.cameras;
    expect(first.people.map(({ persistentId, direction }) => `${persistentId}:${direction}`)).toEqual([`${a.id}:directed`, `${b.id}:directed`]);
    const [x, y] = first.people[1].body.find(Boolean)!.pixel;
    expect(x > 0 && x < manifest.width && y > 0 && y < manifest.height).toBe(true);
  });
  it("splits sentences without breaking a time", () => {
    expect(sentences("From 0.0 s to 1.0 s, <Subject 1> waves. <Subject 2> bows.\nNext line.")).toEqual(["From 0.0 s to 1.0 s, <Subject 1> waves.", "<Subject 2> bows.", "Next line."]);
  });
  it("marks what is new and what is gone since the last clip", () => {
    const sheet = { prompt: "summary: One shot. He bows. Shade falls.", sections: [{ name: "summary", said: [{ owner: "base", text: "One shot." }, { owner: "animation", text: "He bows." }, { owner: "grade", text: "Shade falls." }] }] };
    const { sections, changed } = sheetDiff(sheet, "summary: One shot. He bows. The light is flat.");
    expect(sections[0].lines.map(({ state }) => state)).toEqual(["same", "same", "new"]);
    expect(sections[1].gone).toEqual(["The light is flat."]);
    expect(changed).toBe(2);
    expect(sheetDiff(sheet, undefined).changed).toBe(0);
  });
});

describe("a look for someone", () => {
  it("needs a body that plays, and gives one that has none the ambient performance", () => {
    const looks = [{ at: "floor" as const, from: 1, to: 2 }];
    expect(turnHead(base, a as PosedSubject, looks).map(({ type }) => type)).toEqual(["SET_SUBJECT_GAZE"]);
    const bare = { ...base, revisions: undefined, headRevisionId: undefined, motionSources: undefined } as Shot;
    const edits = turnHead(bare, a as PosedSubject, looks);
    expect(edits.map(({ type }) => type)).toEqual(["SET_SUBJECT_AMBIENT", "SET_SUBJECT_GAZE"]);
    const turned = edits.reduce(apply, bare);
    expect(turnHead(turned, turned.subjects[0] as PosedSubject, looks)).toHaveLength(1);
    expect(shotFacts(stageOf(turned)).map(({ id }) => id)).toEqual(expect.arrayContaining([`${a.id}.ambient`, `${a.id}.look.1`]));
  });
});

describe("an order for a new motion", () => {
  const change = { kind: "motion" as const, subjectId: b.id, segments: [{ prompt: "A person stands still.", seconds: 2.7 }, { prompt: "A person bows.", seconds: 5.3 }] };
  it("fills the shot at the generator's rate", () => {
    const request = motionRequest(base, change);
    expect(somaGenerationRequestSchema.parse(request).segments.map(({ frames }) => frames)).toEqual([81, 159]);
    expect(canMove(b)).toBe(true);
    expect(canMove({ ...b, locked: true })).toBe(false);
  });
  it("takes another seed when the shot already plays these words", () => {
    const { segments, seed } = motionRequest(base, change);
    const known = Object.values(base.motionSources!)[0];
    const sha256 = "c".repeat(64);
    const again = apply(base, { type: "SET_TIMELINE_MOTION", shotId: base.id, edits: [{ subjectId: b.id, startFrame: 0, endFrame: 128, source: { ...known, sha256, uri: `/api/kimodo/clips/${sha256}.json`, segments, seed, frameCount: 240, prompt: "x" } }] });
    expect(motionRequest(again, change).seed).toBe(seed + 1);
  });
  it.each([
    [[{ prompt: "A person bows.", seconds: 4 }], 8, /4\.0 s together/], [[{ prompt: "B bows.", seconds: 8 }], 8, /must start with/],
    [[{ prompt: "A person bows.", seconds: 7.7 }, { prompt: "A person nods.", seconds: 0.3 }], 8, /shorter than/], [[{ prompt: "A person bows.", seconds: 12 }], 12, /cannot be ordered/],
    [[{ prompt: `A person ${"walks on and ".repeat(30)}stops.`, seconds: 8 }], 8, /longer than 300/],
  ])("says what is wrong with %j", (segments, seconds, wrong) => {
    expect(motionWrong({ segments }, seconds)).toMatch(wrong);
  });
  it("turns a walk toward someone into ground points of the scene, and stops short of them", () => {
    const from = placementAt(b as PosedSubject, 0);
    const goal = placementAt(a as PosedSubject, 0).position;
    const reach = (metres: number) => {
      const { waypoints } = motionRequest(base, { ...change, walk: { toward: a.id, metres, from: 4.5, to: 6.5 } });
      // Close points while walking, so the part that walks knows the way, and the place held after it.
      expect(waypoints.map(({ frame }) => frame)).toEqual([135, 145, 155, 165, 175, 185, 195, 210, 225, 239]);
      const [start, end] = [waypoints[0], waypoints[6]];
      expect(start).toMatchObject({ x: 0, z: 0 });
      expect(waypoints[3].x).toBeCloseTo(end.x / 2, 2);
      expect(waypoints[9]).toMatchObject({ x: end.x, z: end.z });
      // Free to stand as they were until the walk, then turned to the other within its first third.
      expect(waypoints[0].heading).toBeUndefined();
      for (const { heading } of waypoints.slice(2)) expect(heading).toBeCloseTo(Math.atan2(end.x, end.z), 2);
      const { x, z } = toShotGround(from, end.x, end.z);
      return Math.hypot(goal[0] - x, goal[2] - z);
    };
    const apart = Math.hypot(goal[0] - from.position[0], goal[2] - from.position[2]);
    expect(reach(0.5)).toBeCloseTo(apart - 0.5, 2);
    expect(reach(9)).toBeCloseTo(0.6, 2);
    const whole = motionRequest(base, { ...change, walk: { toward: a.id, metres: 1, from: 0, to: 8 } });
    expect(somaGenerationRequestSchema.parse(whole).waypoints[0].frame).toBeGreaterThan(0);
    expect(whole.waypoints[whole.waypoints.length - 1].frame).toBe(239);
    expect(motionWrong({ segments: change.segments, walk: { toward: a.id, metres: 8, from: 1, to: 2 } }, 8)).toMatch(/faster than a person/);
    expect(motionWrong({ segments: change.segments, walk: { toward: a.id, metres: 1, from: 6, to: 9 } }, 8)).toMatch(/inside the 8 s shot/);
    expect(motionWrong({ segments: change.segments, walk: { toward: a.id, metres: 12, from: 0, to: 8 } }, 8)).toMatch(/farther than 10 m/);
  });
  it("hides the old action from the facts once a new one covers it", () => {
    const [bow] = Object.values(base.motionSources!);
    const short = apply(base, { type: "SET_TIMELINE_MOTION", shotId: base.id, edits: [{ subjectId: b.id, startFrame: 16, endFrame: 64, source: bow }] });
    const spans = (shot: Shot) => shot.revisions!.find(({ id }) => id === shot.headRevisionId)!.motionSpans!.filter(({ subjectId }) => subjectId === b.id).length;
    const whole = apply(short, { type: "SET_TIMELINE_MOTION", shotId: base.id, edits: [{ subjectId: b.id, startFrame: 0, endFrame: 128, source: bow }] });
    expect(spans(short)).toBe(2);
    const actions = (shot: Shot) => shotFacts(stageOf(shot)).filter(({ id }) => id.startsWith(`${b.id}.action.`)).length;
    expect(actions(whole)).toBeLessThan(actions(short));
  });
});

describe("the director's taste", () => {
  const proposal = (move: "push" | "hold", title: string): ShotProposal => ({
    id: "s1", kind: "break", title, why: "", cost: "", watch: "", findings: [], cites: [],
    idea: { on: [b.id], size: "cu", height: "low", side: "front", hand: "left", over: null, place: "centre", tilt: 0, aim: "with", move, amount: "small", timing: "even", lensMm: 50, hands: "off" },
  });
  const entries = [1, 2, 3].map((day) => tasteOf(proposal("hold", `샷 ${day}`), "긴장", true, `2026-12-0${day}T00:00:00Z`)).concat(tasteOf(proposal("push", "다가가기"), "긴장", false, "2026-12-04T00:00:00Z", " 너무 설명적이다 "));
  it("counts what is chosen again and again", () => {
    expect(habitsOf(entries).find(({ trait }) => trait === "move")).toEqual({ trait: "move", ko: "고정", kept: 3, turnedDown: 0 });
    expect(habitsOf(entries.slice(0, 2))).toEqual([]);
  });
  it("tells the crew the habits and the latest reasons", () => {
    const lines = tasteLines(entries, 8);
    expect(lines).toHaveLength(8);
    expect(lines.find((line) => line.startsWith("거절"))).toMatch(/다가가기 .*이유: 너무 설명적이다/);
  });
});

describe("what the room waits for", () => {
  const full = { ...EMPTY_PRODUCTION, direction: "긴장", writing: "A가 손을 든다.", beats: [{ id: "b", ko: "", en: "y", basis: [], from: 0, to: 1, subjectId: null }], choices: [{ id: "c", ko: "", en: "x", basis: [], craft: "light" as const, by: ["grade" as const], breaks: "", why: "", kept: true }] };
  it.each([
    ["direction", { production: EMPTY_PRODUCTION }], ["writing", { stale: 2 }], ["direction", { camera: false }], ["writing", { production: { ...full, writing: " " } }],
    ["writing", { production: { ...full, beats: [], choices: [] } }],
    ["direction", { production: { ...full, choices: [] } }], ["editing", {}],
  ] as [string, Partial<Parameters<typeof nextStep>[0]>][])("points to %s for %j", (desk, over) => {
    expect(nextStep({ production: full, camera: true, stale: 0, ...over }).desk).toBe(desk);
  });
  it("asks for a new clip while notes are open, and hands off a clip that matches", () => {
    const at = (clip: { current: boolean; verdict?: "PASS" | "REWORK"; open: number }) => nextStep({ production: full, camera: true, stale: 0, clip }).ko;
    expect(at({ current: false, verdict: "REWORK", open: 2 })).toMatch(/2개를 적어/);
    expect(at({ current: false, verdict: "PASS", open: 0 })).toMatch(/달라졌습니다/);
    expect(at({ current: true, open: 0 })).toMatch(/맞는지 확인/);
    expect(at({ current: true, verdict: "PASS", open: 0 })).toMatch(/글에 맞습니다. 마무리/);
    expect(at({ current: true, verdict: "REWORK", open: 0 })).toMatch(/다른 곳을 보았습니다/);
  });
});

it("reads the finisher's report as one line per department", () => {
  const report = finishReportSchema.parse({
    schema: "sceneforge-finish-v1",
    departments: {
      clean: { did: false, why: "", flickerPercent: { before: 0.177, departmentOut: 0.177, after: 0.183 } },
      comp: { did: true, why: "", cornerStops: { before: 0.967, after: 0.681 }, halation: {}, grain: { added: 2.367, keptByEncoder: 0.684 } },
      grade: { did: true, why: "", before: { meanLuma: 88.54, contrast: 56.23, saturation: 29.13 }, departmentOut: { meanLuma: 91.33, contrast: 60.55, saturation: 30.91 } },
      upscale: { did: true, why: "", from: [1344, 768], to: [1890, 1080] },
      master: { did: true, why: "", loudness: { did: true, why: "", before: { lufs: -11.38, truePeakDb: -0.6 }, after: { lufs: -14.01, truePeakDb: -3.24 } } },
    },
  });
  expect(finishLines(report).map(({ member, ko }) => `${member}: ${ko}`)).toEqual([
    "cleanup: 깜빡임 0.18%라 손대지 않음", "grade: 밝기 88.5 → 91.3, 대비 56.2 → 60.5, 채도 29.1 → 30.9",
    "comp: 그레인 2.4 (인코딩 뒤 0.7), 모서리 -0.29스톱, 번질 만큼 밝은 곳이 없음",
    "upscale: 1344×768 → 1890×1080. 크기만 키우고 새 디테일은 만들지 않음", "master: 소리 -11.4 → -14.0 LUFS, 최고 -3.2 dBTP",
  ]);
});
