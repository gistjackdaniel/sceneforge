#!/usr/bin/env node
// Drive the editor started by serve.mjs and keep every artifact under .local/verify-editor/runs/<run>/<feature>/.
// Usage:
//   node .claude/skills/verify-editor/scripts/drive.mjs feature <id> [script flags]
//   node .claude/skills/verify-editor/scripts/drive.mjs journey <file.mjs> --feature <id>
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const home = join(repo, ".local/verify-editor");
const stateFile = join(home, "server.json");
const playwrightModule = process.env.PLAYWRIGHT_MODULE || join(repo, ".local/phase2-tools/package");
const chrome = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const runId = process.env.VERIFY_EDITOR_RUN || new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");

// Each mapped feature runs the repo's own journey script. Requirements are checked before launch.
const features = {
  "shot-editing": { script: "verify-phase1.mjs" },
  "motion-camera-key": { script: "verify-phase1.mjs" },
  "phone-camera-take": { script: "verify-phase2.mjs" },
  "photo-actor": { script: "verify-photo-actor.mjs", env: ["SCENEFORGE_PHOTO", "SCENEFORGE_FAKE_CAMERA"] },
  "kimodo-motion": { script: "verify-kimodo.mjs", originArgument: true },
};

const [mode, target, ...rest] = process.argv.slice(2);
if (!existsSync(stateFile)) throw new Error("No verification server. Run serve.mjs start first; never drive the shared 4173 server.");
const { origin } = JSON.parse(readFileSync(stateFile, "utf8"));
const option = (name) => {
  const index = rest.indexOf(name);
  return index >= 0 ? rest[index + 1] : undefined;
};

if (mode === "feature") {
  const feature = features[target];
  if (!feature) throw new Error(`Unknown feature "${target}". Mapped: ${Object.keys(features).join(", ")}`);
  const missing = (feature.env ?? []).filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`${target} needs ${missing.join(", ")}. See features/${target}.md.`);
  const evidence = join(home, "runs", runId, target);
  mkdirSync(evidence, { recursive: true });
  const script = join(repo, "apps/editor/scripts", feature.script);
  const args = feature.originArgument ? [script, origin, ...rest] : [script, ...rest];
  const started = Date.now();
  const result = spawnSync(process.execPath, args, {
    cwd: repo, stdio: "inherit",
    env: { ...process.env, SCENEFORGE_ORIGIN: origin, SCENEFORGE_EVIDENCE_DIR: evidence, SCENEFORGE_CAPTURE_DIR: join(evidence, "video"), PLAYWRIGHT_MODULE: playwrightModule, CHROME_PATH: chrome },
  });
  const summary = { feature: target, script: `apps/editor/scripts/${feature.script}`, flags: rest, origin, exitCode: result.status, seconds: Math.round((Date.now() - started) / 1000), evidence };
  writeFileSync(join(evidence, "run.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary));
  process.exitCode = result.status ?? 1;
} else if (mode === "journey") {
  const feature = option("--feature") ?? "ad-hoc";
  const evidence = join(home, "runs", runId, feature);
  mkdirSync(evidence, { recursive: true });
  const { chromium } = createRequire(import.meta.url)(playwrightModule);
  const journey = (await import(pathToFileURL(resolve(target)).href)).default;
  // VERIFY_EDITOR_GPU=1 draws WebGL on the local GPU through D3D11. Default is SwiftShader, which runs anywhere.
  const gpu = process.env.VERIFY_EDITOR_GPU === "1";
  // VERIFY_EDITOR_FAKE_CAMERA=<file.y4m> answers getUserMedia with that video, looped, and a test tone.
  const camera = process.env.VERIFY_EDITOR_FAKE_CAMERA;
  const browser = await chromium.launch({
    executablePath: chrome, headless: true,
    args: [...(gpu ? ["--use-angle=d3d11", "--ignore-gpu-blocklist"] : ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"]),
      ...(camera ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${resolve(camera)}`] : []),
      "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
  });
  const page = await browser.newPage({ viewport: { width: 1496, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const stage = page.getByRole("region", { name: "Scene workspace" });
  const shot = async (id = "shot-phase1-edit-review") => {
    await page.goto(origin);
    await stage.getByRole("group", { name: "Workspace mode" }).getByRole("button", { name: "Scene", exact: true }).click();
    const picker = stage.getByRole("combobox", { name: "샷 선택" });
    if (await picker.inputValue() !== id) await picker.selectOption(id);
    await stage.locator(".production-controls[data-ready='true']").waitFor({ state: "attached", timeout: 60_000 });
  };
  const capture = (name, locator = page) => locator.screenshot({ path: join(evidence, `${name}.png`) });
  let failure;
  try {
    await journey({ page, stage, origin, evidence, assert, shot, capture });
    assert.deepEqual(errors, [], "The page threw errors during the journey.");
  } catch (error) {
    failure = error;
    await page.screenshot({ path: join(evidence, "failure.png") }).catch(() => undefined);
  } finally {
    await browser.close();
  }
  const summary = { feature, journey: resolve(target), origin, webgl: gpu ? "d3d11" : "swiftshader", fakeCamera: camera, passed: !failure, error: failure?.message, pageErrors: errors, evidence };
  writeFileSync(join(evidence, "run.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
  if (failure) process.exitCode = 1;
} else {
  console.error("Usage: drive.mjs feature <id> [flags] | drive.mjs journey <file.mjs> --feature <id>");
  process.exitCode = 2;
}
