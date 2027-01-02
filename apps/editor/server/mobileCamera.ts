import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { mobileCameraSessionSchema } from "../src/domain/shot/mobileSession";
import {
  MOBILE_AUDIO_MAX_BYTES,
  MOBILE_CAMERA_API,
  MOBILE_TAKE_MAX_BYTES,
  mobilePairRequestSchema,
  mobileTakeIdSchema,
  phoneStatusSchema,
  sessionPlanSchema,
  takeUploadSchema,
  type Cue,
  type EditorSessionView,
  type HeldTake,
  type MobileLinkStage,
  type MobilePair,
  type MobilePairSettings,
  type PhoneSessionView,
  type PhoneStatus,
  type Slate,
  type TakeReceipt,
} from "../src/domain/shot/mobileCaptureProtocol";
import { createMobileCameraRelay } from "./mobileCameraRelay";

type Held = { take: HeldTake; audio?: { bytes: Buffer; mime: string } };

/**
 * One phone session. The server owns it and its take queue.
 * A take leaves `takes` only when the editor acknowledges it, and its id then stays in `received`.
 */
type Session = {
  code: string;
  editorKey: string;
  settings: MobilePairSettings;
  slate?: Slate;
  cue?: Cue;
  phone?: { status: PhoneStatus; at: number };
  relay: "up" | "lost";
  takes: Map<string, Held>;
  received: Set<string>;
  teardown: AbortController;
  idle?: NodeJS.Timeout;
};

const IDLE_MS = 30 * 60_000;
const MAX_HELD_TAKES = 16;
const route = new RegExp(`^${MOBILE_CAMERA_API}/(take|session|status|pair)(?:/(.+))?$`);
const bearer = (request: IncomingMessage) => request.headers.authorization?.match(/^Bearer ([a-f0-9]{32})(?:\.([a-f0-9]{32}))?$/);
const fromLocalEditor = (request: IncomingMessage) => {
  const address = request.socket.remoteAddress;
  return (address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1")
    && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? "");
};
const isJson = (request: IncomingMessage) => request.headers["content-type"]?.split(";")[0] === "application/json";

const send = (response: ServerResponse, status: number, body?: unknown) => {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(body === undefined ? undefined : JSON.stringify(body));
};

