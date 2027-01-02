import { existsSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addTarFile } from "../src/application/services/shotPassArchive";
import { PHASE0_SHOT_ID, PHASE0_WORLD_ID, phase0Shot } from "../src/domain/shot/phase0Sample";
import { sceneHash } from "../src/domain/shot/queries";
import type { Shot } from "../src/domain/shot/types";
import { H3JobQueue, h3Settings, readTarFiles, type Runner, type RunnerSpawn } from "./h3Jobs";

const encoder = new TextEncoder();

/** A bundle as ConditionExport writes it: frame files first, the manifest and scene last. */
const bundle = (overrides: { hash?: string; frames?: number; subjects?: unknown[]; worldId?: string; shot?: Shot; brief?: object } = {}) => {
  const parts: BlobPart[] = [];
  addTarFile(parts, "rgb/0000.png", [new Uint8Array(1500).fill(7)]);
  addTarFile(parts, "manifest.json", [encoder.encode(JSON.stringify({
    spec: "h3-ref2va", shotId: overrides.shot?.id ?? "eval-amb-alive", generateHash: overrides.hash ?? "hash-1",
    cameras: Array.from({ length: overrides.frames ?? 192 }, (_, index) => ({ index })), brief: overrides.brief,
  }))]);
  addTarFile(parts, "scene.json", [encoder.encode(JSON.stringify(overrides.shot ?? {
    subjects: overrides.subjects ?? [
      { name: "A", kind: "human", assetRef: { assetId: "ast_a" } },
      { name: "B", kind: "human", assetRef: { assetId: "ast_b" } },
      { name: "Hidden", kind: "human", visible: false },
      { name: "Desk", kind: "object" },
    ],
    environment: { worldId: overrides.worldId ?? "world-room" },
  }))]);
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts.map((part) => Buffer.from(part as Uint8Array)));
};

async function* stream(bytes: Buffer) {
  yield bytes;
}

type FakeRun = { command: string; args: string[]; env: NodeJS.ProcessEnv; exit: (code: number | null) => void; stopped: boolean };

