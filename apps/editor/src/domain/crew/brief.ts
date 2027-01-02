import type { Shot } from "../shot/types";
import { movedFacts, type Fact, type Moved } from "./facts";
import type { Craft, FactRef, Production } from "./production";
import type { MemberId } from "./roster";

/**
 * The part of a production that holds for the scene as it is now, as `h3_prompt.py` reads it from the bundle manifest.
 * People are named by their subject's name, in `subject` and as `{A}` inside `en`.
 */
export type Brief = {
  beats: { from: number; to: number; en: string; subject?: string }[];
  look: { craft: Craft; by: MemberId[]; en: string }[];
  sound: { by: MemberId[]; en: string }[];
  lines: { subject: string; at: number; text: string; delivery: string; language: string }[];
  notes: { en: string; subject?: string }[];
};

/** A decision the scene has moved away from. It is out of the prompt until the director or the crew looks at it again. */
export type Stale = { kind: "beat" | "line" | "choice" | "note"; id: string; ko: string; moved: Moved[]; /** A note whose line of the brief is not in the prompt any more. */ lineGone?: true };

/** What waits for the director. A note goes and comes back with its line, so on its own it leaves nothing to settle. */
export const unsettled = (stale: readonly Stale[]): Stale[] => stale.filter(({ lineGone }) => !lineGone);

export const EMPTY_BRIEF: Brief = { beats: [], look: [], sound: [], lines: [], notes: [] };

const PLACEHOLDER = /\{([^{}]+)\}/g;
export const namesIn = (text: string): string[] => [...text.matchAll(PLACEHOLDER)].map((match) => match[1]);

export const readBrief = (shot: Pick<Shot, "subjects" | "production">, facts: readonly Fact[]): { brief: Brief; stale: Stale[] } => {
  const production: Production | undefined = shot.production;
  if (!production) return { brief: EMPTY_BRIEF, stale: [] };
  const names = new Map(shot.subjects.filter((subject) => subject.visible !== false).map((subject) => [subject.id as string, subject.name]));
  const known = new Set(names.values());
  const stale: Stale[] = [];
  /** Holds when its facts read the same, everyone it names is still in the shot, and so is the line it corrects. */
  const holds = (kind: Stale["kind"], item: { id: string; ko: string; en: string; basis: readonly FactRef[]; subjectId?: string | null }, lineGone = false) => {
    const moved = movedFacts(item.basis, facts);
    const present = namesIn(item.en).every((name) => known.has(name)) && (!item.subjectId || names.has(item.subjectId));
    if (moved.length === 0 && present && !lineGone) return true;
    stale.push({ kind, id: item.id, ko: item.ko, moved, ...(lineGone ? { lineGone } : {}) });
    return false;
  };
  const nameOf = (id: string | null) => (id && names.has(id) ? { subject: names.get(id)! } : {});
  const beats = production.beats.filter((beat) => holds("beat", beat));
  const lines = production.lines.filter((line) => holds("line", { ...line, en: line.text, ko: `“${line.text}”` }));
  const choices = production.choices.filter((choice) => choice.kept && holds("choice", choice));
  const asked = new Set([...beats, ...choices].map(({ en }) => en));
  const notes = production.notes.filter((note) => note.on && holds("note", note, note.about !== undefined && !asked.has(note.about))).map(({ en, subjectId }) => ({ en, ...nameOf(subjectId) }));
  return {
    brief: {
      notes, beats: beats.map(({ from, to, en, subjectId }) => ({ from, to, en, ...nameOf(subjectId) })),
      look: choices.filter((choice) => choice.craft !== "sound").map(({ craft, by, en }) => ({ craft, by, en })),
      sound: choices.filter((choice) => choice.craft === "sound").map(({ by, en }) => ({ by, en })),
      lines: lines.map(({ subjectId, at, text, delivery, language }) => ({ subject: names.get(subjectId)!, at, text, delivery, language })),
    },
    stale,
  };
};
