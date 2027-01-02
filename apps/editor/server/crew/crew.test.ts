import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { namesIn } from "../../src/domain/crew/brief";
import { crewShotOf } from "../../src/domain/crew/crewShot";
import { finishRecipeSchema } from "../../src/domain/crew/production";
import type { CrewSession, CrewShot, RoomMessage } from "../../src/domain/crew/session";
import { evalStage } from "../../src/domain/crew/testStage";
import { askFor, CrewError, wireSchema, type Ask, type Mind, type Source } from "./claude";
import { basisOf, holdRoom, type Floor } from "./room";
import { crewHandler, CrewSessions } from "./sessions";
import { proposeShots } from "./shots";
import { readWriting } from "./writing";

const stage = evalStage("eval-k1-high");
const [a, b] = stage.shot.subjects;
const shot: CrewShot = crewShotOf({ ...stage, shot: { ...stage.shot, production: { direction: "말하지 않은 긴장", writing: "A가 손을 든다. B는 달려간다.", beats: [], lines: [], choices: [], notes: [] } } }, [], []);
const BOW = `${b.id}.action.2`;

/** Answers by the label of who is asked, in the order they are asked. The last answer of a label repeats. */
class ScriptedMind implements Mind {
  readonly via = "code";
  readonly model = "scripted";
  readonly asked: { label: string; text: string }[] = [];
  constructor(private readonly script: Record<string, unknown[]>, private readonly found: { text: string; sources: Source[] } = { text: "", sources: [] }) {}
  answer = async (ask: Ask) => {
    const turn = this.asked.filter(({ label }) => label === ask.label).length;
    this.asked.push({ label: ask.label, text: ask.content.map((block) => (block.type === "text" ? block.text : "")).join("\n") });
    const lines = this.script[ask.label];
    if (!lines) throw new Error(`nobody wrote ${ask.label}'s answer`);
    return { value: lines[Math.min(turn, lines.length - 1)], usage: { calls: 1, inputTokens: 10, outputTokens: 5 } };
  };
  search = async (ask: Ask) => {
    this.asked.push({ label: ask.label, text: "" });
    return { ...this.found, usage: { calls: 1, inputTokens: 10, outputTokens: 5 } };
  };
}
const floorOf = (mind: Mind) => {
  const said: Omit<RoomMessage, "id">[] = [];
  const floor: Floor = { mind, spent: () => undefined, stage: () => undefined, say: (message) => said.push(message) };
  return { floor, said };
};

describe("asking Claude", () => {
  it("sends a schema the API takes: limits as words, every object closed", () => {
    expect(wireSchema(z.object({ list: z.array(z.string().min(3)).max(2), n: z.number().min(0).max(1).nullable() }))).toEqual({
      type: "object", additionalProperties: false, required: ["list", "n"],
      properties: { list: { type: "array", description: "maxItems 2", items: { type: "string", description: "minLength 3" } }, n: { anyOf: [{ type: "number", description: "minimum 0, maximum 1" }, { type: "null" }] } },
    });
  });
  it("asks for a grade without tuples, which the API does not take", () => {
    expect(JSON.stringify(wireSchema(finishRecipeSchema))).not.toContain("prefixItems");
  });
  it("sends a wrong answer back once with what is wrong, then gives up", async () => {
    const ask: Ask = { label: "x", system: "", content: [{ type: "text", text: "q" }], effort: "low" };
    const schema = z.object({ n: z.number() });
    const check = ({ n }: { n: number }) => (n === 2 ? undefined : "It must be 2.");
    const mind = new ScriptedMind({ x: [{ n: 1 }, { n: 2 }] });
    expect(await askFor(mind, ask, schema, { check })).toEqual({ n: 2 });
    expect(mind.asked[1].text).toContain("It must be 2.");
    await expect(askFor(new ScriptedMind({ x: [{ n: 1 }] }), ask, schema, { check })).rejects.toThrow(CrewError);
  });
});

