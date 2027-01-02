import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, openSync, closeSync, readSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { loadEnv, type Plugin } from "vite";
import { z } from "zod";
import {
  DEFAULT_LAB_BACKEND, H3_JOBS_ENDPOINT, H3_PROMPT_ENDPOINT, H3_JOB_SPEC, H3_MAX_BUNDLE_BYTES, LAB_BACKENDS, h3ClipUri, h3JobSchema, labBackendSchema,
  type H3Availability, type H3Job, type LabBackend, type LabBackendAvailability, type LabReviewAvailability,
} from "../src/domain/render/h3LabJob";
import { editLocalitySchema, editReceiptLine } from "../src/domain/shot/editReceipt";
import type { Brief } from "../src/domain/crew/brief";
import { editScope } from "../src/domain/shot/editScope";
import { proxyReviewLine, type ProxyReview } from "../src/domain/shot/proxyReview";
import { sceneHash } from "../src/domain/shot/queries";
import { parseShot } from "../src/domain/shot/schema";
import { finishRecipeSchema } from "../src/domain/crew/production";
import { ClipFiles, runPython, type PythonRun } from "./clipFiles";
import type { Shot } from "../src/domain/shot/types";

/**
 * Generate video on the lab. A job is one condition bundle the browser rendered from its world view, made into one clip
 * by its backend: `h3_queue.py generate` with the editor recipe for H3, `api_render.py` for a video API. Jobs run one at a time, because one clip fills a GPU, and each keeps
 * its folder under H3_JOBS_DIR: the bundle, the cast and queue it ran with, the runner's log and the clip.
 *
 * A job with an anchor, a succeeded job of the same shot, regenerates only what changed since it (`edit_job.py`): the
 * scope comes from the two bundles' scene.json, and the job ends with the composite and its edit-locality receipt.
 *
 * A job with `review` runs its command inside `clip_review.py loop` (after AuraWorld): a vision model that did not make
 * the clip compares it with the bundle's preview render, and a REWORK is made again with the reviewer's correction, up
 * to the lab's attempts. The job keeps the best attempt and a summary of its review.
 *
 * The cast comes from the scene, not from the request: each actor's pictures are those the cast registry lists for the
 * actor's asset pin, and the room's for the shot's world. An actor without pictures stops the job before the GPU.
 */

const BLOCK = 512;
const RESTARTED = "에디터 서버가 다시 시작되어 이 작업이 멈췄습니다. 다시 생성하세요.";

/** What `clip_review.py loop` writes: every attempt, its verdict, and the attempt whose clip was kept. */
const reviewRecordSchema = z.object({
  model: z.string(),
  fps: z.number().positive(),
  kept: z.number().int().min(1),
  verdict: z.enum(["PASS", "REWORK"]).nullable(),
  error: z.string().nullable().optional(),
  attempts: z.array(z.object({
    attempt: z.number().int().min(1),
    review: z.object({
      checks: z.record(z.string(), z.enum(["PASS", "REWORK"])),
      defects: z.array(z.object({
        video_frame: z.number().int().min(0), subject: z.string().nullable(), check: z.string(), error_type: z.string(), reason: z.string(), about: z.string().optional(),
      })),
    }).optional(),
    notes: z.array(z.object({
      defect: z.number().int().min(0), en: z.string().min(1), ko: z.string(), look: z.object({ at: z.string(), from: z.number(), to: z.number() }).optional(),
    })).optional(),
  })),
});

const pictureSchema = z.object({
  file: z.string().min(1),
  description: z.string().min(1),
  view: z.string().optional(),
  expression: z.string().optional(),
});
const registrySchema = z.object({
  actors: z.record(z.string(), z.array(pictureSchema).min(1)),
  rooms: z.record(z.string(), pictureSchema),
});
const recipeSchema = z.object({ name: z.string().regex(/^[A-Za-z0-9]+$/), args: z.array(z.string()) });
const manifestSchema = z.object({
  spec: z.literal(H3_JOB_SPEC),
  shotId: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  generateHash: z.string().min(1),
  cameras: z.array(z.unknown()).refine((cameras) => cameras.length % 17 === 5, "H3 takes 17k+5 frames."),
});
const sceneSchema = z.object({
  subjects: z.array(z.object({
    name: z.string(),
    kind: z.string(),
    visible: z.boolean().optional(),
    assetRef: z.object({ assetId: z.string() }).optional(),
  })),
  environment: z.object({ worldId: z.string().optional() }).optional(),
});

export type H3Settings = {
  repoRoot: string;
  jobsDir: string;
  python?: string;
  comfyDir?: string;
  /** `KEY=FILE` overrides of `run_h3_ref2va.py --models`. */
  models: string[];
  comfyServer?: string;
  /** CUDA_VISIBLE_DEVICES of the runner. On a shared server, the GPU this editor may use. */
  gpu?: string;
  recipe: string;
  castRegistry: string;
  /** The Python of `api_render.py`. The API backends need no ComfyUI. Defaults to `python` or `python3`. */
  apiPython?: string;
  /** Keys of the API backends, read from the server's environment. A backend without its key is unavailable. */
  apiKeys: { meta?: string; fal?: string };
  /** Proxy review: available with `ANTHROPIC_API_KEY` (or `LAB_REVIEW=1` after `ant auth login`), `LAB_REVIEW_ATTEMPTS` generations. */
  review: LabReviewAvailability;
  /**
   * The API backends' and the reviewer's settings, for the runner. `.env.local` values reach only these settings, not
   * `process.env`, so the runner gets them here.
   */
  runnerEnv: Record<string, string>;
};

const RUNNER_ENV = /^(META_API_|FAL_|ANTHROPIC_|LAB_REVIEW_|LAB_CLAUDE$)/;

