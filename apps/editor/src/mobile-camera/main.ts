import { MOBILE_CAMERA_PAGE, mobilePairCodeSchema, type Cue, type PhoneSessionView, type PhoneStatus, type Slate } from "../domain/shot/mobileCaptureProtocol";
import type { MobileCameraSession } from "../domain/shot/mobileSession";
import { devicePoseToScenePose, poseFromColumnMajor } from "../domain/shot/deviceFrame";
import { COUNTDOWN_MS, createCueSounds } from "./cueSounds";
import { createPhoneLink, SessionEndedError, type FinishedTake, type PhoneLink } from "./link";
import { startMarkerCamera } from "./markerCapture";
import { createScratchAudio, type ScratchTake } from "./scratchAudio";
import { createTakeRecorder, type PhoneReading } from "./takeRecorder";

type Intrinsics = NonNullable<MobileCameraSession["intrinsics"]>;
/** A running camera. It stays on across takes so every take shares one tracking world. */
type Source = { framework: "webxr" | "marker"; intrinsics?: Intrinsics; stop: () => void };

/** The operator's take lifecycle. The phone owns it; the server and the editor only see `kind`. */
type Operator =
  | { kind: "standby" }
  | { kind: "ready" }
  | {
    kind: "countdown" | "rolling"; slate: Slate; source: Source; actionMs: number; lengthMs: number;
    recorder: ReturnType<typeof createTakeRecorder>; audio?: ScratchTake;
  }
  | { kind: "sending"; take: FinishedTake }
  | { kind: "received"; take: FinishedTake }
  | { kind: "unconfirmed"; take: FinishedTake; reason: string };

const element = <T extends Element>(selector: string, type: new () => T): T => {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) throw new Error("Phone camera controls are missing.");
  return found;
};
const overlay = element("#camera-overlay", HTMLElement);
const status = element("#camera-status", HTMLElement);
const action = element("#camera-action", HTMLButtonElement);
const slateView = element("#camera-slate", HTMLElement);
const trackingView = element("#camera-tracking", HTMLElement);
const iosApp = element("#camera-native", HTMLAnchorElement);
const nativeOptions = element("#camera-native-options", HTMLDetailsElement);
const copyButton = element("#camera-copy", HTMLButtonElement);
const preview = element("#camera-preview", HTMLVideoElement);
const widthLabel = element("#marker-width-label", HTMLLabelElement);
const widthInput = element("#marker-width", HTMLInputElement);
const countdownView = element("#camera-countdown", HTMLElement);
const recView = element("#camera-rec", HTMLElement);
const recElapsed = element("#camera-rec-elapsed", HTMLElement);
const recLeft = element("#camera-rec-left", HTMLElement);

/** How long a take waits for the editor's confirmation before the phone calls it unconfirmed. */
const CONFIRM_MS = 8_000;
const RECEIVED_HOLD_MS = 1_500;
const STATUS_MS = 100;
const STALE_READING_MS = 500;

const code = mobilePairCodeSchema.safeParse(location.hash.slice(1));
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const arSetup = "Open this link in Chrome on an ARCore-capable Android phone with Google Play Services for AR enabled.";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let page: "connecting" | "paired" | "ended" = "connecting";
let operator: Operator = { kind: "standby" };
let notice: string | undefined;
let view: PhoneSessionView | undefined;
let source: Source | undefined;
let reading: { at: number; value: PhoneReading } | undefined;
let link: PhoneLink;
let offerStart: () => void = () => undefined;
let lastCue = 0;
let ticker: number | undefined;
const sounds = createCueSounds();
const microphone = createScratchAudio();

