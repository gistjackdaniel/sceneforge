// The production room without the video model: looking at a proposal changes nothing, a choice becomes a sentence, and a
// changed camera takes out the sentences that leaned on the old one. Needs Claude on the server (see features/crew-room.md)
// or the sessions of an earlier run in .local/crew.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const SHOT = process.env.VERIFY_CREW_SHOT ?? "eval-k1-high";

export default async ({ page, stage, origin, evidence, assert, capture }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  page.setDefaultTimeout(15_000);
  let sheet = "", writes = 0;
  page.on("response", async (response) => {
    if (response.request().method() !== "POST" || !response.url().endsWith("/api/h3/jobs/prompt")) return;
    const body = await response.json().catch(() => ({}));
    if (body.prompt) { sheet = body.prompt; writes += 1; }
  });
  const settled = async (since, name) => {
    for (let wait = 0; wait < 100 && writes <= since; wait += 1) await page.waitForTimeout(100);
    await page.waitForTimeout(900);
    writeFileSync(join(evidence, `${name}.txt`), sheet);
    return sheet;
  };
  // The editor remembers that the room was open, and the same button closes it.
  const enter = async () => {
    const door = stage.getByRole("button", { name: "제작실" });
    if (await door.getAttribute("aria-pressed") !== "true") await door.click();
  };
  await page.goto(origin);
  await stage.getByRole("combobox", { name: "샷 선택" }).selectOption(SHOT);
  await enter();
  const room = page.getByRole("complementary", { name: "제작실" });
  const desk = (name) => room.getByRole("navigation").getByRole("button", { name }).click();
  const plain = await settled(0, "prompt-0-plain");

  await room.getByLabel("관객이 느껴야 할 것").fill("반갑게 인사하는데, 말하지 않은 일이 있다는 게 새어 나온다.");
  await room.getByLabel("관객이 느껴야 할 것").blur();
  const cards = room.locator(".crew-proposal"), looks = room.locator(".crew-choice");
  const idle = () => page.waitForFunction(() => !document.querySelector(".crew-usage"), undefined, { timeout: 300_000 });
  if (!await cards.count()) {
    await room.getByLabel("원하는 분위기").fill("긴장");
    await room.getByRole("button", { name: "제안받기" }).click();
    await cards.first().waitFor({ timeout: 300_000 }); await idle();
  }
  if (!await looks.count()) {
    await room.getByRole("button", { name: "회의 열기" }).click();
    await looks.first().waitFor({ timeout: 300_000 }); await idle();
  }
  await page.waitForFunction(() => document.querySelectorAll(".crew-strip-stills img").length >= 3, undefined, { timeout: 120_000 });
  await capture("1-direction");

  await cards.first().getByRole("button", { name: "월드에서 보기", exact: true }).click();
  await page.waitForTimeout(700);
  await capture("2-proposal-in-the-world");
  await cards.first().getByRole("button", { name: "내 샷으로 돌아가기" }).click();
  await page.waitForTimeout(900);
  assert.equal(sheet, plain, "Looking at a proposal must not change the prompt.");

  let mark = writes;
  for (let index = 0, count = await looks.count(); index < count; index += 1) await looks.nth(index).getByRole("button", { name: "채택" }).click();
  const adopted = await settled(mark, "prompt-1-adopted");
  assert.ok(adopted.length > plain.length, "A choice must become a sentence of the prompt.");
  await capture("3-adopted");

  mark = writes;
  await cards.last().getByRole("button", { name: "이 샷으로" }).click();
  await settled(mark, "prompt-2-camera");
  await desk(/글 연출/);
  await capture("4-camera-changed");
  const stale = await room.locator(".crew-stale").allInnerTexts();
  writeFileSync(join(evidence, "verification.json"), JSON.stringify({ shot: SHOT, plain: plain.length, adopted: adopted.length, afterCamera: sheet.length, droppedByCamera: stale }, null, 2) + "\n");

  const before = sheet;
  mark = writes;
  await page.reload();
  await enter();
  assert.equal(await settled(mark, "prompt-3-reloaded"), before, "The prompt must survive a reload.");
  await desk(/글 연출/);
  assert.equal((await room.locator(".crew-stale").count()), stale.length, "The dropped decisions must survive a reload.");
};
