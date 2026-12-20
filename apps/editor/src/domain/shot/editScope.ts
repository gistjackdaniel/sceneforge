import { motionConditionGraph } from "./motionConditions";
import { cameraRecord, generateHash, stableJson, subjectRecord } from "./queries";
import type { Shot, ShotRender } from "./types";

/**
 * What an edit changed between the shot an approved clip was made from (the anchor) and the shot now, as the condition
 * render sees it. A local edit regenerates only its subjects' pixels and keeps the anchor's elsewhere (E1, 2026-12-08).
 *
 * - `changed` and `removed` edits go the masked way: the region is regenerated with the anchor outside it, then composited.
 * - An `added` subject goes the paste way: the whole shot is regenerated and only the region is pasted on the anchor,
 *   because masked regeneration fills the region from its surroundings and does not draw a new object.
 */
export type EditedSubject = { subjectId: string; change: "changed" | "added" | "removed" };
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

/** The face track: the bundle renders faces neutral, but the prompt reads it. */
const faceOf = (subject: Shot["subjects"][number]) => (subject.kind === "light" ? undefined : subject.face ?? null);

const environmentOf = (shot: Shot) => (shot.environment?.revisionId ? shot.environment : shot.environment?.worldId ?? null);

export const editScope = (anchor: Shot, now: Shot): EditScope => {
  if (anchor.id !== now.id) return { kind: "whole", reason: "다른 샷의 클립은 앵커로 쓸 수 없습니다." };
  if (!same(anchor.time, now.time)) return { kind: "whole", reason: "샷의 길이나 프레임 수가 바뀌어 화면 전체가 달라집니다." };
  if (!same(environmentOf(anchor), environmentOf(now))) return { kind: "whole", reason: "월드가 바뀌어 화면 전체가 달라집니다." };
  if (!same(cameraRecord(anchor), cameraRecord(now))) return { kind: "whole", reason: "카메라가 바뀌어 화면 전체가 달라집니다." };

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
    if (!a) edited.push({ subjectId: id, change: "added" });
    else if (!b) edited.push({ subjectId: id, change: "removed" });
    else if (!same(subjectRecord(a), subjectRecord(b)) || !same(motionOf(anchor, id), motionOf(now, id)) || !same(faceOf(a), faceOf(b))) {
      edited.push({ subjectId: id, change: "changed" });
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