const message = (text: string) => { if (status.textContent !== text) status.textContent = text; };
const button = (label: string, run?: () => void) => {
  action.textContent = label;
  action.disabled = !run;
  action.onclick = run ? () => { sounds.unlock(); run(); } : null;
  action.hidden = false;
};
const takeName = (slate: Slate) => `Take ${slate.takeNumber}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const shotLength = () => view ? view.settings.durationFrames / view.settings.fps * 1000 : 0;

const trackingNow = (): PhoneStatus["tracking"] => {
  const value = reading && performance.now() - reading.at < STALE_READING_MS ? reading.value : undefined;
  return !source || !value || value.trackingState === "lost" ? "not_available" : value.trackingState === "tracked" ? "normal" : "limited";
};

function renderSlate() {
  const slate = "take" in operator ? operator.take.upload.slate : "slate" in operator ? operator.slate : view?.slate;
  slateView.hidden = !slate;
  if (!slate) return;
  const parts = [["strong", slate.shotName, ""], ["span", takeName(slate), "take"], ["span", `${slate.focalLengthMm} mm`, ""]] as const;
  const text = parts.map(([, value]) => value).join(" · ");
  if (slateView.dataset.text === text) return;
  slateView.dataset.text = text;
  slateView.replaceChildren(...parts.map(([tag, value, className]) => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  }));
}

function renderTracking() {
  const tracking = trackingNow();
  trackingView.hidden = !source || !reading;
  trackingView.dataset.tracking = tracking;
  trackingView.textContent = { normal: "Tracking", limited: "Tracking limited", not_available: "Tracking lost" }[tracking];
}

/** The countdown digit and the REC bar follow the clock, not the camera, so they tick even if tracking stalls. */
function renderClock() {
  const take = operator.kind === "countdown" || operator.kind === "rolling" ? operator : undefined;
  const now = performance.now();
  countdownView.hidden = take?.kind !== "countdown";
  recView.hidden = take?.kind !== "rolling";
  if (take?.kind === "countdown") {
    const count = String(Math.max(1, Math.ceil((take.actionMs - now) / 1000)));
    if (countdownView.textContent !== count) {
      countdownView.textContent = count;
      navigator.vibrate?.(60);
    }
  }
  if (take?.kind === "rolling") {
    const elapsed = Math.max(0, now - take.actionMs);
    recElapsed.textContent = seconds(elapsed);
    recLeft.textContent = `${seconds(Math.max(0, take.lengthMs - elapsed))} left`;
  }
}

function tick() {
  if (operator.kind !== "countdown" && operator.kind !== "rolling") return;
  const now = performance.now();
  if (operator.kind === "countdown" && now >= operator.actionMs) {
    navigator.vibrate?.(150);
    return transition({ ...operator, kind: "rolling" });
  }
  if (operator.kind === "rolling" && now >= operator.actionMs + operator.lengthMs) return cut();
  renderClock();
}

function render() {
  overlay.dataset.state = page === "paired" ? operator.kind : page;
  window.clearInterval(ticker);
  ticker = operator.kind === "countdown" || operator.kind === "rolling" ? window.setInterval(tick, 50) : undefined;
  renderSlate();
  renderTracking();
  renderClock();
  widthLabel.hidden = true;
  nativeOptions.hidden = true;
  if (page === "ended") return void (action.hidden = true);
  if (page === "connecting") return;
  switch (operator.kind) {
    case "standby":
      return offerStart();
    case "ready":
      if (!view?.slate) {
        message(notice ?? "Waiting for the editor to open a shot.");
        return button("Roll");
      }
      message(notice ?? `Ready · ${seconds(shotLength())} take. Roll when you are.${microphone.state() === "denied" ? " Scratch audio is off: allow the microphone and reload to record it." : ""}`);
      return button("Roll", roll);
    case "countdown":
      message(`Rolling ${takeName(operator.slate)} in…`);
      return button("Cancel", cut);
    case "rolling":
      message(`Rolling ${takeName(operator.slate)} · ${seconds(operator.lengthMs)} take`);
      return button("Cut", cut);
    case "sending":
      message(`Sending ${takeName(operator.take.upload.slate)} to the editor…`);
      return button("Sending…");
    case "received":
      message(`${takeName(operator.take.upload.slate)} received by the editor.`);
      return button("Received");
    case "unconfirmed": {
      const retry = operator.take;
      message(`${operator.reason} ${takeName(retry.upload.slate)} is still on this phone.`);
      return button("Retry", () => void send(retry));
    }
  }
}

function transition(next: Operator, note?: string) {
  operator = next;
  notice = note;
  render();
}

const settle = () => transition(source ? { kind: "ready" } : { kind: "standby" });

function observe(at: number, value: PhoneReading) {
  reading = { at, value };
  renderTracking();
  if ((operator.kind === "countdown" || operator.kind === "rolling") && operator.recorder.observe(at, value).kind === "complete") cut();
}

/** Countdown, then action. Frame 0 is the action time, and the recorder already knows it. */
function roll() {
  if (operator.kind !== "ready" || !view?.slate || !source) return;
  const lengthMs = shotLength();
  const actionMs = performance.now() + COUNTDOWN_MS;
  // Audio starts with the countdown, so the beeps and the pop at action are in it.
  const audio = microphone.start();
  sounds.countdown(actionMs);
  const recorder = createTakeRecorder({ actionMs, lengthMs, before: reading?.value });
  transition({ kind: "countdown", slate: view.slate, source, actionMs, lengthMs, recorder, audio });
}

function cut() {
  if (operator.kind === "countdown") {
    operator.audio?.discard();
    return transition(source ? { kind: "ready" } : { kind: "standby" }, "Countdown cancelled.");
  }
  if (operator.kind !== "rolling") return;
  sounds.end();
  navigator.vibrate?.([80, 60, 80]);
  const { recorder, slate, source: camera, audio, actionMs } = operator;
  if (!recorder.tracked()) {
    audio?.discard();
    return transition(source ? { kind: "ready" } : { kind: "standby" }, "No tracked pose in that take. Aim at a well-lit, textured area and roll again.");
  }
  const upload = { takeId: crypto.randomUUID(), slate, session: { framework: camera.framework, frames: recorder.frames(), intrinsics: camera.intrinsics } };
  const finishing = audio?.finish(actionMs);
  transition({ kind: "sending", take: { upload } });
  void (async () => {
    const recorded = await finishing;
    void send(recorded
      ? { upload: { ...upload, audio: { mime: recorded.blob.type, preRollMs: recorded.preRollMs, durationMs: recorded.durationMs } }, audio: recorded.blob }
      : { upload });
  })();
}

function received(take: FinishedTake) {
  transition({ kind: "received", take });
  setTimeout(() => { if (operator.kind === "received" && operator.take === take) settle(); }, RECEIVED_HOLD_MS);
}

async function watch(take: FinishedTake) {
  while (operator.kind === "unconfirmed" && operator.take === take) {
    await sleep(1_000);
    try {
      if (await link.receipt(take.upload.takeId) === "received" && operator.kind === "unconfirmed" && operator.take === take) received(take);
    } catch (error) {
      if (error instanceof SessionEndedError) return end(`This pairing ended before the editor confirmed ${takeName(take.upload.slate)}. Make a new phone link in the editor and shoot it again.`);
    }
  }
}

async function send(take: FinishedTake) {
  transition({ kind: "sending", take });
  try {
    const state = await link.deliver(take, CONFIRM_MS);
    if (operator.kind !== "sending" || operator.take !== take) return;
    if (state === "received") return received(take);
    transition({ kind: "unconfirmed", take, reason: "The editor hasn't confirmed the take yet." });
    void watch(take);
  } catch (error) {
    if (error instanceof SessionEndedError) return end(`This pairing ended before the editor confirmed ${takeName(take.upload.slate)}. Make a new phone link in the editor and shoot it again.`);
    transition({ kind: "unconfirmed", take, reason: error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Couldn't reach the editor." });
  }
}

function sourceEnded(ended: Source, note: string) {
  if (source !== ended) return;
  source = undefined;
  if (operator.kind === "rolling" || operator.kind === "countdown") return cut();
  if (operator.kind === "ready") transition({ kind: "standby" }, note);
  else renderTracking();
}

function end(text: string) {
  page = "ended";
  source?.stop();
  source = undefined;
  message(text);
  render();
}

const scenePose = (): PhoneStatus["pose"] => {
  const value = reading?.value;
  if (!source || !value || value.trackingState === "lost") return undefined;
  const device = value.pose.kind === "matrix" ? poseFromColumnMajor(value.pose.transform) : { position: value.pose.position, rotation: value.pose.rotation };
  const scene = devicePoseToScenePose(source.framework, device);
  return { position: [...scene.position], quaternion: [...scene.rotation] };
};

/** The editor calls roll and cut through the server. Each cue counts once, and only in a state it fits. */
function follow(cue: Cue | undefined) {
  if (!cue || cue.seq <= lastCue) return;
  lastCue = cue.seq;
  if (cue.kind === "roll" && operator.kind === "ready") roll();
  if (cue.kind === "cut") cut();
}

async function report() {
  while (page === "paired") {
    try {
      const next = await link.status({ state: operator.kind, tracking: trackingNow(), pose: scenePose(), sentAt: Date.now() });
      const changed = JSON.stringify([next.settings, next.slate]) !== JSON.stringify([view?.settings, view?.slate]);
      view = next;
      if (changed && page === "paired") render();
      follow(next.cue);
    } catch (error) {
      if (error instanceof SessionEndedError) {
        if (operator.kind === "sending" || operator.kind === "unconfirmed") return end(`This pairing ended before the editor confirmed ${takeName(operator.take.upload.slate)}. Make a new phone link in the editor and shoot it again.`);
        return end("This pairing ended. Make a new phone link in the editor.");
      }
    }
    await sleep(STATUS_MS);
  }
}

const startupMessage = (error: unknown): string => {
  if (error instanceof DOMException) {
    if (error.name === "SecurityError" || error.name === "NotAllowedError") {
      return "Allow camera and AR access in Chrome, then tap Start AR again.";
    }
    if (error.name === "NotSupportedError") {
      return "Chrome couldn't start AR. Check camera permissions and update Google Play Services for AR on an ARCore-capable phone.";
    }
  }
  return error instanceof Error ? error.message : "Couldn't start AR.";
};

const viewIntrinsics = (view: XRView, viewport: XRViewport): Intrinsics => {
  const projection = view.projectionMatrix;
  const { width, height } = viewport;
  return {
    imageSize: [width, height],
    fx: projection[0] * width / 2,
    fy: projection[5] * height / 2,
    cx: (1 - projection[8]) * width / 2,
    cy: (1 + projection[9]) * height / 2,
  };
};

async function startAR(xr: XRSystem) {
  button("Starting AR…");
  let session: XRSession | undefined;
  try {
    session = await xr.requestSession("immersive-ar", { requiredFeatures: ["dom-overlay"], domOverlay: { root: overlay } });
    const active = session;
    const gl = document.createElement("canvas").getContext("webgl", { xrCompatible: true, alpha: true });
    if (!gl) throw new Error("This phone could not start WebGL.");
    const layer = new XRWebGLLayer(active, gl);
    active.updateRenderState({ baseLayer: layer });
    const space = await active.requestReferenceSpace("local");
    let ended = false;
    const started: Source = { framework: "webxr", stop: () => void active.end().catch(() => undefined) };
    active.addEventListener("end", () => {
      ended = true;
      sourceEnded(started, "AR ended. Start AR to keep shooting.");
    }, { once: true });
    space.addEventListener("reset", () => {
      if (operator.kind !== "rolling" || operator.source !== started) return;
      operator.recorder.markGap();
      cut();
    });
    const capture: XRFrameRequestCallback = (time, frame) => {
      if (ended) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const viewer = frame.getViewerPose(space);
      const eye = viewer?.views[0];
      const tracked = Boolean(eye && viewer?.emulatedPosition === false);
      if (!started.intrinsics && eye && tracked) {
        const viewport = layer.getViewport(eye);
        if (viewport && viewport.width > 0 && viewport.height > 0) started.intrinsics = viewIntrinsics(eye, viewport);
      }
      observe(time, eye
        ? { trackingState: tracked ? "tracked" : "emulated", pose: { kind: "matrix", transform: Array.from(eye.transform.matrix) } }
        : { trackingState: "lost" });
      active.requestAnimationFrame(capture);
    };
    source = started;
    reading = undefined;
    active.requestAnimationFrame(capture);
    transition({ kind: "ready" });
  } catch (error) {
    await session?.end().catch(() => undefined);
    transition({ kind: "standby" }, startupMessage(error));
  }
}

function offerMarkerCamera() {
  message(notice ?? "Open Show tracking marker in the editor. Measure the black square and enter its width below.");
  widthLabel.hidden = false;
  nativeOptions.hidden = !iosApp.hasAttribute("href");
  button("Start camera", () => {
    if (!widthInput.reportValidity()) return;
    widthLabel.hidden = true;
    nativeOptions.hidden = true;
    message("Allow Safari to use the rear camera.");
    button("Starting camera…");
    let started: Source | undefined;
    startMarkerCamera({
      edgeMeters: widthInput.valueAsNumber / 100,
      preview,
      onReading: observe,
      onEnded: () => { if (started) sourceEnded(started, "The camera stopped. Start camera to keep shooting."); },
    }).then(({ intrinsics, stop }) => {
      started = { framework: "marker", intrinsics, stop };
      source = started;
      reading = undefined;
      transition({ kind: "ready" }, "Keep all four marker corners in view. Roll when you are.");
    }).catch((error: unknown) => {
      const permissionDenied = error instanceof DOMException && error.name === "NotAllowedError";
      transition({ kind: "standby" }, permissionDenied
        ? "Allow camera access for this site in Safari, then tap Start camera again."
        : "Couldn't start the rear camera. Close other apps using it and try again in Safari.");
    });
  });
}

function configureNativeApp(pairCode: string) {
  if (location.protocol !== "https:" || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(location.hostname)) return;
  const pairingURL = new URL(MOBILE_CAMERA_PAGE, location.origin);
  pairingURL.hash = pairCode;
  const handoff = new URL("sceneforge-camera://pair");
  handoff.searchParams.set("link", pairingURL.href);
  iosApp.href = handoff.href;
  copyButton.onclick = async () => {
    try {
      await navigator.clipboard.writeText(pairingURL.href);
      message("Link copied. Open SceneForge Camera from the Home Screen and tap Paste.");
    } catch {
      message("Copy this page’s address from Safari. Open SceneForge Camera from the Home Screen and tap Paste.");
    }
  };
}

async function connect() {
  action.hidden = true;
  if (!code.success) return end("Scan a new code from Camera trajectory → Connect phone with QR in the editor.");
  if (!window.isSecureContext) return end("Open a new HTTPS QR link from the editor.");
  message("Connecting to the editor…");
  link = createPhoneLink(code.data);
  try {
    view = await link.session(AbortSignal.timeout(12_000));
    lastCue = view.cue?.seq ?? 0;
  } catch (error) {
    if (error instanceof SessionEndedError) return end("This pairing ended. Make a new phone link in the editor.");
    message("Couldn't reach the editor. Keep the editor open and retry, or scan a new QR.");
    return button("Retry connection", () => void connect());
  }
  page = "paired";
  if (isIOS) {
    configureNativeApp(code.data);
    offerStart = "mediaDevices" in navigator
      ? offerMarkerCamera
      : () => { message("Open this QR link directly in Safari to use the camera."); action.hidden = true; };
  } else if (navigator.xr) {
    const xr = navigator.xr;
    offerStart = () => {
      message(notice ?? `Paired · ${view?.settings.durationFrames} frames at ${view?.settings.fps} fps. Start AR, then roll take after take.`);
      button("Start AR", () => void startAR(xr));
    };
  } else {
    offerStart = () => { message(arSetup); action.hidden = true; };
  }
  transition({ kind: "standby" });
  void report();
  await microphone.open();
  if (operator.kind === "ready" || operator.kind === "standby") render();
}

void connect();
