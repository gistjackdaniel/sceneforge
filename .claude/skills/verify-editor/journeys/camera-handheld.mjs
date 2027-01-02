// Handheld layer journey: on eval-e-move (a keyed take), pick "Active" in the Camera trajectory drawer's Handheld select
// and prove the take stores a procedural layer seeded from its id, the shot camera moves at frame 64 but not at frame 0,
// gain 0 gives the unshaken view back, Undo restores the gain, the layer survives a reload, the condition manifest carries
// camera_handheld and cameras[].intent_c2w, the Handheld camera movement preset makes a new take with an Active layer of
// its own seed, Off clears the layer, and eval-j1-walk opens on Walk.
//
//   node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/camera-handheld.mjs --feature camera-handheld
//
// The manifest fields come from the export's own code path (resolveCameraTakeFrames on the saved shot, as
// ConditionExport calls it). VERIFY_EDITOR_EXPORT=1 also exports the Wan2.1 VACE bundle and checks its manifest against
// them. Give it VERIFY_EDITOR_GPU=1: SwiftShader renders one condition frame in about 15 s, so 81 frames take 20 minutes.
import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHOT = "eval-e-move";
const SPEC = "wan2.1-vace-1.3b";
const STATE = "sceneforge-editor-state-v3";

/** handheld.ts `handheldSeed`: the 32-bit FNV-1a hash of the take id. */
const seedOf = (id) => {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

/** The named members of an uncompressed ustar archive, read without loading the frames. */
const readTarFiles = (path, names) => {
  const fd = openSync(path, "r");
  const files = new Map();
  try {
    const header = Buffer.alloc(512);
    for (let offset = 0; files.size < names.length && readSync(fd, header, 0, 512, offset) === 512;) {
      const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
      if (!name) break;
      const size = Number.parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/s, "").trim() || "0", 8);
      if (names.includes(name)) {
        const body = Buffer.alloc(size);
        readSync(fd, body, 0, size, offset + 512);
        files.set(name, body);
      }
      offset += 512 + Math.ceil(size / 512) * 512;
    }
  } finally {
    closeSync(fd);
  }
  return files;
};

const largestDifference = (a, b) => Math.max(0, ...a.flatMap((matrix, frame) => matrix.flatMap((row, r) => row.map((value, c) => Math.abs(value - b[frame][r][c])))));
/** Angle between the rotations of two 4x4 c2w matrices, degrees, and distance between their positions, metres. */
const rotationDegrees = (a, b) => {
  const trace = [0, 1, 2].reduce((sum, i) => sum + [0, 1, 2].reduce((dot, k) => dot + a[k][i] * b[k][i], 0), 0);
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI;
};
const distance = (a, b) => Math.hypot(a[0][3] - b[0][3], a[1][3] - b[1][3], a[2][3] - b[2][3]);

