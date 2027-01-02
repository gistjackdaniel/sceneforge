import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { readBrief } from "../domain/crew/brief";
import { shotFacts } from "../domain/crew/facts";
import { receiptOf } from "../domain/crew/lostCuts";
import { nextStep } from "../domain/crew/nextStep";
import { readIn } from "../domain/language";
import { turnHead } from "../domain/crew/orders";
import { withWriting } from "../domain/crew/reviewNotes";
import { stageOf } from "../domain/crew/testStage";
import type { CrewSession, SessionOf } from "../domain/crew/session";
import { applyShotCommand, generateHash, parseShot, type Shot, type ShotCommand } from "../domain/shot";
import { loadAndMigrateProject } from "../application/services/projectLifecycle";
import { crewDemoOf, crewDemoPackSchema, crewDemoUrl, type CrewDemo } from "./crewDemo";
import { inEnglish, translationSchema } from "./inEnglish";
import { savedProject } from "./openCrewDemo";
import { apartFrom } from "./recordedCut";
import { lasted, recordedLab, saidAt, sessionAfter, spokenTime } from "./recordedLab";

const FILES = "/demo/crew-room";
const text = readFileSync(new URL("../../public/demo/crew-room/pack.json", import.meta.url), "utf8");
const pack = crewDemoPackSchema.parse(JSON.parse(text));
/** The shot with its motions named where the repository keeps them. */
const staged = (shot: Shot) => stageOf({ ...shot, motionSources: Object.fromEntries(Object.entries(shot.motionSources ?? {}).map(([id, source]) => [id, { ...source, uri: pack.motions[source.uri] ? `${FILES}/${pack.motions[source.uri]}` : source.uri }])) });
const of = <K extends CrewSession["kind"]>(kind: K) => pack.sessions.find((session): session is SessionOf<K> => session.kind === kind)!;
const apply = (shot: Shot, command: ShotCommand) => {
  const edit = applyShotCommand(shot, command);
  if (!edit.ok) throw new Error(edit.reason);
  return edit.shot;
};

describe("the address", () => {
  it("opens the demo only when asked, finished unless it starts over", () => {
    expect(crewDemoOf("")).toBeUndefined();
    expect(crewDemoOf("?demo=other")).toBeUndefined();
    for (const from of ["finished", "start"] as const) for (const lang of ["ko", "en"] as const) {
      expect(crewDemoOf(new URL(crewDemoUrl({ from, lang }), "http://x").search)).toEqual({ from, lang, pace: 1 });
    }
    expect(crewDemoOf("?demo=crew-room&pace=-3")?.pace).toBe(1);
  });
});

