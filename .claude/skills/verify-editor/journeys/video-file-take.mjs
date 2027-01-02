// Video file take journey: give actor A of eval-k1-high a take read from a video file by GEM-X on the editor server,
// apply it, and prove the condition bundle's `people` bend the elbows (and with a full take the knees) as the take turns
// them. An upper take leaves the knees as the shot's motion has them.
//
//   VERIFY_EDITOR_TAKE_VIDEO=<person.mp4> [VERIFY_EDITOR_TAKE_START=2] [VERIFY_EDITOR_TAKE_SPAN=0,128] [VERIFY_EDITOR_TAKE_COVERS=full|upper] \
//   [VERIFY_EDITOR_TAKE_PARTS=moving|all] [VERIFY_EDITOR_EXPORT=1] [VERIFY_EDITOR_GPU=1] \
//     node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/video-file-take.mjs --feature video-file-take
//
// The editor server needs GEMX_PYTHON in .env.local. GEM-X reads about 10 seconds per second of video on an RTX 5080,
// and needs the GPU free of H3. VERIFY_EDITOR_EXPORT=1 also exports the shot's H3 bundle, before and after the take.
// The video shows a real person: its frames stay out of the evidence. The panel's preview is hidden in screenshots.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SHOT = "eval-k1-high";
const SPEC = "h3-ref2va";
const INSIDE = 64;
// OpenPose COCO-18 body indices in the manifest.
const LIMBS = {
  LeftForeArm: { from: 5, at: 6, to: 7, next: "LeftHand" },
  RightForeArm: { from: 2, at: 3, to: 4, next: "RightHand" },
  LeftShin: { from: 11, at: 12, to: 13, next: "LeftFoot" },
  RightShin: { from: 8, at: 9, to: 10, next: "RightFoot" },
};
const HIDE_PREVIEW = ".video-file-take video, .performance-take video { visibility: hidden !important; }";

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

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (v) => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, unit(a).reduce((sum, value, axis) => sum + value * unit(b)[axis], 0)))) * 180 / Math.PI;
const mul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
const rotate = (q, v) => mul(mul(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);
const slerp = (a, b, t) => {
  let d = a.reduce((sum, value, axis) => sum + value * b[axis], 0);
  const c = d < 0 ? b.map((value) => -value) : b;
  d = Math.abs(d);
  if (d > 0.9995) { const q = a.map((value, axis) => value + (c[axis] - value) * t); const l = Math.hypot(...q); return q.map((value) => value / l); }
  const theta = Math.acos(d);
  return a.map((value, axis) => (value * Math.sin((1 - t) * theta) + c[axis] * Math.sin(t * theta)) / Math.sin(theta));
};
/** The take's local rotation of a joint at a shot frame, as the editor samples it. */
const takeRotation = (body, joint, shotFrame, shotFps) => {
  const column = body.decides.indexOf(joint);
  const last = body.frames.length - 1;
  const position = Math.min(last, Math.max(0, ((shotFrame - body.startFrame) / shotFps) * body.fps));
  const index = Math.floor(position);
  return slerp(body.frames[index].rotations[column], body.frames[Math.min(index + 1, last)].rotations[column], position - index);
};

export default async ({ page, stage, evidence, assert, shot }) => {
  const source = process.env.VERIFY_EDITOR_TAKE_VIDEO;
  assert(source, "Set VERIFY_EDITOR_TAKE_VIDEO to a video of one person.");
  const start = Number(process.env.VERIFY_EDITOR_TAKE_START ?? 2);
  const covers = process.env.VERIFY_EDITOR_TAKE_COVERS ?? "full";
  const span = process.env.VERIFY_EDITOR_TAKE_SPAN?.split(",").map(Number);
  const parts = process.env.VERIFY_EDITOR_TAKE_PARTS;
  const exporting = process.env.VERIFY_EDITOR_EXPORT === "1";
  const report = { shot: SHOT, video: resolve(source), start, covers };
  const save = () => writeFileSync(join(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
  const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
  const controls = stage.getByRole("complementary", { name: "샷 편집" });
  const takePanel = controls.getByRole("group", { name: "연기 take", exact: true });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const seek = async (frame) => {
    await stage.getByRole("slider", { name: "샷 프레임" }).evaluate((element, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, frame);
    await frames();
  };
  const shoot = async (name) => {
    await frames();
    await page.waitForTimeout(1500);
    await canvas.screenshot({ path: join(evidence, `${name}.png`), style: ".viewport-rig-warnings { visibility: hidden !important; }" });
  };
  const panel = (name) => takePanel.screenshot({ path: join(evidence, `${name}.png`), style: HIDE_PREVIEW });
  const exportBundle = async (name) => {
    const output = stage.getByRole("button", { name: "Scene output" });
    await output.click();
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    const started = Date.now();
    const download = page.waitForEvent("download", { timeout: 3_600_000 });
    await stage.getByRole("button", { name: "Export video conditions" }).click();
    const file = join(evidence, `${name}.tar`);
    await (await download).saveAs(file);
    await output.click();
    report[`${name}ExportSeconds`] = Math.round((Date.now() - started) / 1000);
    save();
    return JSON.parse(readTar(readFileSync(file)).get("manifest.json").toString("utf8"));
  };

  await shot(SHOT);
  const toggle = stage.getByRole("button", { name: "샷 편집", exact: true });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await controls.getByRole("combobox", { name: "모션 액터" }).selectOption({ index: 0 });
  report.actor = await controls.getByRole("combobox", { name: "모션 액터" }).inputValue();
  await seek(INSIDE);
  await shoot("baseline-inside");
  const baseline = exporting ? await exportBundle("baseline") : undefined;

  // The span is the whole shot unless VERIFY_EDITOR_TAKE_SPAN names one. The video's stretch from `start` fills it.
  const duration = Number(await controls.getByRole("spinbutton", { name: "연기 끝 프레임 미포함" }).getAttribute("max"));
  const [from, to] = span ?? [0, duration];
  await controls.getByRole("spinbutton", { name: "연기 시작 프레임" }).fill(String(from));
  await controls.getByRole("spinbutton", { name: "연기 끝 프레임 미포함" }).fill(String(to));
  await takePanel.getByLabel("연기 영상 파일").setInputFiles(resolve(source));
  const fileTake = takePanel.getByRole("group", { name: "영상 파일로 연기 take" });
  await fileTake.waitFor({ timeout: 30_000 });
  await fileTake.getByRole("spinbutton", { name: "영상의 연기 시작 (초)" }).fill(String(start));
  await fileTake.getByRole("radio", { name: covers === "upper" ? "상체 (다리는 샷의 모션)" : "전신 (다리까지)" }).check();
  if (parts) await fileTake.getByRole("checkbox", { name: /움직인 부위만 얹기/ }).setChecked(parts === "moving");
  report.parts = await fileTake.getByRole("checkbox", { name: /움직인 부위만 얹기/ }).isChecked() ? "moving" : "all";
  await panel("aligning");
  const started = Date.now();
  await fileTake.getByRole("button", { name: "몸 읽기" }).click();
  const saved = takePanel.getByText(/영상에서 연기 take를 만들고 적용했습니다/);
  await saved.waitFor({ timeout: 1_200_000 });
  report.readSeconds = Math.round((Date.now() - started) / 1000);
  report.notice = await saved.textContent();
  await panel("saved");
  save();

  await seek(INSIDE);
  await shoot("take-inside");
  const stored = JSON.parse(await page.evaluate(() => localStorage.getItem("sceneforge-editor-state-v3")));
  const shotDoc = Object.values(JSON.parse(stored.project).project.shots).find((item) => item.id === SHOT);
  const actor = shotDoc.subjects.find((subject) => subject.id === report.actor);
  const take = actor.performanceTakes?.find((item) => item.applied);
  assert(take, "The actor has no applied take.");
  report.take = {
    name: take.name, source: take.source, span: take.span, video: take.video, checks: take.checks,
    body: { decides: take.body.decides.length, covers: take.body.covers, fps: take.body.fps, sourceFps: take.body.sourceFps, startFrame: take.body.startFrame,
      frames: take.body.frames.length, observedBody: take.body.frames.filter((frame) => frame.observed.body).length, provenance: take.body.provenance },
  };
  save();
  assert.equal(take.source, "file");
  assert.equal(take.body.covers, covers);
  assert.equal(take.video.preRollMs, Math.round(start * 1000));

  if (!baseline) return;
  const taken = await exportBundle("take");
  const person = (manifest, index) => manifest.cameras[index].people.find((item) => item.persistentId === actor.id);
  const offsets = Object.fromEntries(take.body.joints.map((joint, index) => [joint, take.body.jointOffsets[index]]));
  // A limb's bend depends only on the lower bone's local rotation: the take's, whatever the hips and spine do above it.
  const inSpan = (frame) => frame >= take.span.startFrame && frame < take.span.endFrame;
  const decided = Object.entries(LIMBS).filter(([joint]) => take.body.decides.includes(joint));
  const compared = taken.cameras.filter((camera) => inSpan(camera.shotFrame)).map((camera) => {
    const index = taken.cameras.indexOf(camera);
    const [before, after] = [person(baseline, index), person(taken, index)];
    const limbs = Object.fromEntries(decided.map(([joint, { from, at, to, next }]) => {
      const q = takeRotation(take.body, joint, camera.shotFrame, shotDoc.time.fps);
      const predicted = angle(offsets[joint], rotate(q, offsets[next]));
      const [a, b, c] = [from, at, to].map((point) => after.body[point]?.world);
      const [x, y, z] = [from, at, to].map((point) => before.body[point]?.world);
      return [joint, { predicted: +predicted.toFixed(3), measured: a && b && c ? +angle(sub(b, a), sub(c, b)).toFixed(3) : null,
        baseline: x && y && z ? +angle(sub(y, x), sub(z, y)).toFixed(3) : null }];
    }));
    const hips = (body) => body[8] && body[11] ? body[8].world.map((value, axis) => (value + body[11].world[axis]) / 2) : null;
    const [h0, h1] = [hips(before.body), hips(after.body)];
    // Joints the take leaves follow the shot's motion: an upper take keeps the hips and legs exactly where they were.
    const legs = [8, 9, 10, 11, 12, 13].filter((point) => before.body[point] && after.body[point])
      .map((point) => Math.max(...before.body[point].world.map((value, axis) => Math.abs(value - after.body[point].world[axis]))));
    return { shotFrame: camera.shotFrame, limbs, hipsShiftM: h0 && h1 ? +Math.hypot(h1[0] - h0[0], h1[2] - h0[2]).toFixed(4) : null,
      legsLargestChangeM: legs.length ? Math.max(...legs) : null };
  });
  const errors = compared.flatMap((frame) => Object.values(frame.limbs).filter((limb) => limb.measured !== null).map((limb) => Math.abs(limb.predicted - limb.measured)));
  const changes = compared.flatMap((frame) => Object.values(frame.limbs).filter((limb) => limb.measured !== null && limb.baseline !== null).map((limb) => Math.abs(limb.measured - limb.baseline)));
  report.people = {
    frames: compared.length,
    limbChecks: errors.length,
    limbAngleLargestErrorDegrees: +Math.max(...errors).toFixed(3),
    limbAngleMedianChangeFromBaselineDegrees: +changes.sort((a, b) => a - b)[Math.floor(changes.length / 2)].toFixed(3),
    hipsLargestHorizontalShiftM: Math.max(...compared.map((frame) => frame.hipsShiftM ?? 0)),
    legsLargestChangeM: Math.max(...compared.map((frame) => frame.legsLargestChangeM ?? 0)),
  };
  writeFileSync(join(evidence, "people-frames.json"), JSON.stringify(compared, null, 2) + "\n");
  save();
  assert(errors.length > 0 && report.people.limbAngleLargestErrorDegrees < 0.5, "The bends of the limbs the take decides do not match the take.");
  assert(report.people.limbAngleMedianChangeFromBaselineDegrees > 1, "The take did not change the limbs from the shot's own motion.");
  if (covers === "upper") assert.equal(report.people.legsLargestChangeM, 0, "The upper take moved the hips or legs.");
};
