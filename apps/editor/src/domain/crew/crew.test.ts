import { describe, expect, it } from "vitest";
import { applyShotCommand } from "../shot/evolve";
import { editScope } from "../shot/editScope";
import { generateHash } from "../shot/queries";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import type { CameraKey, Shot, ShotCommand } from "../shot/types";
import { readBrief } from "./brief";
import { movedFacts, rebased, refOf, referenceReadiness, shotFacts } from "./facts";
import { framingOf, readShot, SIZE, shotSentence, shotStills } from "./framing";
import { EMPTY_PRODUCTION, promptRecord, type Choice, type Note } from "./production";
import { ideaSentence, solveIdea, type ShotIdea } from "./shotIdea";
import { evalStage, stageOf } from "./testStage";

const NOW = "2026-12-25T00:00:00.000Z";
const apply = (shot: Shot, command: ShotCommand) => {
  const edit = applyShotCommand(shot, command, NOW);
  if (!edit.ok) throw new Error(edit.reason);
  return edit;
};
const base = createEvalShot("eval-k1-high");
const [a, b] = base.subjects;
const stage = stageOf(base);
const facts = shotFacts(stage);
const fact = (id: string) => refOf(facts.find((item) => item.id === id)!);

const choice = (over: Partial<Choice> = {}): Choice => ({
  id: "c1", craft: "light", by: ["grade", "animation"], ko: "B가 숙일 때 얼굴이 어두워진다", en: "As {B} bows, their face falls into shadow.",
  breaks: "고르게 밝은 교실", why: "", basis: [fact(`${b.id}.action.1`)], kept: true, ...over,
});
const note = (over: Partial<Note> = {}): Note => ({
  id: "n1", subjectId: b.id, check: "performance", ko: "B가 숙이지 않음", en: "{B} bows deeply from the waist.", basis: [fact(`${b.id}.action.1`)], on: true, ...over,
});

describe("facts", () => {
  it("reads the proxy as sentences the crew can cite", () => {
    expect(facts.map((item) => item.en)).toMatchSnapshot();
  });
  it("does not change a sentence for a nudge, and does for a real move", () => {
    const moved = (dx: number) => {
      const actor = base.subjects[0];
      const placement = { ...actor.placement, position: [actor.placement.position[0] + dx, 0, actor.placement.position[2]] as const };
      return shotFacts(stageOf(apply(base, { type: "SET_SUBJECT_PLACEMENT", shotId: base.id, subjectId: actor.id, placement }).shot));
    };
    const pair = `${a.id}~${b.id}`;
    expect(moved(0.02).find((item) => item.id === pair)!.en).toBe(fact(pair).en);
    expect(moved(-1.5).find((item) => item.id === pair)!.en).not.toBe(fact(pair).en);
  });
  it("warns of a face the finished frame has too few pixels for, until the camera is close", () => {
    expect(facts.filter(({ id }) => id.endsWith(".small-face")).map(({ ko }) => ko.split(". ")[0])).toEqual(["A: 얼굴이 완성 화면에서 35–65픽셀", "B: 얼굴이 완성 화면에서 45–80픽셀"]);
    const close = createEvalShot("eval-x2-close");
    expect(shotFacts(stageOf(close)).filter(({ id }) => id.endsWith(".small-face"))).toEqual([]);
  });
  it("does not call someone still who plays a performed take", () => {
    const bare = { ...base, revisions: undefined, headRevisionId: undefined, motionSources: undefined };
    const read = (performanceTakes?: object[]) => shotFacts(stageOf({ ...bare, subjects: bare.subjects.map((subject) => (subject.id === a.id ? { ...subject, performanceTakes } : subject)) } as Shot)).find(({ id }) => id === `${a.id}.still`)!.en;
    const take = { id: "t1", applied: true, span: { startFrame: 10, endFrame: 20 }, body: {} };
    expect(read()).toBe("A stands still for the whole shot");
    expect(read([take])).toBe("A stands still outside the performed take");
    expect(read([{ ...take, body: undefined, face: {} }])).toBe(read());
  });
  it("says what each reference member still misses", () => {
    expect(referenceReadiness(stage).map(({ member, state }) => `${member}:${state}`)).toEqual(["previs:ready", "storyboard:missing", "voice:partial", "acting:partial", "animation:ready"]);
  });
});

