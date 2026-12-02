import { describe, expect, it } from "vitest";
import { applyCommand } from "../../application/commands/apply";
import type { Project } from "../project/types";
import { selectedTake } from "../shot";
import { parseShot } from "../shot/schema";
import { EVAL_SHOTS, type EvalShotId } from "./evalShots";
import { PHASE1_WORLD_ID } from "./phase1Demo";

const timestamp = "2026-12-01T00:00:00.000Z";
const empty: Project = {
  id: "project", name: "Project", createdAt: timestamp, updatedAt: timestamp,
  metrics: { editLatencyMs: 0, regenerationCount: 0, nodeReuseRate: 0, cacheHitRate: 0 },
  activeSequenceId: "seq", sequences: {}, clips: {}, clipGraphs: {}, nodes: {}, references: {},
  dependencyMap: { downstreamByNodeId: {}, clipsByNodeId: {}, referencesByNodeId: {}, cacheHashesByClipId: {} },
  worlds: {}, assets: {}, caches: {}, connectors: {}, libraryNodeIds: [],
};
const ids = Object.keys(EVAL_SHOTS) as EvalShotId[];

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

  it("refuses a shot id that is not built in", () => {
    expect(applyCommand(empty, { type: "INSTALL_DEMO_SHOT", shotId: "eval-h-static" }, { timestamp }).result.ok).toBe(false);
  });
});
