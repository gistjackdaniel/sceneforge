// The production room's demo in both languages, clicked through from the empty shot to the recorded cut and its master.
// No Claude, no H3.
import { writeFileSync } from "node:fs";

const SAID = {
  ko: {
    room: "제작실", noCamera: "아직 카메라가 없습니다. 샷 제안을 받아", propose: "제안받기", shot: "빈자리로 들어오는 B", use: "이 샷으로", writing: "글 연출", hand: "스토리보드와 보이스에게 넘기기",
    allow: "허락", meet: "룩 회의를 열어 두 팀이", direction: "디렉션", open: "회의 열기", lines: "오간 말 36마디", adopt: "채택", editing: "편집", make: "컷 만들기",
    apart: "지금 샷은 그 컷의 샷과 다릅니다", looks: "채택하지 않은 룩이 5개", ready: "컷을 만들 차례입니다", differs: "프록시나 글과 다른 곳이 2개", stale: "프롬프트에서 빠졌습니다",
    finish: "마무리 맡기기", larger: "크기만 키우고 새 디테일은 만들지 않음", result: "결과부터 보기", fifth: "다섯 번째 컷입니다", other: "English",
  },
  en: {
    room: "Crew room", noCamera: "There is no camera yet. Ask for shot proposals", propose: "Propose shots", shot: "B walks into the gap", use: "Use this shot", writing: "Writing", hand: "Hand it to Storyboard and Voice",
    allow: "Allow", meet: "Open the look meeting and choose", direction: "Direction", open: "Open the meeting", lines: "36 lines said", adopt: "Adopt", editing: "Editing", make: "Make the cut",
    apart: "this shot is not the one it was made from", looks: "5 looks not adopted", ready: "Time to make the cut", differs: "differs from the proxy or your writing in 2 places", stale: "left the prompt",
    finish: "Hand over to finish", larger: "Only larger; no new detail is made", result: "See the result first", fifth: "The fifth cut, made on", other: "한국어",
  },
};