const pitch = (over: object = {}) => ({ craft: "light", ko: "숙일 때 얼굴이 그늘에 잠기게 하고 싶어요.", en: "As {B} bows, his face sinks into his own shadow.", breaks: 0, cites: [BOW], asks: ["animation"], ...over });
const rework = (id: string, over: object = {}) => ({ pitch: id, outcome: "kept", ko: "2초에 맞출게요.", line: `${id}의 완성안`, en: "From the deepest point of the bow, {B}'s face is in shadow.", why: "마음을 숨긴 느낌", cites: [BOW], ...over });
const meeting = (over: Record<string, unknown[]> = {}): Record<string, unknown[]> => ({
  스토리보드: [{ obvious: ["고르게 밝은 교실", "잔잔한 피아노", "창가 역광", "느린 먼지"], ko: "이 네 개는 누구나 떠올려요." }, { replies: [], order: null }],
  이펙트: [{ pitches: [pitch({ craft: "air" })] }, { pitches: [rework("effects-1", { outcome: "withdrawn", ko: "프록시와 안 맞아서 거둘게요." })] }],
  컴프: [{ pitches: [pitch({ craft: "depth" })] }, { pitches: [rework("comp-1")] }],
  "컬러 그레이딩": [{ pitches: [pitch()] }, { pitches: [rework("grade-1")] }],
  마스터링: [{ pitches: [pitch({ craft: "sound", en: "The radiator hiss stops as {B} reaches the lowest point." })] }, { pitches: [rework("master-1")] }],
  프리비즈: [{ replies: [], order: null }], "보이스 레코딩": [{ replies: [], order: null }], "레퍼런스 액팅": [{ replies: [], order: null }],
  애니메이션: [{ replies: ["effects-1", "comp-1", "grade-1", "master-1"].map((id) => ({ pitch: id, stance: "build", ko: "2.7초에 가장 깊어요.", cites: [BOW], change: "" })), order: null }],
  클린업: [{ tests: [{ pitch: "comp-1", verdict: "cut", ko: "손이 뭉개져요.", en: "", line: "" }] }],
  업스케일: [{ tests: [] }],
  "블라인드 확인": [{ read: [{ line: "grade-1", same: -1 }, { line: "master-1", same: 1 }] }],
  ...over,
});

