import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { loadEnv, type Connect, type Plugin } from "vite";
import { z } from "zod";
import { bodyTrackSchema } from "../src/domain/performance/take";
import { TAKE_BODY_ENDPOINT, takeBodyQuerySchema } from "../src/domain/performance/takeBodyRequest";
import { wslInvocation } from "./photoAvatarProvider";

/** A phone clip of a minute is a few hundred megabytes. GEM-X reads at most 60 seconds of it. */
const MAX_VIDEO_BYTES = 1_000_000_000;
/** A part of the body moves when a joint turns more than this from its usual rotation, and a third as far as the part that turns most. */
const MOVING_DEGREES = 12;
/** GEM-X took 169 seconds for 17 seconds of 1080p video on an RTX 5080, loading its 7 GB of weights each run. */
const READ_TIMEOUT_MS = 900_000;

function respond(response: ServerResponse, status: number, body: unknown): void {
  if (response.destroyed) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Stream the request body to `file`, hashing it on the way. Undefined when it is larger than `limit`. */
async function receive(request: IncomingMessage, file: string, limit: number): Promise<string | undefined> {
  const hash = createHash("sha256");
  let bytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.byteLength;
      if (bytes > limit) return done(new RangeError("too large"));
      hash.update(chunk);
      done(null, chunk);
    },
  });
  try {
    await pipeline(request, count, createWriteStream(file));
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
  return hash.digest("hex");
}

function run(command: string, argv: string[], cwd: string | undefined, signal: AbortSignal, log: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, argv, { cwd, signal, shell: false, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let tail = "";
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { tail = (tail + chunk).slice(-4_096); });
    let failure: Error | undefined;
    child.once("error", (error) => { failure = error; });
    child.on("close", (code, reason) => {
      if (failure) return reject(failure);
      if (code === 0) return resolve();
      log(tail);
      reject(new Error(`GEM-X exited with ${reason ?? code}.`));
    });
  });
}

/**
 * Read a performer's body from a video with GEM-X, for a take made from a file. GEMX_PYTHON is the Python of the GEM-X
 * checkout's venv, usually inside WSL (`\\wsl.localhost\<distro>\home\<user>\gem-x\.venv\bin\python`). One video is
 * read at a time; a result is kept by the video's hash, the stretch read and the reader script, so asking again returns it at once.
 */
export function takeBodyPlugin(editorRoot: string, mode: string): Plugin {
  const repoRoot = join(editorRoot, "../..");
  const python = loadEnv(mode, repoRoot, "GEMX_").GEMX_PYTHON?.trim();
  const script = join(editorRoot, "scripts", "gemx_take.py");
  const skeleton = join(editorRoot, "public", "motions", "eval-wave.json");
  const uploads = join(repoRoot, ".local", "takes", "uploads");
  const bodies = join(repoRoot, ".local", "takes", "bodies");
  let busy = false;

  const read = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const [pathname, search = ""] = (request.url ?? "").split("?", 2);
    if (pathname !== TAKE_BODY_ENDPOINT) return next();
    if (request.method !== "POST") return respond(response, 405, { error: "POST로 영상을 보내세요." });
    if (request.headers["sec-fetch-site"] && request.headers["sec-fetch-site"] !== "same-origin") {
      return respond(response, 403, { error: "SceneForge에서 영상을 보내세요." });
    }
    if (!/^video\//i.test(request.headers["content-type"] ?? "")) return respond(response, 415, { error: "영상 파일을 보내세요." });
    const query = takeBodyQuerySchema.safeParse(Object.fromEntries(new URLSearchParams(search)));
    if (!query.success) return respond(response, 400, { error: "읽을 구간은 0.5초에서 60초 사이, 몸은 전신이나 상체여야 합니다." });
    if (!python) return respond(response, 503, { error: "GEM-X가 없습니다. .env.local에 GEMX_PYTHON을 설정하세요." });
    if (busy) return respond(response, 409, { error: "다른 영상의 몸을 읽고 있습니다. 끝난 뒤에 다시 하세요." });
    busy = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    const cancel = () => controller.abort();
    const job = join(uploads, `.job-${randomUUID()}`);
    try {
      await mkdir(job, { recursive: true });
      await mkdir(bodies, { recursive: true });
      const upload = join(job, "video");
      const hash = await receive(request, upload, MAX_VIDEO_BYTES);
      if (!hash) return respond(response, 413, { error: "영상이 1 GB를 넘습니다." });
      response.once("close", cancel);
      const { covers, start, duration, parts } = query.data;
      const reader = createHash("sha256").update(await readFile(script)).digest("hex");
      const key = createHash("sha256").update(JSON.stringify([hash, covers, start, duration, parts, reader])).digest("hex");
      const kept = join(bodies, `${key}.json`);
      let payload = await readFile(kept).catch(() => undefined);
      if (!payload) {
        const out = join(job, "body.json");
        const args = [script, "read", upload, "--start", String(start), "--duration", String(duration), "--covers", covers,
          "--skeleton", skeleton, "--work", job, "--out", out, ...(parts === "moving" ? ["--moving-only", String(MOVING_DEGREES)] : [])];
        const { command, argv, inWsl } = wslInvocation(python, args, repoRoot);
        await run(command, argv, inWsl ? undefined : repoRoot, controller.signal, (tail) => console.error("GEM-X failed:", tail));
        payload = await readFile(out);
        await rename(out, kept);
      }
      const body = bodyTrackSchema.parse(JSON.parse(payload.toString("utf8")));
      respond(response, 200, { body, videoSha256: hash });
    } catch (error) {
      const message = error instanceof z.ZodError ? "GEM-X가 낸 몸 트랙의 모양이 맞지 않습니다." : undefined;
      console.error("Take body read failed", error instanceof Error ? error.message : error);
      respond(response, controller.signal.aborted ? 504 : 500, {
        error: controller.signal.aborted ? "몸 읽기가 취소되었거나 시간을 넘겼습니다." : message ?? "GEM-X가 이 영상에서 몸을 읽지 못했습니다. 사람이 한 명 보이는 영상인지 확인하세요.",
      });
    } finally {
      clearTimeout(timeout);
      response.off("close", cancel);
      await rm(job, { recursive: true, force: true }).catch(() => console.error("Could not clean up the take body work folder."));
      busy = false;
    }
  };

  const register = (middlewares: Connect.Server) => { middlewares.use(read); };
  return {
    name: "sceneforge-take-body",
    configureServer(server) { register(server.middlewares); },
    configurePreviewServer(server) { register(server.middlewares); },
  };
}
