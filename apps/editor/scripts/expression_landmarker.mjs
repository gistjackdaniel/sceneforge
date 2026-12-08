#!/usr/bin/env node
// MediaPipe face blendshapes of the head crops that `expression_timing.py crops` wrote, read in headless Chrome with
// the editor's own @mediapipe/tasks-vision. Writes `detected.json`: crop file -> {blendshape: score}, or null when no
// face was found, and `landmarks.json`: crop file -> the 478 face landmarks as [x, y] in 0..1 of the crop, or null.
// Python's MediaPipe is not used because Windows application control blocks its DLL.
//
//   node apps/editor/scripts/expression_landmarker.mjs DIR
//
// Needs playwright-core (PLAYWRIGHT_MODULE, default .local/phase2-tools/package), Chrome (CHROME_PATH), and the
// face landmarker model (FACE_LANDMARKER_TASK, default .local/face/face_landmarker.task).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const editor = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(editor, "../..");
const folder = resolve(process.argv[2] ?? "");
const index = JSON.parse(readFileSync(join(folder, "index.json"), "utf8"));
const files = index.crops.flatMap((entry) => entry.file ? [entry.file] : []);
const tasks = join(editor, "node_modules/@mediapipe/tasks-vision");
const model = process.env.FACE_LANDMARKER_TASK || join(repo, ".local/face/face_landmarker.task");
const origin = "http://expression.local";
const types = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".png": "image/png", ".html": "text/html" };

const page = `<!doctype html><script type="module">
import { FaceLandmarker, FilesetResolver } from "/tasks/vision_bundle.mjs";
window.detectAll = async (files) => {
  const fileset = await FilesetResolver.forVisionTasks("/tasks/wasm");
  const landmarker = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: "/model.task", delegate: "CPU" }, runningMode: "IMAGE", numFaces: 1, outputFaceBlendshapes: true });
  const out = {}, points = {};
  for (const file of files) {
    const image = new Image();
    image.src = "/crops/" + file;
    await image.decode();
    const result = landmarker.detect(image);
    const shapes = result.faceBlendshapes[0];
    out[file] = shapes ? Object.fromEntries(shapes.categories.map((c) => [c.categoryName, c.score])) : null;
    points[file] = result.faceLandmarks[0] ? result.faceLandmarks[0].map((p) => [p.x, p.y]) : null;
  }
  return { out, points };
};
window.ready = true;
</script>`;

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || join(repo, ".local/phase2-tools/package"));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", headless: true });
try {
  const tab = await browser.newPage();
  await tab.route(`${origin}/**`, (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path === "/" ? null : path === "/model.task" ? model : path.startsWith("/tasks/") ? join(tasks, path.slice(7))
      : path.startsWith("/crops/") ? join(folder, path.slice(7)) : undefined;
    if (file === null) return route.fulfill({ body: page, contentType: "text/html" });
    if (!file) return route.fulfill({ status: 404 });
    const extension = file.slice(file.lastIndexOf("."));
    return route.fulfill({ body: readFileSync(file), contentType: types[extension] ?? "application/octet-stream" });
  });
  await tab.goto(`${origin}/`);
  await tab.waitForFunction(() => window.ready === true);
  const { out: detected, points } = await tab.evaluate((list) => window.detectAll(list), files);
  writeFileSync(join(folder, "detected.json"), JSON.stringify(detected));
  writeFileSync(join(folder, "landmarks.json"), JSON.stringify(points));
  const found = Object.values(detected).filter(Boolean).length;
  console.log(JSON.stringify({ crops: files.length, faces: found }));
} finally {
  await browser.close();
}