export const h3Settings = (repoRoot: string, env: Record<string, string | undefined>): H3Settings => {
  const path = (value: string | undefined, fallback: string) => {
    const chosen = value?.trim() || fallback;
    return isAbsolute(chosen) ? chosen : resolve(repoRoot, chosen);
  };
  return {
    repoRoot,
    jobsDir: path(env.H3_JOBS_DIR, ".local/h3-jobs"),
    python: env.H3_PYTHON?.trim() || undefined,
    comfyDir: env.H3_COMFY_DIR?.trim() ? path(env.H3_COMFY_DIR, "") : undefined,
    models: env.H3_MODELS?.trim() ? env.H3_MODELS.trim().split(/\s+/) : [],
    comfyServer: env.H3_COMFY_SERVER?.trim() || undefined,
    gpu: env.H3_GPU?.trim() || undefined,
    recipe: path(env.H3_RECIPE, "artifacts/h3-lab/editor-recipe.json"),
    castRegistry: path(env.H3_CAST_REGISTRY, "artifacts/h3-lab/cast-registry.json"),
    apiPython: env.LAB_API_PYTHON?.trim() || env.H3_PYTHON?.trim() || undefined,
    apiKeys: { meta: env.META_API_KEY?.trim() || undefined, fal: env.FAL_KEY?.trim() || undefined },
    review: reviewSettings(env),
    runnerEnv: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => RUNNER_ENV.test(entry[0]) && Boolean(entry[1]))),
  };
};

const reviewSettings = (env: Record<string, string | undefined>): LabReviewAvailability => {
  const attempts = Math.min(4, Math.max(1, Number.parseInt(env.LAB_REVIEW_ATTEMPTS ?? "", 10) || 2));
  if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim() || env.LAB_REVIEW?.trim() === "1" || env.LAB_CLAUDE?.trim() === "code") return { available: true, attempts };
  return { available: false, attempts, reason: "랩 에디터에 ANTHROPIC_API_KEY가 없어 프록시 검토를 할 수 없습니다. ant auth login으로 로그인했다면 LAB_REVIEW=1을, 이 컴퓨터의 Claude Code를 쓰려면 LAB_CLAUDE=code를 주세요." };
};

class Rejection extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type TarEntry = { offset: number; size: number };

const field = (header: Buffer, start: number, length: number) => {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? raw.length : end).toString("utf8");
};

/** The named regular files of a tar, read by walking its headers. Their bytes are read only for the names asked. */
export const readTarFiles = (path: string, names: readonly string[], maxBytes = 64 * 1024 ** 2): Map<string, Buffer> => {
  const found = new Map<string, TarEntry>();
  const length = statSync(path).size;
  const fd = openSync(path, "r");
  try {
    const header = Buffer.alloc(BLOCK);
    for (let offset = 0; offset + BLOCK <= length;) {
      readSync(fd, header, 0, BLOCK, offset);
      if (header.every((byte) => byte === 0)) break;
      const prefix = field(header, 345, 155);
      const name = (prefix ? `${prefix}/` : "") + field(header, 0, 100);
      const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8);
      if (!Number.isFinite(size) || size < 0) throw new Rejection(400, "조건 번들의 tar 머리를 읽을 수 없습니다.");
      const type = field(header, 156, 1);
      if ((type === "0" || type === "") && names.includes(name)) found.set(name, { offset: offset + BLOCK, size });
      offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    }
    const files = new Map<string, Buffer>();
    for (const [name, entry] of found) {
      if (entry.size > maxBytes) throw new Rejection(413, `조건 번들의 ${name}이 너무 큽니다.`);
      const bytes = Buffer.alloc(entry.size);
      readSync(fd, bytes, 0, entry.size, entry.offset);
      files.set(name, bytes);
    }
    return files;
  } finally {
    closeSync(fd);
  }
};

const readJsonFile = async <T>(path: string, schema: z.ZodType<T>, what: string): Promise<T> => {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new Error(`${what}(${path})이 없습니다.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${what}(${path})이 JSON이 아닙니다.`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`${what}(${path})의 형식이 맞지 않습니다.`);
  return parsed.data;
};

/** One `run_h3_ref2va.py --cast` entry per visible actor and the room, resolved from the scene's pins. */
export const castFor = (scene: z.infer<typeof sceneSchema>, registry: z.infer<typeof registrySchema>, repoRoot: string) => {
  const absolute = (file: string) => (isAbsolute(file) ? file : resolve(repoRoot, file));
  const missing: string[] = [];
  const cast: Array<z.infer<typeof pictureSchema> & { subject: string }> = [];
  for (const subject of scene.subjects) {
    if (subject.kind !== "human" || subject.visible === false) continue;
    const pictures = subject.assetRef && registry.actors[subject.assetRef.assetId];
    if (!pictures) {
      missing.push(`${subject.name}(${subject.assetRef?.assetId ?? "에셋 없음"})`);
      continue;
    }
    cast.push(...pictures.map((picture) => ({ subject: subject.name, ...picture, file: absolute(picture.file) })));
  }
  if (missing.length) {
    throw new Rejection(422, `랩 캐스트 목록에 참조 사진이 없는 배우가 있습니다: ${missing.join(", ")}. cast-registry에 그 에셋의 사진을 더하세요.`);
  }
  const worldId = scene.environment?.worldId;
  const room = worldId ? registry.rooms[worldId] : undefined;
  if (!room) throw new Rejection(422, `랩 캐스트 목록에 이 샷의 월드(${worldId ?? "없음"}) 사진이 없습니다.`);
  cast.push({ subject: "room", ...room, file: absolute(room.file) });
  for (const picture of cast) {
    if (!existsSync(picture.file)) throw new Rejection(422, `랩에 참조 사진 파일이 없습니다: ${picture.file}`);
  }
  return cast;
};