describe("production on the shot", () => {
  const written = apply(base, { type: "SET_PRODUCTION", shotId: base.id, production: { ...EMPTY_PRODUCTION, choices: [choice()], notes: [note()] } });

  it("undoes to the shot it came from", () => {
    expect(apply(written.shot, written.inverse!).shot).toEqual(base);
  });
  it("leaves the hash alone until something reaches the prompt", () => {
    const only = apply(base, { type: "SET_PRODUCTION", shotId: base.id, production: { ...EMPTY_PRODUCTION, direction: "긴장" } }).shot;
    expect(generateHash(only)).toBe(generateHash(base));
    expect(generateHash(written.shot)).not.toBe(generateHash(base));
  });
  it("puts decisions in the brief while their facts hold", () => {
    const { brief, stale } = readBrief(written.shot, facts);
    expect(stale).toEqual([]);
    expect(brief.look).toEqual([{ craft: "light", by: ["grade", "animation"], en: "As {B} bows, their face falls into shadow." }]);
    expect(brief.notes).toEqual([{ en: "{B} bows deeply from the waist.", subject: "B" }]);
  });
  it("takes them out when the proxy moves on, and says what changed", () => {
    const waving = createEvalShot("eval-e1-wave");
    const next = { ...waving, id: base.id, production: written.shot.production };
    const { brief, stale } = readBrief(next, shotFacts(stageOf(next)));
    expect(brief.look).toEqual([]);
    expect(brief.notes).toEqual([]);
    expect(stale.map(({ kind, id, moved }) => [kind, id, moved[0].id])).toEqual([["choice", "c1", `${b.id}.action.1`], ["note", "n1", `${b.id}.action.1`]]);
    expect(stale[0].moved[0].now!.en).toMatch(/wave/i);
  });
  it("stands a kept decision on what it still leans on", () => {
    const look = (index: number, en: string) => ({ id: `${a.id}.look.${index}`, owner: "animation" as const, subjectId: a.id, en, ko: en });
    const [floor, other] = [look(1, "A, 1.0 s to 2.0 s: the floor"), look(2, "A, 3.0 s to 4.0 s: B")];
    const moved = { ...facts.find(({ id }) => id === `${b.id}.action.2`)!, en: "B waves" };
    const now = [...facts.filter(({ id }) => id !== moved.id), moved, floor, other];
    // The look at B was the first when the decision was made. It reads the same as the second does now.
    expect(rebased([refOf({ ...other, id: floor.id }), fact(moved.id)], now)).toEqual([refOf(other), refOf(moved)]);
    // Someone who stood still and now moves: the decision stands on the motion, and leaves with it.
    const kept = rebased([{ id: `${b.id}.still`, en: "B stands still for the whole shot" }], facts);
    expect(kept.map(({ id }) => id)).toEqual([1, 2, 3].map((index) => `${b.id}.action.${index}`).filter((id) => facts.some((item) => item.id === id)));
    expect(kept.length).toBeGreaterThan(0);
    expect(movedFacts(kept, now).map(({ id }) => id)).toEqual([moved.id]);
  });
  it("takes a spoken line out when what its second was chosen on changes", () => {
    const line = { id: "line-1", subjectId: a.id, at: 3.4, text: "늦었네.", delivery: "", language: "Korean", basis: [fact(`${b.id}.action.1`)] };
    const spoken = { ...EMPTY_PRODUCTION, lines: [line], choices: [choice({ basis: [{ id: "line.1", en: 'A says at 3.4 s: "늦었네."' }] })] };
    const at = (shot: Shot) => { const next = { ...shot, id: base.id, production: spoken }; return readBrief(next, shotFacts(stageOf(next))); };
    expect(at(base)).toMatchObject({ brief: { lines: [{ subject: "A", at: 3.4 }], look: [{ craft: "light" }] }, stale: [] });
    const { brief, stale } = at(createEvalShot("eval-e1-wave"));
    expect([brief.lines, brief.look]).toEqual([[], []]);
    expect(stale.map(({ kind, ko }) => [kind, ko])).toEqual([["line", "“늦었네.”"], ["choice", choice().ko]]);
    // A line read before lines had a basis keeps the hash its clips were made with.
    const { id: _id, basis: _basis, ...said } = line;
    expect(promptRecord({ ...EMPTY_PRODUCTION, lines: [{ ...line, basis: [] }] })!.lines).toEqual([said]);
  });
  it("drops a line about someone who left", () => {
    const gone = apply(written.shot, { type: "REMOVE_SUBJECT", shotId: base.id, subjectId: b.id }).shot;
    expect(readBrief(gone, shotFacts(stageOf(gone))).stale).toHaveLength(2);
  });
});

