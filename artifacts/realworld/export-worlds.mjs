// Realistic-world clips: for each RW two-shot, import its photo world GLB through the shot drawer's "3D 배경 가져오기"
// file input, the way a user does, then export the H3 conditions bundle from Scene output. Throwaway journey.
// The GLBs come from world_mesh.py on worlds/<world>.png, written to .local/realworld/meshes/<world>.glb.
//
//   VERIFY_EDITOR_GPU=1 [RW_ONLY=cafe,park] \
//     node .claude/skills/verify-editor/scripts/drive.mjs journey artifacts/realworld/export-worlds.mjs --feature realworld
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const WORLDS = ["cafe", "office", "park", "street", "bookstore"];
const SPEC = "h3-ref2va";

export default async ({ page, stage, evidence, assert, shot }) => {
  const only = process.env.RW_ONLY?.split(",");
  const report = { worlds: [] };
  const save = () => writeFileSync(join(evidence, "verification.json"), JSON.stringify(report, null, 2) + "\n");
  const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  const seek = async (frame) => {
    await stage.getByRole("slider", { name: "샷 프레임" }).evaluate((element, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    }, frame);
    await frames();
    await page.waitForTimeout(1500);
  };
  for (const photo of WORLDS) {
    if (only && !only.includes(photo)) continue;
    const id = `eval-rw-${photo}`;
    const started = Date.now();
    await shot(id);
    const toggle = stage.getByRole("button", { name: "샷 편집" });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const drawer = stage.getByRole("complementary", { name: "샷 편집" });
    await drawer.locator("summary", { hasText: "3D 배경 가져오기" }).click();
    await drawer.getByLabel("GLB 파일").setInputFiles(resolve(`.local/realworld/meshes/${photo}.glb`));
    const version = drawer.getByRole("combobox").filter({ has: page.locator("option", { hasText: photo }) });
    await version.waitFor({ state: "visible", timeout: 120_000 });
    await stage.locator(".production-controls[data-ready='true']").waitFor({ state: "attached", timeout: 120_000 });
    await page.waitForTimeout(4000);
    await drawer.getByRole("button", { name: "닫기" }).click();
    for (const frame of [0, 127]) {
      await seek(frame);
      await canvas.screenshot({ path: join(evidence, `${id}-f${frame}.png`), style: ".viewport-rig-warnings { visibility: hidden !important; }" });
    }
    const output = stage.getByRole("button", { name: "Scene output" });
    await output.click();
    await stage.getByRole("combobox", { name: "Condition video model" }).selectOption(SPEC);
    const download = page.waitForEvent("download", { timeout: 1_800_000 });
    await stage.getByRole("button", { name: "Export video conditions" }).click();
    const target = join(evidence, `${id}-h3-ref2va-conditions.tar`);
    await (await download).saveAs(target);
    await output.click();
    report.worlds.push({ id, photo, glb: `.local/realworld/meshes/${photo}.glb`, bundle: target, seconds: Math.round((Date.now() - started) / 1000) });
    save();
    console.log(JSON.stringify(report.worlds.at(-1)));
  }
  assert.ok(report.worlds.length > 0, "No world was exported.");
};