async function readBytes(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) {
      request.resume();
      throw new RangeError("Camera take is too large.");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
const readJson = async (request: IncomingMessage, limit = MOBILE_TAKE_MAX_BYTES): Promise<unknown> =>
  JSON.parse((await readBytes(request, limit)).toString("utf8"));

const complete = (held: Held) => !held.take.audio || Boolean(held.audio);
const phoneView = (session: Session): PhoneSessionView => ({ settings: session.settings, slate: session.slate, cue: session.cue });
const receipt = (session: Session, takeId: string): TakeReceipt | undefined =>
  session.received.has(takeId) ? { takeId, state: "received" }
    : session.takes.has(takeId) ? { takeId, state: "held" }
    : undefined;

export const mobileCameraPlugin = (root: string): Plugin => {
  const sessions = new Map<string, Session>();
  const openRelay = createMobileCameraRelay(root);
  const closeSession = (code: string, flush = false) => {
    const session = sessions.get(code);
    if (!session) return;
    sessions.delete(code);
    clearTimeout(session.idle);
    // Let a phone request that is already answered reach the phone before the tunnel goes.
    if (flush) setTimeout(() => session.teardown.abort(), 1000).unref();
    else session.teardown.abort();
  };
  const closeSessions = () => {
    for (const code of sessions.keys()) closeSession(code);
  };
  // Expiry closes an idle session only. One that still holds an unacknowledged take waits for the editor.
  const touch = (session: Session) => {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      if (sessions.get(session.code) !== session) return;
      if (session.takes.size > 0) touch(session);
      else closeSession(session.code);
    }, IDLE_MS).unref();
  };
  const alive = (session: Session) => sessions.get(session.code) === session;

  const holdTake = (session: Session, takeId: string, take: HeldTake): boolean => {
    if (session.received.has(takeId) || session.takes.has(takeId)) return true;
    if (session.takes.size >= MAX_HELD_TAKES) return false;
    session.takes.set(takeId, { take });
    return true;
  };

  const handlePhone = async (request: IncomingMessage, response: ServerResponse, expectedCode?: string) => {
    const match = request.url?.split("?")[0].match(route);
    const auth = bearer(request);
    const code = auth?.[1];
    const session = match && match[1] !== "pair" && code && !auth?.[2] && (!expectedCode || expectedCode === code) ? sessions.get(code) : undefined;
    if (!match || !session) return send(response, 404);
    touch(session);
    const [, resource, rest] = match;
    if (resource === "session" && !rest && request.method === "GET") return send(response, 200, phoneView(session));
    if (resource === "status" && !rest && request.method === "POST") {
      if (!isJson(request)) return send(response, 415);
      const status = phoneStatusSchema.safeParse(await readJson(request, 16 * 1024));
      if (!status.success) return send(response, 400);
      if (!alive(session)) return send(response, 404);
      session.phone = { status: status.data, at: Date.now() };
      return send(response, 200, phoneView(session));
    }
    if (resource !== "take") return send(response, 404);
    if (!rest) {
      // The iOS app reads the shot clock here and posts a bare session. Its 204 means the server holds the take.
      if (request.method === "GET") return send(response, 200, session.settings);
      if (request.method !== "POST") return send(response, 405);
      if (!isJson(request)) return send(response, 415);
      const body = await readBytes(request, MOBILE_TAKE_MAX_BYTES);
      const value: unknown = JSON.parse(body.toString("utf8"));
      const upload = takeUploadSchema.safeParse(value);
      const legacy = upload.success ? undefined : mobileCameraSessionSchema.safeParse(value);
      if (!upload.success && !legacy?.success) return send(response, 400);
      if (!alive(session)) return send(response, 404);
      if (upload.success) {
        if (!holdTake(session, upload.data.takeId, upload.data)) return send(response, 429);
        return send(response, 200, receipt(session, upload.data.takeId));
      }
      // Same bytes, same id: a resend of a legacy take is not a second take.
      const takeId = createHash("sha256").update(body).digest("hex").slice(0, 32);
      if (legacy?.success && !holdTake(session, takeId, { takeId, session: legacy.data })) return send(response, 429);
      return send(response, 204);
    }
    const [takeId, part, extra] = rest.split("/");
    if (!mobileTakeIdSchema.safeParse(takeId).success || extra !== undefined || (part !== undefined && part !== "audio")) return send(response, 404);
    if (!part) {
      if (request.method !== "GET") return send(response, 405);
      const known = receipt(session, takeId);
      return known ? send(response, 200, known) : send(response, 409);
    }
    if (request.method !== "PUT") return send(response, 405);
    const held = session.takes.get(takeId);
    if (!held) return session.received.has(takeId) ? send(response, 200, receipt(session, takeId)) : send(response, 409);
    const mime = request.headers["content-type"];
    if (!held.take.audio || !mime?.startsWith("audio/")) return send(response, 415);
    const bytes = await readBytes(request, MOBILE_AUDIO_MAX_BYTES);
    if (!alive(session)) return send(response, 404);
    if (session.takes.get(takeId) === held) held.audio ??= { bytes, mime };
    return send(response, 200, receipt(session, takeId));
  };

  const createPair = async (request: IncomingMessage, response: ServerResponse) => {
    if (!isJson(request)) return send(response, 415);
    const parsed = mobilePairRequestSchema.safeParse(await readJson(request));
    if (!parsed.success) return send(response, 400);
    if (sessions.size >= 8) return send(response, 429);
    const { transport, ...settings } = parsed.data;
    if (transport === "qr" && !fromLocalEditor(request)) {
      return send(response, 403, { message: "Open the editor on localhost to start QR pairing." });
    }
    const code = randomBytes(16).toString("hex");
    const editorKey = randomBytes(16).toString("hex");
    const session: Session = { code, editorKey, settings, relay: "up", takes: new Map(), received: new Set(), teardown: new AbortController() };
    sessions.set(code, session);
    touch(session);
    // Progress lines, then the pair or an error, so the editor can show each linking stage.
    response.writeHead(201, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    const line = (value: unknown) => { if (!response.destroyed) response.write(`${JSON.stringify(value)}\n`); };
    const disconnected = () => closeSession(code);
    response.once("close", disconnected);
    try {
      const base = { code, editorKey, settings };
      const issued: MobilePair = transport === "qr"
        ? {
            ...base, transport,
            phoneOrigin: await openRelay((req, res) => void handlePhone(req, res, code).catch(() => {
              if (!res.headersSent) send(res, 400);
            }), session.teardown.signal, {
              onStage: (stage: MobileLinkStage) => line({ stage }),
              // The tunnel is gone, but the session and the takes it holds stay for the editor on localhost.
              onDisconnect: () => { session.relay = "lost"; },
            }),
          }
        : { ...base, transport };
      session.teardown.signal.throwIfAborted();
      line({ pair: issued });
    } catch (error) {
      closeSession(code);
      line({ error: error instanceof Error ? error.message : "Couldn't start QR pairing." });
    } finally {
      response.removeListener("close", disconnected);
      response.end();
    }
  };

  const handleEditor = async (request: IncomingMessage, response: ServerResponse, rest: string | undefined) => {
    const auth = bearer(request);
    const session = auth?.[1] ? sessions.get(auth[1]) : undefined;
    if (!session || auth?.[2] !== session.editorKey) return send(response, 404);
    touch(session);
    if (!rest) {
      if (request.method === "GET") {
        const view: EditorSessionView = {
          phone: session.phone && { ...session.phone.status, ageMs: Math.max(0, Date.now() - session.phone.at) },
          relay: session.relay,
          pending: [...session.takes].filter(([, held]) => complete(held)).map(([takeId]) => takeId),
          received: [...session.received],
        };
        return send(response, 200, view);
      }
      if (request.method === "PUT") {
        if (!isJson(request)) return send(response, 415);
        const plan = sessionPlanSchema.safeParse(await readJson(request, 16 * 1024));
        if (!plan.success) return send(response, 400);
        session.settings = plan.data.settings;
        session.slate = plan.data.slate;
        return send(response, 204);
      }
      if (request.method === "DELETE") {
        closeSession(session.code, true);
        return send(response, 204);
      }
      return send(response, 405);
    }
    if (rest === "cue") {
      if (request.method !== "POST") return send(response, 405);
      const body = await readJson(request, 1024);
      const kind = body && typeof body === "object" && "kind" in body ? body.kind : undefined;
      if (kind !== "roll" && kind !== "cut") return send(response, 400);
      session.cue = { seq: (session.cue?.seq ?? 0) + 1, kind };
      return send(response, 200, session.cue);
    }
    const [scope, takeId, part, extra] = rest.split("/");
    if (scope !== "takes" || !takeId || extra !== undefined || (part !== undefined && part !== "audio")) return send(response, 404);
    const held = session.takes.get(takeId);
    if (request.method === "DELETE" && !part) {
      // The editor's acknowledgement: the take is in the shot, so the phone's receipt now says received.
      if (!held && !session.received.has(takeId)) return send(response, 404);
      session.takes.delete(takeId);
      session.received.add(takeId);
      // The phone reads its receipt and its next slate from the same state: a received take moves the slate past it.
      const shot = held?.take.slate;
      if (shot && session.slate?.shotId === shot.shotId && session.slate.takeNumber <= shot.takeNumber) {
        session.slate = { ...session.slate, takeNumber: shot.takeNumber + 1 };
      }
      return send(response, 204);
    }
    if (request.method !== "GET") return send(response, 405);
    if (!held || !complete(held)) return send(response, 404);
    if (!part) return send(response, 200, held.take);
    if (!held.audio) return send(response, 404);
    response.writeHead(200, { "Content-Type": held.audio.mime, "Cache-Control": "no-store", "Content-Length": held.audio.bytes.length });
    response.end(held.audio.bytes);
  };

  const middleware = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const match = request.url?.split("?")[0].match(route);
    if (!match) return next();
    try {
      if (match[1] !== "pair") return await handlePhone(request, response);
      if (request.method === "POST" && !match[2]) return await createPair(request, response);
      return await handleEditor(request, response, match[2]);
    } catch (error) {
      if (!response.headersSent) send(response, error instanceof RangeError ? 413 : 400);
    }
  };
  return {
    name: "sceneforge-mobile-camera",
    configureServer: (server) => {
      server.middlewares.use(middleware);
      server.httpServer?.once("close", closeSessions);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(middleware);
      server.httpServer.once("close", closeSessions);
    },
  };
};
