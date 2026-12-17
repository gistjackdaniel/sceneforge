// Score preview journey (actor identity plan, I8): put each score an actor agent wrote on actor A of eval-k1-high,
// compiled by the editor's own compileScore, and export each take's H3 bundle for the director to pick from.
//
//   VERIFY_EDITOR_SCORES=<scores.json> VERIFY_EDITOR_PACK=<pack.json> [VERIFY_EDITOR_GPU=1] \
//     node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-editor/journeys/score-preview.mjs --feature score-preview
//
// scores.json is artifacts/identity/scores-<shot>.json. pack.json is its pack with each idiom's `body`, a take body track
// read from the performer's video (POST /api/takes/body); it holds a person's recorded motion, so it stays outside the
// repository. The editor has no command for a score yet, so the journey writes the compiled actor into the saved state.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SHOT = "eval-k1-high";
const SPEC = "h3-ref2va";
const STATE = "sceneforge-editor-state-v3";

export default async ({ page, stage, evidence, assert, shot, capture }) => {
  const { scores } = JSON.parse(readFileSync(process.env.VERIFY_EDITOR_SCORES, "utf8"));
  const pack = JSON.parse(readFileSync(process.env.VERIFY_EDITOR_PACK, "utf8"));
  const report = { shot: SHOT, pack: pack.id, takes: [] };
  const save = () => writeFileSync(join(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
  const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const seek = async (frame) => {
    await stage.getByRole("slider", { name: "샷 프레임" }).evaluate((element, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, frame);
    await frames();
    await page.waitForTimeout(1000);
  };

  for (const score of scores) {
    await shot(SHOT);
    const compiled = await page.evaluate(async ({ key, shotId, pack, score }) => {
      const { compileScore, identityPackSchema, performanceScoreSchema } = await import("/src/domain/performance/score.ts");
      const stored = JSON.parse(localStorage.getItem(key));
      const envelope = JSON.parse(stored.project);
      const target = envelope.project.shots[shotId];
      const index = target.subjects.findIndex((subject) => subject.kind === "human");
      target.subjects[index] = compileScore(target.subjects[index], identityPackSchema.parse(pack), performanceScoreSchema.parse(score),
        { fps: target.time.fps, durationFrames: target.time.durationFrames }, new Date().toISOString());
      stored.project = JSON.stringify(envelope);
      localStorage.setItem(key, JSON.stringify(stored));
      const actor = target.subjects[index];
      return { actor: actor.id, breath: actor.breath, takes: actor.performanceTakes.map(({ name, span, applied, body }) => ({ name, span, applied, decides: body.decides })) };
    }, { key: STATE, shotId: SHOT, pack, score });
    await page.reload();
    await shot(SHOT);
    // Reading the take back from the reloaded editor proves it kept the compiled actor.
    const kept = await page.evaluate(({ key, shotId, actor }) => {
      const subject = JSON.parse(JSON.parse(localStorage.getItem(key)).project).project.shots[shotId].subjects.find((item) => item.id === actor);
      return { breath: subject.breath, takes: (subject.performanceTakes ?? []).filter((take) => take.applied).map((take) => take.name) };
    }, { key: STATE, shotId: SHOT, actor: compiled.actor });
    for (const frame of [72, 100]) {
      await seek(frame);
      await canvas.screenshot({ path: join(evidence, `${score.name.replace(/\W+/g, "-")}-f${frame}.png`), style: ".viewport-rig-warnings { visibility: hidden !important; }" });
    }
    const output = stage.getByRole("button", { name: "Scene output" });
    await output.click();
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    const download = page.waitForEvent("download", { timeout: 1_800_000 });
    await stage.getByRole("button", { name: "Export video conditions" }).click();
    await (await download).saveAs(join(evidence, `${score.name.replace(/\W+/g, "-")}.tar`));
    await output.click();
    report.takes.push({ name: score.name, pitch: score.pitch, compiled, kept });
    save();
    assert.deepEqual(kept.takes, score.idioms.map((idiom) => idiom.label), `The editor did not keep the idioms of "${score.name}".`);
    assert.equal(kept.breath?.perMinute, score.breath?.perMinute ?? pack.breath.perMinute);
  }
};