export default async ({ page, stage, evidence, assert, shot }) => {
  const exporting = process.env.VERIFY_EDITOR_EXPORT === "1";
  const report = { shot: SHOT, spec: SPEC };
  const save = () => writeFileSync(join(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
  const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const seek = async (frame) => {
    await stage.getByRole("slider", { name: "샷 프레임" }).evaluate((element, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, frame);
    await frames();
  };
  /** A canvas screenshot once two in a row match, so camera easing and loading have settled. The drawer is hidden. */
  const settled = async (name) => {
    let previous = "";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await frames();
      const bytes = (await canvas.screenshot({ path: join(evidence, `${name}.png`), style: ".viewport-rig-warnings, .scene-drawer { visibility: hidden !important; }" })).toString("base64");
      if (bytes === previous) return bytes;
      previous = bytes;
      await page.waitForTimeout(500);
    }
    throw new Error(`The viewport did not settle for ${name}.`);
  };
  /** The shot as the editor saved it. Picking a built-in shot installs it, so the first read may wait for the save. */
  const storedShot = async () => (await page.waitForFunction(({ key, shotId }) => {
    const saved = localStorage.getItem(key);
    return saved && JSON.parse(JSON.parse(saved).project).project.shots[shotId];
  }, { key: STATE, shotId: SHOT }, { timeout: 10_000 })).jsonValue();
  const storedTake = async () => {
    const shotDoc = await storedShot();
    return shotDoc.camera.takes.find((take) => take.id === shotDoc.camera.selectedTakeId);
  };
  const openCamera = async () => {
    const button = stage.getByRole("navigation", { name: "Scene tools" }).getByRole("button", { name: "Camera trajectory" });
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
    return stage.getByRole("combobox", { name: "Handheld" });
  };
  const setGain = (gain, value) => gain.evaluate((element, next) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, String(next));
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
  /** The manifest's camera fields as ConditionExport computes them from a shot, and the take's path without its layer. */
  const manifestFields = (input) => page.evaluate(async ({ input, specId }) => {
    const { parseShot, resolveCameraTakeFrames, selectedTake } = await import("/src/domain/shot/index.ts");
    const { CONDITION_SPECS, conditionFrameSchedule, conditionSize } = await import("/src/domain/render/conditionPasses.ts");
    const parsed = parseShot(input);
    const take = selectedTake(parsed);
    const spec = CONDITION_SPECS[specId];
    const times = conditionFrameSchedule(spec, parsed.time);
    const size = conditionSize(spec, 16 / 9);
    const options = { frames: times, imageSize: [size.width, size.height] };
    const rows = (resolved) => resolved.map((frame) => frame.c2w.map((row) => [...row]));
    return {
      times,
      cameraHandheld: take.handheld ?? null,
      c2w: rows(resolveCameraTakeFrames(take, parsed, options)),
      intentC2w: take.handheld ? rows(resolveCameraTakeFrames(take, parsed, { ...options, layers: "intent" })) : null,
      withoutLayer: rows(resolveCameraTakeFrames({ ...take, handheld: undefined }, parsed, options)),
    };
  }, { input, specId: SPEC });
  /** Fails fast when a file save elsewhere reloads the page, which drops the export. */
  const unlessReloaded = (promise) => new Promise((resolve, reject) => {
    const onNavigate = (frame) => {
      if (frame === page.mainFrame()) reject(new Error("The page reloaded during the export. Run the journey again."));
    };
    page.on("framenavigated", onNavigate);
    promise.then(resolve, reject).finally(() => page.off("framenavigated", onNavigate));
  });

  await shot(SHOT);
  const shotCamera = stage.getByRole("button", { name: "샷 카메라" });
  if (await shotCamera.getAttribute("aria-pressed") !== "true") await shotCamera.click();
  await seek(0);
  const before0 = await settled("before-frame-0");
  await seek(64);
  const before64 = await settled("before-frame-64");

  const handheld = await openCamera();
  const gain = stage.getByRole("slider", { name: "Shake gain" });
  report.optionsOnKeyedTake = await handheld.locator("option").evaluateAll((options) => options.map((option) => `${option.value}:${option.textContent}`));
  report.initialChoice = await handheld.inputValue();
  report.gainSliderWhenOff = await gain.count();
  assert.deepEqual(report.optionsOnKeyedTake, ["off:Off", "steady:Steady", "active:Active", "walk:Walk", "run:Run"]);
  assert.equal(report.initialChoice, "off");
  assert.equal(report.gainSliderWhenOff, 0);
  await page.screenshot({ path: join(evidence, "drawer-off.png") });

  await handheld.selectOption("active");
  await gain.waitFor();
  report.gainAfterSelect = await gain.inputValue();
  const take = await storedTake();
  report.takeId = take.id;
  report.storedLayer = take.handheld;
  assert.equal(report.gainAfterSelect, "1");
  assert.deepEqual(take.handheld, { kind: "procedural", profile: "active", seed: seedOf(take.id), gain: 1 });
  await page.screenshot({ path: join(evidence, "drawer-active.png") });

  await seek(64);
  const active64 = await settled("active-frame-64");
  await seek(0);
  const active0 = await settled("active-frame-0");
  report.frame0Unchanged = active0 === before0;
  report.frame64Moved = active64 !== before64;
  assert(report.frame0Unchanged, "Frame 0 changed although the shake starts at zero.");
  assert(report.frame64Moved, "Frame 64 did not move with the shake on.");

  await setGain(gain, 0);
  await frames();
  report.layerAtGainZero = (await storedTake()).handheld;
  report.choiceAtGainZero = await handheld.inputValue();
  assert.deepEqual(report.layerAtGainZero, { ...report.storedLayer, gain: 0 });
  assert.equal(report.choiceAtGainZero, "active");
  await seek(64);
  report.gainZeroMatchesOff = (await settled("gain-0-frame-64")) === before64;
  assert(report.gainZeroMatchesOff, "Gain 0 did not give the unshaken view back.");

  await page.getByRole("button", { name: "Undo" }).click();
  await frames();
  report.layerAfterUndo = (await storedTake()).handheld;
  assert.deepEqual(report.layerAfterUndo, report.storedLayer);
  save();

  await shot(SHOT);
  report.choiceAfterReload = await (await openCamera()).inputValue();
  report.layerAfterReload = (await storedTake()).handheld;
  assert.equal(report.choiceAfterReload, "active");
  assert.deepEqual(report.layerAfterReload, report.storedLayer);
  await page.screenshot({ path: join(evidence, "after-reload.png") });

  const fields = await manifestFields(await storedShot());
  const shakeDegrees = fields.c2w.map((matrix, index) => rotationDegrees(matrix, fields.intentC2w[index]));
  const shakeMetres = fields.c2w.map((matrix, index) => distance(matrix, fields.intentC2w[index]));
  report.manifestByCodePath = {
    frames: fields.times.length,
    cameraHandheld: fields.cameraHandheld,
    intentC2wFrames: fields.intentC2w?.length ?? 0,
    intentVersusPathWithoutLayer: largestDifference(fields.intentC2w, fields.withoutLayer),
    shakeAtFrame0: { degrees: shakeDegrees[0], metres: shakeMetres[0] },
    largestShake: { degrees: +Math.max(...shakeDegrees).toFixed(4), metres: +Math.max(...shakeMetres).toFixed(5) },
  };
  writeFileSync(join(evidence, "manifest-camera-by-code-path.json"), JSON.stringify({ spec: SPEC, ...fields }, null, 2) + "\n");
  save();
  assert.deepEqual(fields.cameraHandheld, report.storedLayer);
  assert.equal(fields.intentC2w?.length, fields.times.length);
  assert(report.manifestByCodePath.intentVersusPathWithoutLayer < 1e-12, "The intent of a keyed take is not its keyed path.");
  assert(shakeDegrees[0] < 1e-9 && shakeMetres[0] < 1e-12, "The shake is not zero at frame 0.");
  assert(report.manifestByCodePath.largestShake.degrees > 0.1, "The Active layer barely shakes the camera.");

  if (exporting) {
    const output = stage.getByRole("navigation", { name: "Scene tools" }).getByRole("button", { name: "Scene output" });
    if (await output.getAttribute("aria-expanded") !== "true") await output.click();
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    const started = Date.now();
    const download = page.waitForEvent("download", { timeout: 1_800_000 });
    await stage.getByRole("button", { name: "Export video conditions" }).click();
    const file = join(evidence, `${SHOT}-${SPEC}-conditions.tar`);
    await (await unlessReloaded(download)).saveAs(file);
    const manifest = JSON.parse(readTarFiles(file, ["manifest.json"]).get("manifest.json").toString("utf8"));
    writeFileSync(join(evidence, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    report.export = {
      seconds: Math.round((Date.now() - started) / 1000),
      frames: manifest.cameras.length,
      cameraHandheld: manifest.camera_handheld ?? null,
      intentC2wVersusCodePath: largestDifference(manifest.cameras.map((camera) => camera.intent_c2w), fields.intentC2w),
      c2wVersusCodePath: largestDifference(manifest.cameras.map((camera) => camera.c2w), fields.c2w),
    };
    save();
    assert.equal(report.export.frames, fields.times.length);
    assert.deepEqual(report.export.cameraHandheld, report.storedLayer);
    assert(report.export.intentC2wVersusCodePath < 1e-12 && report.export.c2wVersusCodePath < 1e-12, "The exported cameras differ from the code path.");
  }

  // The Handheld camera movement preset makes a new take that holds still under an Active layer of its own seed.
  const select = await openCamera();
  await stage.getByText("Motion presets & interpolation", { exact: true }).click();
  await stage.getByRole("combobox", { name: "Camera movement" }).selectOption("handheld");
  await frames();
  const presetShot = await storedShot();
  const preset = presetShot.camera.takes.find((item) => item.id === presetShot.camera.selectedTakeId);
  report.presetTake = { id: preset.id, name: preset.name, source: preset.source, handheld: preset.handheld, choice: await select.inputValue() };
  report.firstTakeLayerAfterPreset = presetShot.camera.takes.find((item) => item.id === report.takeId).handheld;
  await page.screenshot({ path: join(evidence, "preset-handheld.png") });
  save();
  assert.notEqual(preset.id, report.takeId);
  assert.equal(preset.source, "preset");
  assert.deepEqual(preset.handheld, { kind: "procedural", profile: "active", seed: seedOf(preset.id), gain: 1 });
  assert.equal(report.presetTake.choice, "active");
  assert.deepEqual(report.firstTakeLayerAfterPreset, report.storedLayer);

  await select.selectOption("off");
  await frames();
  report.layerAfterOff = (await storedTake()).handheld ?? null;
  report.gainSliderAfterOff = await gain.count();
  assert.equal(report.layerAfterOff, null);
  assert.equal(report.gainSliderAfterOff, 0);

  await shot("eval-j1-walk");
  report.j1WalkChoice = await (await openCamera()).inputValue();
  assert.equal(report.j1WalkChoice, "walk");
  await page.screenshot({ path: join(evidence, "eval-j1-walk.png") });
  save();
};
