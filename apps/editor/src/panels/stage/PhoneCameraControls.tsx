import { useId, useMemo, useRef } from "react";
import qrcode from "qrcode-generator";
import { MOBILE_CAMERA_PAGE, type MobileLinkStage, type MobilePairTransport, type Slate } from "../../domain/shot/mobileCaptureProtocol";
import { drawTrackingMarker } from "../../domain/shot/mobileMarker";
import { PHONE_SILENT_MS, phoneSummary, type PhoneSession } from "./usePhoneSession";

const QR_STAGES: Array<[MobileLinkStage, string]> = [
  ["tunnel", "Starting the secure tunnel"],
  ["register", "Registering the link with Cloudflare"],
  ["publish", "Waiting for the link to go live (up to 45 s)"],
];

const TRACKING = { normal: "Tracking", limited: "Tracking limited", not_available: "Tracking lost" } as const;

/** The Camera trajectory drawer's view of the phone session. The session itself lives in the stage. */
export function PhoneCameraControls({ session, slate, disabled, onConnect, onCancel, onEnd, onCue, onSetMark }: {
  session: PhoneSession;
  slate: Slate | undefined;
  disabled: boolean;
  onConnect: (transport: MobilePairTransport) => void;
  onCancel: () => void;
  onEnd: () => void;
  onCue: (kind: "roll" | "cut") => void;
  onSetMark: () => void;
}) {
  const markerDialog = useRef<HTMLDialogElement>(null);
  const markerCanvas = useRef<HTMLCanvasElement>(null);
  const markerTitleId = useId();
  const pair = session.kind === "live" ? session.pair : undefined;
  const phone = useMemo(() => {
    if (!pair) return undefined;
    const url = new URL(MOBILE_CAMERA_PAGE, pair.transport === "qr" ? pair.phoneOrigin : window.location.href);
    url.hash = pair.code;
    if (pair.transport === "usb") {
      if (url.hostname === "127.0.0.1" || url.hostname === "[::1]") url.hostname = "localhost";
      return { url: url.href };
    }
    const qr = qrcode(0, "M");
    qr.addData(url.href);
    qr.make();
    return { url: url.href, image: qr.createDataURL(5, 20) };
  }, [pair]);

  if (session.kind === "linking") {
    // Before the server reports a stage, the tunnel is what is starting.
    const at = Math.max(0, QR_STAGES.findIndex(([stage]) => stage === session.stage));
    return <section className="scene-phone-camera" aria-label="Phone camera">
      {session.transport === "qr"
        ? <ol className="scene-phone-stages" aria-label="Linking stages">
          {QR_STAGES.map(([stage, label], index) => <li key={stage} data-state={index < at ? "done" : index === at ? "active" : "waiting"}>{label}</li>)}
        </ol>
        : <p className="scene-note" role="status">Creating phone link…</p>}
      <button onClick={onCancel}>Cancel pairing</button>
    </section>;
  }

  if (session.kind !== "live" || !phone) {
    return <section className="scene-phone-camera" aria-label="Phone camera">
      {session.kind === "ended" && <p className="scene-note" role="status">{session.reason}</p>}
      <button className="scene-primary" disabled={disabled} onClick={() => onConnect("qr")}>Connect phone with QR</button>
      <p className="scene-note">Uses a temporary Cloudflare HTTPS link for the phone camera. Pair once, then shoot take after take.</p>
      <button disabled={disabled} onClick={() => onConnect("usb")}>Connect phone via USB</button>
    </section>;
  }

  const status = session.view?.phone;
  // The slate above already names the take.
  const summary = phoneSummary(session, undefined);
  const reachable = status && status.ageMs <= PHONE_SILENT_MS;
  const link = <>
    {phone.image && <img className="scene-phone-qr" src={phone.image} alt="Phone camera pairing QR code" />}
    <p className="scene-note">{phone.image
      ? "Scan with your phone’s camera. Open Chrome on Android or Safari on iPhone."
      : "Open the link in Android Chrome using USB port forwarding."}</p>
    {phone.image && <>
      <button onClick={() => {
        if (markerCanvas.current) drawTrackingMarker(markerCanvas.current);
        markerDialog.current?.showModal();
      }}>Show tracking marker</button>
      <dialog ref={markerDialog} className="scene-marker-dialog" aria-labelledby={markerTitleId}>
        <h2 id={markerTitleId}>Tracking marker</h2>
        <p>Measure the width of the black square in centimeters. Enter that width in Safari and keep the marker in view as you move the phone.</p>
        <canvas ref={markerCanvas} width={600} height={600} role="img" aria-label="Camera tracking marker" />
        <form method="dialog"><button>Close marker</button></form>
      </dialog>
    </>}
    <label>Phone link<input readOnly value={phone.url} onFocus={(event) => event.target.select()} /></label>
  </>;
  return <section className="scene-phone-camera" aria-label="Phone camera" data-tone={summary.tone}>
    {slate && <p className="scene-phone-slate" aria-label="Slate"><strong>{slate.shotName}</strong><span>Take {slate.takeNumber}</span><span>{slate.focalLengthMm} mm</span></p>}
    <p className="scene-phone-state" role="status">
      {summary.label.replace(/^Phone · /, "")}{reachable && status.state !== "standby" ? ` · ${TRACKING[status.tracking]}` : ""}
    </p>
    {reachable && status.state === "ready" && slate && <button className="scene-phone-roll" onClick={() => onCue("roll")}>Roll</button>}
    {reachable && (status.state === "countdown" || status.state === "rolling") && <button className="scene-phone-cut" onClick={() => onCue("cut")}>Cut</button>}
    {status && <div className="scene-phone-mark">
      <p className="scene-note">{session.mark
        ? "Mark set: that phone pose is the shot camera at frame 0. Live view and the takes in this session use it."
        : "Mark: set when the phone first tracks."}</p>
      <button disabled={!reachable || status.tracking !== "normal"} onClick={onSetMark}>Set mark here</button>
    </div>}
    {status ? <details><summary>Phone link</summary>{link}</details> : link}
    {session.lastTake && <p className="scene-note" role="status">{session.lastTake.ok
      ? `${session.lastTake.name} saved to ${session.lastTake.shotName}. The shot camera is selected.`
      : `A take couldn't be saved: ${session.lastTake.message} It stays on the phone.`}</p>}
    <button onClick={onEnd}>End session</button>
  </section>;
}

/** Always visible in the scene header while a phone session exists. Opens the Camera trajectory drawer. */
export function PhoneSessionChip({ session, takeNumber, onOpen }: { session: PhoneSession; takeNumber: number | undefined; onOpen: () => void }) {
  if (session.kind === "idle") return null;
  const { label, tone } = phoneSummary(session, takeNumber);
  return <button className="scene-phone-chip" data-tone={tone} aria-label={`Phone session: ${label.replace(/^Phone · /, "")}`} onClick={onOpen}>
    <span aria-hidden="true" />{label}
  </button>;
}
