import { describe, expect, it } from "vitest";
import { defaultAmbient, type Ambient } from "../performance/ambient";
import { upstreamPassHash } from "../render/passHash";
import { shotPassSpec } from "../render/types";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import { PHASE1_ACTORS } from "../sceneAuthoring/phase1Demo";
import { applyShotCommand } from "./evolve";
import { generateHash } from "./queries";
import { parseShot } from "./schema";
import { subjectId, type Shot, type ShotCommand } from "./types";

const now = "2026-12-18T00:00:00.000Z";
const step = (shot: Shot, command: ShotCommand) => {
  const edited = applyShotCommand(shot, command, now);
  if (!edited.ok) throw new Error(edited.reason);
  return edited;
};
const b = subjectId(PHASE1_ACTORS.b);
const ambientOf = (shot: Shot) => {
  const subject = shot.subjects.find((item) => item.id === b);
  return subject?.kind === "human" ? subject.ambient : undefined;
};
const set = (shot: Shot, ambient?: Ambient) => step(shot, { type: "SET_SUBJECT_AMBIENT", shotId: shot.id, subjectId: b, ...(ambient ? { ambient } : {}) });
const alive: Ambient = { version: 1, seed: 9, energy: 0.3, gaze: { subjectId: PHASE1_ACTORS.a } };

describe("an actor's ambient performance on the shot", () => {
  it("sets, changes, and clears it, each undone by its inverse, and survives a save and load", () => {
    const shot = createEvalShot("eval-amb-still");
    const on = set(shot, alive);
    expect(ambientOf(on.shot)).toEqual(alive);
    expect(parseShot(JSON.parse(JSON.stringify(on.shot)))).toEqual(on.shot);
    expect(step(on.shot, on.inverse!).shot).toEqual(shot);
    const changed = set(on.shot, { ...alive, energy: 0.9 });
    expect(step(changed.shot, changed.inverse!).shot).toEqual(on.shot);
    const off = set(changed.shot);
    expect(ambientOf(off.shot)).toBeUndefined();
    expect(off.shot.subjects).toEqual(shot.subjects);
    expect(step(off.shot, off.inverse!).shot).toEqual(changed.shot);
    expect(set(on.shot, alive).changed).toBe(false);
  });

  it("refuses an energy outside 0 to 1 and a subject that is not an actor", () => {
    const shot = createEvalShot("eval-amb-still");
    expect(applyShotCommand(shot, { type: "SET_SUBJECT_AMBIENT", shotId: shot.id, subjectId: b, ambient: { ...alive, energy: 1.5 } }).ok).toBe(false);
    const boxed = createEvalShot("eval-e1-box");
    const box = boxed.subjects.find((subject) => subject.kind === "object");
    expect(applyShotCommand(boxed, { type: "SET_SUBJECT_AMBIENT", shotId: boxed.id, subjectId: box!.id, ambient: alive }).ok).toBe(false);
  });

  it("changes the generate and pass hashes while set and gives them back when cleared", () => {
    const shot = createEvalShot("eval-amb-still");
    const spec = shotPassSpec(16 / 9);
    const on = set(shot, alive).shot;
    expect(generateHash(on)).not.toBe(generateHash(shot));
    expect(upstreamPassHash(on, spec)).not.toBe(upstreamPassHash(shot, spec));
    expect(generateHash(set(on, { ...alive, seed: 10 }).shot)).not.toBe(generateHash(on));
    const off = set(on).shot;
    expect([generateHash(off), upstreamPassHash(off, spec)]).toEqual([generateHash(shot), upstreamPassHash(shot, spec)]);
  });

  it("starts each actor from a seed of its own id at half energy, watching the shot", () => {
    expect(defaultAmbient("act_01")).toEqual(defaultAmbient("act_01"));
    expect(defaultAmbient("act_01").seed).not.toBe(defaultAmbient("act_02").seed);
    expect(defaultAmbient("act_01")).toMatchObject({ version: 1, energy: 0.5, gaze: "auto" });
    expect(parseShot(set(createEvalShot("eval-amb-still"), defaultAmbient("act_01")).shot)).toBeDefined();
  });
});
