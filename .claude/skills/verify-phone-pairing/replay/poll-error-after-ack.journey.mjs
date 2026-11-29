// F4 in the real editor UI: the phone's take is stored and acknowledged, then one editor poll fails in the network.
// Run with the verify-editor skill:
//   node .claude/skills/verify-editor/scripts/drive.mjs journey .claude/skills/verify-phone-pairing/replay/poll-error-after-ack.journey.mjs --feature phone-pairing-f4
export default async ({ page, stage, origin, assert, shot, capture }) => {
  await shot();
  await stage.getByRole("button", { name: "Camera trajectory" }).click();

  // Hold the editor's first poll in the browser until the phone has its 204, then drop that one poll.
  let release;
  const phoneAcknowledged = new Promise((done) => { release = done; });
  let dropped = false;
  await page.route("**/api/mobile-camera/pair", async (route) => {
    if (route.request().method() !== "GET" || dropped) return route.continue();
    await phoneAcknowledged;
    dropped = true;
    await route.abort("connectionreset");
  });

  await stage.getByRole("button", { name: "Connect phone via USB" }).click();
  const code = new URL(await stage.getByRole("textbox", { name: "Phone link" }).inputValue()).hash.slice(1);
  const takeUrl = `${origin}/api/mobile-camera/take`;
  const phone = { Authorization: `Bearer ${code}` };
  const settings = await (await fetch(takeUrl, { headers: phone })).json();
  const frames = Array.from({ length: settings.durationFrames }, (_, index) => ({
    timestampNs: Math.round(index * 1e9 / settings.fps), trackingState: "tracked",
    pose: { kind: "matrix", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 0.01, 1.6, 4, 1] },
  }));
  const sent = await fetch(takeUrl, { method: "POST", headers: { ...phone, "Content-Type": "application/json" }, body: JSON.stringify({ framework: "webxr", frames }) });
  assert.equal(sent.status, 204, "The phone should be told its take was sent.");
  await capture("1-phone-acknowledged-editor-waiting", stage);
  release();

  const panel = stage.getByRole("region", { name: "Phone camera" });
  await panel.getByRole("button", { name: "Connect phone via USB" }).waitFor();
  const notice = await panel.getByRole("status").innerText();
  await capture("2-editor-after-one-failed-poll", stage);

  const afterwards = await fetch(takeUrl, { headers: phone });
  assert.equal(afterwards.status, 404, "The editor's cleanup should have closed the pairing.");
  assert.equal(await stage.getByText("Phone take saved. The shot camera is selected.").count(), 0);
  console.log(JSON.stringify({ phoneSendStatus: sent.status, editorNotice: notice, pairingAfterNotice: afterwards.status, verdict: "reproduced: phone told 204, take discarded after one failed poll" }));
};
