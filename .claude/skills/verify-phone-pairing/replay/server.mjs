#!/usr/bin/env node
// Replay model paths against the real pairing server plugin over real HTTP.
// Usage: node .claude/skills/verify-phone-pairing/replay/server.mjs [happy|expiry-after-ack|restart-after-ack|cancel-during-upload|all]
import http from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const editor = join(repo, "apps/editor");
const EXPIRY_MS = 30 * 60_000;

// Capture the pair expiry timer so a scenario can fire it now instead of in 30 minutes.
const expiries = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms === EXPIRY_MS) expiries.push(callback);
  return realSetTimeout(callback, ms, ...args);
};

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

const pairRoute = (origin) => `${origin}/api/mobile-camera/pair`;
const takeRoute = (origin) => `${origin}/api/mobile-camera/take`;
const createPair = async (origin) => {
  const response = await fetch(pairRoute(origin), {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fps: 30, durationFrames: 4, transport: "usb" }),
  });
  if (response.status !== 201) throw new Error(`POST /pair answered ${response.status}`);
  return response.json();
};
const editorPoll = (origin, pair) => fetch(pairRoute(origin), { headers: { Authorization: `Bearer ${pair.code}.${pair.editorKey}` } });
const editorDelete = (origin, pair) => fetch(pairRoute(origin), { method: "DELETE", headers: { Authorization: `Bearer ${pair.code}.${pair.editorKey}` } });
const phoneOpen = (origin, pair) => fetch(takeRoute(origin), { headers: { Authorization: `Bearer ${pair.code}` } });
const take = JSON.stringify({
  framework: "webxr",
  frames: Array.from({ length: 4 }, (_, index) => ({
    timestampNs: Math.round(index * 1e9 / 30), trackingState: "tracked",
    pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 0.01, 1.6, 4, 1] },
  })),
});
const phoneSend = (origin, pair) => fetch(takeRoute(origin), {
  method: "POST", headers: { Authorization: `Bearer ${pair.code}`, "Content-Type": "application/json" }, body: take,
});

const scenarios = {
  // Baseline: the harness can deliver a take at all, so a lost take below is not a harness artifact.
  async happy() {
    const server = await host();
    const pair = await createPair(server.origin);
    const steps = { phoneOpens: (await phoneOpen(server.origin, pair)).status, phoneSends: (await phoneSend(server.origin, pair)).status };
    steps.editorPolls = (await editorPoll(server.origin, pair)).status;
    steps.editorDeletes = (await editorDelete(server.origin, pair)).status;
    await server.close();
    return { steps, verdict: steps.phoneSends === 204 && steps.editorPolls === 200 ? "delivered" : "harness broken" };
  },
  // F1: PhoneRecordsAndSends, ServerStartsTake, ServerFinishesTake, PairExpires, then the editor polls.
  async "expiry-after-ack"() {
    const server = await host();
    expiries.length = 0;
    const pair = await createPair(server.origin);
    const steps = { phoneOpens: (await phoneOpen(server.origin, pair)).status, editorPolls: (await editorPoll(server.origin, pair)).status };
    steps.phoneSends = (await phoneSend(server.origin, pair)).status;
    if (expiries.length !== 1) throw new Error(`Expected one 30-minute expiry timer, captured ${expiries.length}.`);
    expiries[0]();
    steps.pairExpires = "fired";
    steps.editorPollsAgain = (await editorPoll(server.origin, pair)).status;
    await server.close();
    return { steps, verdict: steps.phoneSends === 204 && steps.editorPollsAgain === 404 ? "reproduced: phone told 204, editor gets 404" : "not reproduced" };
  },
  // F3: the take is stored and acknowledged, then Vite restarts and a fresh plugin serves the editor.
  async "restart-after-ack"() {
    const before = await host();
    const pair = await createPair(before.origin);
    const steps = { phoneOpens: (await phoneOpen(before.origin, pair)).status, phoneSends: (await phoneSend(before.origin, pair)).status };
    await before.close();
    steps.devServerRestarts = "closed";
    const after = await host();
    steps.editorPollsAfterRestart = (await editorPoll(after.origin, pair)).status;
    await after.close();
    return { steps, verdict: steps.phoneSends === 204 && steps.editorPollsAfterRestart === 404 ? "reproduced: phone told 204, editor gets 404" : "not reproduced" };
  },
  // Guard for TakeSentOnlyForLivePairing: the editor cancels while the server is still reading the phone's body.
  async "cancel-during-upload"() {
    const server = await host();
    const pair = await createPair(server.origin);
    const steps = { phoneOpens: (await phoneOpen(server.origin, pair)).status };
    const url = new URL(takeRoute(server.origin));
    const answer = new Promise((done, fail) => {
      const request = http.request({
        host: "127.0.0.1", port: url.port, path: url.pathname, method: "POST",
        headers: { Authorization: `Bearer ${pair.code}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(take) },
      }, (response) => { response.resume(); done(response.statusCode); });
      request.on("error", fail);
      request.write(take.slice(0, 40));
      realSetTimeout(async () => {
        steps.editorCancels = (await editorDelete(server.origin, pair)).status;
        request.end(take.slice(40));
      }, 200);
    });
    steps.phoneSendFinishes = await answer;
    await server.close();
    return { steps, verdict: steps.phoneSendFinishes === 404 ? "guard holds: phone told the pairing ended" : "GUARD BROKEN: phone told 204 after cancel" };
  },
};

const choice = process.argv[2] ?? "all";
const names = choice === "all" ? Object.keys(scenarios) : [choice];
let failed = false;
try {
  for (const name of names) {
    if (!scenarios[name]) throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(scenarios).join(", ")}, all`);
    const result = await scenarios[name]();
    if (/broken|BROKEN/.test(result.verdict)) failed = true;
    console.log(JSON.stringify({ scenario: name, ...result }));
  }
} finally {
  await vite.close();
}
process.exit(failed ? 1 : 0);
