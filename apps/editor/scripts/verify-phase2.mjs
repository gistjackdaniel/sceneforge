import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const origin = process.env.SCENEFORGE_ORIGIN || "http://localhost:4173";
const marker = process.argv.includes("--marker");
const ios = marker || process.argv.includes("--ios");
const qr = ios || process.argv.includes("--qr");
const output = resolve(process.env.SCENEFORGE_EVIDENCE_DIR || fileURLToPath(new URL("../../../.local/phase2", import.meta.url)));
await mkdir(output, { recursive: true });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function unpackTar(archive) {
  const files = new Map();
  for (let offset = 0; archive[offset];) {
    const header = archive.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString().split("\0")[0];
    const size = Number.parseInt(header.subarray(124, 136).toString(), 8);
    files.set(name, archive.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: [
  "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
  // Chrome's fake microphone plays a tone, so the phone's scratch audio has real bytes.
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
] });
try {
  const desktop = await browser.newContext({ viewport: { width: 1496, height: 900 }, acceptDownloads: true });
  const editor = await desktop.newPage();
  const errors = [];
  editor.on("pageerror", (error) => errors.push(error.message));
  await editor.goto(origin);
  const stage = editor.getByRole("region", { name: "Scene workspace" });
  const picker = stage.getByRole("combobox", { name: "샷 선택" });
  const chip = (state) => stage.getByRole("button", { name: new RegExp(`^Phone session: ${state}`) });
  await stage.getByRole("button", { name: "Scene", exact: true }).click();
  await picker.selectOption("shot-phase1-edit-review");
  await stage.getByRole("button", { name: "Camera trajectory" }).click();
  await stage.getByRole("button", { name: "Connect phone via USB" }).click();
  const link = stage.getByRole("textbox", { name: "Phone link" });
  await link.waitFor();
  const ended = new URL(await link.inputValue());
  const phoneRoute = (path) => `${origin}/api/mobile-camera${path}`;
  await stage.getByRole("button", { name: "End session" }).click();
  await stage.getByRole("button", { name: qr ? "Connect phone with QR" : "Connect phone via USB" }).click();
  if (qr) {
    await stage.getByRole("list", { name: "Linking stages" }).waitFor();
    await editor.screenshot({ path: resolve(output, "desktop-linking.png") });
  }
  await link.waitFor({ timeout: 90_000 }).catch(async (error) => {
    const detail = await stage.getByRole("region", { name: "Phone camera" }).innerText();
    throw new Error(detail, { cause: error });
  });
  assert.equal((await fetch(phoneRoute("/session"), { headers: { Authorization: `Bearer ${ended.hash.slice(1)}` } })).status, 404);
  const connected = new URL(await link.inputValue());
  const code = connected.hash.slice(1);
  if (qr) {
    assert.equal(connected.protocol, "https:");
    assert.match(connected.hostname, /\.trycloudflare\.com$/);
    const image = stage.getByRole("img", { name: "Phone camera pairing QR code" });
    await image.waitFor();
    assert(await image.evaluate((element) => element.complete && element.naturalWidth > 0));
    assert.equal((await fetch(connected.origin)).status, 404);
    assert.equal((await fetch(`${connected.origin}/api/mobile-camera/pair`, { method: "POST" })).status, 404);
  }
  assert.equal((await fetch(phoneRoute("/pair"), { headers: { Authorization: `Bearer ${code}` } })).status, 404);
  await editor.screenshot({ path: resolve(output, "desktop-pairing.png"), mask: [link], maskColor: "#37463d" });

  const mobile = await browser.newContext({
    viewport: { width: 412, height: 800 }, isMobile: true, hasTouch: true,
    ...(ios ? { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1" } : {}),
  });
  await mobile.grantPermissions(["microphone"]);
  // Seconds since the phone started rolling, so each take sees the same simulated camera move.
  await mobile.addInitScript(() => {
    let rolledAt;
    window.__rollSeconds = () => {
      const rolling = document.querySelector("#camera-overlay")?.dataset.state === "rolling";
      if (!rolling) rolledAt = undefined;
      else rolledAt ??= performance.now();
      return rolledAt === undefined ? 0 : (performance.now() - rolledAt) / 1000;
    };
  });
  if (marker) {
    await stage.getByRole("button", { name: "Show tracking marker" }).click();
    const dialog = editor.getByRole("dialog", { name: "Tracking marker" });
    const markerImage = await dialog.getByRole("img", { name: "Camera tracking marker" }).evaluate((canvas) => canvas.toDataURL().split(",")[1]);
    await editor.screenshot({ path: resolve(output, "desktop-marker.png") });
    await dialog.getByRole("button", { name: "Close marker" }).click();
    await mobile.addInitScript(({ image }) => {
      let requested = false;
      const microphone = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async (constraints) => {
        if (constraints?.audio && !constraints.video) return microphone(constraints);
        if (!requested) {
          requested = true;
          throw new DOMException("User declined", "NotAllowedError");
        }
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 640;
        canvas.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px";
        document.body.append(canvas);
        const context = canvas.getContext("2d");
        const bytes = Uint8Array.from(atob(image), (character) => character.charCodeAt(0));
        const tag = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
        const stream = canvas.captureStream(0);
        const [track] = stream.getVideoTracks();
        const interval = setInterval(() => {
          if (track.readyState === "ended") {
            clearInterval(interval);
            canvas.remove();
            return;
          }
          const seconds = window.__rollSeconds();
          const hidden = seconds >= 0.8 && seconds < 1.3 || seconds >= 1.8 && seconds < 2.3;
          context.fillStyle = "#555";
          context.fillRect(0, 0, canvas.width, canvas.height);
          if (!hidden) {
            context.save();
            context.translate(215 + Math.min(seconds, 5) * 12, 275);
            context.rotate(Math.min(seconds, 5) * 0.06);
            const size = 160 + Math.min(seconds, 5) * 7.2;
            context.drawImage(tag, -size / 2, -size / 2, size, size);
            context.restore();
          }
          track.requestFrame();
        }, 1_000 / 30);
        return stream;
      } });
    }, { image: markerImage });
  }
  if (!ios) await mobile.addInitScript(() => {
    // A 60 Hz ARCore session on the page clock. Tracking drops twice per take and comes back with drift.
    class SimulatedSession extends EventTarget {
      ended = false;
      updateRenderState() {}
      async requestReferenceSpace() { return new EventTarget(); }
      async end() {
        this.ended = true;
        this.dispatchEvent(new Event("end"));
      }
      requestAnimationFrame(callback) {
        return setTimeout(() => {
          if (this.ended) return;
          const seconds = window.__rollSeconds();
          const angle = seconds * 0.06;
          const c = Math.cos(angle);
          const s = Math.sin(angle);
          const z = 8 + (seconds >= 0.47 ? 0.4 : 0) + (seconds >= 0.83 ? 0.3 : 0);
          const view = {
            transform: { matrix: Float32Array.of(c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 4 + seconds * 0.18, 2, z, 1) },
            projectionMatrix: Float32Array.of(1.5, 0, 0, 0, 0, 2.05, 0, 0, -0.1, 0.1, -1, -1, 0, 0, -0.1, 0),
          };
          const lost = seconds >= 0.33 && seconds < 0.47 || seconds >= 0.72 && seconds < 0.83;
          callback(performance.now(), { getViewerPose: () => lost ? null : { emulatedPosition: false, views: [view] } });
        }, 16);
      }
    }
    let requested = false;
    Object.defineProperty(navigator, "xr", { value: {
      isSessionSupported: () => new Promise(() => {}),
      requestSession: async () => {
        if (requested) return new SimulatedSession();
        requested = true;
        throw new DOMException("User declined", "NotAllowedError");
      },
    } });
    window.XRWebGLLayer = class {
      framebuffer = null;
      getViewport() { return { width: 1080, height: 1920 }; }
    };
  });
  const phone = await mobile.newPage();
  phone.on("pageerror", (error) => errors.push(error.message));
  await phone.goto(connected.href);
  const roll = phone.getByRole("button", { name: "Roll" });

  if (ios) {
    await phone.getByText("Use installed iPhone app", { exact: true }).click();
    const handoff = phone.getByRole("link", { name: "Open SceneForge Camera" });
    const launch = new URL(await handoff.getAttribute("href"));
    assert.equal(launch.protocol, "sceneforge-camera:");
    assert.equal(launch.host, "pair");
    assert.equal(launch.searchParams.get("link"), connected.href);
    await phone.screenshot({ path: resolve(output, "phone-paired.png") });
    await mobile.grantPermissions(["clipboard-read", "clipboard-write"], { origin: connected.origin });
    await phone.getByRole("button", { name: "Copy pairing link" }).click();
    await phone.getByText("Link copied.", { exact: false }).waitFor();
    assert.equal(await phone.evaluate(() => navigator.clipboard.readText()), connected.href);
  }
  if (marker) {
    const width = phone.getByRole("spinbutton", { name: "Marker width (cm)" });
    await width.fill("16");
    const start = phone.getByRole("button", { name: "Start camera" });
    await start.click();
    await phone.getByText("Allow camera access for this site in Safari, then tap Start camera again.").waitFor();
    await start.click();
  } else if (!ios) {
    await phone.getByText(/Paired · .* fps/).waitFor({ timeout: 10_000 }).catch(async (error) => {
      throw new Error(`${await phone.locator("#camera-status").innerText()}: ${errors.join("; ")}`, { cause: error });
    });
    await phone.screenshot({ path: resolve(output, "phone-paired.png") });
    const start = phone.getByRole("button", { name: "Start AR" });
    await start.click();
    await phone.getByText("Allow camera and AR access in Chrome, then tap Start AR again.").waitFor();
    await start.click();
  }

  const steps = [];
  if (ios) {
    // The installed app posts bare sessions to the legacy route. A 204 means the server holds the take.
    const headers = { Authorization: `Bearer ${code}`, "Content-Type": "application/json" };
    const takeUrl = `${connected.origin}/api/mobile-camera/take`;
    const clock = await (await fetch(takeUrl, { headers })).json();
    for (const shift of [0, 0.5]) {
      const frames = Array.from({ length: clock.durationFrames }, (_, index) => {
        const angle = index * 0.002;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const z = 8 + (index >= 14 ? 0.4 : 0) + (index >= 25 ? 0.3 : 0);
        return {
          timestampNs: Math.round(index * 1e9 / clock.fps),
          trackingState: index >= 10 && index < 14 || index >= 22 && index < 25 ? "not_available" : "normal",
          pose: { kind: "matrix", transform: [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 4 + shift + index * 0.006, 2, z, 1] },
        };
      });
      const take = { framework: "arkit", cameraLocal: "gl", frames, intrinsics: { imageSize: [1080, 1920], fx: 810, fy: 1968, cx: 594, cy: 1056 } };
      assert.equal((await fetch(takeUrl, { method: "POST", headers, body: JSON.stringify(take) })).status, 204);
      await stage.getByText(`Take ${shift ? 2 : 1} saved to`, { exact: false }).waitFor({ timeout: 15_000 });
    }
    steps.push("two legacy uploads arrived as Take 1 and Take 2");
  } else {
    await roll.waitFor({ timeout: 15_000 });
    await phone.locator("#camera-tracking[data-tracking='normal']").waitFor();
    await phone.screenshot({ path: resolve(output, "phone-ready.png") });
    await chip("Ready · Take 1").waitFor();
    await editor.screenshot({ path: resolve(output, "desktop-session-live.png") });

    // Closing the drawer must not end the session.
    await stage.getByRole("button", { name: "Close panel" }).click();
    await chip("Ready · Take 1").waitFor();
    steps.push("drawer closed, session still live");

    // Take 1 while the editor cannot reach the session: the server holds it, and the phone may not claim it was received.
    let openGate;
    const gate = new Promise((done) => { openGate = done; });
    await editor.route("**/api/mobile-camera/pair", async (route) => {
      if (route.request().method() === "GET") await gate;
      await route.continue();
    });
    await roll.click();
    await phone.getByRole("button", { name: "Cancel" }).waitFor();
    assert.match(await phone.locator("#camera-countdown").innerText(), /^[123]$/);
    await phone.screenshot({ path: resolve(output, "phone-countdown.png") });
    await phone.getByRole("timer", { name: "Recording" }).waitFor({ timeout: 5_000 });
    await sleep(1_200);
    await phone.screenshot({ path: resolve(output, "phone-rolling.png") });
    steps.push(`rolling: "${(await phone.getByRole("timer", { name: "Recording" }).innerText()).replace(/\s+/g, " ")}"`);
    await phone.getByText(/Sending Take 1|hasn't confirmed/).waitFor({ timeout: 15_000 }).catch(async (error) => {
      throw new Error(`Phone: ${await phone.locator("#camera-status").innerText()} ${errors.join("; ")}`, { cause: error });
    });
    await sleep(3_000);
    assert.equal(await phone.getByText("Take 1 received by the editor.").count(), 0, "The phone said received before the editor saw the take.");
    assert.match(await stage.locator(".scene-status").innerText(), /Classroom wide/, "The editor should not have Take 1 yet.");
    await phone.screenshot({ path: resolve(output, "phone-waiting-for-editor.png") });
    steps.push(`editor polls held: phone shows "${await phone.locator("#camera-status").innerText()}"`);
    openGate();
    await phone.getByText("Take 1 received by the editor.").waitFor({ timeout: 20_000 }).catch(async (error) => {
      await editor.screenshot({ path: resolve(output, "failure-editor.png") });
      throw new Error(`Phone: ${await phone.locator("#camera-status").innerText()} | Editor: ${await stage.locator(".scene-status").innerText()} | chip: ${await stage.locator(".scene-phone-chip").innerText()} ${errors.join("; ")}`, { cause: error });
    });
    await phone.screenshot({ path: resolve(output, "phone-received.png") });
    assert.match(await stage.locator(".scene-status").innerText(), /Take 1 · \d+ keys/, "The editor should hold Take 1 by the time the phone reads received.");
    steps.push("phone read received after the editor saved Take 1");

    // The same session goes on to Take 2. The reopened drawer shows the session it left.
    await roll.waitFor({ timeout: 10_000 });
    assert.match(await phone.getByLabel("Slate").innerText(), /Take 2/);
    await stage.getByRole("button", { name: "Camera trajectory" }).click();
    await stage.getByText("Take 1 saved to", { exact: false }).waitFor();
    await chip("Ready · Take 2").waitFor();
    await editor.screenshot({ path: resolve(output, "desktop-panel-after-take-1.png") });
    // The session mark ties the phone's tracking world to the shot camera at frame 0.
    const panel = stage.getByRole("region", { name: "Phone camera" });
    await panel.getByText("Mark set:", { exact: false }).waitFor();
    await panel.getByRole("button", { name: "Set mark here" }).click();
    const liveView = stage.getByRole("button", { name: "Live view" });
    await liveView.click();
    assert.equal(await liveView.getAttribute("aria-pressed"), "true");
    const canvas = stage.getByLabel("편집 가능한 3D 샷", { exact: true });
    await sleep(500);
    const standing = await canvas.screenshot();
    // Take 2 is rolled and cut from the editor, the way a director calls it from video village.
    await panel.getByRole("button", { name: "Roll" }).click();
    await phone.getByRole("timer", { name: "Recording" }).waitFor({ timeout: 8_000 });
    await chip("Rolling · Take 2").waitFor();
    await sleep(400);
    const moving = await canvas.screenshot();
    await panel.getByRole("button", { name: "Cut" }).click();
    assert(!standing.equals(moving), "Live view should follow the phone while it rolls.");
    await editor.screenshot({ path: resolve(output, "desktop-rolling.png") });
    steps.push("live view followed the phone while Take 2 rolled");
    await phone.getByText("Take 2 received by the editor.").waitFor({ timeout: 25_000 });
    steps.push("Take 2 on the same pairing, rolled and cut from the editor");
  }
  await stage.getByText("Take 2 saved to", { exact: false }).waitFor();
  await editor.screenshot({ path: resolve(output, "desktop-panel-after-take-2.png") });
  await stage.getByRole("button", { name: "Close panel" }).click();
  await stage.getByRole("button", { name: "재생", exact: true }).click();
  await editor.waitForFunction(() => Number(document.querySelector(".scene-shot-transport input")?.value) > 0);
  // The take's scratch audio plays in step: frame f is preRollMs + f / fps into the recording.
  const playback = ios ? undefined : await editor.evaluate(() => {
    const audio = document.querySelector("audio[aria-label='Take audio']");
    return audio && { paused: audio.paused, seconds: audio.currentTime, frame: Number(document.querySelector(".scene-shot-transport input")?.value) };
  });
  await stage.getByRole("button", { name: "일시정지", exact: true }).click();
  await editor.screenshot({ path: resolve(output, "desktop-phone-take.png") });

  const exportPasses = async (label) => {
    await stage.getByRole("button", { name: "Scene output" }).click();
    const downloading = editor.waitForEvent("download", { timeout: 60_000 });
    await stage.getByRole("button", { name: "Export render passes" }).click();
    const download = await downloading;
    const path = resolve(output, `${label}.tar`);
    await download.saveAs(path);
    await stage.getByText("Render passes downloaded.").waitFor();
    await editor.screenshot({ path: resolve(output, `${label}.png`) });
    return readFile(path);
  };
  const first = await exportPasses("recorded");
  await editor.reload();
  await stage.getByRole("button", { name: "Scene", exact: true }).click();
  assert.equal(await picker.inputValue(), "shot-phase1-edit-review");
  await stage.getByText(/Take 2 · \d+ keys/).waitFor();
  const restored = await exportPasses("restored");
  assert(first.equals(restored), "Reloaded archive bytes differ");

  const files = unpackTar(restored);
  const manifest = JSON.parse(files.get("manifest.json"));
  const camera = JSON.parse(files.get("camera.json"));
  const shot = JSON.parse(files.get("scene.json"));
  const phoneTakes = shot.camera.takes.filter((take) => take.captureId);
  assert.deepEqual(phoneTakes.map((take) => take.name), ["Take 1", "Take 2"]);
  const take = shot.camera.takes.find((candidate) => candidate.id === manifest.cameraId);
  assert.equal(take.name, "Take 2");
  assert.equal(take.calibration.arFramework, marker ? "marker" : ios ? "arkit" : "webxr");
  assert.equal(manifest.fps, shot.time.fps);
  assert.equal(take.samples[0].timecode, "00:00:00:00");
  assert.equal(camera.trajectory.length, shot.time.durationFrames);
  assert.notDeepEqual(take.samples[0].position, camera.trajectory[0].position);
  assert.notDeepEqual(camera.trajectory[0].position, camera.trajectory.at(-1).position);
  if (marker) assert.notDeepEqual(camera.trajectory[0].rotation, camera.trajectory.at(-1).rotation);
  if (marker) assert.equal(camera.trajectory[0].intrinsics.cx, manifest.spec.width / 2);
  else assert.notEqual(camera.trajectory[0].intrinsics.cx, manifest.spec.width / 2);
  const losses = camera.trackingEvents.filter((event) => event.kind === "tracking_lost");
  if (marker) {
    assert(losses.length >= 2, "Both marker occlusions should produce tracking loss");
    assert(camera.trackingEvents.some((event) => event.kind === "tracking_recovered"));
    for (const event of losses) {
      assert.deepEqual(camera.trajectory[event.frame].position, camera.trajectory[event.frame - 1].position);
    }
  } else assert.equal(losses.length, 2);
  const corrections = camera.trackingEvents.filter((event) => event.kind === "drift_correction");
  assert.equal(corrections.length, marker ? 0 : 2);
  if (!marker) assert(Math.abs(corrections[1].correction.translation[2]) > Math.abs(corrections[0].correction.translation[2]));
  const pixels = manifest.spec.width * manifest.spec.height * camera.trajectory.length;
  const bytesPerPixel = { rgb: 3, depth: 4, normal: 12, world_position: 12, instance_id: 4, surface_tracking: 16 };
  for (const [pass, bytes] of Object.entries(bytesPerPixel)) {
    const buffer = files.get(`${pass}.bin`);
    assert.equal(buffer.length, pixels * bytes);
    assert(buffer.some((byte) => byte !== 0), `${pass} contains no geometry`);
  }
  let audio;
  if (!ios) {
    assert(phoneTakes[1].samples.length < phoneTakes[0].samples.length, "The editor's Cut should end Take 2 before the shot length.");
    for (const item of phoneTakes) {
      assert.match(item.audio?.mime ?? "", /^audio\//, `${item.name} should carry scratch audio.`);
      assert(item.audio.preRollMs > 2_500 && item.audio.preRollMs < 3_500, `${item.name} pre-roll ${item.audio.preRollMs} ms should be the countdown.`);
      assert(item.audio.durationMs > item.audio.preRollMs + 1_000);
    }
    // The bytes live in this browser's IndexedDB under their SHA-256, and only there.
    const stored = await editor.evaluate(async (hashes) => {
      const database = await new Promise((done, fail) => {
        const request = indexedDB.open("sceneforge-take-audio");
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
      const read = (hash) => new Promise((done) => {
        const request = database.transaction("audio").objectStore("audio").get(hash);
        request.onsuccess = () => done(request.result);
      });
      const results = [];
      for (const hash of hashes) {
        const bytes = await read(hash);
        const digest = bytes && Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        results.push({ hash, bytes: bytes?.byteLength ?? 0, matches: digest === hash });
      }
      database.close();
      const state = localStorage.getItem("sceneforge-editor-state-v3") ?? "";
      return { results, referenced: hashes.every((hash) => state.includes(hash)), stateBytes: state.length };
    }, phoneTakes.map((item) => item.audio.hash));
    for (const entry of stored.results) assert(entry.bytes > 1_000 && entry.matches, `IndexedDB audio ${entry.hash} is missing or corrupt.`);
    assert(stored.referenced, "The saved shot should reference each take's audio by hash.");
    assert(playback && !playback.paused, "The take audio should play with the shot.");
    const expected = take.audio.preRollMs / 1000 + playback.frame / shot.time.fps;
    assert(Math.abs(playback.seconds - expected) < 0.5, `Audio at ${playback.seconds} s, shot clock says ${expected} s.`);
    audio = { takes: stored.results, savedShotReferencesHashes: stored.referenced, savedShotStateBytes: stored.stateBytes, playback: { ...playback, expectedSeconds: expected }, selected: take.audio };
  }
  assert.deepEqual(errors, []);
  const summary = {
    device: marker ? "Camera marker frames in Chromium with iPhone user agent"
      : ios ? "iPhone browser handoff and synthetic ARKit poses" : "Simulated WebXR poses in Android-sized Chromium viewport",
    pairing: qr ? "QR over Cloudflare HTTPS" : "USB localhost",
    pairings: 1,
    takes: phoneTakes.map((item) => ({ name: item.name, captureId: item.captureId, samples: item.samples.length, audio: item.audio })),
    audio,
    steps,
    cameraTake: take.id,
    fps: manifest.fps,
    frames: camera.trajectory.length,
    trackingLosses: losses.length,
    driftCorrections: corrections.length,
    passes: Object.keys(bytesPerPixel),
    archiveBytes: restored.length,
    archiveSha256BeforeAndAfterReload: createHash("sha256").update(restored).digest("hex"),
  };
  await writeFile(resolve(output, "verification.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
}
