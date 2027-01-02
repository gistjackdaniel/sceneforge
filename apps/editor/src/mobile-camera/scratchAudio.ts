const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

export type RecordedAudio = { blob: Blob; preRollMs: number; durationMs: number };

/**
 * The phone microphone as scratch audio for each take. Echo cancellation, gain control and noise
 * suppression are off, so the countdown beeps and the action pop stay in the recording.
 * Times come from event timestamps on the performance.now() clock, the same clock as action.
 */
export function createScratchAudio() {
  let stream: MediaStream | undefined;
  let state: "closed" | "open" | "denied" = "closed";

  return {
    state: () => state,
    async open() {
      if (stream || !("mediaDevices" in navigator) || typeof MediaRecorder === "undefined") return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, autoGainControl: false, noiseSuppression: false } });
        state = "open";
      } catch {
        state = "denied";
      }
    },
    /** Start recording now, before action. `finish` stops at cut and reports where action falls in the audio. */
    start() {
      if (!stream) return undefined;
      const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      let startedAt: number | undefined;
      recorder.addEventListener("start", (event) => { startedAt = event.timeStamp; });
      recorder.addEventListener("dataavailable", (event) => { if (event.data.size > 0) chunks.push(event.data); });
      recorder.start();
      return {
        discard() { if (recorder.state !== "inactive") recorder.stop(); },
        finish(actionMs: number) {
          return new Promise<RecordedAudio | undefined>((done) => {
            if (recorder.state === "inactive") return done(undefined);
            recorder.addEventListener("stop", (event) => {
              const type = (recorder.mimeType || mimeType || "audio/webm").replace(/\s+/g, "");
              const durationMs = startedAt === undefined ? 0 : event.timeStamp - startedAt;
              if (startedAt === undefined || chunks.length === 0 || durationMs <= 0) return done(undefined);
              done({ blob: new Blob(chunks, { type }), preRollMs: Math.max(0, actionMs - startedAt), durationMs });
            }, { once: true });
            recorder.stop();
          });
        },
      };
    },
  };
}

export type ScratchTake = NonNullable<ReturnType<ReturnType<typeof createScratchAudio>["start"]>>;