/**
 * The clip the editor plays: `<shot>-h3-<recipe>-s<seed>.mp4` that `h3_queue.py` writes in the job folder, `clip.mp4`
 * that `api_render.py` writes, or for an edit job the composite `edit_job.py` writes beside them.
 */
const clipName = (job: Pick<H3Job, "shotId" | "recipe" | "seed" | "edit" | "backend">) => {
  if (job.edit) return EDITED_CLIP;
  return job.backend === "h3" ? `${job.shotId}-h3-${job.recipe}-s${job.seed}.mp4` : API_CLIP;
};
const EDITED_CLIP = "edited.mp4";
const API_CLIP = "clip.mp4";
const labelOf = (backend: LabBackend) => LAB_BACKENDS[backend].label;
const LOCALITY = "locality.json";
const REVIEW = "review.json";
const bundleName = (shotId: string) => `${shotId}-${H3_JOB_SPEC}-conditions.tar`;

const shotOf = (bytes: Buffer | undefined, what: string): Shot => {
  try {
    return parseShot(JSON.parse(bytes?.toString("utf8") ?? ""));
  } catch {
    throw new Rejection(400, `${what}의 scene.json을 샷으로 읽을 수 없습니다.`);
  }
};

/** The brief a bundle's prompt was written from. A bundle of a shot without a production has none. */
const briefOf = (manifest: unknown): Brief | undefined => (manifest as { brief?: Brief } | undefined)?.brief;

/** Undefined for a scene.json that is not a whole shot. */
const sceneHashOf = (bytes: Buffer): string | undefined => {
  try {
    return sceneHash(parseShot(JSON.parse(bytes.toString("utf8"))));
  } catch {
    return undefined;
  }
};

/** A started `h3_queue.py`. `exited` settles with its exit code, null when it could not start or died by a signal. */
export type Runner = { exited: Promise<number | null>; stop(): void };
export type RunnerSpawn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; log: string }) => Runner;

const spawnRunner: RunnerSpawn = (command, args, { cwd, env, log }) => {
  const out = openSync(log, "a");
  try {
    // Its own process group, so a cancel also stops the ComfyUI that the runner started.
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", out, out], detached: process.platform !== "win32" });
    const exited = new Promise<number | null>((settle) => {
      child.once("error", (error) => {
        console.error("[h3 jobs]", error.message);
        settle(null);
      });
      child.once("exit", (code) => settle(code));
    });
    const stop = () => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        return;
      }
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    };
    return { exited, stop };
  } finally {
    closeSync(out);
  }
};

export class H3JobQueue {
  private readonly jobs = new Map<string, H3Job>();
  private running?: { id: string; runner: Runner; cancelled: boolean };
  private busy = false;
  private readonly files: ClipFiles;
  /** Finished clips being reviewed on request, so a second click joins the first. */
  private readonly reviewing = new Map<string, Promise<H3Job>>();

  constructor(
    private readonly settings: H3Settings,
    private readonly runner: RunnerSpawn = spawnRunner,
    private readonly now: () => Date = () => new Date(),
    private readonly python: PythonRun = runPython,
  ) {
    this.files = new ClipFiles(join(settings.repoRoot, "apps/editor/scripts"), this.interpreter, python);
  }

  /** The Python of everything that does not need ComfyUI. */
  private get interpreter() {
    return this.settings.apiPython ?? (process.platform === "win32" ? "python" : "python3");
  }

  private finished(id: string): { job: H3Job; folder: string; bundle: string; clip: string } {
    const job = this.jobs.get(id);
    if (job?.status !== "succeeded") throw new Rejection(404, "랩에 완성된 클립이 없습니다.");
    const folder = join(this.settings.jobsDir, job.id);
    return { job, folder, bundle: join(folder, bundleName(job.shotId)), clip: join(folder, clipName(job)) };
  }

  /** Reviews a finished clip that was made without a review, or once more. The notes come back on its defects. */
  async review(id: string): Promise<H3Job> {
    const { job, folder, bundle, clip } = this.finished(id);
    if (!this.settings.review.available) throw new Rejection(503, this.settings.review.reason ?? "프록시 검토를 할 수 없습니다.");
    const known = this.reviewing.get(id);
    if (known) return known;
    const names = job.edit?.edited.map((item) => item.name || item.subjectId) ?? [];
    const work = async () => {
      try {
        await this.python(this.interpreter, [join(this.settings.repoRoot, "apps/editor/scripts", "clip_review.py"), "review", "--bundle", bundle, "--clip", clip,
          "--cast", join(folder, "cast.json"), "--out", join(folder, REVIEW), ...(job.edit ? ["--edited", names.join(","), "--mask", join(folder, "mask.mp4")] : [])], folder, this.settings.runnerEnv);
      } catch (error) {
        throw new Rejection(502, `검토하지 못했습니다: ${error instanceof Error ? error.message.split("\n").pop() : ""}`);
      }
      await this.save({ ...this.jobs.get(id)!, review: await this.reviewOf(folder, { attempts: 1 }) });
      return this.view(id)!;
    };
    const review = work().finally(() => this.reviewing.delete(id));
    this.reviewing.set(id, review);
    return review;
  }

  async proxyPath(id: string): Promise<string> {
    const { folder, bundle } = this.finished(id);
    if (!existsSync(bundle)) throw new Rejection(404, "이 클립의 조건 번들이 랩에 남아 있지 않습니다.");
    return this.files.proxy(folder, bundle);
  }

