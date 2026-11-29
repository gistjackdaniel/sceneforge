#!/usr/bin/env node
// Replay model paths against the real phone session plugin over real HTTP.
// Usage: node .claude/skills/verify-phone-pairing/replay/server.mjs [<scenario>|all]
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const editor = join(repo, "apps/editor");
const IDLE_MS = 30 * 60_000;

// Capture the idle expiry timers so a scenario can fire the latest one now instead of in 30 minutes.
const expiries = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms === IDLE_MS) expiries.push(callback);
  return realSetTimeout(callback, ms, ...args);
};
const expireNow = () => expiries.at(-1)?.();

const { createServer } = await import(pathToFileURL(createRequire(join(editor, "package.json")).resolve("vite")).href);
const vite = await createServer({
  root: editor, configFile: false, appType: "custom", logLevel: "error",
  cacheDir: join(editor, "node_modules/.vite-verify-phone-pairing"),
  server: { middlewareMode: true, hmr: false, watch: null },
});
const { mobileCameraPlugin } = await vite.ssrLoadModule("/server/mobileCamera.ts");

async function host() {
  const plugin = mobileCameraPlugin(editor);
  const server = http.createServer();
  let middleware;
  plugin.configureServer({ middlewares: { use: (handler) => { middleware = handler; } }, httpServer: server });
  server.on("request", (request, response) => middleware(request, response, () => response.writeHead(404).end()));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: `http://localhost:${server.address().port}`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

const api = (origin) => `${origin}/api/mobile-camera`;
const createPair = async (origin) => {
  const response = await fetch(`${api(origin)}/pair`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fps: 30, durationFrames: 4, transport: "usb" }),
  });
  if (response.status !== 201) throw new Error(`POST /pair answered ${response.status}`);
  const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  const last = lines.at(-1);
  if (!last.pair) throw new Error(`POST /pair ended with ${JSON.stringify(last)}`);
  return last.pair;
};
const editorAuth = (pair) => ({ Authorization: `Bearer ${pair.code}.${pair.editorKey}` });
const phoneAuth = (pair) => ({ Authorization: `Bearer ${pair.code}` });
const editorPoll = async (origin, pair) => {
  const response = await fetch(`${api(origin)}/pair`, { headers: editorAuth(pair) });
  return { status: response.status, view: response.ok ? await response.json() : undefined };
};
const editorFetch = (origin, pair, takeId) => fetch(`${api(origin)}/pair/takes/${takeId}`, { headers: editorAuth(pair) });
const editorAck = async (origin, pair, takeId) => (await fetch(`${api(origin)}/pair/takes/${takeId}`, { method: "DELETE", headers: editorAuth(pair) })).status;
const editorDelete = async (origin, pair) => (await fetch(`${api(origin)}/pair`, { method: "DELETE", headers: editorAuth(pair) })).status;
const phoneOpen = async (origin, pair) => (await fetch(`${api(origin)}/session`, { headers: phoneAuth(pair) })).status;
const frames = Array.from({ length: 4 }, (_, index) => ({
  timestampNs: Math.round(index * 1e9 / 30), trackingState: "tracked",
  pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 0.01, 1.6, 4, 1] },
}));
const upload = (takeNumber, audio) => ({
  takeId: randomUUID(),
  slate: { shotId: "clip-replay", shotName: "Replay", takeNumber, focalLengthMm: 35 },
  session: { framework: "webxr", frames },
  ...(audio ? { audio: { mime: "audio/webm", preRollMs: 3_000, durationMs: 1_200 } } : {}),
});
const phoneSend = async (origin, pair, take) => {
  const response = await fetch(`${api(origin)}/take`, {
    method: "POST", headers: { ...phoneAuth(pair), "Content-Type": "application/json" }, body: JSON.stringify(take),
  });
  return { status: response.status, receipt: response.status === 200 ? (await response.json()).state : undefined };
};
const phoneReceipt = async (origin, pair, take) => {
  const response = await fetch(`${api(origin)}/take/${take.takeId}`, { headers: phoneAuth(pair) });
  return response.status === 200 ? (await response.json()).state : response.status;
};
// The editor's loop: poll, read each complete take, put it in the shot (here: a list), acknowledge it.
const editorReceives = async (origin, pair, shot) => {
  const { status, view } = await editorPoll(origin, pair);
  if (status !== 200) return status;
  for (const takeId of view.pending) {
    const take = await editorFetch(origin, pair, takeId);
    if (take.status !== 200) continue;
    const body = await take.json();
    if (!shot.some((saved) => saved.takeId === body.takeId)) shot.push(body);
    await editorAck(origin, pair, takeId);
  }
  return status;
};

