import type { MobileCameraSession } from "../domain/shot/mobileSession";
import { createMarkerTracker } from "./markerPose";
import type { PhoneReading } from "./takeRecorder";

/**
 * Run the rear camera and report the marker pose for every new video frame until `stop`.
 * The camera stays on between takes so the marker world never moves.
 */
export async function startMarkerCamera({ edgeMeters, preview, onReading, onEnded }: {
  edgeMeters: number;
  preview: HTMLVideoElement;
  onReading: (timestampMs: number, reading: PhoneReading) => void;
  onEnded: () => void;
}): Promise<{ intrinsics: NonNullable<MobileCameraSession["intrinsics"]>; stop: () => void }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  const tracks = stream.getTracks();
  let animation = 0;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(animation);
    window.removeEventListener("pagehide", stop);
    for (const track of tracks) {
      track.removeEventListener("ended", end);
      track.stop();
    }
    preview.srcObject = null;
    preview.hidden = true;
  };
  const end = () => {
    stop();
    onEnded();
  };
  try {
    preview.srcObject = stream;
    preview.hidden = false;
    await preview.play();
    if (!preview.videoWidth || !preview.videoHeight) throw new Error("The camera did not provide a video frame.");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 640 / Math.max(preview.videoWidth, preview.videoHeight));
    canvas.width = Math.round(preview.videoWidth * scale);
    canvas.height = Math.round(preview.videoHeight * scale);
    const pixels = canvas.getContext("2d", { willReadFrequently: true });
    if (!pixels) throw new Error("The browser could not read the camera frames.");
    const tracker = createMarkerTracker(edgeMeters, canvas.width, canvas.height);
    let lastVideoTime = -1;
    const tick = (now: number) => {
      if (stopped) return;
      if (preview.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && preview.currentTime !== lastVideoTime) {
        lastVideoTime = preview.currentTime;
        pixels.drawImage(preview, 0, 0, canvas.width, canvas.height);
        const pose = tracker.pose(pixels.getImageData(0, 0, canvas.width, canvas.height));
        onReading(now, pose ? { trackingState: "tracked", pose } : { trackingState: "lost" });
      }
      animation = requestAnimationFrame(tick);
    };
    window.addEventListener("pagehide", stop, { once: true });
    for (const track of tracks) track.addEventListener("ended", end, { once: true });
    animation = requestAnimationFrame(tick);
    return { intrinsics: tracker.intrinsics, stop };
  } catch (error) {
    stop();
    throw error;
  }
}