export default async ({ page: first, origin, evidence, assert, capture }) => {
  /** One demo from its first screen to its last, in a browser that already holds a person's own project. */
  const play = async (lang, page) => {
    const t = SAID[lang];
    const open = page.getByRole("button", { name: SAID.ko.room, exact: true });
    await page.goto(origin);
    await open.waitFor();
    await page.evaluate(() => localStorage.setItem("crew-demo-check", "mine"));
    const own = await page.evaluate(() => localStorage.getItem("sceneforge-editor-state-v3"));
    const room = page.getByLabel(t.room, { exact: true }).first();
    const go = async (name) => room.getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
    const korean = new Set();
    /** What the page shows or reads out in Korean, but the line spoken in the cut and the link to the Korean demo. */
    const look = async (name) => {
      await capture(`${lang}-${name}`, page);
      if (lang === "ko") return;
      const found = await page.evaluate(() => [...document.querySelectorAll("body *")].filter((node) => node.tagName === "OPTION" ? node.parentElement.checkVisibility() : node.checkVisibility()).flatMap((node) => [
        ...[...node.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE).map((child) => child.data),
        ...["aria-label", "title", "placeholder", "alt"].map((attribute) => node.getAttribute(attribute) ?? ""),
        node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement ? node.value : "",
      ]).filter((text) => /[가-힣]/.test(text.replaceAll("늦었네", "").replaceAll("한국어", ""))));
      for (const text of found) korean.add(text);
    };

    await page.goto(`${origin}/?demo=crew-room&from=start&pace=12${lang === "en" ? "&lang=en" : ""}`);
    await room.getByText(t.noCamera).waitFor();
    await look("1-start");
    await go(t.propose);
    const pick = room.locator("article", { hasText: t.shot });
    await pick.getByRole("button", { name: t.use }).waitFor({ timeout: 30_000 });
    await look("2-proposals");
    await pick.getByRole("button", { name: t.use }).click({ timeout: 30_000 });
    await look("3-camera");
    await go(t.writing);
    await go(t.hand);
    for (let left = 2; left > 0; left -= 1) await room.getByRole("button", { name: t.allow, exact: true }).first().click({ timeout: 30_000 });
    await room.getByText(t.meet).waitFor();
    await look("4-written");

    await go(t.direction);
    await go(t.open);
    await room.locator(".crew-line").nth(6).waitFor();
    const listening = await room.locator('li[data-tone="listening"]').count();
    await look("5-meeting");
    await room.getByText(t.lines).waitFor({ timeout: 60_000 });
    const adopt = room.getByRole("button", { name: t.adopt, exact: true });
    await go(t.editing);
    await go(t.make);
    const refusal = await room.getByText(t.apart).textContent({ timeout: 20_000 });
    assert(refusal.includes(t.looks), "A shot without the looks must not get the recorded cut.");
    await look("6-refused");
    await go(t.direction);
    while (await adopt.count()) await adopt.first().click();
    await look("7-adopted");
    await room.getByText(t.ready).waitFor();
    await go(t.editing);
    await go(t.make);
    await room.getByText(t.differs).waitFor({ timeout: 30_000 });
    assert(await room.getByText(t.stale).count() === 0, "The camera chosen here must read as the recorded one, so nothing decided on it is dropped.");
    const video = await page.evaluate(async () => {
      const clips = [...document.querySelectorAll(".crew-screen video")];
      await Promise.all(clips.map((clip) => clip.readyState >= 1 || new Promise((done) => clip.addEventListener("loadedmetadata", done, { once: true }))));
      return clips.map((clip) => ({ src: clip.getAttribute("src"), seconds: clip.duration, width: clip.videoWidth }));
    });
    assert(video.length === 2 && video.every((clip) => Math.abs(clip.seconds - 8) < 0.1), "The cut and its proxy must both play.");
    await look("8-cut");
    await go(t.finish);
    await room.getByText(t.larger).waitFor({ timeout: 60_000 });
    await look("9-master");

    await go(t.writing);
    const sheet = (await room.locator(".crew-sheet li p").allTextContents()).join("\n");
    assert(sheet.length > 2000, "The prompt sheet must be written from the shot.");
    await look("10-prompt");

    await room.getByRole("link", { name: t.result }).click();
    await room.getByText(t.fifth).waitFor();
    await go(t.editing);
    await room.getByText(t.differs).waitFor();
    await look("11-finished");
    assert(korean.size === 0, `The English demo shows Korean: ${[...korean].join(" | ")}`);
    await room.getByRole("link", { name: t.other, exact: true }).click();
    await page.getByLabel(SAID[lang === "ko" ? "en" : "ko"].room, { exact: true }).first().waitFor();

    await page.goto(origin);
    await open.waitFor();
    const kept = await page.evaluate(() => localStorage.getItem("sceneforge-editor-state-v3"));
    const keys = await page.evaluate(() => Object.keys(localStorage).sort());
    assert(JSON.parse(kept).project.length === JSON.parse(own).project.length && !kept.includes(t.shot), "The demo must leave the person's own project alone.");
    assert(!keys.some((key) => /askedCuts|openSessions|masters|taste|crewRoom/.test(key)), `The demo left ${keys} in the browser.`);
    return { listening, refusal, video, sheet, keys };
  };
  const crashed = [];
  const second = await first.context().browser().newPage({ viewport: first.viewportSize() });
  second.on("pageerror", (error) => crashed.push(error.message));
  const [ko, en] = await Promise.all([play("ko", first), play("en", second)]);
  assert.deepEqual(crashed, [], "The English demo threw errors.");
  assert(ko.sheet === en.sheet, "The video model must read the same text in both demos.");
  writeFileSync(`${evidence}/verification.json`, JSON.stringify({ ko, en }, null, 2));
};
