import type { ProxyDefect, ProxyReview } from "../shot/proxyReview";
import type { Shot } from "../shot/types";
import { refOf, type Fact } from "./facts";
import { SHORTEST_LOOK } from "./looks";
import type { Note, Production } from "./production";

/**
 * The facts a review note stands on. A note about what someone did stands on what the proxy has them do at that second,
 * so moving the action retires the note. A face that will not hold still stands on being small, so a closer camera retires
 * it. A face that looks like someone else is wrong whatever the scene does.
 */
const basisOf = (check: string, subjectId: string | null, seconds: number, turns: boolean, facts: readonly Fact[]): Fact[] => {
  // A note on the director's own line stands on that line (`about`), and a look put in the scene for it must not retire it.
  if (check === "camera") return facts.filter((fact) => fact.id === "camera");
  if (check === "layout") return facts.filter((fact) => fact.id === "camera" || (subjectId !== null && fact.id === `${subjectId}.frame`));
  if (check === "continuity") return facts.filter((fact) => fact.id === `${subjectId}.small-face`);
  if (check !== "performance" || subjectId === null) return [];
  // A note that comes with a look does not stand on the looks there are: putting its own in the scene changes them.
  const own = facts.filter((fact) => fact.subjectId === subjectId && fact.owner === "animation" && !(turns && fact.id.includes(".look.")));
  const acting = own.filter((fact) => fact.from !== undefined && fact.to !== undefined && fact.from <= seconds && seconds < fact.to);
  return acting.length ? acting : own.filter((fact) => fact.from === undefined);
};

/** The reviewer names people; the scene keeps their ids. A look at someone who has left, or at oneself, is only words. */
const lookOf = (look: NonNullable<ProxyDefect["note"]>["look"], subjectId: string | null, shot: Pick<Shot, "subjects" | "time">): Pick<Note, "look"> => {
  if (!look || subjectId === null) return {};
  const from = Math.max(0, look.from), to = Math.min(shot.time.durationFrames / shot.time.fps, look.to);
  if (to - from < SHORTEST_LOOK) return {};
  if (look.at === "floor") return { look: { at: "floor", from, to } };
  const other = shot.subjects.find((subject) => subject.name === look.at && subject.kind === "human" && subject.id !== subjectId);
  return other ? { look: { at: { subjectId: other.id }, from, to } } : {};
};

/** The corrections a clip's review leaves on the shot. They reach every later prompt until the director turns them off. */
export const notesFromReview = (review: ProxyReview, jobId: string, shot: Pick<Shot, "subjects" | "time">, facts: readonly Fact[]): Note[] =>
  (review.defects ?? []).flatMap((defect, index): Note[] => {
    if (!defect.note) return [];
    const subject = defect.subject === null ? undefined : shot.subjects.find((item) => item.name === defect.subject);
    if (defect.subject !== null && !subject) return [];
    const subjectId = subject?.id ?? null;
    const look = lookOf(defect.note.look, subjectId, shot);
    return [{
      id: `${jobId}-${index + 1}`, ko: defect.note.ko || defect.reason, en: defect.note.en, subjectId, check: defect.check, jobId,
      seconds: defect.seconds, on: true, basis: basisOf(defect.check, subjectId, defect.seconds, Boolean(look.look), facts).map(refOf),
      ...(defect.about ? { about: defect.about } : {}), ...look,
    }];
  });

/** Puts a fresh reading of the director's text in place of the last one. A note that corrected a line which is gone goes with it. */
export const withWriting = (production: Production, beats: Production["beats"], lines: Production["lines"]): Production => {
  const asked = new Set([...beats, ...production.choices].map(({ en }) => en));
  return { ...production, beats, lines, notes: production.notes.filter(({ about }) => !about || asked.has(about)) };
};

/**
 * Puts what comparing `jobId` found in place of what an earlier look at it found. A note about the same person and check
 * also replaces an older clip's, because this clip was made with that one; a newer clip's note stays. `order` is the
 * shot's clips, oldest first.
 */
export const withReview = (production: Production, jobId: string, added: readonly Note[], order: readonly string[]): Production => {
  const about = (note: Note) => `${note.subjectId ?? "*"}/${note.check}/${note.about ?? ""}`;
  const fresh = new Set(added.map(about));
  const newer = new Set(order.slice(order.indexOf(jobId) + 1));
  const stays = (note: Note) => note.jobId !== jobId && !(note.jobId && !newer.has(note.jobId) && fresh.has(about(note)));
  return { ...production, notes: [...production.notes.filter(stays), ...added], reviewed: [...(production.reviewed ?? []).filter((id) => id !== jobId), jobId] };
};
