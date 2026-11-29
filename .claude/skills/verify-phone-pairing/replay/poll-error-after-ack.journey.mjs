// F4 in the real editor UI: the server holds the phone's take, then one editor poll fails in the network.
// The editor must retry, save the take, and only then let the phone read "received".
// Run with the verify-editor skill:
//   node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-phone-pairing/replay/poll-error-after-ack.journey.mjs --feature phone-pairing-f4
export default async ({ page, stage, origin, assert, shot, capture }) => {
  await shot();
  await stage.getByRole("button", { name: "Camera trajectory" }).click();

  // Hold the editor's polls until the server holds the phone's take, then drop exactly one poll.
  let release;
  const held = new Promise((done) => { release = done; });
  let dropped = false;
  await page.route("**/api/mobile-camera/pair", async (route) => {
    if (route.request().method() !== "GET" || dropped) return route.continue();
    await held;
    dropped = true;
    await route.abort("connectionreset");
  });

  await stage.getByRole("button", { name: "Connect phone via USB" }).click();
  const code = new URL(await stage.getByRole("textbox", { name: "Phone link" }).inputValue()).hash.slice(1);
  const api = `${origin}/api/mobile-camera`;
  const phone = { Authorization: `Bearer ${code}` };
  const { settings } = await (await fetch(`${api}/session`, { headers: phone })).json();
  const frames = Array.from({ length: settings.durationFrames }, (_, index) => ({
    timestampNs: Math.round(index * 1e9 / settings.fps), trackingState: "tracked",
    pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 0.01, 1.6, 4, 1] },
  }));
  const take = {
    takeId: crypto.randomUUID(),
    slate: { shotId: "shot-phase1-edit-review", shotName: "Classroom", takeNumber: 1, focalLengthMm: 28 },
    session: { framework: "webxr", frames },
  };
  const sent = await fetch(`${api}/take`, { method: "POST", headers: { ...phone, "Content-Type": "application/json" }, body: JSON.stringify(take) });
  const receipt = async () => (await (await fetch(`${api}/take/${take.takeId}`, { headers: phone })).json()).state;
  assert.equal(sent.status, 200);
  const before = await receipt();
  assert.equal(before, "held", "The phone should only hear that the server holds the take.");
  await capture("1-server-holds-take-editor-waiting", stage);
  release();

  await stage.getByText("Take 1 saved to", { exact: false }).waitFor({ timeout: 15_000 });
  await capture("2-editor-after-one-failed-poll", stage);
  let after = await receipt();
  for (let tries = 0; after !== "received" && tries < 20; tries += 1) {
    await new Promise((done) => setTimeout(done, 150));
    after = await receipt();
  }
  assert.equal(after, "received");
  assert(dropped, "The journey should have dropped one poll.");
  console.log(JSON.stringify({ phoneReceiptBefore: before, droppedPolls: 1, editor: "Take 1 saved", phoneReceiptAfter: after, verdict: "fixed: a failed poll is retried and the take lands before the phone reads received" }));
};
