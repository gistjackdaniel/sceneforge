import { afterEach, describe, expect, it, vi } from "vitest";
import { applyShotCommand, parseShot, prepareModelInput, shotId } from "../../../domain/shot";
import type { ConditionBundle, H3Job } from "../../../domain/render/h3LabJob";
import { h3LabConnector, VideoJobError } from "./createVideoConnector";

const shot = () => {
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
  const keyed = applyShotCommand(added.shot, {
    type: "KEY_CAMERA",
    shotId: added.shot.id,
    key: { frame: 0, position: [0, 1, 4], rotation: [0, 0, 0, 1], focalLengthMm: 35 },
  });
  if (!keyed.ok) throw new Error(keyed.reason);
  const prepared = prepareModelInput(keyed.shot, undefined, "16:9");
  if (!prepared.ok) throw new Error(prepared.blocker.message);
  return prepared.input;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const job = (status: H3Job["status"], extra: Partial<H3Job> = {}): H3Job => ({
  id: "h3-20261218-abc", shotId: "clip-001", generateHash: "hash", backend: "h3", recipe: "R2g5pf", seed: 0, status,
  message: status, createdAt: "2026-12-18T00:00:00.000Z", ...extra,
});

const bundleOf = (input: ReturnType<typeof shot>, hash = input.recipe.generateHash): ConditionBundle => ({
  blob: new Blob([new Uint8Array(2048)]), shotId: input.shotId, generateHash: hash, frames: 192, width: 1344, height: 768,
});

describe("H3 lab video connector", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("leaves the honest stub with the lab's reason when the lab has no H3, without rendering conditions", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ available: false, reason: "랩에 H3_PYTHON이 없습니다." })));
    const conditions = vi.fn();
    const result = await h3LabConnector().submit(shot(), new AbortController().signal, { conditions });
    expect(result).toMatchObject({ status: "stubbed", message: "랩에 H3_PYTHON이 없습니다." });
    expect(result.artifactUri).toBeUndefined();
    expect(conditions).not.toHaveBeenCalled();
  });

  it("says the lab is unreachable when the tunnel is down", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "랩 모델 서버에 연결할 수 없습니다. SSH 터널을 확인하세요." }, 503)));
    await expect(h3LabConnector().submit(shot(), new AbortController().signal, { conditions: vi.fn() }))
      .rejects.toThrow("SSH 터널");
  });

  it("does not send a bundle rendered from another shot state", async () => {
    const input = shot();
    const fetchMock = vi.fn(async () => json({ available: true, recipe: "R2g5pf" }));
    vi.stubGlobal("fetch", fetchMock);
    const submitted = h3LabConnector().submit(input, new AbortController().signal, { conditions: async () => bundleOf(input, "stale") });
    await expect(submitted).rejects.toBeInstanceOf(VideoJobError);
    await expect(submitted).rejects.toThrow("샷이 바뀌었습니다");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("sends the viewport's bundle, polls through a dropped tunnel, and records the clip", async () => {
    const input = shot();
    const replies = [
      json({ available: true, recipe: "R2g5pf" }),
      json(job("queued", { ahead: 1 }), 202),
      new Response("", { status: 503 }),
      json(job("running", { message: "랩의 H3가 클립을 만드는 중 · 3분 경과" })),
      json(job("succeeded", { message: "done", clipUri: "/api/h3/jobs/h3-20261218-abc/clip.mp4" })),
    ];
    const fetchMock = vi.fn(async (..._args: unknown[]) => replies.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const progress: string[] = [];
    const conditions = vi.fn(async (_spec: string, say?: (message: string) => void) => {
      say?.("frame 1/192");
      return bundleOf(input);
    });
    const result = await h3LabConnector({ pollMs: 1 }).submit(input, new AbortController().signal, { conditions, progress: (line) => progress.push(line) });

    expect(conditions).toHaveBeenCalledWith("h3-ref2va", expect.any(Function));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`/api/h3/jobs?hash=${encodeURIComponent(input.recipe.generateHash)}&seed=0`);
    expect(init).toMatchObject({ method: "POST", headers: { "content-type": "application/x-tar" } });
    expect(init.body).toBeInstanceOf(Blob);
    expect(result).toEqual({
      jobId: "h3-20261218-abc", status: "succeeded", modelVersion: "minimax-h3-ref2va/R2g5pf", message: "done",
      artifactUri: "/api/h3/jobs/h3-20261218-abc/clip.mp4",
    });
    expect(progress).toEqual(expect.arrayContaining([
      "frame 1/192", "랩 대기열에서 앞의 작업 1개를 기다리는 중…", expect.stringContaining("다시 확인하는 중"), "랩의 H3가 클립을 만드는 중 · 3분 경과",
    ]));
  });

  it("asks for only the changes since an anchor clip and carries the preservation receipt", async () => {
    const input = shot();
    const edit = {
      anchorJobId: "h3-20261217-old", edited: [{ subjectId: "box-1", change: "changed" as const }], path: "masked" as const,
      locality: { maskShare: 0.08, leakOut: 0.0003, madOut: 1.33, madIn: 30.2, lpipsOut: null },
    };
    const replies = [
      json({ available: true, recipe: "R2g5pf" }),
      json(job("queued"), 202),
      json(job("succeeded", { message: "done", clipUri: "/api/h3/jobs/h3-20261218-abc/clip.mp4", edit })),
    ];
    const fetchMock = vi.fn(async (..._args: unknown[]) => replies.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const result = await h3LabConnector({ pollMs: 1 }).submit(input, new AbortController().signal, {
      conditions: async () => bundleOf(input), anchorJobId: "h3-20261217-old",
    });
    const [url] = fetchMock.mock.calls[1] as [string];
    expect(new URL(url, "http://editor").searchParams.get("anchor")).toBe("h3-20261217-old");
    expect(result.edit).toEqual(edit);
  });

  it("sends the chosen backend and stubs with its reason when the lab cannot run it", async () => {
    const input = shot();
    const backends = [{ id: "h3", available: true }, { id: "muse-video-2", available: false, reason: "랩 에디터에 META_API_KEY가 없어" }, { id: "kling-o1-edit", available: true }];
    vi.stubGlobal("fetch", vi.fn(async () => json({ available: true, recipe: "R2g5pf", backends })));
    const stub = await h3LabConnector().submit(input, new AbortController().signal, { conditions: vi.fn(), backend: "muse-video-2" });
    expect(stub).toMatchObject({ status: "stubbed", message: expect.stringContaining("META_API_KEY") });

    const replies = [
      json({ available: true, recipe: "R2g5pf", backends }),
      json(job("queued", { backend: "kling-o1-edit", recipe: "klingo1edit" }), 202),
      json(job("succeeded", { backend: "kling-o1-edit", recipe: "klingo1edit", message: "done", clipUri: "/api/h3/jobs/h3-20261218-abc/clip.mp4" })),
    ];
    const fetchMock = vi.fn(async (..._args: unknown[]) => replies.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const result = await h3LabConnector({ pollMs: 1 }).submit(input, new AbortController().signal, { conditions: async () => bundleOf(input), backend: "kling-o1-edit" });
    const [url] = fetchMock.mock.calls[1] as [string];
    expect(new URL(url, "http://editor").searchParams.get("backend")).toBe("kling-o1-edit");
    expect(result.modelVersion).toBe("fal-kling-video-o1-edit/klingo1edit");
  });

  it("asks the lab to review the clip against its proxy and carries the review, or stubs when the lab cannot", async () => {
    const input = shot();
    vi.stubGlobal("fetch", vi.fn(async () => json({ available: true, recipe: "R2g5pf", review: { available: false, attempts: 2, reason: "ANTHROPIC_API_KEY가 없어" } })));
    const stub = await h3LabConnector().submit(input, new AbortController().signal, { conditions: vi.fn(), review: true });
    expect(stub).toMatchObject({ status: "stubbed", message: expect.stringContaining("ANTHROPIC_API_KEY") });

    const review = { attempts: 2, verdict: "PASS" as const, kept: 2, tried: 2, failing: [], defects: [] };
    const replies = [
      json({ available: true, recipe: "R2g5pf", review: { available: true, attempts: 2 } }),
      json(job("queued", { review: { attempts: 2 } }), 202),
      json(job("succeeded", { message: "done", clipUri: "/api/h3/jobs/h3-20261218-abc/clip.mp4", review })),
    ];
    const fetchMock = vi.fn(async (..._args: unknown[]) => replies.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const result = await h3LabConnector({ pollMs: 1 }).submit(input, new AbortController().signal, { conditions: async () => bundleOf(input), review: true });
    const [url] = fetchMock.mock.calls[1] as [string];
    expect(new URL(url, "http://editor").searchParams.get("review")).toBe("1");
    expect(result.review).toEqual(review);
  });

  it("refuses an API backend on a lab older than backends", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ available: true, recipe: "R2g5pf" })));
    const result = await h3LabConnector().submit(shot(), new AbortController().signal, { conditions: vi.fn(), backend: "muse-video-2" });
    expect(result).toMatchObject({ status: "stubbed", message: expect.stringContaining("업데이트") });
  });

  it("cancels the lab job when the editor aborts", async () => {
    const input = shot();
    const replies = [json({ available: true, recipe: "R2g5pf" }), json(job("queued"), 202)];
    const fetchMock = vi.fn(async (..._args: unknown[]) => replies.shift() ?? json(job("queued")));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const submitted = h3LabConnector({ pollMs: 60_000 }).submit(input, controller.signal, {
      conditions: async () => bundleOf(input),
      progress: (line) => { if (line.includes("대기열")) controller.abort(); },
    });
    await expect(submitted).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledWith("/api/h3/jobs/h3-20261218-abc", { method: "DELETE" });
  });
});
