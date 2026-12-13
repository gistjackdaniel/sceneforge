#!/usr/bin/env node
// Start, check, and stop a SceneForge editor dev server that belongs to one verification run.
// Usage: node .claude/skills/verify-editor/scripts/serve.mjs start [--port 4180] | doctor | stop
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const editor = join(repo, "apps/editor");
const home = join(repo, ".local/verify-editor");
const stateFile = join(home, "server.json");
const logFile = join(home, "server.log");
const [command = "doctor", ...rest] = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = rest.indexOf(name);
  return index >= 0 ? rest[index + 1] : fallback;
};

const readState = () => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : undefined;
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const identity = async (origin) => {
  const response = await fetch(`${origin}/__verify-editor`, { signal: AbortSignal.timeout(3_000) });
  return response.ok ? response.json() : undefined;
};
const commit = () => {
  try {
    return execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
};

async function run(port) {
  const require = createRequire(join(editor, "package.json"));
  const { createServer, searchForWorkspaceRoot } = await import(pathToFileURL(require.resolve("vite")).href);
  const startedAt = new Date().toISOString();
  const server = await createServer({
    root: editor,
    configFile: join(editor, "vite.config.ts"),
    // A separate optimizer cache, so this server never rewrites the deps that the shared 4173 server is serving.
    cacheDir: join(editor, "node_modules/.vite-verify-editor"),
    clearScreen: false,
    // A worktree may link node_modules to the main checkout's. Files there (the MediaPipe wasm) must still be served.
    server: { port, strictPort: true, fs: { allow: [searchForWorkspaceRoot(editor), realpathSync(join(editor, "node_modules"))] } },
    plugins: [{
      name: "verify-editor-identity",
      configureServer(dev) {
        dev.middlewares.use("/__verify-editor", (_request, response) => {
          response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          response.end(JSON.stringify({ pid: process.pid, root: editor, startedAt }));
        });
      },
    }],
  });
  await server.listen();
  console.log(`verify-editor ready ${server.resolvedUrls?.local?.[0] ?? `http://localhost:${port}/`}`);
  const close = async () => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGTERM", close);
  process.on("SIGINT", close);
}

async function start(port) {
  const previous = readState();
  if (previous && alive(previous.pid)) {
    throw new Error(`A verification server is already running (pid ${previous.pid}, ${previous.origin}). Run stop first.`);
  }
  mkdirSync(home, { recursive: true });
  const log = openSync(logFile, "w");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "run", "--port", String(port)], {
    cwd: editor, detached: true, stdio: ["ignore", log, log], windowsHide: true,
  });
  child.unref();
  const origin = `http://localhost:${port}`;
  writeFileSync(stateFile, JSON.stringify({ pid: child.pid, port, origin, commit: commit(), startedAt: new Date().toISOString() }, null, 2) + "\n");
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (!alive(child.pid)) throw new Error(`The server exited during startup. See ${logFile}:\n${readFileSync(logFile, "utf8")}`);
    try {
      const self = await identity(origin);
      if (self?.pid === child.pid) {
        const entry = await fetch(`${origin}/src/main.tsx`, { signal: AbortSignal.timeout(60_000) });
        if (!entry.ok) throw new Error(`The editor entry did not compile (HTTP ${entry.status}). See ${logFile}.`);
        console.log(JSON.stringify({ ready: true, origin, pid: child.pid, log: logFile }));
        return;
      }
      if (self) throw new Error(`Port ${port} answers for pid ${self.pid}, not ${child.pid}. Pick another --port.`);
    } catch (error) {
      if (error instanceof Error && /Port|compile/.test(error.message)) throw error;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`The server did not answer within 90 s. See ${logFile}.`);
}

async function doctor() {
  const report = { checkout: repo, commit: commit() };
  const state = readState();
  report.server = state ?? "not started";
  if (state) {
    report.processAlive = alive(state.pid);
    try {
      const self = await identity(state.origin);
      report.portOwnedByThisRun = self?.pid === state.pid && self?.root === editor;
      const page = await fetch(state.origin, { signal: AbortSignal.timeout(5_000) });
      report.editorHtml = page.ok && (await page.text()).includes("<title>SceneForge Editor</title>");
      report.phonePairingRoute = (await fetch(`${state.origin}/api/mobile-camera/pair`, { signal: AbortSignal.timeout(5_000) })).status === 404;
      report.photoAvatarBackend = (await (await fetch(`${state.origin}/api/photo-avatar`, { signal: AbortSignal.timeout(5_000) })).json()).available;
    } catch (error) {
      report.reachable = false;
      report.error = error instanceof Error ? error.message : String(error);
    }
    report.commitMatchesServer = state.commit === report.commit;
  }
  const playwright = process.env.PLAYWRIGHT_MODULE || join(repo, ".local/phase2-tools/package");
  report.playwrightModule = existsSync(join(playwright, "package.json")) ? playwright : `missing: ${playwright}`;
  const chrome = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  report.chrome = existsSync(chrome) ? chrome : `missing: ${chrome}`;
  report.worthDriving = Boolean(state && report.processAlive && report.portOwnedByThisRun && report.editorHtml && report.phonePairingRoute
    && !String(report.playwrightModule).startsWith("missing") && !String(report.chrome).startsWith("missing"));
  console.log(JSON.stringify(report, null, 2));
  if (!report.worthDriving) process.exitCode = 1;
}

function stop() {
  const state = readState();
  if (!state) {
    console.log(JSON.stringify({ stopped: false, reason: "no server.json; nothing this run started" }));
    return;
  }
  if (alive(state.pid)) {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(state.pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-state.pid, "SIGTERM");
  }
  rmSync(stateFile, { force: true });
  console.log(JSON.stringify({ stopped: true, pid: state.pid, origin: state.origin, evidenceKept: join(home, "runs") }));
}

const port = Number(flag("--port", process.env.VERIFY_EDITOR_PORT || "4180"));
if (command === "run") await run(port);
else if (command === "start") await start(port);
else if (command === "doctor") await doctor();
else if (command === "stop") stop();
else {
  console.error("Usage: serve.mjs start [--port 4180] | doctor | stop");
  process.exitCode = 2;
}
