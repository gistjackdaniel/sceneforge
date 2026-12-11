import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadKimodoMotion } from "../../application/services/kimodoMotion";
import { applyCommand } from "../../application/commands/apply";
import type { Project } from "../project/types";
import { generateHash, selectedTake } from "../shot";
import { parseShot } from "../shot/schema";
import { createEvalShot, EVAL_MOTIONS, EVAL_SHOTS, EVAL_VARIANTS, type EvalShotId, type EvalVariantId } from "./evalShots";
import { PHASE1_ACTORS, PHASE1_WORLD_ID } from "./phase1Demo";

const timestamp = "2026-12-01T00:00:00.000Z";
const empty: Project = {
  id: "project", name: "Project", createdAt: timestamp, updatedAt: timestamp,
  metrics: { editLatencyMs: 0, regenerationCount: 0, nodeReuseRate: 0, cacheHitRate: 0 },
  activeSequenceId: "seq", sequences: {}, clips: {}, clipGraphs: {}, nodes: {}, references: {},
  dependencyMap: { downstreamByNodeId: {}, clipsByNodeId: {}, referencesByNodeId: {}, cacheHashesByClipId: {} },
  worlds: {}, assets: {}, caches: {}, connectors: {}, libraryNodeIds: [],
};
const ids = Object.keys(EVAL_SHOTS) as EvalShotId[];
afterEach(() => vi.unstubAllGlobals());

describe("moving-camera evaluation shots", () => {
  it("lists the five moving-camera shots of the protocol's evaluation set", () => {
    expect(ids.sort()).toEqual(["eval-both-orbit", "eval-e-cross", "eval-e-move", "eval-h-cross", "eval-p-occlude"]);
  });

  it.each(ids)("%s installs as a parsed 8 s shot in the classroom with a moving manual camera", (id) => {
    const installed = applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: id }, { timestamp });
    expect(installed.result.ok).toBe(true);
    const shot = installed.project.shots?.[id];
    if (!shot) throw new Error(`${id} was not installed.`);
    expect(parseShot(JSON.parse(JSON.stringify(shot)))).toEqual(shot);
    expect(shot.time).toEqual({ fps: 16, durationFrames: 128, origin: "clip_local" });
    expect(shot.environment?.worldId).toBe(PHASE1_WORLD_ID);
    expect(installed.project.worlds[PHASE1_WORLD_ID]).toBeDefined();
    const take = selectedTake(shot);
    expect(take?.source).toBe("manual");
    const poses = new Set(take?.keys.map((key) => JSON.stringify([key.position, key.rotation])));
    expect(poses.size).toBeGreaterThanOrEqual(2);
  });

  it.each(ids)("%s gives every actor a clip that lasts the whole shot, so nobody holds a pose because a clip ended", (id) => {
    const shot = createEvalShot(id);
    const spans = headSpans(shot);
    expect(new Set(spans.map((span) => span.subjectId))).toEqual(new Set(Object.values(PHASE1_ACTORS)));
    for (const span of spans) {
      const source = shot.motionSources?.[span.sourceId];
      expect(span.startFrame).toBe(0);
      expect((source?.frameCount ?? 0) / (source?.fps ?? 1)).toBeGreaterThanOrEqual(shot.time.durationFrames / shot.time.fps);
    }
  });

  it.each(Object.entries(EVAL_MOTIONS))("clip %s passes the editor's own check of the file it names", async (_, source) => {
    const bytes = readFileSync(new URL(`../../../public${source.uri}`, import.meta.url));
    vi.stubGlobal("fetch", async () => new Response(bytes));
    await expect(loadKimodoMotion(source)).resolves.toBeDefined();
  });

  it("refuses a shot id that is not built in", () => {
    expect(applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: "eval-h-static" }, { timestamp }).result.ok).toBe(false);
  });
});

const headSpans = (shot: ReturnType<typeof createEvalShot>) =>
  shot.revisions?.find((revision) => revision.id === shot.headRevisionId)?.motionSpans ?? [];

describe("one-change variants of the eval shots", () => {
  const variants = Object.keys(EVAL_VARIANTS) as EvalVariantId[];

  it.each(variants)("%s installs as a parsed shot on its base's camera", (id) => {
    const installed = applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: id }, { timestamp });
    const shot = installed.project.shots?.[id];
    if (!shot) throw new Error(`${id} was not installed.`);
    expect(parseShot(JSON.parse(JSON.stringify(shot)))).toEqual(shot);
    expect(selectedTake(shot)?.keys).toEqual(selectedTake(createEvalShot(EVAL_VARIANTS[id].base))?.keys);
  });

  it("changes only B's clip for the action edit", () => {
    const base = headSpans(createEvalShot("eval-e-move"));
    const edited = headSpans(createEvalShot("eval-e1-wave"));
    const clipOf = (spans: typeof base, actor: string) => spans.find((span) => span.subjectId === actor)?.sourceId;
    expect(clipOf(edited, PHASE1_ACTORS.a)).toBe(clipOf(base, PHASE1_ACTORS.a));
    expect(clipOf(edited, PHASE1_ACTORS.b)).not.toBe(clipOf(base, PHASE1_ACTORS.b));
  });

  it("adds one box with the same instance id every time it is built", () => {
    const objects = (shot: ReturnType<typeof createEvalShot>) => shot.subjects.flatMap((subject) => subject.kind === "object" ? [subject] : []);
    const first = objects(createEvalShot("eval-e1-box", "2026-12-08T00:00:00.000Z"));
    expect(first).toHaveLength(1);
    expect(objects(createEvalShot("eval-e1-box", "2026-12-09T00:00:00.000Z"))[0]).toMatchObject({ instanceId: first[0].instanceId, representation: "box" });
    expect(objects(createEvalShot("eval-e-move"))).toHaveLength(0);
  });

  it("gives actor A alone a face track that smiles, then looks surprised", () => {
    const shot = createEvalShot("eval-x1-face");
    const faces = shot.subjects.flatMap((subject) => subject.kind === "human" && subject.face ? [[subject.id, subject.face] as const] : []);
    expect(faces.map(([id]) => id)).toEqual([PHASE1_ACTORS.a]);
    const [, face] = faces[0];
    const at = (seconds: number, channel: string) => face.samples[Math.round(seconds * face.fps)][face.channels.indexOf(channel)];
    expect(at(2.5, "mouthSmileLeft")).toBeCloseTo(0.9);
    expect(at(5.75, "jawOpen")).toBeCloseTo(0.6);
    expect(at(4.5, "mouthSmileLeft") + at(4.5, "jawOpen")).toBe(0);
  });

  it("sets one condition detail on both actors of the K1 shots and changes nothing else", () => {
    const base = createEvalShot("eval-e-move");
    const hashes = (["low", "mid", "high"] as const).map((detail) => {
      const shot = createEvalShot(`eval-k1-${detail}`);
      expect(shot.subjects.map((subject) => subject.kind === "human" && subject.proxyDetail)).toEqual([detail, detail]);
      const staged = (subjects: typeof shot.subjects) => subjects.map(({ id, uri, placement, visible }) => ({ id, uri, placement, visible }));
      expect(staged(shot.subjects)).toEqual(staged(base.subjects));
      expect(headSpans(shot)).toEqual(headSpans(base));
      return generateHash(shot);
    });
    expect(new Set([...hashes, generateHash(base)]).size).toBe(4);
    // A shot saved before the detail existed keeps its hash.
    expect(generateHash({ ...base, subjects: base.subjects.map((subject) => ({ ...subject, proxyDetail: undefined })) })).toBe(generateHash(base));
  });
});