describe("the look meeting", () => {
  it("keeps only what the other team answered, the testers passed and an outsider did not find obvious", async () => {
    const mind = new ScriptedMind(meeting());
    const { floor, said } = floorOf(mind);
    const result = await holdRoom(shot, floor, { keep: [] });
    expect(result.choices.map(({ id, by, breaks, kept }) => ({ id, by, breaks, kept }))).toEqual([{ id: "grade-1", by: ["grade", "animation"], breaks: "고르게 밝은 교실", kept: false }]);
    const { en, ko } = shot.facts.find(({ id }) => id === BOW)!;
    // A line that shows someone also stands on where the frame has them, cited or not.
    expect(basisOf(shot, [BOW], ["B"])).toEqual([shot.facts.find(({ id }) => id === `${b.id}.frame`)!, { id: BOW, en, ko }].map((fact) => ({ id: fact.id, en: fact.en, ko: fact.ko })));
    expect(result.choices[0].basis).toEqual(basisOf(shot, [BOW], namesIn(result.choices[0].en)));
    expect(result.dropped).toEqual([
      { ko: "effects-1의 완성안", why: "프록시와 안 맞아서 거둘게요." }, { ko: "comp-1의 완성안", why: "손이 뭉개져요." },
      { ko: "master-1의 완성안", why: "회의를 듣지 않은 사람이 “잔잔한 피아노”와 같다고 읽었습니다." },
    ]);
    expect(said.filter((message) => message.pitch === "grade-1").map(({ step, from }) => `${step}:${from}`)).toEqual(["pitch:grade", "reply:animation", "rework:grade"]);
    // The outsider sees the lines and the obvious versions, and none of the talk.
    const outsider = mind.asked.find(({ label }) => label === "블라인드 확인")!.text;
    expect(outsider).toContain("고르게 밝은 교실");
    expect(outsider).not.toContain("2.7초");
  });
  it.each([
    ["a fact that is not in the shot", pitch({ cites: ["b.action.99"] }), /There is no fact b\.action\.99/],
    ["the camera, which is the proxy's", pitch({ en: "The camera pushes in on {B} as he bows." }), /belongs to the proxy/],
    ["someone who is not there", pitch({ en: "{C} enters behind them slowly." }), /\{C\} is not in the shot/],
    ["quoted speech", pitch({ en: "{B} breathes in before saying \"late\"." }), /quotes speech/],
    ["another member's craft", pitch({ craft: "sound" }), /not your craft/],
  ])("sends back a pitch about %s", async (_, wrong, reason) => {
    const good = meeting()["컬러 그레이딩"];
    const mind = new ScriptedMind(meeting({ "컬러 그레이딩": [{ pitches: [wrong] }, ...good] }));
    await holdRoom(shot, floorOf(mind).floor, { keep: [] });
    expect(mind.asked.filter(({ label }) => label === "컬러 그레이딩")[1].text).toMatch(reason);
  });
  it("changes the director's sentence with the model's when cleanup rewrites a line", async () => {
    const fix = { pitch: "grade-1", verdict: "fix", ko: "확 어두워지면 튀어 보여요.", en: "{B}'s face sinks slowly into soft shade as he bows.", line: "" };
    const mind = new ScriptedMind(meeting({ 클린업: [{ tests: [fix] }, { tests: [{ ...fix, line: "숙이는 동안 얼굴이 천천히 그늘에 잠긴다." }] }], "블라인드 확인": [{ read: ["comp-1", "grade-1", "master-1"].map((line) => ({ line, same: -1 })) }] }));
    const { choices } = await holdRoom(shot, floorOf(mind).floor, { keep: [] });
    expect(mind.asked.filter(({ label }) => label === "클린업")[1].text).toContain("the director's sentence for it");
    expect(choices.find(({ id }) => id === "grade-1")).toMatchObject({ en: fix.en, ko: "숙이는 동안 얼굴이 천천히 그늘에 잠긴다." });
  });
  it("lets one member answer every pitch, since all of them may ask the same one", async () => {
    const two = (id: string) => [`${id}-1`, `${id}-2`];
    const ids = [...two("effects"), ...two("comp"), ...two("grade"), "master-1"];
    const by = (label: string, own: string[], craft: string) => ({ [label]: [{ pitches: own.map(() => pitch({ craft })) }, { pitches: own.map((id) => rework(id)) }] });
    const mind = new ScriptedMind(meeting({
      ...by("이펙트", two("effects"), "air"), ...by("컴프", two("comp"), "depth"), ...by("컬러 그레이딩", two("grade"), "light"),
      애니메이션: [{ replies: ids.map((id) => ({ pitch: id, stance: "build", ko: "2.7초에 가장 깊어요.", cites: [BOW], change: "" })), order: null }],
      클린업: [{ tests: [] }], "블라인드 확인": [{ read: ids.map((line) => ({ line, same: -1 })) }],
    }));
    const { floor, said } = floorOf(mind);
    await holdRoom(shot, floor, { keep: [] });
    expect(said.filter(({ step }) => step === "reply").map((message) => message.pitch)).toEqual(ids);
  });
  it("does not agree again to a look the last cut did not show", async () => {
    const [first] = (await holdRoom(shot, floorOf(new ScriptedMind(meeting())).floor, { keep: [] })).choices;
    const mind = new ScriptedMind(meeting());
    await holdRoom(shot, floorOf(mind).floor, { keep: [first] });
    expect(mind.asked[0].text).toContain(`must not be repeated or contradicted:\n- ${first.en}`);
    const missed = new ScriptedMind(meeting());
    await holdRoom({ ...shot, missedLooks: ["An orange glow lies on the glass."] }, floorOf(missed).floor, { keep: [{ ...first, en: "An orange glow lies on the glass." }] });
    expect(missed.asked[0].text).toContain("the last cut did not show it:\n- An orange glow lies on the glass.");
    expect(missed.asked[0].text).not.toContain("must not be repeated");
  });
  it("lets the animation member ask for a new motion that fills the shot", async () => {
    const replies = (meeting()["애니메이션"][0] as { replies: unknown[] }).replies;
    const order = (seconds: number) => ({ ko: "B가 더 늦게 숙이면 좋겠어요.", kind: "motion", profile: null, subjectId: b.id, color: null, intensity: null, walk: null, segments: [{ prompt: "A person stands still.", seconds: 3 }, { prompt: "A person bows deeply.", seconds }] });
    const mind = new ScriptedMind(meeting({ 애니메이션: [{ replies, order: order(1) }, { replies, order: order(5) }] }));
    const { orders } = await holdRoom(shot, floorOf(mind).floor, { keep: [] });
    expect(mind.asked.filter(({ label }) => label === "애니메이션")[1].text).toContain("The segments last 4.0 s together, but the shot is 8 s.");
    expect(orders).toEqual([{ id: "order-animation", by: "animation", ko: "B가 더 늦게 숙이면 좋겠어요.", change: { kind: "motion", subjectId: b.id, segments: order(5).segments } }]);
  });
});

