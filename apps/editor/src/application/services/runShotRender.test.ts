import { describe, expect, it, vi } from "vitest";
import { applyShotCommand, parseShot, shotId, type Shot, type ShotCommand } from "../../domain/shot";
import { VideoJobError, type VideoConnector } from "../../infrastructure/connectors/video/createVideoConnector";
import { runShotRender, type ShotRenderJobView } from "./runShotRender";

const shot = (): Shot => {
  const parsed = parseShot({
    schemaVersion: 1,
    id: "clip-001",
    name: "Shot",
    time: { fps: 24, durationFrames: 12, origin: "clip_local" },
    subjects: [],
    camera: { status: "empty", lens: { focalLengthMm: 35 }, interpolation: "linear" },
    renders: [],
  });
  const added = applyShotCommand(parsed, { type: "ADD_SUBJECT", shotId: shotId("clip-001"), draft: { kind: "object", id: "box-1", name: "Crate", primitive: "box" } });
  if (!added.ok) throw new Error(added.reason);
  const keyed = applyShotCommand(added.shot, { type: "KEY_CAMERA", shotId: added.shot.id, key: { frame: 0, position: [0, 1, 4], rotation: [0, 0, 0, 1], focalLengthMm: 35 } });
  if (!keyed.ok) throw new Error(keyed.reason);
  return keyed.shot;
};

const listen = () => {
  const jobs: ShotRenderJobView[] = [];
  const receipts: ShotCommand[] = [];
  return { jobs, receipts, listener: { onJob: (job: ShotRenderJobView) => jobs.push(job), onReceipt: (command: ShotCommand) => receipts.push(command) } };
};

describe("runShotRender", () => {
  it("gives the connector the viewport's condition renderer and passes its progress and clip on", async () => {
    const conditions = vi.fn();
    const connector: VideoConnector = {
      id: "h3-lab",
      modelVersion: "minimax-h3-ref2va",
      submit: vi.fn(async (_input, _signal, context) => {
        expect(context?.conditions).toBe(conditions);
        context?.progress?.("rendering");
        return { jobId: "h3-1", status: "succeeded" as const, modelVersion: "minimax-h3-ref2va/R2g5pf", message: "made", artifactUri: "/api/h3/jobs/h3-1/clip.mp4" };
      }),
    };
    const { jobs, receipts, listener } = listen();
    await runShotRender({ shot: shot(), outputAspect: "16:9", connector, conditions, signal: new AbortController().signal, now: "2026-12-18T00:00:00Z", listener });
    expect(jobs).toEqual([
      { status: "queued", message: expect.any(String) },
      { status: "running", message: "rendering" },
      { status: "succeeded", message: "made", artifactUri: "/api/h3/jobs/h3-1/clip.mp4" },
    ]);
    expect(receipts[0]).toMatchObject({ type: "RECORD_SHOT_RENDER", receipt: { connectorId: "h3-lab", status: "succeeded", artifactUri: "/api/h3/jobs/h3-1/clip.mp4" } });
  });

  it("keeps a lab failure's own message in the job and the receipt", async () => {
    const connector: VideoConnector = {
      id: "h3-lab",
      modelVersion: "minimax-h3-ref2va",
      submit: async () => { throw new VideoJobError("랩 캐스트 목록에 참조 사진이 없는 배우가 있습니다: C(ast_c)."); },
    };
    const { jobs, receipts, listener } = listen();
    await runShotRender({ shot: shot(), outputAspect: "16:9", connector, signal: new AbortController().signal, now: "2026-12-18T00:00:00Z", listener });
    expect(jobs[jobs.length - 1]).toEqual({ status: "failed", message: "랩 캐스트 목록에 참조 사진이 없는 배우가 있습니다: C(ast_c)." });
    expect(receipts[0]).toMatchObject({ receipt: { status: "failed", message: "랩 캐스트 목록에 참조 사진이 없는 배우가 있습니다: C(ast_c)." } });
  });
});
