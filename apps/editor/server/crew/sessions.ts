import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { loadEnv, type Plugin } from "vite";
import { CREW_SESSIONS_ENDPOINT, sessionRequestSchema, sessionSchema, type CrewAvailability, type CrewSession, type SessionRequest } from "../../src/domain/crew/session";
import { addUsage, ApiMind, CodeMind, CREW_MODEL, CrewError, type Mind } from "./claude";
import { holdRoom, type Floor } from "./room";
import { proposeShots } from "./shots";
import { readGrade, readWriting } from "./writing";

/** The crew's sessions. Each runs on its own and is kept as a file, so what was said survives a reload. */
export class CrewSessions {
  private readonly sessions = new Map<string, CrewSession>();
  private readonly running = new Map<string, AbortController>();

  constructor(private readonly dir: string, private readonly mind: Mind | undefined, private readonly reason?: string) {}

  availability(): CrewAvailability {
    return this.mind ? { available: true, model: this.mind.model, via: this.mind.via } : { available: false, reason: this.reason };
  }

  async restore(): Promise<void> {
    for (const file of await readdir(this.dir).catch(() => [] as string[])) {
      if (!/^crew-[a-z0-9-]+\.json$/.test(file)) continue;
      try {
        const session = sessionSchema.parse(JSON.parse(await readFile(join(this.dir, file), "utf8")));
        this.sessions.set(session.id, session.status === "running" ? { ...session, status: "failed", message: "에디터 서버가 다시 시작되어 멈췄습니다." } : session);
      } catch {
        // A session from another version of the room is not shown.
      }
    }
  }

  get(id: string) { return this.sessions.get(id); }

  list(shotId: string): CrewSession[] {
    return [...this.sessions.values()].filter((session) => session.shotId === shotId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12);
  }

  cancel(id: string): CrewSession | undefined {
    this.running.get(id)?.abort();
    return this.sessions.get(id);
  }

