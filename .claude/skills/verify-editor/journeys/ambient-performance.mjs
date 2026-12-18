// Ambient performance journey on eval-amb-still (B has no motion span): select B in the Subjects drawer, switch on
// "Alive when undirected", prove the stored ambient is the default seeded from B's instance id, that condition export
// waits for the idle clips, that the shot camera view of B changes at frames 16 and 80 while switching it off gives the
// frozen view back byte for byte, that the energy slider, Undo and reload work, that the manifest's people[].direction
// turns B from still to ambient, and that eval-amb-alive opens with it on.
//
//   node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/ambient-performance.mjs --feature ambient-performance
//
// The directions come from the export's own code path (actorDirection on the saved shot's stage, as ConditionExport calls
// it). VERIFY_EDITOR_EXPORT=1 also exports the Wan2.1 VACE bundle and checks its people[].direction against them. Give it
// VERIFY_EDITOR_GPU=1: SwiftShader renders one condition frame in about 15 s, so 81 frames take 20 minutes.
import { closeSync, openSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHOT = "eval-amb-still";
const B = "inst_fixture_actor_b";
const SPEC = "wan2.1-vace-1.3b";
const STATE = "sceneforge-editor-state-v3";
const IDLE_CLIPS = /\/motions\/eval-(wave|bow)\.json$/;

/** ambient.ts `defaultAmbient(id).seed`: `draw(0, id)` scaled to 31 bits. */
const seedOf = (id) => {
  let hash = 2166136261;
  for (const char of [0, id].join(":")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return Math.floor((((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32) * 2 ** 31);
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

/** How many frames each actor spends in each direction. */
const tally = (directions) => {
  const counts = {};
  for (const frame of directions) for (const [actor, direction] of Object.entries(frame)) {
    counts[actor] ??= {};
    counts[actor][direction] = (counts[actor][direction] ?? 0) + 1;
  }
  return counts;
};

export default async ({ page, stage, evidence, assert, shot }) => {
  const exporting = process.env.VERIFY_EDITOR_EXPORT === "1";
  const report = { shot: SHOT, spec: SPEC };
  const save = () => writeFileSync(join(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
  const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
  const tools = stage.getByRole("navigation", { name: "Scene tools" });
  const exportButton = stage.getByRole("button", { name: "Export video conditions" });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const seek = async (frame) => {
    await stage.getByRole("slider", { name: "샷 프레임" }).evaluate((element, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, frame);
    await frames();
  };
  /** A canvas screenshot once two in a row match, so poses and loading have settled. The drawer is hidden. */
  const settled = async (name) => {
    let previous = "";
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await frames();
      const bytes = (await canvas.screenshot({ path: join(evidence, `${name}.png`), style: ".viewport-rig-warnings, .scene-drawer { visibility: hidden !important; }" })).toString("base64");
      if (bytes === previous) return bytes;
      previous = bytes;
      await page.waitForTimeout(500);
    }
    throw new Error(`The viewport did not settle for ${name}.`);
  };
  /** The shot as the editor saved it. Picking a built-in shot installs it, so the first read may wait for the save. */
  const storedShot = async (shotId = SHOT) => (await page.waitForFunction(({ key, shotId }) => {
    const saved = localStorage.getItem(key);
    return saved && JSON.parse(JSON.parse(saved).project).project.shots[shotId];
  }, { key: STATE, shotId }, { timeout: 10_000 })).jsonValue();
  const storedB = async () => (await storedShot()).subjects.find((subject) => subject.id === B);
  const openDrawer = async (name) => {
    const button = tools.getByRole("button", { name });
    if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  };
  const openSubjectB = async () => {
    await openDrawer("Subjects");
    const drawer = stage.getByRole("complementary", { name: "layers panel" });
    await drawer.getByRole("button", { name: "B", exact: true }).click();
    return drawer;
  };
  /** people[].direction of each condition frame as ConditionExport computes it from a shot. */
  const directions = (input) => page.evaluate(async ({ input, specId }) => {
    const { parseShot } = await import("/src/domain/shot/index.ts");
    const { motionConditionGraph } = await import("/src/domain/shot/motionConditions.ts");
    const { actorStage, actorDirection } = await import("/src/domain/performance/compose.ts");
    const { loadIdleLibrary } = await import("/src/application/services/kimodoMotion.ts");
    const { CONDITION_SPECS, conditionFrameSchedule } = await import("/src/domain/render/conditionPasses.ts");
    const parsed = parseShot(input);
    const actors = parsed.subjects.filter((subject) => subject.kind === "human");
    // StagePanel loads the idle clips only when an actor has an ambient performance.
    const idle = actors.some((actor) => actor.ambient) ? await loadIdleLibrary() : undefined;
    const actorsStage = actorStage(parsed, motionConditionGraph(parsed), new Map(), idle);
    return conditionFrameSchedule(CONDITION_SPECS[specId], parsed.time)
      .map((time) => Object.fromEntries(actors.map((actor) => [actor.id, actorDirection(actorsStage, actor, time)])));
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
  await seek(16);
  const still16 = await settled("still-frame-16");
  await seek(80);
  const still80 = await settled("still-frame-80");
  const stillDirections = await directions(await storedShot());
  report.directionsStill = tally(stillDirections);
  await openDrawer("Scene output");
  report.exportEnabledWithoutAmbient = await exportButton.isEnabled();
  assert.deepEqual(report.directionsStill[B], { still: stillDirections.length });
  assert.equal(report.exportEnabledWithoutAmbient, true);

  let drawer = await openSubjectB();
  const alive = drawer.getByRole("checkbox", { name: "Alive when undirected" });
  const energy = drawer.getByRole("slider", { name: "Ambient energy" });
  report.checkedAtStart = await alive.isChecked();
  report.checkboxBesideLabel = await alive.evaluate((input) => getComputedStyle(input.parentElement).flexDirection === "row");
  assert.equal(report.checkedAtStart, false);
  assert.equal(report.checkboxBesideLabel, true);
  await page.screenshot({ path: join(evidence, "drawer-off.png") });

  // Hold the idle clips on the network, so the export button is seen waiting for them.
  const held = [];
  await page.route(IDLE_CLIPS, (route) => { held.push(route); });
  await alive.check();
  await energy.waitFor();
  const b = await storedB();
  report.instanceId = b.instanceId;
  report.storedAmbient = b.ambient;
  assert.notEqual(b.instanceId, B);
  assert.deepEqual(b.ambient, { version: 1, seed: seedOf(b.instanceId), energy: 0.5, gaze: "auto" });
  await page.screenshot({ path: join(evidence, "drawer-on.png") });
  await openDrawer("Scene output");
  for (let attempt = 0; attempt < 50 && held.length === 0; attempt += 1) await page.waitForTimeout(100);
  report.idleRequestsHeld = held.map((route) => new URL(route.request().url()).pathname);
  report.exportEnabledWhileIdleLoads = await exportButton.isEnabled();
  await page.screenshot({ path: join(evidence, "export-waiting-for-idle.png") });
  for (const route of held.splice(0)) await route.continue();
  await page.unroute(IDLE_CLIPS);
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent === "Export video conditions" && !button.disabled), undefined, { timeout: 30_000 });
  report.exportEnabledAfterIdleLoads = await exportButton.isEnabled();
  await page.screenshot({ path: join(evidence, "export-ready.png") });
  assert(report.idleRequestsHeld.length > 0, "The ambient layer did not ask for the idle clips.");
  assert.equal(report.exportEnabledWhileIdleLoads, false);
  assert.equal(report.exportEnabledAfterIdleLoads, true);
  save();

  await seek(80);
  const alive80 = await settled("alive-frame-80");
  await seek(16);
  const alive16 = await settled("alive-frame-16");
  report.frame16Changed = alive16 !== still16;
  report.frame80Changed = alive80 !== still80;
  report.aliveFramesDiffer = alive16 !== alive80;
  assert(report.frame16Changed && report.frame80Changed, "Switching the ambient layer on did not change the view of B.");
  assert(report.aliveFramesDiffer, "B holds one pose with the ambient layer on.");

  drawer = await openSubjectB();
  await energy.focus();
  for (let press = 0; press < 6; press += 1) await page.keyboard.press("ArrowRight");
  await frames();
  report.energyAfterSixSteps = (await storedB()).ambient.energy;
  assert(Math.abs(report.energyAfterSixSteps - 0.8) < 1e-9);
  await page.getByRole("button", { name: "Undo" }).click();
  await frames();
  report.energyAfterUndo = (await storedB()).ambient.energy;
  assert(Math.abs(report.energyAfterUndo - 0.75) < 1e-9);

  await alive.uncheck();
  await frames();
  report.ambientAfterOff = (await storedB()).ambient ?? null;
  assert.equal(report.ambientAfterOff, null);
  await seek(80);
  report.offMatchesStill = (await settled("off-frame-80")) === still80;
  assert(report.offMatchesStill, "Switching the ambient layer off did not give the frozen view back.");
  await page.getByRole("button", { name: "Undo" }).click();
  await frames();
  report.ambientAfterUndoingOff = (await storedB()).ambient ?? null;
  assert.equal(report.ambientAfterUndoingOff?.energy, 0.75);
  save();

  await shot(SHOT);
  drawer = await openSubjectB();
  report.checkedAfterReload = await alive.isChecked();
  report.energyAfterReload = Number(await energy.inputValue());
  assert.equal(report.checkedAfterReload, true);
  assert(Math.abs(report.energyAfterReload - 0.75) < 1e-9);
  await page.screenshot({ path: join(evidence, "after-reload.png") });

  const aliveDirections = await directions(await storedShot());
  report.directionsAlive = tally(aliveDirections);
  report.othersUnchanged = aliveDirections.every((frame, index) => Object.entries(frame).every(([actor, direction]) => actor === B || direction === stillDirections[index][actor]));
  writeFileSync(join(evidence, "directions-by-code-path.json"), JSON.stringify({ spec: SPEC, still: stillDirections, alive: aliveDirections }, null, 2) + "\n");
  save();
  assert.deepEqual(report.directionsAlive[B], { ambient: aliveDirections.length });
  assert(report.othersUnchanged, "B's ambient layer changed another actor's direction.");

  if (exporting) {
    await openDrawer("Scene output");
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((button) => button.textContent === "Export video conditions" && !button.disabled), undefined, { timeout: 30_000 });
    const started = Date.now();
    const download = page.waitForEvent("download", { timeout: 1_800_000 });
    await exportButton.click();
    const file = join(evidence, `${SHOT}-${SPEC}-conditions.tar`);
    await (await unlessReloaded(download)).saveAs(file);
    const manifest = JSON.parse(readTarFiles(file, ["manifest.json"]).get("manifest.json").toString("utf8"));
    writeFileSync(join(evidence, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    const exported = manifest.cameras.map((camera) => Object.fromEntries(camera.people.filter((person) => person.direction).map((person) => [person.persistentId, person.direction])));
    report.export = {
      seconds: Math.round((Date.now() - started) / 1000),
      frames: manifest.cameras.length,
      directions: tally(exported),
      mismatches: exported.flatMap((frame, index) => Object.entries(frame).filter(([actor, direction]) => aliveDirections[index][actor] !== direction).map(([actor]) => ({ index, actor }))).length,
    };
    save();
    assert.equal(report.export.frames, aliveDirections.length);
    assert.equal(report.export.mismatches, 0, "The exported directions differ from the code path.");
  }

  await shot("eval-amb-alive");
  drawer = await openSubjectB();
  report.evalAmbAlive = { checked: await alive.isChecked(), energy: Number(await energy.inputValue()), directions: tally(await directions(await storedShot("eval-amb-alive"))) };
  await drawer.screenshot({ path: join(evidence, "drawer-eval-amb-alive.png") });
  save();
  assert.equal(report.evalAmbAlive.checked, true);
  assert.equal(report.evalAmbAlive.energy, 0.5);
  assert.deepEqual(Object.keys(report.evalAmbAlive.directions[B]), ["ambient"]);
};