describe("the director's writing", () => {
  const answer = {
    beats: [{ from: 1, to: 3, subject: "B", ko: "숙이기 전에 망설임", en: "{B} hesitates for a breath before bowing.", cites: [BOW] }],
    lines: [{ subject: "A", at: 6, text: "늦었네.", delivery: "in a low voice", cites: [BOW] }],
    looks: [],
    conflicts: [{ ko: "글에서는 B가 달려가는데 동작은 제자리 인사입니다.", cites: [BOW], motion: { subject: "B", walk: { toward: "A", metres: 1, from: 1, to: 3 }, ko: "B가 A에게 달려가 섭니다.", segments: [{ prompt: "A person runs forward and stops.", seconds: 3 }, { prompt: "A person stands and catches their breath.", seconds: 5 }] } }],
  };
  it("becomes beats and lines on the shot clock, and an order where the body does something else", async () => {
    const read = await readWriting(shot, floorOf(new ScriptedMind({ "글 연출 읽기": [answer] })).floor);
    expect(read.beats[0]).toMatchObject({ from: 1, to: 3, subjectId: b.id, basis: [{ id: `${b.id}.frame` }, { id: BOW }] });
    expect(read.lines[0]).toEqual({ id: "line-1", subjectId: a.id, at: 6, text: "늦었네.", delivery: "in a low voice", language: "Korean", basis: [shot.facts.find(({ id }) => id === BOW)].map((fact) => ({ id: BOW, en: fact!.en, ko: fact!.ko })) });
    expect(read.conflicts[0].order).toMatchObject({ by: "animation", change: { kind: "motion", subjectId: b.id, walk: { toward: a.id, metres: 1 } } });
  });
  it("asks to turn a head where the writing has someone look and the scene does not", async () => {
    const looks = [{ subject: "A", at: "floor", from: 7, to: 8 }, { subject: "A", at: "B", from: 1.4, to: 2.4 }];
    const read = await readWriting(shot, floorOf(new ScriptedMind({ "글 연출 읽기": [{ ...answer, looks }] })).floor);
    expect(read.conflicts[0].ko).toContain("1.4–2.4초에 B 쪽을, 7.0–8.0초에 바닥을");
    const change = { kind: "look", subjectId: a.id, looks: [{ at: { subjectId: b.id }, from: 1.4, to: 2.4 }, { at: "floor", from: 7, to: 8 }] };
    expect(read.conflicts[0].order).toMatchObject({ by: "acting", change });
    expect(read.conflicts).toHaveLength(2);
    // Once the scene has them, a second reading a third of a second off asks for nothing.
    const turned = { ...shot, people: shot.people.map((person) => (person.id === a.id ? { ...person, looks: change.looks as never } : person)) };
    const again = await readWriting(turned, floorOf(new ScriptedMind({ "글 연출 읽기": [{ ...answer, looks: [{ ...looks[0], from: 7.2 }, looks[1]] }] })).floor);
    expect(again.conflicts).toHaveLength(1);
    // A beat does not stand on a look that this reading asks to change.
    const seen = { id: `${a.id}.look.1`, owner: "acting" as const, en: "A 1.0 s–2.0 s: looks at the floor.", ko: "A 1.0 s–2.0 s: 바닥을 봄" };
    const cites = [...answer.beats[0].cites, seen.id];
    const moved = await readWriting({ ...shot, facts: [...shot.facts, seen] }, floorOf(new ScriptedMind({ "글 연출 읽기": [{ ...answer, looks, beats: [{ ...answer.beats[0], cites }] }] })).floor);
    expect(moved.beats[0].basis.map(({ id }) => id)).toEqual([`${b.id}.frame`, ...answer.beats[0].cites]);
    const mind = new ScriptedMind({ "글 연출 읽기": [{ ...answer, looks: [{ subject: "A", at: "A", from: 1, to: 2 }] }, answer] });
    await readWriting(shot, floorOf(mind).floor);
    expect(mind.asked[1].text).toContain("A look goes to another person");
  });
  it("does not take back a beat that the last cut did not show", async () => {
    const body = { ...answer.beats[0], en: "{B}'s shoulders lift once and stay up before the bow." };
    const mind = new ScriptedMind({ "글 연출 읽기": [answer, { ...answer, beats: [body] }] });
    const read = await readWriting({ ...shot, missed: [answer.beats[0].en] }, floorOf(mind).floor);
    expect(mind.asked[0].text).toContain(`The last cut did not show these beats:\n- ${answer.beats[0].en}`);
    expect(mind.asked[1].text).toContain("Put it in the body.");
    expect(read.beats.map(({ en }) => en)).toEqual([body.en]);
  });
  it("does not let a beat stand on a line that is about to be replaced", async () => {
    const line = { id: "line.1", owner: "voice" as const, ko: "A 6.0초: “늦었네.”", en: 'A says at 6.0 s: "늦었네."', subjectId: a.id, from: 6 };
    const mind = new ScriptedMind({ "글 연출 읽기": [{ ...answer, beats: [{ ...answer.beats[0], cites: ["line.1"] }] }, answer] });
    await readWriting({ ...shot, facts: [...shot.facts, line] }, floorOf(mind).floor);
    expect(mind.asked[0].text).not.toContain("line.1");
    expect(mind.asked[1].text).toContain("There is no fact line.1");
  });
  it("sends back a beat outside the shot", async () => {
    const mind = new ScriptedMind({ "글 연출 읽기": [{ ...answer, beats: [{ ...answer.beats[0], to: 12 }] }, answer] });
    await readWriting(shot, floorOf(mind).floor);
    expect(mind.asked[1].text).toContain("is not inside the 8 s shot");
  });
});

