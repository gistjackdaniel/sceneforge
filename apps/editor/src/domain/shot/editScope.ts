import { motionConditionGraph } from "./motionConditions";
import { EMPTY_BRIEF, type Brief } from "../crew/brief";
import { cameraRecord, generateHash, stableJson, subjectRecord } from "./queries";
import type { Shot, ShotRender } from "./types";

/**
 * What an edit changed between the shot an approved clip was made from (the anchor) and the shot now, as the condition
 * render sees it. A local edit regenerates only its subjects' pixels and keeps the anchor's elsewhere (E1, 2026-12-08).
 *
 * - `changed` and `removed` edits go the masked way: the region is regenerated with the anchor outside it, then composited.
 * - A subject whose direction or review note changed counts as `changed`: "B turns away too early" redraws B alone. What
 *   counts is the brief each prompt carried, so a decision that left it because the scene moved on is a change too.
 * - An `added` subject goes the paste way: the whole shot is regenerated and only the region is pasted on the anchor,
 *   because masked regeneration fills the region from its surroundings and does not draw a new object.
 */
/** `name` is the subject's name in the editor, for the receipt the person reads. */
export type EditedSubject = { subjectId: string; name?: string; change: "changed" | "added" | "removed" };
export type EditPath = "masked" | "paste";

export type EditScope =
  | { kind: "local"; edited: EditedSubject[]; path: EditPath }
  /** The whole frame changes, so nothing of the anchor can be kept. `reason` is for the person at the editor. */
  | { kind: "whole"; reason: string }
  | { kind: "none" };

const same = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);

/** The motion spans and sources of one subject in the shot's head revision. */
const motionOf = (shot: Shot, subjectId: string) => {
  const graph = motionConditionGraph(shot);
  const spans = graph?.spans.filter((span) => span.subjectId === subjectId) ?? [];
  return { spans, sources: spans.map((span) => graph!.sources[span.sourceId]) };
};

/** What a brief says about one person by name, or about the whole frame for `undefined`. */
const toldAbout = ({ beats, notes, lines, look, sound }: Brief, name: string | undefined) => {
  const about = <T extends { subject?: string }>(items: readonly T[]) => items.filter(({ subject }) => subject === name);
  return { beats: about(beats), notes: about(notes), ...(name === undefined ? { lines, looks: look.map(({ craft, en }) => ({ craft, en })), sounds: sound.map(({ en }) => en) } : {}) };
};

const environmentOf = (shot: Shot) => (shot.environment?.revisionId ? shot.environment : shot.environment?.worldId ?? null);

export const editScope = (anchor: Shot, now: Shot, told: { anchor?: Brief; now?: Brief } = {}): EditScope => {
  const [then, today] = [told.anchor ?? EMPTY_BRIEF, told.now ?? EMPTY_BRIEF];
  if (anchor.id !== now.id) return { kind: "whole", reason: "다른 샷의 클립은 앵커로 쓸 수 없습니다." };
  if (!same(anchor.time, now.time)) return { kind: "whole", reason: "샷의 길이나 프레임 수가 바뀌어 화면 전체가 달라집니다." };
  if (!same(environmentOf(anchor), environmentOf(now))) return { kind: "whole", reason: "월드가 바뀌어 화면 전체가 달라집니다." };
  if (!same(cameraRecord(anchor), cameraRecord(now))) return { kind: "whole", reason: "카메라가 바뀌어 화면 전체가 달라집니다." };

  if (!same(toldAbout(then, undefined), toldAbout(today, undefined))) return { kind: "whole", reason: "룩, 대사, 또는 화면 전체에 대한 메모가 바뀌어 화면 전체가 달라집니다." };

  const before = new Map(anchor.subjects.map((subject) => [subject.id, subject]));
  const after = new Map(now.subjects.map((subject) => [subject.id, subject]));
  const edited: EditedSubject[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(id);
    const is = after.get(id);
    if ((was ?? is)!.kind === "light" && !same(was && subjectRecord(was), is && subjectRecord(is))) {
      return { kind: "whole", reason: "조명이 바뀌어 화면 전체가 달라집니다." };
    }
    // A hidden subject is not in the bundle: hiding it removes it, showing it adds it.
    const shown = (subject: typeof was) => subject && subject.visible !== false ? subject : undefined;
    const a = shown(was);
    const b = shown(is);
    if (!a && !b) continue;
    const name = (is ?? was)!.name;
    if (!a) edited.push({ subjectId: id, name, change: "added" });
    else if (!b) edited.push({ subjectId: id, name, change: "removed" });
    else if (!same(subjectRecord(a), subjectRecord(b)) || !same(motionOf(anchor, id), motionOf(now, id)) || !same(toldAbout(then, a.name), toldAbout(today, b.name))) {
      edited.push({ subjectId: id, name, change: "changed" });
    }
  }
  if (edited.length === 0) return { kind: "none" };
  return { kind: "local", edited, path: edited.some((item) => item.change === "added") ? "paste" : "masked" };
};

/**
 * The render to edit from: the shot's latest succeeded lab clip, when the shot changed since it. Undefined when there is
 * none, or when the latest clip already shows the shot as it is.
 */
export const editAnchor = (shot: Shot, connectorId = "h3-lab"): ShotRender | undefined => {
  const latest = [...shot.renders].reverse().find((render) => render.connectorId === connectorId && render.status === "succeeded");
  return latest && latest.generateHash !== generateHash(shot) ? latest : undefined;
};