  start(request: SessionRequest): CrewSession {
    const mind = this.mind;
    if (!mind) throw new CrewError(this.reason ?? "Claude를 쓸 수 없습니다.");
    const created = new Date().toISOString();
    const id = `crew-${request.kind}-${created.replace(/[^0-9]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
    let session: CrewSession = {
      id, kind: request.kind, shotId: request.shot.shotId, status: "running", message: "팀이 자리에 앉는 중", said: [], createdAt: created,
      usage: { calls: 0, inputTokens: 0, outputTokens: 0 },
    };
    const put = (patch: Partial<CrewSession>) => {
      session = { ...session, ...patch } as CrewSession;
      this.sessions.set(id, session);
    };
    put({});
    const stop = new AbortController();
    this.running.set(id, stop);
    const floor: Floor = {
      mind, signal: stop.signal,
      spent: (usage) => put({ usage: addUsage(session.usage, usage) }),
      stage: (message) => put({ message }),
      say: (message) => put({ said: [...session.said, { id: `m${session.said.length + 1}`, ...message }] }),
    };
    const work = async (): Promise<CrewSession["result"]> => {
      if (request.kind === "shots") return proposeShots(request.shot, request.mood, floor, join(this.dir, "research"));
      if (request.kind === "writing") {
        const { conflicts, ...result } = await readWriting(request.shot, floor);
        return { ...result, conflicts: conflicts.map(({ order, ...conflict }) => ({ ...conflict, ...(order ? { order: { ...order, id: `${id}-${order.id}` } } : {}) })) };
      }
      if (request.kind === "grade") return readGrade(request.shot, request.choices, floor);
      const result = await holdRoom(request.shot, floor, { said: request.said, keep: request.keep });
      // Ids of two meetings on one shot must not meet.
      return { ...result, choices: result.choices.map((choice) => ({ ...choice, id: `${id}-${choice.id}` })), orders: result.orders.map((order) => ({ ...order, id: `${id}-${order.id}` })) };
    };
    void work().then(
      // A result the browser cannot read would hang the room, so it fails here with the others.
      (result) => put(sessionSchema.parse({ ...session, status: "succeeded", message: "끝났습니다.", result })),
    ).catch(
      (error: unknown) => {
        if (stop.signal.aborted) return put({ status: "cancelled", message: "멈췄습니다." });
        if (!(error instanceof CrewError) || error.detail) console.error("[crew]", error);
        put({ status: "failed", message: error instanceof CrewError ? error.message : "팀이 답하지 못했습니다. 에디터 서버 로그를 확인하세요." });
      },
    ).then(async () => {
      stop.abort();
      this.running.delete(id);
      put({ finishedAt: new Date().toISOString() });
      await mkdir(this.dir, { recursive: true });
      await writeFile(join(this.dir, `${id}.json`), JSON.stringify(session, null, 1));
    }).catch((error: unknown) => console.error("[crew]", error));
    return session;
  }
}

const MAX_BODY = 16 * 1024 ** 2;

export const readJson = async (request: IncomingMessage, limit = MAX_BODY): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new CrewError("요청이 너무 큽니다.");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
};

function reply(response: ServerResponse, code: number, body: object): void {
  if (response.destroyed) return;
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

export function crewHandler(sessions: CrewSessions) {
  return async (request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://editor");
    if (url.pathname !== CREW_SESSIONS_ENDPOINT && !url.pathname.startsWith(`${CREW_SESSIONS_ENDPOINT}/`)) return next();
    const id = url.pathname.slice(CREW_SESSIONS_ENDPOINT.length + 1);
    try {
      if (request.method === "GET") {
        if (!id) return reply(response, 200, { ...sessions.availability(), sessions: sessions.list(url.searchParams.get("shot") ?? "") });
        const session = sessions.get(id);
        return session ? reply(response, 200, session) : reply(response, 404, { error: "그 회의가 없습니다." });
      }
      // A session spends the owner's Claude usage, so only the editor's own page may start or stop one.
      const origin = request.headers.origin;
      if (request.headers["sec-fetch-site"] === "cross-site" || (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`)) {
        return reply(response, 403, { error: "에디터에서 요청하세요." });
      }
      if (request.method === "POST" && !id) {
        const parsed = sessionRequestSchema.safeParse(await readJson(request));
        if (!parsed.success) return reply(response, 400, { error: `요청의 형식이 맞지 않습니다: ${parsed.error.issues[0]?.path.join(".")}` });
        if (!sessions.availability().available) return reply(response, 503, { error: sessions.availability().reason });
        return reply(response, 202, sessions.start(parsed.data));
      }
      if (request.method === "DELETE" && id) {
        const session = sessions.cancel(id);
        return session ? reply(response, 200, session) : reply(response, 404, { error: "그 회의가 없습니다." });
      }
      return reply(response, 405, { error: "허용되지 않은 요청 방식입니다." });
    } catch (error) {
      if (error instanceof CrewError || error instanceof SyntaxError) return reply(response, 400, { error: error instanceof CrewError ? error.message : "요청이 JSON이 아닙니다." });
      console.error("[crew]", error);
      return reply(response, 500, { error: "회의를 열지 못했습니다. 에디터 서버 로그를 확인하세요." });
    }
  };
}

/** Claude as this server may use it: an API credential first, else Claude Code when `LAB_CLAUDE=code` asks for it. */
export const mindHere = (env: Record<string, string | undefined>): { mind?: Mind; reason?: string } => {
  const model = env.LAB_CREW_MODEL?.trim() || CREW_MODEL;
  if (env.LAB_CLAUDE?.trim() === "code") return { mind: new CodeMind(model) };
  if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim() || env.LAB_CLAUDE?.trim() === "api") {
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]) if (env[key]?.trim()) process.env[key] ??= env[key];
    return { mind: new ApiMind(model) };
  }
  return { reason: "제작팀을 부르려면 .env.local에 ANTHROPIC_API_KEY를 넣거나, 이 컴퓨터의 Claude Code를 쓰도록 LAB_CLAUDE=code를 주세요." };
};

export function crewPlugin(editorRoot: string, mode: string): Plugin {
  const repoRoot = resolve(editorRoot, "../..");
  const env = { ...loadEnv(mode, repoRoot, ["LAB_", "ANTHROPIC_", "CREW_"]), ...process.env };
  const { mind, reason } = mindHere(env);
  const sessions = new CrewSessions(resolve(repoRoot, env.CREW_DIR?.trim() || ".local/crew"), mind, reason);
  const ready = sessions.restore();
  const handler = crewHandler(sessions);
  const handle = (request: IncomingMessage, response: ServerResponse, next: () => void) => { void ready.then(() => handler(request, response, next)); };
  return { name: "sceneforge-crew", configureServer(server) { server.middlewares.use(handle); }, configurePreviewServer(server) { server.middlewares.use(handle); } };
}
