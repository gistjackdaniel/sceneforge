import { z } from "zod";
import { tr } from "../language";
import type { GazeCue } from "../performance/gazeCue";
import type { ShotTime } from "../shot/types";

/** Where someone looks, on the shot's seconds: a person of the shot by id, or the floor. */
export const lookSchema = z.object({ at: z.union([z.literal("floor"), z.object({ subjectId: z.string() })]), from: z.number().min(0), to: z.number().positive() });
export type Look = z.infer<typeof lookSchema>;

/** Looks shorter than this are over before the head has turned. */
export const SHORTEST_LOOK = 0.5;
/** Seconds within which the audience takes two moments for one. */
const SAME = 0.35;

/** The looks inside the shot. One the shot was cut short of is not there to talk about. */
export const looksOf = (cues: readonly GazeCue[] | undefined, { fps, durationFrames }: ShotTime): Look[] =>
  (cues ?? []).filter(({ startFrame }) => startFrame < durationFrames)
    .map(({ at, startFrame, endFrame }) => ({ at, from: startFrame / fps, to: Math.min(endFrame, durationFrames) / fps }));

export const cuesOf = (looks: readonly Look[], { fps, durationFrames }: ShotTime): GazeCue[] =>
  looks.map(({ at, from, to }): GazeCue => {
    const startFrame = Math.min(durationFrames - 1, Math.round(from * fps));
    return { at, startFrame, endFrame: Math.max(startFrame + 1, Math.min(durationFrames, Math.round(to * fps))) };
  }).sort((a, b) => a.startFrame - b.startFrame);

/** The looks with one more. It takes its seconds from the ones it overlaps, and what is left of those stays if the head has time to turn. */
export const withLook = (looks: readonly Look[], look: Look): Look[] =>
  [...looks.flatMap((other) => (other.to <= look.from || other.from >= look.to ? [other]
    : [{ ...other, to: look.from }, { ...other, from: look.to }].filter(({ from, to }) => to - from >= SHORTEST_LOOK - 1e-6))), look].sort((a, b) => a.from - b.from);

const second = (value: number) => (Math.round(value * 10) / 10).toFixed(1);
/** When and where, without the verb: "0.0–2.4초에 B 쪽을", "toward B at 0.0–2.4 s". */
export const lookWords = (look: Look, nameOf: (id: string) => string) => {
  const when = `${second(look.from)}–${second(look.to)}`;
  return look.at === "floor" ? tr(`${when}초에 바닥을`, `at the floor at ${when} s`) : tr(`${when}초에 ${nameOf(look.at.subjectId)} 쪽을`, `toward ${nameOf(look.at.subjectId)} at ${when} s`);
};

/** Whether the scene already turns the head there for all of that look. */
export const hasLook = (looks: readonly Look[], look: Look) =>
  looks.some((other) => JSON.stringify(other.at) === JSON.stringify(look.at) && other.from <= look.from + SAME && other.to >= look.to - SAME);

/** Whether two looks are one the audience would not tell apart. */
export const sameLook = (a: Look, b: Look) =>
  JSON.stringify(a.at) === JSON.stringify(b.at) && Math.abs(a.from - b.from) <= SAME && Math.abs(a.to - b.to) <= SAME;
