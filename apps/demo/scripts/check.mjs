// Opens the page at two sizes, saves screenshots and prints the films' lengths and cut 1's mean edit area (the generated clip's mask is 8.0%).
// Then directs the crew room's shot from its empty scene to the recorded cut, and prints the length of its prompt.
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
    console.log("films, seconds:", await page.evaluate(() => Promise.all([...document.querySelectorAll("video.film")].map((film) => new Promise((done) => { film.onloadedmetadata = () => done(Math.round(film.duration)); film.onerror = () => done(`${film.src} is missing`); film.preload = "metadata"; film.load(); })))));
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
const room = await browser.newPage({ viewport: { width: 1600, height: 900 } });
room.on("response", (r) => r.status() >= 400 && console.log("crew room", r.status(), r.url())); room.on("pageerror", (e) => console.log("crew room", e.message));
const press = (name) => room.locator(".crew-room").getByRole("button", { name, exact: true }).first().click({ timeout: 60000 });
const desk = (name) => room.locator(".crew-room").getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
const sheet = async (text) => { await room.locator(".crew-sheet .crew-quiet", { hasText: text }).waitFor({ timeout: 60000 }); console.log("crew room prompt:", await room.locator(".crew-sheet .crew-quiet").first().innerText()); };
await room.goto(new URL("crew-room/?lang=en&from=start&pace=10", url).href);
await press("Propose shots");
await room.locator("article", { hasText: "B walks into the gap" }).getByRole("button", { name: "Use this shot" }).click({ timeout: 60000 });
await desk("Writing"); await press("Hand it to Storyboard and Voice"); await press("Allow"); await press("Allow"); await sheet("4,049 characters");
await desk("Direction"); await press("Open the meeting"); await room.getByText("36 lines said").waitFor({ timeout: 60000 });
while (await room.getByRole("button", { name: "Adopt", exact: true }).count()) await press("Adopt");
await desk("Writing"); await sheet("5,345 characters");
await desk("Editing"); await press("Make the cut"); await room.getByText("in 2 places").waitFor({ timeout: 60000 });
await room.screenshot({ path: `${out}/crew-room.png` }); console.log("crew room: cut shown");
await browser.close();
