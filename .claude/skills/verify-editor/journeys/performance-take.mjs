// Performance take journey: record a webcam take for actor A of eval-e-move, record a second take of the same span,
// pick the first, reload, and prove the condition bundle's `people` follow the take inside its span and nothing else.
//
//   VERIFY_EDITOR_FAKE_CAMERA=<person.y4m> VERIFY_EDITOR_POSE_MODEL=<pose_landmarker_lite.task> \
//     node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/performance-take.mjs --feature performance-take
//
// VERIFY_EDITOR_FACE_MODEL=<face_landmarker.task> is needed when the actor has face channels.
// VERIFY_EDITOR_EXPORT=0 skips the two condition exports (they take minutes in SwiftShader).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHOT = "eval-e-move";
const SPAN = { startFrame: 24, endFrame: 56 };
const OUTSIDE = 12;
const INSIDE = 40;
const SPEC = "wan2.1-vace-1.3b";
const MODELS = {
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task": process.env.VERIFY_EDITOR_POSE_MODEL,
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task": process.env.VERIFY_EDITOR_FACE_MODEL,
};
// OpenPose COCO-18 body indices in the manifest.
const ARMS = [2, 3, 4, 5, 6, 7];
const LOWER = [8, 9, 10, 11, 12, 13];
const SIDES = { Left: { shoulder: 5, elbow: 6, wrist: 7 }, Right: { shoulder: 2, elbow: 3, wrist: 4 } };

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

