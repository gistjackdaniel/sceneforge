import { z } from "zod";

/**
 * A human subject's facial performance: ARKit blendshape weights sampled on the shot clock.
 * The viewport applies it to the actor's morph targets, so the condition render and the bundle carry it.
 */
export const faceTrackSchema = z.object({
  /** Samples per second. */
  fps: z.number().positive(),
  /** Shot frame of the first sample. */
  startFrame: z.number().nonnegative(),
  /** ARKit blendshape names, one per column of `samples`. */
  channels: z.array(z.string().min(1)).min(1),
  /** One row per sample, weights from 0 to 1 in `channels` order. */
  samples: z.array(z.array(z.number().min(0).max(1))).min(1),
}).refine((track) => track.samples.every((row) => row.length === track.channels.length), "Each sample needs one weight per channel.");

export type FaceTrack = z.infer<typeof faceTrackSchema>;

/** Weights at a shot frame, linear between samples. Undefined before the first sample and after the last. */
export const sampleFaceTrack = (track: FaceTrack, shotFrame: number, shotFps: number): Record<string, number> | undefined => {
  const position = ((shotFrame - track.startFrame) / shotFps) * track.fps;
  const last = track.samples.length - 1;
  if (position < 0 || position > last) return undefined;
  const index = Math.min(Math.floor(position), last);
  const next = Math.min(index + 1, last);
  const t = position - index;
  return Object.fromEntries(track.channels.map((channel, column) =>
    [channel, track.samples[index][column] + (track.samples[next][column] - track.samples[index][column]) * t]));
};

/**
 * A face track from weights recorded at shot frames, one sample per frame from the first recorded frame to the last.
 * A frame the recording skipped holds the frame before it. Undefined when nothing was recorded.
 */
export const faceTrackFromFrames = (recorded: ReadonlyMap<number, Readonly<Record<string, number>>>, shotFps: number): FaceTrack | undefined => {
  const frames = [...recorded.keys()].sort((left, right) => left - right);
  if (frames.length === 0) return undefined;
  const channels = [...new Set(frames.flatMap((frame) => Object.keys(recorded.get(frame) ?? {})))].sort();
  if (channels.length === 0) return undefined;
  const samples: number[][] = [];
  let held: Readonly<Record<string, number>> = {};
  for (let frame = frames[0]; frame <= frames[frames.length - 1]; frame += 1) {
    held = recorded.get(frame) ?? held;
    samples.push(channels.map((channel) => Math.round(Math.min(1, Math.max(0, held[channel] ?? 0)) * 1000) / 1000));
  }
  return { fps: shotFps, startFrame: frames[0], channels, samples };
};