describe("edit scope", () => {
  const withNotes = (notes: Note[], choices: Choice[] = []) => apply(base, { type: "SET_PRODUCTION", shotId: base.id, production: { ...EMPTY_PRODUCTION, notes, choices } }).shot;
  const scope = (was: Shot, is: Shot) => editScope(was, is, { anchor: readBrief(was, shotFacts(stageOf(was))).brief, now: readBrief(is, shotFacts(stageOf(is))).brief });
  it("redraws only the person a note is about", () => {
    expect(scope(base, withNotes([note()]))).toEqual({ kind: "local", path: "masked", edited: [{ subjectId: b.id, name: b.name, change: "changed" }] });
  });
  it("redraws the frame for a look or a note about the frame", () => {
    expect(scope(base, withNotes([], [choice()])).kind).toBe("whole");
    expect(scope(base, withNotes([note({ subjectId: null })])).kind).toBe("whole");
  });
  it("redraws only the person who moves when a look is kept over the new motion", () => {
    expect(scope(withNotes([], [choice()]), withNotes([], [choice({ basis: [fact(`${b.id}.action.2`)] })])).kind).toBe("none");
  });
  it("redraws the frame when a look left the prompt or came back to it", () => {
    const left = withNotes([], [choice({ basis: [{ id: `${b.id}.action.1`, en: "B stands.", ko: "B가 서 있다" }] })]);
    expect(scope(withNotes([], [choice()]), left).kind).toBe("whole");
    expect(scope(left, withNotes([], [choice()])).kind).toBe("whole");
  });
  it("ignores a note that is switched off", () => {
    expect(scope(base, withNotes([note({ on: false })])).kind).toBe("none");
  });
});

const idea = (over: Partial<ShotIdea> = {}): ShotIdea => ({
  on: [b.id], size: "mcu", height: "eye", side: "front", hand: "left", over: null, place: "centre", tilt: 0, aim: "with",
  move: "hold", amount: "medium", timing: "even", lensMm: 50, hands: "off", ...over,
});
const taken = (keys: readonly [CameraKey, ...CameraKey[]]) => stageOf(apply(base, { type: "COMMIT_CAMERA_TAKE", shotId: base.id, source: "manual", keys }).shot);
const stills = (over: Partial<ShotIdea>) => {
  const solved = solveIdea(stage, idea(over));
  return { solved, stills: shotStills(taken(solved.keys)).map((still) => still.people.find(({ person }) => person.id === (over.on?.[0] ?? b.id))!.framing) };
};