describe("the record", () => {
  it("holds the shot its cut was made from, and no path of the machine it was made on", () => {
    expect(generateHash(pack.made)).toBe(pack.job.generateHash);
    // Two corrections of the cut before had already left the prompt with the looks they corrected.
    expect(readBrief(pack.made, shotFacts(staged(pack.made))).stale.map(({ kind, lineGone }) => [kind, lineGone])).toEqual([["note", true], ["note", true]]);
    expect(text).not.toMatch(/[A-Za-z]:\\\\|\/Users\//);
  });
  it("is a project the editor can load", () => {
    const saved = JSON.parse(savedProject(pack, pack.start)) as { project: string };
    expect(loadAndMigrateProject(saved.project).shots?.[pack.start.id]?.production?.direction).toBe(pack.start.production?.direction);
  });
  it("leads from the empty shot to the recorded cut, one step of the room at a time", () => {
    const step = (shot: Shot) => {
      const production = shot.production!;
      return nextStep({ production, camera: shot.camera.status === "ready", stale: readBrief(shot, shotFacts(staged(shot))).stale.length }).ko;
    };
    let shot = pack.start;
    expect(step(shot)).toMatch(/샷 제안을 받아/);
    shot = parseShot({ ...shot, camera: pack.made.camera });
    expect(step(shot)).toMatch(/팀에 넘기세요/);
    const { beats, lines, conflicts } = of("writing").result!;
    shot = apply(shot, { type: "SET_PRODUCTION", shotId: shot.id, production: withWriting(shot.production!, beats, lines) });
    for (const { order } of conflicts) {
      const change = order!.change;
      const actor = shot.subjects.find((subject) => subject.id === (change as { subjectId: string }).subjectId);
      if (change.kind === "look" && actor?.kind === "human") for (const command of turnHead(shot, actor, change.looks)) shot = apply(shot, command);
    }
    expect(step(shot)).toMatch(/룩 회의를 열어/);
    expect(apartFrom(shot, pack.made)).toEqual([expect.stringMatching(/채택하지 않은 룩이 5개/)]);
    const choices = of("room").result!.choices.map((choice) => ({ ...choice, kept: true }));
    shot = apply(shot, { type: "SET_PRODUCTION", shotId: shot.id, production: { ...shot.production!, choices } });
    expect(step(shot)).toMatch(/컷을 만들 차례/);
    expect(apartFrom(shot, pack.made)).toEqual([]);
    const turned = apply(shot, { type: "SET_SUBJECT_GAZE", shotId: shot.id, subjectId: shot.subjects[0].id, cues: [] });
    expect(apartFrom(turned, pack.made)).toEqual([expect.stringMatching(/시선이나 움직임이 다릅니다/)]);
    const aside = (metres: number) => {
      const { camera } = pack.made;
      if (camera.status !== "ready") throw new Error("The cut has a camera.");
      const takes = camera.takes.map((take) => ({ ...take, keys: take.keys.map((key) => ({ ...key, position: [key.position[0] + metres, key.position[1], key.position[2]] as [number, number, number] })) }));
      return apartFrom(parseShot({ ...shot, camera: { ...camera, takes } }), pack.made);
    };
    expect(aside(0.02)).toEqual([]);
    expect(aside(0.2)).toEqual([expect.stringMatching(/카메라가 다릅니다/)]);
  });
});

describe("a replayed session", () => {
  const room = of("room");
  it("says every line once, in order, over the time the meeting took", () => {
    const took = lasted(room);
    expect(spokenTime(took)).toBe("1분 34초");
    const at = saidAt(room.said, took);
    expect(at[0]).toBe(0);
    expect(at.every((value, index) => index === 0 || value > at[index - 1])).toBe(true);
    const half = sessionAfter(room, took / 2);
    expect(half).toMatchObject({ status: "running", said: room.said.slice(0, half.said.length) });
    expect(half.result).toBeUndefined();
    expect(sessionAfter(room, took)).toEqual(room);
  });
  it("says how long the real wait was when it shows a shorter one", () => {
    expect(sessionAfter(of("shots"), 0).message).toBe("웹에서 이 분위기를 찍는 방법을 찾는 중 (실제 2분 29초를 줄여 보여 줍니다)");
  });
});

describe("the recorded lab", () => {
  const lab = (from: CrewDemo["from"], clock = { now: Date.parse("2027-01-02T00:00:00Z") }) => ({ clock, ask: recordedLab(pack, { from, pace: 2, lang: "ko" }, () => clock.now) });
  const shot = { shotId: pack.start.id, name: "", seconds: 8, direction: "", writing: "", facts: [{ id: "camera", owner: "previs", ko: "", en: "" }], people: [], lights: [], stills: [], taste: [] };
  it("opens a recorded meeting again and lets the director stop it", () => {
    const { clock, ask } = lab("start");
    expect(ask({ method: "GET", path: "/api/crew/sessions" })?.body).toMatchObject({ available: true, sessions: [] });
    const begun = ask({ method: "POST", path: "/api/crew/sessions", body: { kind: "room", shot, keep: [] } })!.body as CrewSession;
    expect(begun).toMatchObject({ status: "running", said: [{ id: "m1" }] });
    clock.now += 48_000;
    expect(ask({ method: "GET", path: `/api/crew/sessions/${begun.id}` })?.body).toMatchObject({ status: "succeeded", result: { choices: { length: 5 } } });
    const other = ask({ method: "POST", path: "/api/crew/sessions", body: { kind: "room", shot, keep: [] } })!.body as CrewSession;
    clock.now += 5_000;
    expect(ask({ method: "DELETE", path: `/api/crew/sessions/${other.id}` })?.body).toMatchObject({ status: "cancelled" });
    clock.now += 90_000;
    expect(ask({ method: "GET", path: `/api/crew/sessions/${other.id}` })?.body).toMatchObject({ status: "cancelled" });
  });
  it("answers for the recorded cut only, and leaves the prompt and the rest to the server", () => {
    const { ask } = lab("finished");
    expect(ask({ method: "GET", path: `/api/h3/jobs/${pack.job.id}` })?.body).toEqual(pack.job);
    expect(ask({ method: "GET", path: "/api/h3/jobs/h3-other" })?.status).toBe(404);
    expect(ask({ method: "POST", path: `/api/h3/jobs/${pack.job.id}/finish`, body: of("grade").result!.recipe })?.body).toEqual(pack.master);
    expect(ask({ method: "POST", path: `/api/h3/jobs/${pack.job.id}/finish`, body: {} })?.status).toBe(409);
    expect(ask({ method: "POST", path: "/api/h3/jobs/prompt", body: {} })).toBeUndefined();
    expect(ask({ method: "GET", path: "/api/kimodo/status" })).toBeUndefined();
    expect(receiptOf(pack.job)).toMatchObject({ jobId: pack.job.id, status: "succeeded" });
  });
});

describe("the English demo", () => {
  afterEach(() => readIn("ko"));
  const translation = translationSchema.parse(JSON.parse(readFileSync(new URL("../../public/demo/crew-room/en.json", import.meta.url), "utf8")));
  const english = inEnglish(pack, translation);
  const strings = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : []);
  it("leaves nothing in Korean but the line that is spoken in the cut", () => {
    const { project: _project, ...shown } = english;
    expect(strings(shown).filter((text) => /[가-힣]/.test(text.replace(/늦었네/g, "")))).toEqual([]);
    expect(english.made.production?.lines.map((line) => line.text)).toEqual(["늦었네."]);
    const recorded = new Set(strings(pack));
    expect(Object.keys(translation.said).filter((text) => !recorded.has(text))).toEqual([]);
  });
  it("gives the video model the text and the shot the cut was made with", () => {
    expect(generateHash(english.made)).toBe(pack.job.generateHash);
    expect(english.job.prompt).toBe(pack.job.prompt);
    const [theirs, ours] = [pack, english].map(({ made }) => readBrief(made, shotFacts(staged(made))));
    expect(ours.brief).toEqual(theirs.brief);
    expect(ours.stale.map(({ id }) => id)).toEqual(theirs.stale.map(({ id }) => id));
  });
  it("tells the director the rest in English", () => {
    readIn("en");
    expect(nextStep({ production: english.start.production!, camera: false, stale: 0 }).ko).toBe("There is no camera yet. Ask for shot proposals and pick one.");
    expect(sessionAfter(of("shots"), 0).message).toBe("Searching the web for how this mood has been shot (shortened from 2 min 29 s)");
    expect(apartFrom(english.start, english.made)[0]).toBe("The camera differs");
    expect(strings(shotFacts(staged(english.made)).map(({ ko }) => ko)).filter((text) => /[가-힣]/.test(text))).toEqual(['A says at 6.2 s: "늦었네."']);
  });
});
