import type { MobileCameraSession } from "../domain/shot/mobileSession";

type Sample = MobileCameraSession["frames"][number];
export type PhoneReading = { trackingState: "tracked" | "emulated"; pose: Sample["pose"] } | { trackingState: "lost" };
type CaptureUpdate = { kind: "complete" } | { kind: "recording"; elapsedMs: number };

/** A pause in readings longer than this is recorded as lost tracking. */
const GAP_MS = 150;

/**
 * Record every reading from action until the shot length. Timestamps count from action in nanoseconds,
 * so frame 0 is action on whatever clock the editor maps the take onto later.
 * The last reading before action stands for the pose at action.
 */
export function createTakeRecorder({ actionMs, lengthMs, before }: { actionMs: number; lengthMs: number; before?: PhoneReading }) {
  const frames: Sample[] = [];
  let last: Sample | undefined = before && before.trackingState !== "lost"
    ? { timestampNs: 0, pose: before.pose, trackingState: before.trackingState }
    : undefined;
  if (last) frames.push(last);

  // A lost sample after the last pose, far enough that it lands on its own shot frame.
  const lose = () => {
    if (!last || last.trackingState === "lost") return;
    last = { ...last, timestampNs: last.timestampNs + GAP_MS / 2 * 1e6, trackingState: "lost" };
    frames.push(last);
  };

  return {
    frames: () => [...frames],
    tracked: () => frames.some((frame) => frame.trackingState === "tracked"),
    /** The tracking origin moved. The take ends here, lost. */
    markGap: lose,
    observe(timestampMs: number, reading: PhoneReading): CaptureUpdate {
      const elapsedMs = timestampMs - actionMs;
      if (elapsedMs < 0) return { kind: "recording", elapsedMs: 0 };
      if (elapsedMs >= lengthMs) return { kind: "complete" };
      if (last && elapsedMs - last.timestampNs / 1e6 > GAP_MS) lose();
      const pose = reading.trackingState === "lost" ? last?.pose : reading.pose;
      if (pose) {
        last = { timestampNs: Math.round(elapsedMs * 1e6), pose, trackingState: reading.trackingState };
        frames.push(last);
      }
      return { kind: "recording", elapsedMs };
    },
  };
}