describe("a shot in words", () => {
  it.each(["ecu", "cu", "mcu", "ms", "mls", "ls", "els"] as const)("frames a %s at that size", (size) => {
    const [first] = stills({ size }).stills;
    expect(first.size).toBe(size);
    expect(first.inFrame).toBe(true);
    expect(first.view / SIZE[size].view).toBeGreaterThan(0.8);
    expect(first.view / SIZE[size].view).toBeLessThan(1.25);
  });
  it.each(["front", "three_quarter", "profile", "rear_three_quarter", "back"] as const)("stands at the %s", (side) => {
    for (const hand of ["left", "right"] as const) {
      const [first] = stills({ side, hand }).stills;
      expect(first.side).toBe(side);
      if (side === "profile") expect(Math.sign(first.angle)).toBe(hand === "left" ? 1 : -1);
    }
  });
  it.each(["ground", "low", "eye", "high", "top"] as const)("looks from the %s height", (height) => {
    expect(stills({ height, size: "ls", lensMm: 35 }).stills[0].height).toBe(height);
  });
  it("puts the person where the words say", () => {
    expect(stills({ place: "left" }).stills[0].at![0]).toBeCloseTo(0.33, 1);
    expect(stills({ place: "right_edge" }).stills[0].at![0]).toBeCloseTo(0.86, 1);
  });
  it.each([["push", "push"], ["pull", "pull"], ["arc", "arc"], ["rise", "rise"], ["drop", "drop"], ["slide", "slide"], ["dolly_zoom", "dolly_zoom"], ["hold", "hold"]] as const)("reads a solved %s back as the same move", (move, read) => {
    // A still body, so only the camera moves.
    const still = stageOf({ ...base, revisions: undefined, headRevisionId: undefined, motionSources: undefined });
    const solved = solveIdea(still, idea({ move, size: "ms", amount: "large", height: move === "drop" ? "high" : "eye" }));
    const shot = apply(still.shot, { type: "COMMIT_CAMERA_TAKE", shotId: base.id, source: "manual", keys: solved.keys }).shot;
    expect(readShot(stageOf(shot))!.move).toBe(read);
  });
  it("keeps a push's size for its end", () => {
    const framings = stills({ move: "push", size: "cu", amount: "large" }).stills;
    expect(framings[2].size).toBe("cu");
    expect(framings[0].view).toBeGreaterThan(framings[2].view * 1.5);
  });
  it("moves only in its window", () => {
    const { solved } = stills({ move: "push", timing: "late" });
    const at = (share: number) => solved.keys[Math.round((solved.keys.length - 1) * share)].position;
    expect(at(0.5)).toEqual(at(0));
    expect(at(1)).not.toEqual(at(0.5));
  });
  it("shoots past a shoulder with both people in frame", () => {
    // The pair stands side by side facing the camera; the shoulder is still between the camera and the lead.
    const solved = solveIdea(stage, idea({ over: a.id, size: "ms" }));
    const [first] = shotStills(taken(solved.keys));
    const of = (id: string) => first.people.find(({ person }) => person.id === id)!.framing;
    expect(of(b.id).inFrame).toBe(true);
    expect(of(a.id).distance).toBeLessThan(of(b.id).distance);
  });
  it("comes in and widens the lens at a wall, and says so", () => {
    const solved = solveIdea(stage, idea({ size: "ls", lensMm: 50 }), () => 2.6);
    expect(solved.lensMm).toBeLessThan(50);
    expect(solved.changed[0]).toMatch(/벽 때문에/);
    const framing = shotStills(taken(solved.keys))[0].people[1].framing;
    expect(framing.distance).toBeLessThan(2.6);
    expect(framing.size).toBe("ls");
    expect(solveIdea(stage, idea({ size: "ls", lensMm: 50 }), () => 1.2).changed[1]).toMatch(/가장 넓은 렌즈/);
  });
  it("refuses a person who is not there", () => {
    expect(() => solveIdea(stage, idea({ on: ["ghost"] }))).toThrow(/ghost/);
  });
  it("reads the same words for a proposal and for the director's own shot", () => {
    expect(ideaSentence(idea({ move: "push", timing: "late", place: "left" }), () => "B")).toBe("B 미디엄 클로즈업 · 정면 · 눈높이 · 화면 왼쪽 · 뒤 절반에 푸시 인");
    expect(shotSentence(readShot(evalStage("eval-k1-high"))!)).toMatchInlineSnapshot(`
      {
        "en": "full shot to medium long shot of B from the front, at eye level; the camera pushes in 2.1 m, 28 mm",
        "ko": "B 풀 샷→니 샷 · 정면 · 눈높이 · 푸시 인 2.1 m · 28 mm",
      }
    `);
    expect(shotSentence(readShot(evalStage("eval-both-orbit"))!)).toMatchInlineSnapshot(`
      {
        "en": "full shot of B from a front three-quarter angle, at eye level; the camera arcs around them 60°, 28 mm",
        "ko": "B 풀 샷 · 비스듬한 정면 · 눈높이 · 아크 60° · 28 mm",
      }
    `);
  });
});

describe("framing", () => {
  it("sees a person behind the camera as out of frame", () => {
    const [still] = shotStills(stage, [0]);
    const behind = { ...still.people[0].person, head: [2.8, 1.5, 9] as [number, number, number] };
    expect(framingOf(still.camera, behind).inFrame).toBe(false);
  });
});