describe("shot proposals", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "crew-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  const idea = (over: object = {}) => ({ on: [b.id], size: "cu", height: "eye", side: "front", hand: "left", over: null, place: "centre", tilt: 0, aim: "with", move: "push", amount: "small", timing: "even", lensMm: 50, hands: "off", ...over });
  const proposal = (kind: string, over: object, title = kind) => ({ kind, title, idea: idea(over), why: "2.7초에 얼굴이 숨어요.", cost: "교실이 안 보여요.", watch: "눈을 보세요.", findings: ["f1"], cites: [BOW] });
  const finding = (url: string) => ({ ko: "가까이 다가가면 긴장이 쌓인다", quote: "the slow push builds dread", url, title: "On framing", film: "" });
  const pages = ["https://www.a.example/one/", "https://b.example/two", "https://c.example/three"].map((url) => ({ url, title: "" }));
  const script = {
    "조사 정리": [{ findings: [finding("https://a.example/one"), finding("https://b.example/two"), finding("https://made-up.example/none"), finding("https://c.example/three")] }],
    "샷 제안": [{ proposals: [proposal("textbook", {}), proposal("variation", { move: "hold" }), proposal("variation", { side: "back" }, "뒤에서"), proposal("break", { size: "els" })] }],
  };
  it("shows only findings whose page the search returned, and reads the web once per feeling", async () => {
    const mind = new ScriptedMind(script, { text: "notes", sources: pages });
    const { findings, proposals } = await proposeShots(shot, "긴장", floorOf(mind).floor, dir);
    expect(findings.map(({ url }) => url)).toEqual(["https://a.example/one", "https://b.example/two", "https://c.example/three"]);
    expect(proposals.map(({ id, kind }) => `${id}:${kind}`)).toEqual(["s1:textbook", "s2:variation", "s3:variation", "s4:break"]);
    await proposeShots(shot, "긴장", floorOf(mind).floor, dir);
    expect(mind.asked.filter(({ label }) => label === "웹 조사")).toHaveLength(1);
  });
  it("stops when the sources cannot be confirmed", async () => {
    await expect(proposeShots(shot, "긴장", floorOf(new ScriptedMind(script, { text: "notes", sources: pages.slice(0, 1) })).floor, dir)).rejects.toThrow("출처를 확인할 수 있는 글");
    expect(readdirSync(dir)).toEqual([]);
  });
  it("sends back two proposals that show the same thing", async () => {
    const [{ proposals }] = script["샷 제안"];
    const twins = { proposals: [...proposals, proposal("break", { lensMm: 35 }, "쌍둥이")] };
    const mind = new ScriptedMind({ ...script, "샷 제안": [twins, { proposals }] }, { text: "notes", sources: pages });
    await proposeShots(shot, "긴장", floorOf(mind).floor, dir);
    expect(mind.asked.filter(({ label }) => label === "샷 제안")[1].text).toContain("쌍둥이 is the same shot as textbook");
  });
});