  async finishClip(id: string, body: unknown) {
    const { folder, clip } = this.finished(id);
    const recipe = finishRecipeSchema.safeParse(body);
    if (!recipe.success) throw new Rejection(400, "마무리 값의 형식이 맞지 않습니다.");
    try {
      return await this.files.finish(folder, clip, recipe.data);
    } catch (error) {
      throw new Rejection(502, `마무리하지 못했습니다: ${error instanceof Error ? error.message.split("\n").pop() : ""}`);
    }
  }

  masterPath(id: string, key: string): string {
    return join(this.finished(id).folder, "finish", key, "master.mp4");
  }

  /** The prompt a shot would send now, from the code the runner uses. */
  async promptSheet(body: unknown): Promise<unknown> {
    const parsed = z.object({ scene: sceneSchema.loose(), manifest: z.object({ cameras: z.array(z.unknown()).min(1) }).loose() }).safeParse(body);
    if (!parsed.success) throw new Rejection(400, "샷과 사람 위치를 함께 보내세요.");
    const registry = await readJsonFile(this.settings.castRegistry, registrySchema, "캐스트 목록");
    const recipe = await readJsonFile(this.settings.recipe, recipeSchema, "생성 레시피");
    // The schema checks what this server reads. The prompt builder reads the rest of the shot, so it gets the shot as it was sent.
    const { scene } = parsed.data;
    const sent = body as { scene: object; manifest: object };
    try {
      return await this.files.prompt(join(this.settings.jobsDir, ".prompt"), { scene: sent.scene, manifest: sent.manifest, cast: castFor(scene, registry, this.settings.repoRoot), recipe: recipe.args });
    } catch (error) {
      if (error instanceof Rejection) throw error;
      throw new Rejection(422, `프롬프트를 쓰지 못했습니다: ${error instanceof Error ? error.message.split("\n").pop() : ""}`);
    }
  }

  /** The text of the kept clip: the runner's record, or `api_render.py`'s. An edit keeps the record of what it regenerated. */
  private async promptOf(folder: string, job: H3Job): Promise<string | undefined> {
    const file = job.backend === "h3" ? `${job.shotId}-h3-${job.recipe}-s${job.seed}.json` : job.edit ? "regenerated.json" : "clip.json";
    try {
      return z.object({ prompt: z.string() }).parse(JSON.parse(await readFile(join(folder, file), "utf8"))).prompt;
    } catch {
      return undefined;
    }
  }

  /** Why no job of `backend` can run here, or undefined when one can. */
  async unavailable(backend: LabBackend = DEFAULT_LAB_BACKEND): Promise<string | undefined> {
    if (backend !== "h3") {
      const key = backend === "muse-video-2" ? this.settings.apiKeys.meta : this.settings.apiKeys.fal;
      if (!key) return `랩 에디터에 ${backend === "muse-video-2" ? "META_API_KEY" : "FAL_KEY"}가 없어 ${labelOf(backend)}를 쓸 수 없습니다.`;
      try {
        await readJsonFile(this.settings.castRegistry, registrySchema, "캐스트 목록");
      } catch (error) {
        return error instanceof Error ? error.message : "캐스트 목록을 읽지 못했습니다.";
      }
      return undefined;
    }
    const { python, comfyDir, recipe, castRegistry } = this.settings;
    if (!python || !comfyDir) return "랩 에디터에 H3_PYTHON과 H3_COMFY_DIR이 설정되지 않아 H3를 돌릴 수 없습니다. h3_setup.md를 보세요.";
    if (!existsSync(join(comfyDir, "main.py"))) return `H3_COMFY_DIR(${comfyDir})에 ComfyUI가 없습니다.`;
    if (isAbsolute(python) && !existsSync(python)) return `H3_PYTHON(${python})이 없습니다.`;
    try {
      await readJsonFile(recipe, recipeSchema, "생성 레시피");
      await readJsonFile(castRegistry, registrySchema, "캐스트 목록");
    } catch (error) {
      return error instanceof Error ? error.message : "생성 레시피를 읽지 못했습니다.";
    }
    return undefined;
  }

  /** The H3 backend's availability at the top, as before backends existed, and every backend's in `backends`. */
  async availability(): Promise<H3Availability> {
    const backends: LabBackendAvailability[] = [];
    for (const id of labBackendSchema.options) {
      const reason = await this.unavailable(id);
      backends.push(reason ? { id, available: false, reason } : { id, available: true });
    }
    const h3 = backends[0];
    const review = this.settings.review;
    if (!h3.available) return { available: false, reason: h3.reason, backends, review };
    return { available: true, recipe: (await readJsonFile(this.settings.recipe, recipeSchema, "생성 레시피")).name, backends, review };
  }

  /** Reads the jobs a previous server left. One that was queued or running is over: its runner died with that server. */
  async restore(): Promise<void> {
    let folders: string[];
    try {
      folders = await readdir(this.settings.jobsDir);
    } catch {
      return;
    }
    for (const folder of folders) {
      let job: H3Job;
      try {
        // Parsed, so a job stored before backends existed reads as an H3 job.
        job = h3JobSchema.parse(JSON.parse(await readFile(join(this.settings.jobsDir, folder, "job.json"), "utf8")));
        // A job from before the prompt was kept still has it in its record.
        if (job.status === "succeeded" && job.prompt === undefined) job = { ...job, prompt: await this.promptOf(join(this.settings.jobsDir, folder), job) };
      } catch {
        continue;
      }
      if (job.status === "queued" || job.status === "running") {
        job = { ...job, status: "failed", message: RESTARTED, finishedAt: this.now().toISOString() };
        await this.save(job);
      }
      this.jobs.set(job.id, job);
    }
  }