export default async ({ page, stage, evidence, assert, shot, capture }) => {
  for (const [url, path] of Object.entries(MODELS)) if (path) await page.route(url, (route) => route.fulfill({ path, contentType: "application/octet-stream" }));
  assert(process.env.VERIFY_EDITOR_FAKE_CAMERA, "Set VERIFY_EDITOR_FAKE_CAMERA to a Y4M video of a person.");
  const exporting = process.env.VERIFY_EDITOR_EXPORT !== "0";
  const report = { shot: SHOT, span: SPAN, fakeCamera: process.env.VERIFY_EDITOR_FAKE_CAMERA };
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
    return (await canvas.screenshot({ path: join(evidence, `${name}.png`), style: ".viewport-rig-warnings { visibility: hidden !important; }" })).toString("base64");
  };
  const difference = (a, b) => page.evaluate(async ([left, right]) => {
    const decode = async (data) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [x, y] = await Promise.all([decode(left), decode(right)]);
    let changed = 0;
    for (let index = 0; index < x.length; index += 4) if (Math.max(...[0, 1, 2].map((c) => Math.abs(x[index + c] - y[index + c]))) > 24) changed += 1;
    return changed;
  }, [a, b]);
  const openControls = async () => {
    await shot(SHOT);
    const toggle = stage.getByRole("button", { name: "샷 편집", exact: true });
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await controls.getByRole("combobox", { name: "모션 액터" }).selectOption({ index: 0 });
    report.actor = await controls.getByRole("combobox", { name: "모션 액터" }).inputValue();
  };
  const exportBundle = async (name) => {
    const output = stage.getByRole("button", { name: "Scene output" });
    await output.click();
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    const started = Date.now();
    const download = page.waitForEvent("download", { timeout: 1_800_000 });
    await stage.getByRole("button", { name: "Export video conditions" }).click();
    const file = join(evidence, `${name}.tar`);
    await (await download).saveAs(file);
    await output.click();
    report[`${name}Seconds`] = Math.round((Date.now() - started) / 1000);
    save();
    return JSON.parse(readTar(readFileSync(file)).get("manifest.json").toString("utf8"));
  };
  const webcam = async (on) => {
    await controls.getByRole("button", { name: on ? "웹캠 표정 켜기" : "웹캠 끄기" }).click();
    if (on) await controls.getByText(/웹캠 (표정과 )?상체 동작을 적용 중입니다/).waitFor({ timeout: 120_000 });
  };
  const record = async (name) => {
    await controls.getByRole("spinbutton", { name: "연기 시작 프레임" }).fill(String(SPAN.startFrame));
    await controls.getByRole("spinbutton", { name: "연기 끝 프레임 미포함" }).fill(String(SPAN.endFrame));
    await controls.getByRole("button", { name: "연기 녹화" }).click();
    const countdown = controls.getByLabel("녹화 카운트다운");
    await countdown.waitFor({ timeout: 20_000 });
    // Software rendering can take longer to screenshot than the countdown lasts, so the shown numbers are read too.
    const screenshot = capture(`${name}-countdown`, takePanel);
    const shown = [];
    for (let text = await countdown.textContent({ timeout: 1000 }).catch(() => null); text !== null; text = await countdown.textContent({ timeout: 1000 }).catch(() => null)) {
      if (shown.at(-1) !== text) shown.push(text);
      await page.waitForTimeout(100);
    }
    report[`${name}Countdown`] = shown;
    await screenshot;
    const saved = controls.getByText(/연기 take를 저장하고 적용했습니다/);
    await saved.waitFor({ timeout: 120_000 });
    report[`${name}Notice`] = await saved.textContent();
    await capture(`${name}-saved`, takePanel);
  };

  await openControls();
  await seek(OUTSIDE);
  const baseOutside = await shoot("baseline-outside");
  await seek(INSIDE);
  const baseInside = await shoot("baseline-inside");
  const baseline = exporting ? await exportBundle("baseline") : undefined;

  await webcam(true);
  await capture("webcam-on", controls);
  await record("take-1");
  await record("take-2");
  report.afterSecondTake = {
    take1: await controls.getByRole("button", { name: "Take 1 적용" }).getAttribute("aria-pressed"),
    take2: await controls.getByRole("button", { name: "Take 2 적용" }).getAttribute("aria-pressed"),
  };
  await controls.getByRole("button", { name: "Take 1 적용" }).click();
  report.afterPickingTake1 = {
    take1: await controls.getByRole("button", { name: "Take 1 적용" }).getAttribute("aria-pressed"),
    take2: await controls.getByRole("button", { name: "Take 2 적용" }).getAttribute("aria-pressed"),
  };
  assert.deepEqual(report.afterSecondTake, { take1: "false", take2: "true" });
  assert.deepEqual(report.afterPickingTake1, { take1: "true", take2: "false" });
  // The live webcam drives the rig over any take. Off, the rig shows the applied take.
  await webcam(false);
  save();

  await seek(OUTSIDE);
  const takeOutside = await shoot("take-outside");
  await seek(INSIDE);
  const takeInside = await shoot("take-inside");
  report.viewportChangedPixels = { outside: await difference(baseOutside, takeOutside), inside: await difference(baseInside, takeInside) };
  save();
  const taken = exporting ? await exportBundle("take") : undefined;

  await page.reload();
  await openControls();
  await seek(INSIDE);
  await capture("after-reload-panel", takePanel);
  const video = controls.getByLabel("Take 1 웹캠 영상");
  await video.waitFor({ timeout: 30_000 });
  report.videoAfterReload = await video.evaluate((element) => new Promise((done) => {
    const read = () => done({ readyState: element.readyState, width: element.videoWidth, height: element.videoHeight });
    if (element.readyState >= 1) read(); else element.addEventListener("loadedmetadata", read, { once: true });
  }));
  // The saved editor state holds the project as its own JSON envelope.
  const stored = JSON.parse(await page.evaluate(() => localStorage.getItem("sceneforge-editor-state-v3")));
  const shotDoc = Object.values(JSON.parse(stored.project).project.shots).find((item) => item.id === SHOT);
  const actor = shotDoc.subjects.find((subject) => subject.performanceTakes?.length);
  writeFileSync(join(evidence, "takes-after-reload.json"), JSON.stringify({ shotId: shotDoc.id, actor: actor.id, fps: shotDoc.time.fps, performanceTakes: actor.performanceTakes }, null, 2) + "\n");
  report.takesAfterReload = actor.performanceTakes.map(({ id, name, applied, span, source, video: file, body, face, checks }) => ({
    id, name, applied, span, source, video: file, face: Boolean(face), checks,
    body: body && { decides: body.decides, covers: body.covers, fps: body.fps, sourceFps: body.sourceFps, startFrame: body.startFrame, frames: body.frames.length, observedBody: body.frames.filter((frame) => frame.observed.body).length, provenance: body.provenance },
  }));
  assert.equal(actor.id, report.actor);
  assert.deepEqual(actor.performanceTakes.map((take) => [take.name, take.applied]), [["Take 1", true], ["Take 2", false]]);
  assert(report.videoAfterReload.width > 0, "The take's webcam video did not load after the reload.");
  save();

  if (!baseline || !taken) return;
  const applied = actor.performanceTakes.find((take) => take.applied);
  const person = (manifest, index) => manifest.cameras[index].people.find((item) => item.persistentId === actor.id);
  const largest = (a, b, points) => Math.max(...points.map((point) => a.body[point] && b.body[point] ? Math.max(...a.body[point].world.map((value, axis) => Math.abs(value - b.body[point].world[axis]))) : Infinity));
  const offsets = Object.fromEntries(applied.body.joints.map((joint, index) => [joint, applied.body.jointOffsets[index]]));
  const compared = baseline.cameras.map((camera, index) => {
    const [before, after] = [person(baseline, index), person(taken, index)];
    const inside = camera.shotFrame >= applied.span.startFrame && camera.shotFrame < applied.span.endFrame;
    const all = [...Array(before.body.length).keys()];
    const elbows = Object.fromEntries(Object.entries(SIDES).filter(([side]) => inside && applied.body.decides.includes(`${side}ForeArm`)).map(([side, joint]) => {
      // The elbow angle depends only on the forearm's local rotation, so it is the take's whatever the clip does above it.
      const q = takeRotation(applied.body, `${side}ForeArm`, camera.shotFrame, shotDoc.time.fps);
      const predicted = angle(offsets[`${side}ForeArm`], rotate(q, offsets[`${side}Hand`]));
      const [s, e, w] = [joint.shoulder, joint.elbow, joint.wrist].map((point) => after.body[point].world);
      const measured = angle(sub(e, s), sub(w, e));
      const [bs, be, bw] = [joint.shoulder, joint.elbow, joint.wrist].map((point) => before.body[point].world);
      return [side, { predicted: +predicted.toFixed(3), measured: +measured.toFixed(3), baseline: +angle(sub(be, bs), sub(bw, be)).toFixed(3) }];
    }));
    return { shotFrame: camera.shotFrame, inside, allJoints: largest(before, after, all), lower: largest(before, after, LOWER), arms: largest(before, after, ARMS), elbows };
  });
  const inside = compared.filter((frame) => frame.inside);
  const outside = compared.filter((frame) => !frame.inside);
  const elbowErrors = inside.flatMap((frame) => Object.values(frame.elbows).map((elbow) => Math.abs(elbow.predicted - elbow.measured)));
  report.people = {
    framesInside: inside.length,
    framesOutside: outside.length,
    outsideLargestJointChangeM: Math.max(...outside.map((frame) => frame.allJoints)),
    insideLargestLowerBodyChangeM: Math.max(...inside.map((frame) => frame.lower)),
    insideSmallestArmChangeM: Math.min(...inside.map((frame) => frame.arms)),
    insideLargestArmChangeM: Math.max(...inside.map((frame) => frame.arms)),
    elbowAngleChecks: elbowErrors.length,
    elbowAngleLargestErrorDegrees: +Math.max(...elbowErrors).toFixed(3),
    sample: inside[Math.floor(inside.length / 2)],
  };
  writeFileSync(join(evidence, "people-frames.json"), JSON.stringify(compared, null, 2) + "\n");
  save();
  assert.equal(report.people.outsideLargestJointChangeM, 0, "Joints outside the take's span moved.");
  assert.equal(report.people.insideLargestLowerBodyChangeM, 0, "The upper-body take moved the hips or legs.");
  assert(report.people.insideSmallestArmChangeM > 0.005, "An arm inside the span did not follow the take.");
  assert(elbowErrors.length > 0 && report.people.elbowAngleLargestErrorDegrees < 0.5, "Elbow angles in the bundle do not match the take.");
};