describe("sessions", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "crew-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));
  /** Waits for the session's file, which is written last. */
  const ended = async (sessions: CrewSessions, id: string) => {
    for (let turn = 0; turn < 200 && !existsSync(join(dir, `${id}.json`)); turn += 1) await new Promise((next) => setTimeout(next, 5));
    return sessions.get(id)!;
  };
  it("keeps what was said across a restart and fails one that was cut off", async () => {
    const sessions = new CrewSessions(dir, new ScriptedMind(meeting()));
    const { id } = sessions.start({ kind: "room", shot, keep: [] });
    const session = await ended(sessions, id) as Extract<CrewSession, { kind: "room" }>;
    expect(session.status).toBe("succeeded");
    expect(session.result!.choices[0].id).toBe(`${id}-grade-1`);
    expect(session.usage.calls).toBeGreaterThan(10);
    writeFileSync(join(dir, "crew-room-cut.json"), JSON.stringify({ ...session, id: "crew-room-cut", status: "running", result: undefined }));
    const again = new CrewSessions(dir, undefined, "없음");
    await again.restore();
    expect(again.get(id)).toEqual(session);
    expect(again.get("crew-room-cut")).toMatchObject({ status: "failed" });
  });
  it("tells the director why a session failed", async () => {
    const sessions = new CrewSessions(dir, new ScriptedMind({ "글 연출 읽기": [{ beats: [], lines: [{ subject: "Z", at: 0, text: "?", delivery: "", cites: [BOW] }], looks: [], conflicts: [] }] }));
    const session = await ended(sessions, sessions.start({ kind: "writing", shot }).id);
    expect(session).toMatchObject({ status: "failed", message: "글 연출 읽기의 답이 두 번 어긋나 멈췄습니다. 다시 불러 주세요." });
  });
  it("takes requests from the editor's own page only", async () => {
    const handler = crewHandler(new CrewSessions(dir, new ScriptedMind(meeting())));
    const server = createServer((request, response) => void handler(request, response, () => response.writeHead(404).end()));
    await new Promise<void>((ready) => { server.listen(0, "127.0.0.1", ready); });
    try {
      const uri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/crew/sessions`;
      const post = (headers: Record<string, string>, body: object) => fetch(uri, { method: "POST", headers, body: JSON.stringify(body) });
      expect((await post({ origin: "https://other.example" }, { kind: "writing", shot })).status).toBe(403);
      expect((await post({}, { kind: "writing", shot: { ...shot, facts: [] } })).status).toBe(400);
      expect((await post({}, { kind: "room", shot, keep: [] })).status).toBe(202);
      expect(await (await fetch(`${uri}?shot=${shot.shotId}`)).json()).toMatchObject({ available: true, sessions: [{ kind: "room" }] });
    } finally {
      server.close();
    }
  });
});
