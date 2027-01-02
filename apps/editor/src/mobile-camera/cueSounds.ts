/** Seconds of countdown before action. */
export const COUNTDOWN_MS = 3_000;

/**
 * The set's audible cues on the WebAudio clock: a beep per countdown second, a 1 kHz pop at action,
 * and a falling pair of tones at cut. Browsers only start audio from a tap, so `unlock` runs on one.
 */
export function createCueSounds() {
  let context: AudioContext | undefined;

  // Map a performance.now() time onto the audio clock, so the pop sounds at action, not when a timer fires.
  const audioTime = (atMs: number) => {
    if (!context) return 0;
    const { contextTime, performanceTime } = context.getOutputTimestamp();
    if (contextTime === undefined || performanceTime === undefined || performanceTime === 0) {
      return context.currentTime + Math.max(0, atMs - performance.now()) / 1000;
    }
    return Math.max(context.currentTime, contextTime + (atMs - performanceTime) / 1000);
  };

  const tone = (atMs: number, hz: number, ms: number, level: number) => {
    if (!context || context.state !== "running") return;
    const start = audioTime(atMs);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = hz;
    gain.gain.setValueAtTime(level, start);
    gain.gain.setValueAtTime(0, start + ms / 1000);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + ms / 1000 + 0.01);
  };

  return {
    unlock() {
      context ??= new AudioContext();
      if (context.state === "suspended") void context.resume();
    },
    countdown(actionMs: number) {
      for (let second = COUNTDOWN_MS / 1000; second >= 1; second -= 1) tone(actionMs - second * 1000, 880, 90, 0.3);
      tone(actionMs, 1_000, 40, 0.8);
    },
    end() {
      const now = performance.now();
      tone(now, 660, 140, 0.35);
      tone(now + 170, 440, 260, 0.35);
    },
  };
}
