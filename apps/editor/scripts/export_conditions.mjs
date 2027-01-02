#!/usr/bin/env node
// Export condition bundles without a person at the editor. Starts its own Vite server, drives Chrome on the
// local GPU through the Scene output drawer, saves each `<shot>-<spec>-conditions.tar`, and checks every
// manifest against the editor's own spec table. A bundle already on disk that passes the check is kept.
//
//   node apps/editor/scripts/export_conditions.mjs --out .local/camera-baseline/bundles
//   node apps/editor/scripts/export_conditions.mjs --shots eval-h-cross --specs h3-ref2va --out DIR --force
//   node apps/editor/scripts/export_conditions.mjs --shots eval-k1-low,eval-k1-mid,eval-k1-high --specs h3-ref2va --out DIR
//
// Needs playwright-core (PLAYWRIGHT_MODULE, or the package) and Chrome (CHROME_PATH, or the default install).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EVAL_SHOTS = "eval-h-cross,eval-p-occlude,eval-both-orbit,eval-e-move,eval-e-cross";
const { values: flags } = parseArgs({
  options: {
    shots: { type: "string", default: EVAL_SHOTS },
    specs: { type: "string", default: "h3-ref2va,wan2.2-fun-5b-camera" },
    out: { type: "string" },
    port: { type: "string", default: "4182" },
    force: { type: "boolean", default: false },
  },
});
if (!flags.out) throw new Error("--out is required.");
const out = resolve(flags.out);
mkdirSync(out, { recursive: true });

/** Files of an uncompressed ustar archive, by name. */
const readTar = (bytes) => {
  const files = new Map();
  for (let offset = 0; offset + 512 <= bytes.length;) {
    const header = bytes.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    const size = Number.parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0", 8);
    files.set(name, bytes.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
};

const require = createRequire(join(editor, "package.json"));
const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
const server = await createServer({
  root: editor,
  configFile: join(editor, "vite.config.ts"),
  // Its own optimizer cache, so it never rewrites the deps another dev server is serving.
  cacheDir: join(editor, "node_modules/.vite-export-conditions"),
  clearScreen: false,
  logLevel: "warn",
  server: { port: Number(flags.port), strictPort: true },
});
await server.listen();
const origin = `http://localhost:${flags.port}`;
const passes = await server.ssrLoadModule("/src/domain/render/conditionPasses.ts");
const { proxyDetail } = await server.ssrLoadModule("/src/domain/render/conditionBody.ts");

/** A bundle's manifest and the shot it was exported from. */
const readBundle = (bytes) => {
  const files = readTar(bytes);
  return { manifest: JSON.parse(files.get("manifest.json").toString("utf8")), scene: JSON.parse(files.get("scene.json").toString("utf8")) };
};

/** Detail of each actor's body in the bundle. A bundle from before details existed shows the actors' meshes. */
const details = (manifest) => Object.fromEntries(manifest.instances.filter((instance) => instance.role === "actor")
  .map((instance) => [instance.persistentId, instance.detail ?? "high"]));

/** Problems with a bundle, judged by the editor's spec table and the shot's own actors. Empty means it is right. */
const problems = ({ manifest, scene }, shotId, specId) => {
  const spec = passes.CONDITION_SPECS[specId];
  const times = passes.conditionFrameSchedule(spec, { fps: manifest.shotFps, durationFrames: manifest.shotDurationFrames });
  const found = [];
  if (manifest.spec !== specId) found.push(`spec ${manifest.spec}`);
  if (manifest.shotId !== shotId) found.push(`shot ${manifest.shotId}`);
  if (manifest.fps !== spec.fps) found.push(`fps ${manifest.fps}`);
  if (!spec.sizes.some(([width, height]) => width === manifest.width && height === manifest.height)) found.push(`size ${manifest.width}x${manifest.height}`);
  if (manifest.cameras.length !== times.length) found.push(`${manifest.cameras.length} frames, expected ${times.length}`);
  else if (manifest.cameras.some((camera, index) => Math.abs(camera.shotFrame - times[index]) > 1e-9)) found.push("shot times differ from the schedule");
  for (const [id, detail] of Object.entries(details(manifest))) {
    const asked = proxyDetail(scene.subjects.find((subject) => subject.id === id));
    if (detail !== asked) found.push(`${id} is ${detail}, the shot asks for ${asked}`);
  }
  return found;
};

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
  // The GPU renders a 192-frame 1344x768 bundle in about a minute; SwiftShader takes many times longer.
  args: [...(process.platform === "win32" ? ["--use-angle=d3d11"] : []), "--ignore-gpu-blocklist",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
});
const results = [];
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1496, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const stage = page.getByRole("region", { name: "Scene workspace" });
  for (const shotId of flags.shots.split(",")) {
    for (const specId of flags.specs.split(",")) {
      if (!passes.CONDITION_SPECS[specId]) throw new Error(`Unknown spec ${specId}.`);
      const file = join(out, `${shotId}-${specId}-conditions.tar`);
      if (!flags.force && existsSync(file)) {
        if (problems(readBundle(readFileSync(file)), shotId, specId).length === 0) {
          results.push({ shotId, specId, file, skipped: "already exported" });
          console.log(JSON.stringify(results.at(-1)));
          continue;
        }
      }
      await page.goto(origin);
      await stage.getByRole("group", { name: "Workspace mode" }).getByRole("button", { name: "Scene", exact: true }).click();
      const picker = stage.getByRole("combobox", { name: "샷 선택" });
      if (await picker.inputValue() !== shotId) await picker.selectOption(shotId);
      await stage.locator(".production-controls[data-ready='true']").waitFor({ state: "attached", timeout: 60_000 });
      await stage.getByRole("button", { name: "Scene output" }).click();
      await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(specId);
      const started = Date.now();
      const download = page.waitForEvent("download", { timeout: 1_800_000 });
      await stage.getByRole("button", { name: "Export video conditions" }).click();
      await (await download).saveAs(file);
      const seconds = (Date.now() - started) / 1000;
      const bytes = readFileSync(file);
      const bundle = readBundle(bytes);
      const { manifest } = bundle;
      const found = problems(bundle, shotId, specId);
      failed ||= found.length > 0;
      results.push({
        shotId, specId, file, seconds, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
        frames: manifest.cameras.length, size: `${manifest.width}x${manifest.height}`, fps: manifest.fps, details: details(manifest), problems: found,
      });
      console.log(JSON.stringify(results.at(-1)));
    }
  }
  if (pageErrors.length) {
    failed = true;
    results.push({ pageErrors });
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(out, "exports.json"), JSON.stringify(results, null, 2) + "\n");
if (failed) {
  console.error("Some bundles do not match their spec. See exports.json.");
  process.exit(1);
}
