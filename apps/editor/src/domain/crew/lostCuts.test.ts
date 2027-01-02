import { describe, expect, it } from "vitest";
import { h3JobSchema } from "../render/h3LabJob";
import { createEvalShot } from "../sceneAuthoring/evalShots";
import { applyShotCommand, generateHash } from "../shot";
import { lostCuts, receiptOf } from "./lostCuts";

const job = (id: string, over: Record<string, unknown> = {}) => h3JobSchema.parse({
  id, shotId: "eval-k1-high", generateHash: "asked", recipe: "R2g5pf", seed: 0, status: "succeeded", message: "", createdAt: `2026-12-25T00:00:0${id.slice(-1)}Z`, clipUri: `/api/h3/jobs/${id}/clip.mp4`, ...over,
});
const shot = createEvalShot("eval-k1-high");

describe("a cut finished while the page was closed", () => {
  it("is found by the shot state this browser asked it of", () => {
    const jobs = [job("h3-2"), job("h3-1"), job("h3-3", { generateHash: "someone-else" }), job("h3-4", { shotId: "other" })];
    expect(lostCuts(shot, jobs, ["asked"]).done.map((item) => item.id)).toEqual(["h3-1", "h3-2"]);
    expect(lostCuts(shot, jobs, []).done).toEqual([]);
  });

  it("is still being made while the lab works on it, and a failed one is not a cut", () => {
    const found = lostCuts(shot, [job("h3-1", { status: "queued" }), job("h3-2", { status: "running" }), job("h3-3", { status: "failed" })], ["asked"]);
    expect(found.done).toEqual([]);
    expect(found.working?.id).toBe("h3-2");
  });

  it("goes on the shot once, with the state it was made from", () => {
    const receipt = receiptOf(job("h3-1", { finishedAt: "2026-12-25T00:15:00Z" }));
    expect(receipt).toMatchObject({ jobId: "h3-1", generateHash: "asked", modelVersion: "minimax-h3-ref2va/R2g5pf", recordedAt: "2026-12-25T00:15:00Z" });
    const once = applyShotCommand(shot, { type: "RECORD_SHOT_RENDER", shotId: shot.id, receipt }, "2026-12-25T00:16:00.000Z");
    if (!once.ok) throw new Error(once.reason);
    expect(once.shot.renders).toHaveLength(1);
    expect(generateHash(once.shot)).toBe(generateHash(shot));
    expect(lostCuts(once.shot, [job("h3-1")], ["asked"]).done).toEqual([]);
  });
});