const scenarios = {
  // Baseline: one pairing delivers take after take, and "received" comes only after the editor saved it.
  async happy() {
    const server = await host();
    const pair = await createPair(server.origin);
    const shot = [];
    const first = upload(1);
    const second = upload(2);
    const steps = { phoneOpens: await phoneOpen(server.origin, pair), take1Sent: (await phoneSend(server.origin, pair, first)).receipt };
    steps.take1BeforeEditor = await phoneReceipt(server.origin, pair, first);
    steps.editorPolls = await editorReceives(server.origin, pair, shot);
    steps.take1AfterEditor = await phoneReceipt(server.origin, pair, first);
    steps.take2Sent = (await phoneSend(server.origin, pair, second)).receipt;
    await editorReceives(server.origin, pair, shot);
    steps.take2AfterEditor = await phoneReceipt(server.origin, pair, second);
    steps.shot = shot.map((take) => `Take ${take.slate.takeNumber}`);
    await server.close();
    const delivered = steps.take1BeforeEditor === "held" && steps.take1AfterEditor === "received" && steps.take2AfterEditor === "received" && shot.length === 2;
    return { steps, verdict: delivered ? "delivered two takes on one pairing" : "harness broken" };
  },
  // The phone resends after a lost answer. The editor sees one take, and a late resend reads received.
  async "resend-is-one-take"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const shot = [];
    const take = upload(1);
    const steps = { first: (await phoneSend(server.origin, pair, take)).receipt, resend: (await phoneSend(server.origin, pair, take)).receipt };
    steps.pending = (await editorPoll(server.origin, pair)).view.pending.length;
    await editorReceives(server.origin, pair, shot);
    steps.lateResend = (await phoneSend(server.origin, pair, take)).receipt;
    steps.pendingAfter = (await editorPoll(server.origin, pair)).view.pending.length;
    await server.close();
    return { steps, verdict: steps.pending === 1 && steps.lateResend === "received" && steps.pendingAfter === 0 && shot.length === 1 ? "guard holds: one take" : "GUARD BROKEN: duplicate take" };
  },
  // A take that declares audio is not offered to the editor until its bytes arrive.
  async "audio-completes-take"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const take = upload(1, true);
    const steps = { sent: (await phoneSend(server.origin, pair, take)).receipt };
    steps.pendingWithoutAudio = (await editorPoll(server.origin, pair)).view.pending.length;
    const bytes = Buffer.from("OggS fake opus bytes");
    steps.audio = (await fetch(`${api(server.origin)}/take/${take.takeId}/audio`, { method: "PUT", headers: { ...phoneAuth(pair), "Content-Type": "audio/webm" }, body: bytes })).status;
    steps.pendingWithAudio = (await editorPoll(server.origin, pair)).view.pending.length;
    const audio = await fetch(`${api(server.origin)}/pair/takes/${take.takeId}/audio`, { headers: editorAuth(pair) });
    steps.editorAudio = `${audio.status} ${audio.headers.get("content-type")} ${(await audio.arrayBuffer()).byteLength} bytes`;
    await server.close();
    return { steps, verdict: steps.pendingWithoutAudio === 0 && steps.pendingWithAudio === 1 && steps.editorAudio === `200 audio/webm ${bytes.length} bytes` ? "guard holds: audio arrives with its take" : "GUARD BROKEN: take offered without its audio" };
  },
  // F1 path: the take is held, then the 30-minute timer fires. A session holding a take stays open.
  async "expiry-after-held"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const shot = [];
    const take = upload(1);
    const steps = { phoneOpens: await phoneOpen(server.origin, pair), sent: (await phoneSend(server.origin, pair, take)).receipt };
    expireNow();
    steps.expiryWithHeldTake = "fired";
    steps.editorPollsAfter = await editorReceives(server.origin, pair, shot);
    steps.phoneReceipt = await phoneReceipt(server.origin, pair, take);
    expireNow();
    steps.expiryWhenIdle = "fired";
    steps.editorPollsWhenIdle = (await editorPoll(server.origin, pair)).status;
    await server.close();
    return { steps, verdict: steps.editorPollsAfter === 200 && steps.phoneReceipt === "received" && steps.editorPollsWhenIdle === 404 ? "fixed: expiry waits for the held take" : "not fixed" };
  },
  // F3 path: the take is held, then Vite restarts. The phone loses the session but was never told received.
  async "restart-after-held"() {
    const before = await host();
    const pair = await createPair(before.origin);
    const take = upload(1);
    const steps = { sent: (await phoneSend(before.origin, pair, take)).receipt };
    await before.close();
    steps.devServerRestarts = "closed";
    const after = await host();
    steps.editorPollsAfterRestart = (await editorPoll(after.origin, pair)).status;
    steps.phoneReceiptAfterRestart = await phoneReceipt(after.origin, pair, take);
    await after.close();
    return {
      steps,
      verdict: steps.sent === "held" && steps.phoneReceiptAfterRestart === 404
        ? "web phone safe: told held, never received; the take stays on the phone"
        : "not reproduced",
    };
  },
  // The iOS app's route keeps its meaning: 204 is "held", and the same bytes are one take.
  async "legacy-ios"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const shot = [];
    const body = JSON.stringify({ framework: "arkit", frames });
    const post = async () => (await fetch(`${api(server.origin)}/take`, { method: "POST", headers: { ...phoneAuth(pair), "Content-Type": "application/json" }, body })).status;
    const steps = { clock: await (await fetch(`${api(server.origin)}/take`, { headers: phoneAuth(pair) })).json(), sent: await post(), resent: await post() };
    steps.pending = (await editorPoll(server.origin, pair)).view.pending.length;
    await editorReceives(server.origin, pair, shot);
    steps.slate = shot[0]?.slate ?? "none";
    await server.close();
    return { steps, verdict: steps.sent === 204 && steps.resent === 204 && steps.pending === 1 && shot.length === 1 ? "legacy route held one take" : "harness broken" };
  },
  // Guard: the editor ends the session while the server is still reading the phone's body.
  async "end-during-upload"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const body = JSON.stringify(upload(1));
    const steps = { phoneOpens: await phoneOpen(server.origin, pair) };
    const url = new URL(`${api(server.origin)}/take`);
    const answer = new Promise((done, fail) => {
      const request = http.request({
        host: "127.0.0.1", port: url.port, path: url.pathname, method: "POST",
        headers: { ...phoneAuth(pair), "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      }, (response) => { response.resume(); done(response.statusCode); });
      request.on("error", fail);
      request.write(body.slice(0, 40));
      realSetTimeout(async () => {
        steps.editorEnds = await editorDelete(server.origin, pair);
        request.end(body.slice(40));
      }, 200);
    });
    steps.phoneSendFinishes = await answer;
    await server.close();
    return { steps, verdict: steps.phoneSendFinishes === 404 ? "guard holds: phone told the pairing ended" : "GUARD BROKEN: phone told held after the session ended" };
  },
};

const choice = process.argv[2] ?? "all";
const names = choice === "all" ? Object.keys(scenarios) : [choice];
let failed = false;
try {
  for (const name of names) {
    if (!scenarios[name]) throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(scenarios).join(", ")}, all`);
    const result = await scenarios[name]();
    if (/broken|BROKEN|not fixed|not reproduced/.test(result.verdict)) failed = true;
    console.log(JSON.stringify({ scenario: name, ...result }));
  }
} finally {
  await vite.close();
}
process.exit(failed ? 1 : 0);
