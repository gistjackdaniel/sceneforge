// Opens the page at two sizes, saves screenshots and prints cut 1's mean edit area (the generated clip's mask is 8.0%).
// node check.mjs URL OUT_DIR
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const [url, out] = process.argv.slice(2);
const browser = await chromium.launch();
await Promise.all([["desktop", 1280, 800], ["phone", 390, 844]].map(async ([name, width, height]) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("console", (m) => m.type() === "error" && console.log(name, m.text())); page.on("pageerror", (e) => console.log(name, e.message));
  await page.goto(url); await page.waitForTimeout(3000);
  await page.screenshot({ path: `${out}/${name}-hero.png` });
  await page.click("[data-mode=mask]:is(button)"); await page.click("[data-edit=remove]:is(button)"); await page.waitForTimeout(1500);
  await page.locator("#hero").screenshot({ path: `${out}/${name}-remove-mask.png` });
  await page.locator("#proof").scrollIntoViewIfNeeded(); await page.waitForTimeout(3000);
  await page.locator("#proof").screenshot({ path: `${out}/${name}-proof.png` });
  await page.locator("#stage").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => window.demoAreas, null, { timeout: 60000 });
  await page.click("#scenePlay"); await page.waitForTimeout(1500);
  await page.locator("#scene").screenshot({ path: `${out}/${name}-scene.png` });
  console.log(name, "sideways scroll:", await page.evaluate(() => document.documentElement.scrollWidth > innerWidth));
  if (name === "desktop") {
    const areas = await page.evaluate(() => window.demoAreas());
    console.log("mean area", [0, 1].map((i) => areas.reduce((sum, a) => sum + a[i], 0) / areas.length));
    const at = await page.locator(".dir").boundingBox(), area = () => page.locator("#cuts dd").allTextContents();
    const still = await area(), x = at.x + at.width * 0.7, y = at.y + at.height * 0.5;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 120, y - 20, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(1000);
    console.log("drag", still, "->", await area());
    await page.click("#behind"); await page.click("#box"); await page.waitForTimeout(1500);
    await page.locator("#scene").screenshot({ path: `${out}/${name}-scene-edited.png` });
  }
}));
await browser.close();