  view(id: string): H3Job | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    if (job.status === "queued") {
      const ahead = [...this.jobs.values()].filter((other) => other.status === "running"
        || other.status === "queued" && other.createdAt < job.createdAt).length;
      return { ...job, ahead };
    }
    if (job.status === "running" && job.startedAt) {
      const minutes = Math.floor((this.now().getTime() - Date.parse(job.startedAt)) / 60_000);
      return { ...job, message: `랩의 ${labelOf(job.backend)}가 클립을 만드는 중 · ${minutes}분 경과 (${job.recipe}, 시드 ${job.seed})` };
    }
    return job;
  }

  list(): H3Job[] {
    return [...this.jobs.keys()].map((id) => this.view(id)!).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  clipPath(id: string): string | undefined {
    const job = this.jobs.get(id);
    return job?.status === "succeeded" ? join(this.settings.jobsDir, job.id, clipName(job)) : undefined;
  }

  /** Stores the uploaded bundle, checks it is the shot state `hash` names, resolves its cast and queues it. */
  async submit(
    body: AsyncIterable<Buffer>,
    query: { hash: string; seed: number; anchor?: string; backend?: LabBackend; review?: boolean },
  ): Promise<H3Job> {
    const backend = query.backend ?? DEFAULT_LAB_BACKEND;
    const reason = await this.unavailable(backend) ?? (query.review && !this.settings.review.available ? this.settings.review.reason : undefined);
    if (reason) throw new Rejection(503, reason);
    const created = this.now();
    const id = `h3-${created.toISOString().replace(/[^0-9]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
    const folder = join(this.settings.jobsDir, id);
    await mkdir(folder, { recursive: true });
    try {
      const upload = join(folder, "upload.tar");
      let bytes = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          done(bytes > H3_MAX_BUNDLE_BYTES ? new Rejection(413, "조건 번들이 8 GiB를 넘습니다.") : undefined, chunk);
        },
      });
      await pipeline(body, limit, createWriteStream(upload));
      const files = readTarFiles(upload, ["manifest.json", "scene.json"]);
      const manifestBytes = files.get("manifest.json");
      const sceneBytes = files.get("scene.json");
      if (!manifestBytes || !sceneBytes) throw new Rejection(400, "조건 번들에 manifest.json이나 scene.json이 없습니다.");
      const json = (bytes: Buffer) => {
        try {
          return JSON.parse(bytes.toString("utf8")) as unknown;
        } catch {
          throw new Rejection(400, "조건 번들의 JSON을 읽을 수 없습니다.");
        }
      };
      const manifest = manifestSchema.safeParse(json(manifestBytes));
      if (!manifest.success) throw new Rejection(400, "H3 Ref2VA 조건 번들이 아닙니다. 프레임 수와 스펙을 확인하세요.");
      if (manifest.data.generateHash !== query.hash) {
        throw new Rejection(409, "번들의 샷 상태가 요청한 샷과 다릅니다. 다시 생성하세요.");
      }
      const scene = sceneSchema.safeParse(json(sceneBytes));
      if (!scene.success) throw new Rejection(400, "조건 번들의 scene.json을 읽을 수 없습니다.");
      const registry = await readJsonFile(this.settings.castRegistry, registrySchema, "캐스트 목록");
      // An API backend has no recipe file: its name is the recipe, and it takes no runner arguments.
      const recipe = backend === "h3" ? await readJsonFile(this.settings.recipe, recipeSchema, "생성 레시피") : { name: backend.replace(/[^A-Za-z0-9]/g, ""), args: [] };
      const cast = castFor(scene.data, registry, this.settings.repoRoot);
      const edit = query.anchor ? this.editOf(query.anchor, manifest.data.shotId, { shot: shotOf(sceneBytes, "조건 번들"), brief: briefOf(json(manifestBytes)) }, backend) : undefined;
      const scenes = sceneHashOf(sceneBytes);
      const job: H3Job = {
        id, shotId: manifest.data.shotId, generateHash: manifest.data.generateHash, ...(scenes ? { sceneHash: scenes } : {}), backend, recipe: recipe.name, seed: query.seed,
        status: "queued", message: edit ? "바뀐 곳만 다시 만드는 작업이 랩 대기열에 들어갔습니다." : "랩 대기열에 들어갔습니다.",
        createdAt: created.toISOString(), ...(edit ? { edit } : {}),
        ...(query.review ? { review: { attempts: this.settings.review.attempts } } : {}),
      };
      // h3_queue.py finds a shot's bundle by this name.
      await rename(upload, join(folder, bundleName(job.shotId)));
      await writeFile(join(folder, "cast.json"), JSON.stringify(cast, null, 1));
      await writeFile(join(folder, "queue.json"), JSON.stringify({
        note: `Generate video from the editor, ${job.createdAt}. One clip of the bundle in this folder.`,
        recipes: { [recipe.name]: { cast: join(folder, "cast.json"), args: recipe.args } },
        runs: [{ recipe: recipe.name, shot: job.shotId, seeds: [job.seed] }],
      }, null, 1));
      this.jobs.set(id, job);
      await this.save(job);
      void this.pump();
      return this.view(id)!;
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  /** What to regenerate since the anchor job. Refuses an anchor that has no clip, is another shot's, or shares no pixels. */
  private editOf(anchorId: string, shotId: string, now: { shot: Shot; brief?: Brief }, backend: LabBackend): NonNullable<H3Job["edit"]> {
    const anchor = this.jobs.get(anchorId);
    if (!anchor || anchor.status !== "succeeded") throw new Rejection(404, "앵커로 삼을 클립이 랩에 없습니다. 전체를 다시 생성하세요.");
    if (anchor.shotId !== shotId) throw new Rejection(409, "다른 샷의 클립은 앵커로 쓸 수 없습니다.");
    const anchorBundle = join(this.settings.jobsDir, anchor.id, bundleName(anchor.shotId));
    if (!existsSync(anchorBundle) || !existsSync(join(this.settings.jobsDir, anchor.id, clipName(anchor)))) {
      throw new Rejection(404, "앵커 작업의 번들이나 클립이 랩에 남아 있지 않습니다. 전체를 다시 생성하세요.");
    }
    const made = readTarFiles(anchorBundle, ["scene.json", "manifest.json"]);
    const scope = editScope(shotOf(made.get("scene.json"), "앵커 번들"), now.shot, { anchor: briefOf(JSON.parse(made.get("manifest.json")!.toString("utf8"))), now: now.brief });
    if (scope.kind === "none") throw new Rejection(409, "앵커 클립 이후 화면에 보이는 것이 바뀌지 않았습니다.");
    if (scope.kind === "whole") throw new Rejection(409, `${scope.reason} 바뀐 곳만 다시 만들 수 없으니 전체를 다시 생성하세요.`);
    // A backend that takes no mask regenerates the whole shot, and only the region is pasted on the anchor.
    return { anchorJobId: anchor.id, edited: scope.edited, path: LAB_BACKENDS[backend].masks ? scope.path : "paste" };
  }

  async cancel(id: string): Promise<H3Job | undefined> {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    if (job.status === "queued") {
      await this.finish(job, "cancelled", "생성을 취소했습니다.");
    } else if (job.status === "running" && this.running?.id === id) {
      this.running.cancelled = true;
      this.running.runner.stop();
    }
    return this.view(id);
  }

  private async save(job: H3Job) {
    this.jobs.set(job.id, job);
    await writeFile(join(this.settings.jobsDir, job.id, "job.json"), JSON.stringify(job, null, 1));
  }

  private async finish(job: H3Job, status: H3Job["status"], message: string, patch: Pick<H3Job, "edit" | "review" | "prompt"> = {}) {
    const clipUri = status === "succeeded" ? h3ClipUri(job.id) : undefined;
    await this.save({ ...job, ...patch, status, message, finishedAt: this.now().toISOString(), ...(clipUri ? { clipUri } : {}) });
  }

  /** The command of a job, inside `clip_review.py loop` when the job is reviewed. */
  private command(job: H3Job, folder: string): { python: string; args: string[] } {
    const generate = this.generator(job, folder);
    if (!job.review) return generate;
    const run = `${job.shotId}-h3-${job.recipe}-s${job.seed}`;
    // Files a retry must make again: `h3_queue.py` skips a clip whose record exists, and an edit's receipt is per attempt.
    const keep = job.edit
      ? [LOCALITY, ...(job.backend === "h3" ? [`${run}.mp4`, `${run}.json`] : ["regenerated.json"])]
      : [job.backend === "h3" ? `${run}.json` : "clip.json"];
    const names = job.edit?.edited.map((item) => item.name || item.subjectId) ?? [];
    return { python: this.settings.apiPython ?? (process.platform === "win32" ? "python" : "python3"), args: [
      join(this.settings.repoRoot, "apps/editor/scripts", "clip_review.py"), "loop",
      "--bundle", join(folder, bundleName(job.shotId)), "--clip", join(folder, clipName(job)), "--cast", join(folder, "cast.json"),
      "--out", join(folder, REVIEW), "--attempts", String(job.review.attempts),
      ...(job.edit ? ["--edited", names.join(","), "--mask", join(folder, "mask.mp4")] : []),
      ...keep.flatMap((file) => ["--keep", join(folder, file)]),
      "--", generate.python, ...generate.args,
    ] };
  }

  /** The generator of a job: `h3_queue.py generate` or `api_render.py`, or `edit_job.py` around them for an edit. */
  private generator(job: H3Job, folder: string): { python: string; args: string[] } {
    const { comfyDir, models, comfyServer, repoRoot, jobsDir, python, apiPython } = this.settings;
    const script = (name: string) => join(repoRoot, "apps/editor/scripts", name);
    const api = job.backend !== "h3";
    const runtime = api
      ? ["--render", "api", "--backend", job.backend]
      : ["--comfy-dir", comfyDir!, ...(models.length ? ["--models", ...models] : []), ...(comfyServer ? ["--server", comfyServer] : [])];
    const interpreter = api ? apiPython ?? (process.platform === "win32" ? "python" : "python3") : python!;
    if (!job.edit) {
      if (api) {
        return { python: interpreter, args: [script("api_render.py"), "--backend", job.backend, "--bundle", join(folder, bundleName(job.shotId)),
          "--cast", join(folder, "cast.json"), "--out", join(folder, API_CLIP), "--seed", String(job.seed)] };
      }
      return { python: interpreter, args: [script("h3_queue.py"), "generate", join(folder, "queue.json"), "--bundles", folder, "--runs", folder, ...runtime] };
    }
    const anchor = this.jobs.get(job.edit.anchorJobId)!;
    const anchorFolder = join(jobsDir, anchor.id);
    return { python: interpreter, args: [
      script("edit_job.py"), "--queue", join(folder, "queue.json"), "--folder", folder,
      "--anchor-bundle", join(anchorFolder, bundleName(anchor.shotId)), "--anchor-clip", join(anchorFolder, clipName(anchor)),
      "--instances", job.edit.edited.map((item) => item.subjectId).join(","), "--path", job.edit.path, ...runtime,
    ] };
  }

  /** The summary of what `clip_review.py loop` wrote: the kept attempt's verdict, failed checks and defects. */
  private async reviewOf(folder: string, review: ProxyReview): Promise<ProxyReview> {
    const unread = { ...review, verdict: null, error: `검토 기록(${REVIEW})을 읽지 못했습니다.` };
    let record: z.infer<typeof reviewRecordSchema>;
    try {
      const parsed = reviewRecordSchema.safeParse(JSON.parse(await readFile(join(folder, REVIEW), "utf8")));
      if (!parsed.success) return unread;
      record = parsed.data;
    } catch {
      return unread;
    }
    const kept = record.attempts.find((attempt) => attempt.attempt === record.kept);
    const checks = Object.entries(kept?.review?.checks ?? {});
    return {
      attempts: review.attempts, verdict: record.verdict, kept: record.kept, tried: record.attempts.length, model: record.model,
      failing: checks.filter(([, value]) => value === "REWORK").map(([name]) => name),
      defects: (kept?.review?.defects ?? []).map((defect, index) => {
        const note = kept?.notes?.find((item) => item.defect === index);
        return {
          subject: defect.subject, check: defect.check, errorType: defect.error_type, seconds: defect.video_frame / record.fps, reason: defect.reason,
          ...(defect.about ? { about: defect.about } : {}),
          ...(note ? { note: { en: note.en, ko: note.ko, ...(note.look ? { look: note.look } : {}) } } : {}),
        };
      }),
      ...(record.error ? { error: record.error } : {}),
    };
  }

  /** The edit-locality receipt `edit_job.py` wrote, or undefined when it is missing or malformed. */
  private async locality(folder: string) {
    try {
      const parsed = editLocalitySchema.safeParse(JSON.parse(await readFile(join(folder, LOCALITY), "utf8")));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /** Runs queued jobs one after another, oldest first. `busy` is taken before any await, so one runner runs at a time. */
  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const next = [...this.jobs.values()].filter((job) => job.status === "queued").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
        if (!next) return;
        await this.run(next);
      }
    } finally {
      this.busy = false;
    }
  }

  private async run(next: H3Job): Promise<void> {
    const { gpu, repoRoot, jobsDir } = this.settings;
    const folder = join(jobsDir, next.id);
    const label = labelOf(next.backend);
    const started: H3Job = { ...next, status: "running", startedAt: this.now().toISOString(), message: `랩의 ${label}가 클립을 만드는 중…` };
    await this.save(started);
    const { python, args } = this.command(started, folder);
    const env = { ...process.env, ...this.settings.runnerEnv, ...(gpu ? { CUDA_VISIBLE_DEVICES: gpu } : {}) };
    let runner: Runner;
    try {
      runner = this.runner(python, args, { cwd: repoRoot, env, log: join(folder, "runner.log") });
    } catch (error) {
      console.error("[h3 jobs]", error instanceof Error ? error.message : error);
      await this.finish(started, "failed", `${label} 실행기를 시작하지 못했습니다. 랩 에디터 서버 로그를 확인하세요.`);
      return;
    }
    this.running = { id: started.id, runner, cancelled: false };
    const code = await runner.exited;
    const cancelled = this.running.cancelled;
    this.running = undefined;
    const log = started.backend === "h3" ? join(folder, `${started.recipe}.log`) : join(folder, "runner.log");
    if (cancelled) {
      await this.finish(started, "cancelled", "생성을 취소했습니다.");
    } else if (code === 0 && existsSync(join(folder, clipName(started)))) {
      const review = started.review ? await this.reviewOf(folder, started.review) : undefined;
      const reviewed = review ? ` ${proxyReviewLine(review)}.` : "";
      const prompt = await this.promptOf(folder, started);
      if (!started.edit) {
        await this.finish(started, "succeeded", `랩의 ${label}가 클립을 만들었습니다 (${started.recipe}, 시드 ${started.seed}).${reviewed}`, { review, prompt });
        return;
      }
      const locality = await this.locality(folder);
      if (!locality) {
        await this.finish(started, "failed", `랩이 합성한 클립의 보존 영수증(${LOCALITY})을 남기지 못했습니다. 랩의 ${join(folder, "runner.log")}을 보세요.`);
        return;
      }
      const edit = { ...started.edit, locality };
      await this.finish(started, "succeeded", `바뀐 곳만 다시 만들었습니다. ${editReceiptLine(edit)} (${started.recipe}, 시드 ${started.seed}).${reviewed}`, { edit, review, prompt });
    } else {
      console.error(`[h3 jobs] ${started.id} exited with ${code}. See ${join(folder, "runner.log")} and ${log}.`);
      await this.finish(started, "failed", `랩의 ${label}가 클립을 만들지 못했습니다. 랩의 ${log}을 보세요.`);
    }
  }
}

function reply(response: ServerResponse, code: number, body: object): void {
  if (response.destroyed) return;
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_JSON_BYTES) throw new Rejection(413, "요청이 너무 큽니다.");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new Rejection(400, "요청이 JSON이 아닙니다.");
  }
};
/** A shot with a long face track and its people's joints at a few frames a second. */
const MAX_JSON_BYTES = 32 * 1024 ** 2;

/** Serves the clip, with byte ranges so a video element can seek. */
function sendClip(request: IncomingMessage, response: ServerResponse, path: string) {
  const size = statSync(path).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  let start = 0;
  let end = size - 1;
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      response.writeHead(416, { "Content-Range": `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, { "Content-Type": "video/mp4", "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
  } else {
    response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": size, "Accept-Ranges": "bytes" });
  }
  createReadStream(path, { start, end }).pipe(response);
}

const JOB_PATH = new RegExp(`^${H3_JOBS_ENDPOINT}/(h3-[a-z0-9-]+)(/clip\\.mp4)?$`);
const FILE_PATH = new RegExp(`^${H3_JOBS_ENDPOINT}/(h3-[a-z0-9-]+)/(proxy\\.mp4|review|finish(?:/([a-f0-9]{12})/master\\.mp4)?)$`);

export function h3JobsHandler(queue: H3JobQueue) {
  return async (request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://editor");
    const path = url.pathname;
    if (path !== H3_JOBS_ENDPOINT && !path.startsWith(`${H3_JOBS_ENDPOINT}/`)) return next();
    try {
      if (path === H3_JOBS_ENDPOINT && request.method === "GET") {
        return reply(response, 200, { ...(await queue.availability()), jobs: queue.list() });
      }
      const origin = request.headers.origin;
      const crossSite = request.headers["sec-fetch-site"] === "cross-site"
        || Boolean(origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`);
      if (path === H3_JOBS_ENDPOINT && request.method === "POST") {
        if (crossSite) return reply(response, 403, { error: "에디터에서 생성 요청을 보내세요." });
        if (request.headers["content-type"] !== "application/x-tar") return reply(response, 415, { error: "조건 번들(tar)을 보내세요." });
        if (Number(request.headers["content-length"]) > H3_MAX_BUNDLE_BYTES) return reply(response, 413, { error: "조건 번들이 8 GiB를 넘습니다." });
        const hash = url.searchParams.get("hash");
        const seed = Number(url.searchParams.get("seed") ?? "0");
        const anchor = url.searchParams.get("anchor") ?? undefined;
        const backend = labBackendSchema.safeParse(url.searchParams.get("backend") ?? DEFAULT_LAB_BACKEND);
        if (!backend.success) return reply(response, 400, { error: `모르는 백엔드입니다. ${labBackendSchema.options.join(", ")} 중에서 고르세요.` });
        if (!hash || !Number.isInteger(seed) || seed < 0) return reply(response, 400, { error: "hash와 seed를 주세요." });
        if (anchor !== undefined && !/^h3-[a-z0-9-]+$/.test(anchor)) return reply(response, 400, { error: "앵커 작업 id가 맞지 않습니다." });
        const review = url.searchParams.get("review") === "1";
        return reply(response, 202, await queue.submit(request, { hash, seed, anchor, backend: backend.data, review }));
      }
      if (path === H3_PROMPT_ENDPOINT || FILE_PATH.test(path)) {
        if (request.method === "GET") {
          const [, id, name, key] = FILE_PATH.exec(path) ?? [];
          const file = name === "proxy.mp4" ? await queue.proxyPath(id) : key ? queue.masterPath(id, key) : undefined;
          return file && existsSync(file) ? sendClip(request, response, file) : reply(response, 404, { error: "파일이 없습니다." });
        }
        if (request.method !== "POST") return reply(response, 405, { error: "허용되지 않은 요청 방식입니다." });
        if (crossSite) return reply(response, 403, { error: "에디터에서 요청하세요." });
        if (path === H3_PROMPT_ENDPOINT) return reply(response, 200, await queue.promptSheet(await readBody(request)) as object);
        const [, id, name, key] = FILE_PATH.exec(path)!;
        if (name === "review") return reply(response, 200, await queue.review(id));
        if (name === "finish" && !key) return reply(response, 200, await queue.finishClip(id, await readBody(request)));
        return reply(response, 405, { error: "허용되지 않은 요청 방식입니다." });
      }
      const match = JOB_PATH.exec(path);
      if (!match) return reply(response, 404, { error: "없는 경로입니다." });
      const [, id, clip] = match;
      if (clip) {
        const file = request.method === "GET" ? queue.clipPath(id) : undefined;
        if (!file || !existsSync(file)) return reply(response, 404, { error: "클립이 없습니다." });
        return sendClip(request, response, file);
      }
      if (request.method === "GET") {
        const job = queue.view(id);
        return job ? reply(response, 200, job) : reply(response, 404, { error: "랩에 이 작업이 없습니다." });
      }
      if (request.method === "DELETE") {
        if (crossSite) return reply(response, 403, { error: "에디터에서 취소 요청을 보내세요." });
        const job = await queue.cancel(id);
        return job ? reply(response, 200, job) : reply(response, 404, { error: "랩에 이 작업이 없습니다." });
      }
      return reply(response, 405, { error: "허용되지 않은 요청 방식입니다." });
    } catch (error) {
      if (error instanceof Rejection) return reply(response, error.status, { error: error.message });
      console.error("[h3 jobs]", error instanceof Error ? error.message : error);
      return reply(response, 500, { error: "랩 작업을 처리하지 못했습니다. 랩 에디터 서버 로그를 확인하세요." });
    }
  };
}

/** Serves Generate video's jobs. An editor with MODEL_SERVER_URL forwards them to the lab instead. */
export function h3JobsPlugin(editorRoot: string, mode: string): Plugin {
  const repoRoot = resolve(editorRoot, "../..");
  const settings = h3Settings(repoRoot, { ...loadEnv(mode, repoRoot, ["H3_", "LAB_", "META_API_", "FAL_", "ANTHROPIC_"]), ...process.env });
  const queue = new H3JobQueue(settings);
  const ready = mkdir(settings.jobsDir, { recursive: true }).then(() => queue.restore()).catch((error: unknown) => {
    console.error("[h3 jobs]", error instanceof Error ? error.message : error);
  });
  const handler = h3JobsHandler(queue);
  const handle = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    void ready.then(() => handler(request, response, next));
  };
  return {
    name: "sceneforge-h3-jobs",
    configureServer(server) { server.middlewares.use(handle); },
    configurePreviewServer(server) { server.middlewares.use(handle); },
  };
}