const fakeRunner = () => {
  const runs: FakeRun[] = [];
  const spawn: RunnerSpawn = (command, args, options) => {
    let exit!: (code: number | null) => void;
    const exited = new Promise<number | null>((settle) => { exit = settle; });
    const run: FakeRun = { command, args, env: options.env, exit, stopped: false };
    runs.push(run);
    const runner: Runner = { exited, stop: () => { run.stopped = true; exit(null); } };
    return runner;
  };
  return { runs, spawn };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("H3 lab jobs", () => {
  let root: string;
  let clock: number;
  const now = () => new Date(Date.UTC(2026, 11, 18, 12, 0, 0) + (clock += 1000));

  const queue = (spawn: RunnerSpawn, env: Record<string, string> = {}) =>
    new H3JobQueue(h3Settings(root, { H3_PYTHON: "python3", H3_COMFY_DIR: "comfy", H3_GPU: "3", H3_MODELS: "clip=int8.safetensors", ...env }), spawn, now);

  beforeEach(() => {
    clock = 0;
    root = mkdtempSync(join(tmpdir(), "h3-jobs-"));
    mkdirSync(join(root, "comfy"));
    writeFileSync(join(root, "comfy/main.py"), "");
    mkdirSync(join(root, "artifacts/h3-lab"), { recursive: true });
    mkdirSync(join(root, "refs"));
    for (const file of ["a.png", "b.png", "room.png"]) writeFileSync(join(root, "refs", file), "png");
    writeFileSync(join(root, "artifacts/h3-lab/editor-recipe.json"), JSON.stringify({ name: "R2g5pf", args: ["--video", "none", "--facing"] }));
    writeFileSync(join(root, "artifacts/h3-lab/cast-registry.json"), JSON.stringify({
      actors: {
        ast_a: [{ file: "refs/a.png", description: "the woman in teal" }],
        ast_b: [{ file: "refs/b.png", description: "the man in orange" }, { file: "refs/b.png", description: "the man in orange", view: "back" }],
        ast_phase0_a: [{ file: "refs/a.png", description: "the woman in teal" }],
        ast_phase0_b: [{ file: "refs/b.png", description: "the man in orange" }],
      },
      rooms: {
        "world-room": { file: "refs/room.png", description: "a wooden classroom" },
        [PHASE0_WORLD_ID]: { file: "refs/room.png", description: "a living room" },
      },
    }));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads the manifest and scene from the end of a bundle without reading the frames", () => {
    const path = join(root, "bundle.tar");
    writeFileSync(path, bundle());
    const files = readTarFiles(path, ["manifest.json", "scene.json"]);
    expect(JSON.parse(files.get("manifest.json")!.toString()).shotId).toBe("eval-amb-alive");
    expect(JSON.parse(files.get("scene.json")!.toString()).subjects).toHaveLength(4);
    expect(files.has("rgb/0000.png")).toBe(false);
  });

  it("says why the lab cannot run H3 and takes no job then", async () => {
    const { spawn, runs } = fakeRunner();
    const lab = new H3JobQueue(h3Settings(root, {}), spawn, now);
    const availability = await lab.availability();
    expect(availability.available).toBe(false);
    expect(availability.reason).toContain("H3_PYTHON");
    await expect(lab.submit(stream(bundle()), { hash: "hash-1", seed: 0 })).rejects.toMatchObject({ status: 503 });
    expect(runs).toHaveLength(0);
  });

  it("refuses a bundle of another shot state, a frame count H3 cannot take, and an actor with no pictures", async () => {
    const { spawn, runs } = fakeRunner();
    const lab = queue(spawn);
    await expect(lab.submit(stream(bundle()), { hash: "hash-2", seed: 0 })).rejects.toMatchObject({ status: 409 });
    await expect(lab.submit(stream(bundle({ frames: 190 })), { hash: "hash-1", seed: 0 })).rejects.toMatchObject({ status: 400 });
    const stranger = bundle({ subjects: [{ name: "A", kind: "human", assetRef: { assetId: "ast_a" } }, { name: "C", kind: "human", assetRef: { assetId: "ast_c" } }] });
    await expect(lab.submit(stream(stranger), { hash: "hash-1", seed: 0 })).rejects.toThrow("C(ast_c)");
    await expect(lab.submit(stream(bundle({ worldId: "world-other" })), { hash: "hash-1", seed: 0 })).rejects.toThrow("world-other");
    expect(runs).toHaveLength(0);
    expect(lab.list()).toHaveLength(0);
  });

  it("runs the editor recipe with the cast the scene's pins name, and serves the clip", async () => {
    const { spawn, runs } = fakeRunner();
    const lab = queue(spawn);
    const job = await lab.submit(stream(bundle()), { hash: "hash-1", seed: 2 });
    await settle();
    expect(lab.view(job.id)?.status).toBe("running");
    const folder = join(root, ".local/h3-jobs", job.id);
    expect(existsSync(join(folder, "eval-amb-alive-h3-ref2va-conditions.tar"))).toBe(true);
    const cast = JSON.parse(readFileSync(join(folder, "cast.json"), "utf8"));
    expect(cast.map((picture: { subject: string; view?: string }) => [picture.subject, picture.view ?? ""])).toEqual([["A", ""], ["B", ""], ["B", "back"], ["room", ""]]);
    expect(cast[0].file).toBe(join(root, "refs/a.png"));
    const plan = JSON.parse(readFileSync(join(folder, "queue.json"), "utf8"));
    expect(plan.recipes.R2g5pf).toEqual({ cast: join(folder, "cast.json"), args: ["--video", "none", "--facing"] });
    expect(plan.runs).toEqual([{ recipe: "R2g5pf", shot: "eval-amb-alive", seeds: [2] }]);
    expect(runs[0].command).toBe("python3");
    expect(runs[0].args.slice(1, 3)).toEqual(["generate", join(folder, "queue.json")]);
    expect(runs[0].args).toEqual(expect.arrayContaining(["--comfy-dir", join(root, "comfy"), "--models", "clip=int8.safetensors"]));
    expect(runs[0].env.CUDA_VISIBLE_DEVICES).toBe("3");

    writeFileSync(join(folder, "eval-amb-alive-h3-R2g5pf-s2.mp4"), "clip");
    runs[0].exit(0);
    await settle();
    const done = lab.view(job.id)!;
    expect(done.status).toBe("succeeded");
    expect(done.clipUri).toBe(`/api/h3/jobs/${job.id}/clip.mp4`);
    expect(lab.clipPath(job.id)).toBe(join(folder, "eval-amb-alive-h3-R2g5pf-s2.mp4"));
  });

  it("runs one job at a time, fails a run that wrote no clip, and cancels a queued and a running job", async () => {
    const { spawn, runs } = fakeRunner();
    const lab = queue(spawn);
    const [first, second, third] = [
      await lab.submit(stream(bundle()), { hash: "hash-1", seed: 0 }),
      await lab.submit(stream(bundle()), { hash: "hash-1", seed: 1 }),
      await lab.submit(stream(bundle()), { hash: "hash-1", seed: 2 }),
    ];
    await settle();
    expect(runs).toHaveLength(1);
    expect(lab.view(second.id)).toMatchObject({ status: "queued", ahead: 1 });
    expect(lab.view(third.id)).toMatchObject({ status: "queued", ahead: 2 });

    await lab.cancel(second.id);
    expect(lab.view(second.id)?.status).toBe("cancelled");
    runs[0].exit(0);
    await settle();
    expect(lab.view(first.id)?.status).toBe("failed");
    expect(runs).toHaveLength(2);
    expect(lab.view(third.id)?.status).toBe("running");

    await lab.cancel(third.id);
    await settle();
    expect(runs[1].stopped).toBe(true);
    expect(lab.view(third.id)?.status).toBe("cancelled");
  });

  it("ends the jobs that a previous server left running", async () => {
    const { spawn } = fakeRunner();
    const job = await queue(spawn).submit(stream(bundle()), { hash: "hash-1", seed: 0 });
    await settle();
    const restarted = queue(fakeRunner().spawn);
    await restarted.restore();
    expect(restarted.view(job.id)).toMatchObject({ status: "failed", message: expect.stringContaining("다시 시작") });
  });

  describe("an edit since an approved clip", () => {
    const anchorShot = phase0Shot();
    const movedB: Shot = {
      ...anchorShot,
      subjects: anchorShot.subjects.map((subject) => (subject.id === "actor-b"
        ? { ...subject, placement: { ...subject.placement, position: [subject.placement.position[0] + 0.5, subject.placement.position[1], subject.placement.position[2]] } }
        : subject)),
    };

    /** A succeeded job of the phase 0 shot, the anchor of the edits. */
    const approved = async (lab: H3JobQueue, runs: FakeRun[], brief?: object) => {
      const job = await lab.submit(stream(bundle({ shot: anchorShot, brief })), { hash: "hash-1", seed: 0 });
      await settle();
      writeFileSync(join(root, ".local/h3-jobs", job.id, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.mp4`), "clip");
      runs[runs.length - 1].exit(0);
      await settle();
      expect(lab.view(job.id)?.status).toBe("succeeded");
      return job;
    };

    it("regenerates only the moved actor around the anchor clip and serves the composite with its receipt", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn);
      const anchor = await approved(lab, runs);
      const job = await lab.submit(stream(bundle({ shot: movedB, hash: "hash-2" })), { hash: "hash-2", seed: 0, anchor: anchor.id });
      expect(job.edit).toEqual({ anchorJobId: anchor.id, edited: [{ subjectId: "actor-b", name: "B", change: "changed" }], path: "masked" });
      await settle();
      const folder = join(root, ".local/h3-jobs", job.id);
      const anchorFolder = join(root, ".local/h3-jobs", anchor.id);
      const args = runs[runs.length - 1].args;
      expect(args[0]).toBe(join(root, "apps/editor/scripts/edit_job.py"));
      expect(args).toEqual(expect.arrayContaining([
        "--anchor-bundle", join(anchorFolder, `${PHASE0_SHOT_ID}-h3-ref2va-conditions.tar`),
        "--anchor-clip", join(anchorFolder, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.mp4`),
        "--instances", "actor-b", "--path", "masked", "--comfy-dir", join(root, "comfy"),
      ]));

      writeFileSync(join(folder, "edited.mp4"), "composite");
      writeFileSync(join(folder, "locality.json"), JSON.stringify({ maskShare: 0.08, leakOut: 0.0003, madOut: 1.33, madIn: 30.2, lpipsOut: null }));
      runs[runs.length - 1].exit(0);
      await settle();
      const done = lab.view(job.id)!;
      expect(done.status).toBe("succeeded");
      expect(done.edit?.locality).toEqual({ maskShare: 0.08, leakOut: 0.0003, madOut: 1.33, madIn: 30.2, lpipsOut: null });
      expect(done.message).toContain("0.03%");
      expect(lab.clipPath(job.id)).toBe(join(folder, "edited.mp4"));
    });

    it("fails an edit whose runner left no receipt", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn);
      const anchor = await approved(lab, runs);
      const job = await lab.submit(stream(bundle({ shot: movedB, hash: "hash-2" })), { hash: "hash-2", seed: 0, anchor: anchor.id });
      await settle();
      writeFileSync(join(root, ".local/h3-jobs", job.id, "edited.mp4"), "composite");
      runs[runs.length - 1].exit(0);
      await settle();
      expect(lab.view(job.id)).toMatchObject({ status: "failed", message: expect.stringContaining("locality.json") });
    });

    it("compares what the two prompts said, so a look that left the prompt redraws the frame", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn);
      const brief = (en: string[]) => ({ beats: [], sound: [], lines: [], notes: [], look: en.map((said) => ({ craft: "light", by: ["grade"], en: said })) });
      const anchor = await approved(lab, runs, brief(["Shade falls."]));
      expect(anchor.sceneHash).toBe(sceneHash(anchorShot));
      const again = (said: string[]) => lab.submit(stream(bundle({ shot: movedB, hash: "hash-2", brief: brief(said) })), { hash: "hash-2", seed: 0, anchor: anchor.id });
      await expect(again([])).rejects.toMatchObject({ status: 409, message: expect.stringContaining("룩") });
      expect((await again(["Shade falls."])).edit?.path).toBe("masked");
    });

    it("refuses an edit with nothing to regenerate, one that changes the whole frame, and an anchor it does not have", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn);
      const anchor = await approved(lab, runs);
      const zoomed = { ...anchorShot, camera: { ...anchorShot.camera, lens: { ...anchorShot.camera.lens, focalLengthMm: anchorShot.camera.lens.focalLengthMm + 15 } } } as Shot;
      await expect(lab.submit(stream(bundle({ shot: anchorShot })), { hash: "hash-1", seed: 0, anchor: anchor.id })).rejects.toMatchObject({ status: 409 });
      await expect(lab.submit(stream(bundle({ shot: zoomed, hash: "hash-3" })), { hash: "hash-3", seed: 0, anchor: anchor.id }))
        .rejects.toThrow("카메라");
      await expect(lab.submit(stream(bundle({ shot: movedB, hash: "hash-2" })), { hash: "hash-2", seed: 0, anchor: "h3-missing" }))
        .rejects.toMatchObject({ status: 404 });
      expect(runs).toHaveLength(1);
    });
  });

  describe("on a video API backend", () => {
    it("lists every backend and says which key is missing", async () => {
      const without = await queue(fakeRunner().spawn).availability();
      expect(without.backends?.map((item) => [item.id, item.available])).toEqual([["h3", true], ["muse-video-2", false], ["kling-o1-edit", false]]);
      expect(without.backends?.[1].reason).toContain("META_API_KEY");
      const withKey = await queue(fakeRunner().spawn, { META_API_KEY: "k" }).availability();
      expect(withKey.backends?.[1]).toEqual({ id: "muse-video-2", available: true });
      await expect(queue(fakeRunner().spawn).submit(stream(bundle()), { hash: "hash-1", seed: 0, backend: "kling-o1-edit" }))
        .rejects.toMatchObject({ status: 503, message: expect.stringContaining("FAL_KEY") });
    });

    it("runs api_render.py without ComfyUI and serves its clip", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { META_API_KEY: "k", H3_COMFY_DIR: "" });
      const job = await lab.submit(stream(bundle()), { hash: "hash-1", seed: 4, backend: "muse-video-2" });
      expect(job).toMatchObject({ backend: "muse-video-2", recipe: "musevideo2" });
      await settle();
      const folder = join(root, ".local/h3-jobs", job.id);
      const { command, args } = runs[0];
      expect(command).toBe("python3");
      expect(args[0]).toBe(join(root, "apps/editor/scripts/api_render.py"));
      expect(args).toEqual(expect.arrayContaining(["--backend", "muse-video-2", "--cast", join(folder, "cast.json"), "--out", join(folder, "clip.mp4"), "--seed", "4"]));
      expect(args).not.toContain("--comfy-dir");
      expect(lab.view(job.id)?.message).toContain("Muse Video 2");
      writeFileSync(join(folder, "clip.mp4"), "clip");
      runs[0].exit(0);
      await settle();
      expect(lab.view(job.id)).toMatchObject({ status: "succeeded", message: expect.stringContaining("Muse Video 2") });
      expect(lab.clipPath(job.id)).toBe(join(folder, "clip.mp4"));
    });

    it("pastes an edit on the anchor, because an API takes no mask, whatever backend made the anchor", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { META_API_KEY: "k" });
      const anchorShot = phase0Shot();
      const anchor = await lab.submit(stream(bundle({ shot: anchorShot })), { hash: "hash-1", seed: 0 });
      await settle();
      writeFileSync(join(root, ".local/h3-jobs", anchor.id, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.mp4`), "clip");
      runs[0].exit(0);
      await settle();
      const moved: Shot = { ...anchorShot, subjects: anchorShot.subjects.map((subject) => (subject.id === "actor-a"
        ? { ...subject, placement: { ...subject.placement, position: [0, 0, 1] } }
        : subject)) };
      const job = await lab.submit(stream(bundle({ shot: moved, hash: "hash-2" })), { hash: "hash-2", seed: 0, anchor: anchor.id, backend: "muse-video-2" });
      expect(job.edit).toMatchObject({ path: "paste", edited: [{ subjectId: "actor-a", change: "changed" }] });
      await settle();
      const args = runs[1].args;
      expect(args[0]).toBe(join(root, "apps/editor/scripts/edit_job.py"));
      expect(args).toEqual(expect.arrayContaining(["--path", "paste", "--render", "api", "--backend", "muse-video-2",
        "--anchor-clip", join(root, ".local/h3-jobs", anchor.id, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.mp4`)]));
      expect(args).not.toContain("--comfy-dir");
    });

    it("passes the API keys of .env.local to the runner, not only to the availability check", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { META_API_KEY: "from-env-local", META_API_BASE: "http://meta.test/v1", ANTHROPIC_API_KEY: "a-key", UNRELATED: "x" });
      await lab.submit(stream(bundle()), { hash: "hash-1", seed: 0, backend: "muse-video-2" });
      await settle();
      expect(runs[0].env).toMatchObject({ META_API_KEY: "from-env-local", META_API_BASE: "http://meta.test/v1", ANTHROPIC_API_KEY: "a-key" });
      expect(runs[0].env.UNRELATED).toBe(process.env.UNRELATED);
    });

    it("reads a job stored before backends existed as an H3 job", async () => {
      const { spawn } = fakeRunner();
      const job = await queue(spawn).submit(stream(bundle()), { hash: "hash-1", seed: 0 });
      await settle();
      const file = join(root, ".local/h3-jobs", job.id, "job.json");
      const stored = JSON.parse(readFileSync(file, "utf8"));
      delete stored.backend;
      writeFileSync(file, JSON.stringify({ ...stored, status: "succeeded" }));
      const restarted = queue(fakeRunner().spawn);
      await restarted.restore();
      expect(restarted.view(job.id)).toMatchObject({ backend: "h3", status: "succeeded" });
    });
  });

  describe("with proxy review", () => {
    const reviewRecord = (verdict: "PASS" | "REWORK" | null, extra: object = {}) => JSON.stringify({
      schema: "sceneforge-clip-review-v1", model: "claude-opus-5-5", fps: 24, attempts_allowed: 2, kept: 2, verdict, error: null,
      attempts: [
        { attempt: 1, correction: null, review: { verdict: "REWORK", checks: { camera: "PASS", performance: "REWORK" },
          defects: [{ video_frame: 48, proxy_frame: 48, subject: "B", check: "performance", error_type: "facing_flip", reason: "B faces the camera." }] },
          next_correction: "From 2.00 s B keeps his back to the camera." },
        { attempt: 2, correction: "From 2.00 s B keeps his back to the camera.", review: verdict === "REWORK"
          ? { verdict, checks: { camera: "PASS", performance: "REWORK" }, defects: [{ video_frame: 60, proxy_frame: 60, subject: "B", check: "performance", error_type: "action_phase", reason: "B bows late." }] }
          : { verdict: "PASS", checks: { camera: "PASS", performance: "PASS" }, defects: [] } },
      ],
      ...extra,
    });

    it("says when the lab has no reviewer and refuses a reviewed job", async () => {
      const without = await queue(fakeRunner().spawn).availability();
      expect(without.review).toMatchObject({ available: false, attempts: 2, reason: expect.stringContaining("ANTHROPIC_API_KEY") });
      expect((await queue(fakeRunner().spawn, { LAB_REVIEW: "1", LAB_REVIEW_ATTEMPTS: "3" }).availability()).review).toEqual({ available: true, attempts: 3 });
      await expect(queue(fakeRunner().spawn).submit(stream(bundle()), { hash: "hash-1", seed: 0, review: true }))
        .rejects.toMatchObject({ status: 503, message: expect.stringContaining("ANTHROPIC_API_KEY") });
    });

    it("runs the generator inside clip_review.py loop and keeps the review's summary", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { META_API_KEY: "k", ANTHROPIC_API_KEY: "a" });
      const job = await lab.submit(stream(bundle()), { hash: "hash-1", seed: 0, backend: "muse-video-2", review: true });
      expect(job.review).toEqual({ attempts: 2 });
      await settle();
      const folder = join(root, ".local/h3-jobs", job.id);
      const { args } = runs[0];
      expect(args.slice(0, 2)).toEqual([join(root, "apps/editor/scripts/clip_review.py"), "loop"]);
      expect(args).toEqual(expect.arrayContaining(["--clip", join(folder, "clip.mp4"), "--out", join(folder, "review.json"),
        "--attempts", "2", "--keep", join(folder, "clip.json")]));
      const generator = args.slice(args.indexOf("--") + 1);
      expect(generator[0]).toBe("python3");
      expect(generator[1]).toBe(join(root, "apps/editor/scripts/api_render.py"));
      writeFileSync(join(folder, "clip.mp4"), "clip");
      writeFileSync(join(folder, "review.json"), reviewRecord("PASS"));
      runs[0].exit(0);
      await settle();
      expect(lab.view(job.id)).toMatchObject({
        status: "succeeded",
        message: expect.stringContaining("프록시 검토 · 통과 (2번 만들어 2번째를 남김)"),
        review: { attempts: 2, verdict: "PASS", kept: 2, tried: 2, failing: [], defects: [], model: "claude-opus-5-5" },
      });
    });

    it("reviews an edit with its subjects, mask and receipt, and reports a defect that is left", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { LAB_REVIEW: "1" });
      const anchorShot = phase0Shot();
      const anchor = await lab.submit(stream(bundle({ shot: anchorShot })), { hash: "hash-1", seed: 0 });
      await settle();
      writeFileSync(join(root, ".local/h3-jobs", anchor.id, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.mp4`), "clip");
      runs[0].exit(0);
      await settle();
      const moved: Shot = { ...anchorShot, subjects: anchorShot.subjects.map((subject) => (subject.id === "actor-b"
        ? { ...subject, placement: { ...subject.placement, position: [0, 0, 1] } }
        : subject)) };
      const job = await lab.submit(stream(bundle({ shot: moved, hash: "hash-2" })), { hash: "hash-2", seed: 0, anchor: anchor.id, review: true });
      await settle();
      const folder = join(root, ".local/h3-jobs", job.id);
      const { args } = runs[1];
      expect(args).toEqual(expect.arrayContaining(["--edited", "B", "--mask", join(folder, "mask.mp4"), "--clip", join(folder, "edited.mp4"),
        "--keep", join(folder, "locality.json"), "--keep", join(folder, `${PHASE0_SHOT_ID}-h3-R2g5pf-s0.json`)]));
      expect(args[args.indexOf("--") + 2]).toBe(join(root, "apps/editor/scripts/edit_job.py"));
      writeFileSync(join(folder, "edited.mp4"), "clip");
      writeFileSync(join(folder, "locality.json"), JSON.stringify({ maskShare: 0.1, leakOut: 0.0003, madOut: 1.3, madIn: 30, lpipsOut: null }));
      writeFileSync(join(folder, "review.json"), reviewRecord("REWORK"));
      runs[1].exit(0);
      await settle();
      expect(lab.view(job.id)).toMatchObject({
        status: "succeeded",
        message: expect.stringContaining("프록시 검토 · 고칠 곳 남음 · B, 2.5초: B bows late."),
        edit: { locality: { maskShare: 0.1 } },
        review: { verdict: "REWORK", failing: ["performance"], defects: [{ subject: "B", check: "performance", errorType: "action_phase", seconds: 2.5, reason: "B bows late." }] },
      });
    });

    it("keeps the clip and says so when the review record is missing", async () => {
      const { spawn, runs } = fakeRunner();
      const lab = queue(spawn, { META_API_KEY: "k", ANTHROPIC_API_KEY: "a" });
      const job = await lab.submit(stream(bundle()), { hash: "hash-1", seed: 0, backend: "muse-video-2", review: true });
      await settle();
      writeFileSync(join(root, ".local/h3-jobs", job.id, "clip.mp4"), "clip");
      runs[0].exit(0);
      await settle();
      expect(lab.view(job.id)).toMatchObject({ status: "succeeded", review: { verdict: null, error: expect.stringContaining("review.json") } });
    });
  });

  describe("on a finished clip", () => {
    type Call = { args: string[]; env?: Record<string, string> };
    /** A lab with one finished H3 clip, whose Python is `python`. */
    const finished = async (python: (call: Call) => string | void) => {
      const { spawn, runs } = fakeRunner();
      const calls: Call[] = [];
      const lab = new H3JobQueue(h3Settings(root, { H3_PYTHON: "python3", H3_COMFY_DIR: "comfy", LAB_CLAUDE: "code" }), spawn, now, async (_, args, __, env) => {
        const call = { args, env };
        calls.push(call);
        return python(call) ?? "";
      });
      const job = await lab.submit(stream(bundle()), { hash: "hash-1", seed: 0 });
      await settle();
      const folder = join(root, ".local/h3-jobs", job.id);
      writeFileSync(join(folder, "eval-amb-alive-h3-R2g5pf-s0.mp4"), "clip");
      writeFileSync(join(folder, "eval-amb-alive-h3-R2g5pf-s0.json"), JSON.stringify({ prompt: "summary: One shot." }));
      runs[0].exit(0);
      await settle();
      return { lab, id: job.id, folder, calls };
    };
    const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

    it("keeps the text the clip was made with", async () => {
      const { lab, id } = await finished(() => undefined);
      expect(lab.view(id)?.prompt).toBe("summary: One shot.");
    });

    it("reviews it on request with this server's credentials, once for two clicks, and returns what to draw instead", async () => {
      const { lab, id, folder, calls } = await finished(({ args }) => writeFileSync(after(args, "--out"), JSON.stringify({
        schema: "sceneforge-clip-review-v1", model: "claude-opus-5-5", fps: 24, attempts_allowed: 1, kept: 1, verdict: "REWORK", error: null,
        attempts: [{ attempt: 1, correction: null, review: { verdict: "REWORK", checks: { performance: "REWORK" }, defects: [
          { video_frame: 48, subject: "B", check: "performance", error_type: "action_phase", reason: "B bows late.", about: "{B} bows." }, { video_frame: 0, subject: null, check: "camera", error_type: "path", reason: "It drifts." }] },
          notes: [{ defect: 0, en: "{B} is bowing by 2.0 s.", ko: "B가 2초에 숙임", look: { at: "floor", from: 1, to: 2 } }] }],
      })));
      const [first, second] = await Promise.all([lab.review(id), lab.review(id)]);
      expect(calls).toHaveLength(1);
      expect(calls[0].env).toEqual({ LAB_CLAUDE: "code" });
      expect(after(calls[0].args, "--clip")).toBe(join(folder, "eval-amb-alive-h3-R2g5pf-s0.mp4"));
      expect(first).toEqual(second);
      expect(first.review).toMatchObject({ verdict: "REWORK", defects: [{ seconds: 2, about: "{B} bows.", note: { en: "{B} is bowing by 2.0 s.", ko: "B가 2초에 숙임", look: { at: "floor", from: 1, to: 2 } } }, { subject: null }] });
      expect(first.review!.defects![1].note).toBeUndefined();
    });

    it("finishes it once per recipe and refuses values the finisher would not take", async () => {
      const { lab, id, folder, calls } = await finished(({ args }) => {
        writeFileSync(after(args, "--out"), "master");
        writeFileSync(after(args, "--report"), JSON.stringify({ schema: "sceneforge-finish-v1" }));
      });
      const recipe = { master: { lufs: -16, truePeakDb: -1, crf: 14 } };
      const { key, report } = await lab.finishClip(id, recipe);
      expect(report).toEqual({ schema: "sceneforge-finish-v1" });
      expect(readFileSync(lab.masterPath(id, key), "utf8")).toBe("master");
      expect((await lab.finishClip(id, recipe)).key).toBe(key);
      expect(calls).toHaveLength(1);
      expect(readFileSync(join(folder, "eval-amb-alive-h3-R2g5pf-s0.mp4"), "utf8")).toBe("clip");
      await expect(lab.finishClip(id, { master: { lufs: 0, truePeakDb: -1, crf: 14 } })).rejects.toMatchObject({ status: 400 });
      await expect(lab.finishClip("h3-none", recipe)).rejects.toMatchObject({ status: 404 });
    });

    it("writes the prompt of an unrendered shot from the whole shot it was sent", async () => {
      const scene = { subjects: [{ id: "actor-a", name: "A", kind: "human", assetRef: { assetId: "ast_a" } }], environment: { worldId: "world-room" }, time: { fps: 16 } };
      let request: { scene?: object; cast?: { subject: string }[]; recipe?: string[] } = {};
      const { lab } = await finished(({ args }) => {
        request = JSON.parse(readFileSync(args[1], "utf8"));
        return JSON.stringify({ prompt: "p", sections: [] });
      });
      expect(await lab.promptSheet({ scene, manifest: { cameras: [{}] } })).toEqual({ prompt: "p", sections: [] });
      expect(request.scene).toEqual(scene);
      expect(request.cast!.map(({ subject }) => subject)).toEqual(["A", "room"]);
      expect(request.recipe).toEqual(["--video", "none", "--facing"]);
      await expect(lab.promptSheet({ scene, manifest: { cameras: [] } })).rejects.toMatchObject({ status: 400 });
    });
  });
});
