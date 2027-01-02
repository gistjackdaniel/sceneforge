import { z } from "zod";
import { asQuat, asVec3, quatFromAxisAngle, quatMul, quatNormalize, quatRotate } from "../sceneAuthoring/math";
import { takeId, type CameraTake, type Quat, type Vec3 } from "./types";

/** Frequency bands in Hz that shake is measured and generated in. Each band is `[low, high)`. */
export const SHAKE_BANDS_HZ = [[0.05, 0.5], [0.5, 1], [1, 3], [3, 6], [6, 12]] as const;

type NumberEach<T extends readonly unknown[]> = { readonly [K in keyof T]: number };

/** One number for each of `SHAKE_BANDS_HZ`, in the same order. */
export type PerShakeBand = NumberEach<typeof SHAKE_BANDS_HZ>;

export const HANDHELD_PROFILES = ["steady", "active", "walk", "run"] as const;
export type HandheldProfile = (typeof HANDHELD_PROFILES)[number];

/** Periodic motion of an operator who walks or runs. Peaks, not RMS. */
export type HandheldGait = {
  stepHz: number;
  /** Camera-local up-down travel at the step rate, metres, nodding `pitchDeg` with it. */
  bobM: number;
  pitchDeg: number;
  /** Camera-local left-right travel at half the step rate, metres, turning `yawDeg` with it. */
  swayM: number;
  yawDeg: number;
};

export type HandheldProfileSpec = {
  /** RMS of yaw, and of pitch, in each band, degrees. Roll gets half. */
  rotationRmsDeg: PerShakeBand;
  /** RMS of camera-local translation on each axis over all bands, metres, spread over the bands in the shape of `rotationRmsDeg`. */
  translationRmsM: number;
  gait?: HandheldGait;
};

/**
 * Rotation RMS was measured from the CC0 Camera Shakify tracks (24 fps) on 2026-12-18; roll at half of yaw and pitch is
 * the CodeV harness convention. Translation and gait are guesses until a recorded phone take measures them. A band's RMS
 * is the whole motion in it: for walk and run the gait takes its share of its band and noise fills the rest.
 */
export const HANDHELD_PROFILE_TABLE: Readonly<Record<HandheldProfile, HandheldProfileSpec>> = {
  steady: { rotationRmsDeg: [0.12, 0.045, 0.013, 0.002, 0.001], translationRmsM: 0.003 },
  active: { rotationRmsDeg: [0.73, 0.52, 0.19, 0.045, 0.011], translationRmsM: 0.008 },
  walk: {
    rotationRmsDeg: [0.2, 0.3, 0.22, 0.015, 0.002],
    translationRmsM: 0.012,
    gait: { stepHz: 1.8, bobM: 0.012, pitchDeg: 0.25, swayM: 0.006, yawDeg: 0.3 },
  },
  run: {
    rotationRmsDeg: [0.5, 0.4, 1.4, 0.32, 0.15],
    translationRmsM: 0.025,
    gait: { stepHz: 2.6, bobM: 0.025, pitchDeg: 0.6, swayM: 0.01, yawDeg: 0.5 },
  },
};

const gainSchema = z.number().min(0).max(4);
const cutoffHzSchema = z.number().min(0.05).max(5);

/**
 * How a camera take shakes. The take's pose is its intent path with the shake laid on in camera-local axes, and `gain`
 * scales the shake: 0 steadies the camera, 1 keeps it, 2 doubles it.
 * - `procedural`: seeded shake of a profile over this take's path.
 * - `recorded`: this take's own path split at `cutoffHz` into a zero-phase low-passed intent and the hand motion left
 *   over. Gain 1 gives back the path as recorded.
 * - `borrowed`: another recorded take of the same shot, split the same way, gives its hand motion to this take's path.
 *   Second `t` of this take takes the source's motion at `t + offsetSeconds`.
 * The path of a phone take ({@link handRecorded}) carries its operator's hand, so there a layer replaces that hand: it lies on the path
 * low-passed at its `cutoffHz`, or at `HAND_CUTOFF_HZ` for a profile ({@link intentCutoffHz}).
 */
export const handheldLayerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("procedural"), profile: z.enum(HANDHELD_PROFILES), seed: z.number().int(), gain: gainSchema }),
  z.object({ kind: z.literal("recorded"), cutoffHz: cutoffHzSchema, gain: gainSchema }),
  z.object({
    kind: z.literal("borrowed"),
    sourceTakeId: z.string().min(1).transform(takeId),
    cutoffHz: cutoffHzSchema,
    gain: gainSchema,
    offsetSeconds: z.number(),
  }),
]);

export type HandheldLayer = z.infer<typeof handheldLayerSchema>;

/** Where a recorded path splits into its operator's intent below and the hand above, in Hz. */
export const HAND_CUTOFF_HZ = 0.5;

/** A phone take's own hand kept as recorded. A phone take commits with it. */
export const RECORDED_HAND: Extract<HandheldLayer, { kind: "recorded" }> = { kind: "recorded", cutoffHz: HAND_CUTOFF_HZ, gain: 1 };

/**
 * A take shot by a hand: a phone take. It carries its capture id; phone takes saved before capture ids (2026-11-30)
 * show it by their device calibration. A take recorded with the mouse in the viewport has neither: its calibration is
 * the identity one of the viewport.
 */
export const handRecorded = (take: HandTake): boolean =>
  take.source === "record" && (take.captureId !== undefined || (take.calibration !== undefined && take.calibration.arFramework !== "viewport"));

/** What {@link handRecorded} reads of a take. */
export type HandTake = Pick<CameraTake, "source" | "captureId"> & { calibration?: Pick<CameraTake["calibration"], "arFramework"> };

/** The layer a take moves as. A phone take with no layer carries its hand in its path, as `RECORDED_HAND` gives it back. */
export const takeHandheld = (take: HandTake & Pick<CameraTake, "handheld">): HandheldLayer | undefined =>
  take.handheld ?? (handRecorded(take) ? RECORDED_HAND : undefined);

/**
 * Where a take's path splits into the intent its layer lies on, in Hz, or undefined when the whole path is the intent.
 * A recorded layer splits at its cutoff. On a phone take every layer replaces the hand in the path: a borrowed one
 * splits at its cutoff and a profile at `HAND_CUTOFF_HZ`.
 */
export const intentCutoffHz = (take: HandTake & Pick<CameraTake, "handheld">): number | undefined => {
  const layer = take.handheld;
  if (layer?.kind === "recorded") return layer.cutoffHz;
  if (!layer || !handRecorded(take)) return undefined;
  return layer.kind === "procedural" ? HAND_CUTOFF_HZ : layer.cutoffHz;
};

/** A choice of the Handheld select: off, a profile, the take's own hand, or a borrowed hand. */
export type HandheldChoice = "off" | HandheldProfile | "recorded" | "borrowed";

/** What the Handheld select shows for a take. On a phone take, off is its own hand at gain 0. */
export const handheldChoice = (take: HandTake & Pick<CameraTake, "handheld">): HandheldChoice => {
  const layer = takeHandheld(take);
  if (!layer) return "off";
  if (layer.kind === "procedural") return layer.profile;
  return layer.kind === "recorded" && layer.gain === 0 && handRecorded(take) ? "off" : layer.kind;
};

/**
 * The layer a choice of the Handheld select sets. Off clears the layer of a keyed take and steadies a phone take above
 * `HAND_CUTOFF_HZ`. A profile keeps the seed of a procedural layer, else seeds from the take id. The gain carries over,
 * except out of off, which starts at 1. Borrowed keeps the layer.
 */
export const handheldForChoice = (take: HandTake & Pick<CameraTake, "id" | "handheld">, choice: HandheldChoice): HandheldLayer | undefined => {
  if (choice === "off") return handRecorded(take) ? { ...RECORDED_HAND, gain: 0 } : undefined;
  if (choice === "borrowed") return take.handheld;
  const gain = handheldChoice(take) === "off" ? 1 : takeHandheld(take)?.gain ?? 1;
  if (choice === "recorded") return { ...RECORDED_HAND, gain };
  return { kind: "procedural", profile: choice, seed: take.handheld?.kind === "procedural" ? take.handheld.seed : handheldSeed(take.id), gain };
};

/** World position in metres and camera-to-world rotation of a GL camera: it looks down -Z with +Y up and +X right. */
export type CameraPose = { readonly position: Vec3; readonly rotation: Quat };

/**
 * Shake laid on a pose in the camera's own axes. Angles are radians: yaw about +Y (positive turns left), pitch about +X
 * (positive tilts up), roll about +Z. Together they are the rotation vector `[pitch, yaw, roll]`. Translation is metres
 * along the camera's +X, +Y, +Z.
 */
export type ShakeOffset = { readonly yaw: number; readonly pitch: number; readonly roll: number; readonly translation: Vec3 };

const ZERO_SHAKE: ShakeOffset = { yaw: 0, pitch: 0, roll: 0, translation: [0, 0, 0] };

const RADIANS = Math.PI / 180;
const SINES_PER_BAND = 16;
const AXES = ["yaw", "pitch", "roll", "x", "y", "z"] as const;
type Axis = (typeof AXES)[number];
type Sine = { hz: number; amplitude: number; phase: number };

const mulberry32 = (seed: number): (() => number) => {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const stream = (seed: number, axis: number, band: number): (() => number) =>
  mulberry32(Math.imul(seed, 0x9e3779b1) ^ Math.imul(axis + 1, 0x85ebca6b) ^ Math.imul(band + 1, 0xc2b2ae35));

const gaitSines = (gait: HandheldGait | undefined, seed: number): Record<Axis, Sine[]> => {
  if (!gait) return { yaw: [], pitch: [], roll: [], x: [], y: [], z: [] };
  const random = stream(seed, AXES.length, 0);
  const step = { hz: gait.stepHz, phase: 2 * Math.PI * random() };
  const sway = { hz: gait.stepHz / 2, phase: 2 * Math.PI * random() };
  return {
    yaw: [{ ...sway, amplitude: gait.yawDeg * RADIANS }],
    pitch: [{ ...step, amplitude: gait.pitchDeg * RADIANS }],
    roll: [],
    x: [{ ...sway, amplitude: gait.swayM }],
    y: [{ ...step, amplitude: gait.bobM }],
    z: [],
  };
};

const shakeSines = (profile: HandheldProfile, seed: number): Record<Axis, Sine[]> => {
  const spec = HANDHELD_PROFILE_TABLE[profile];
  const metresPerDegree = spec.translationRmsM / Math.hypot(...spec.rotationRmsDeg);
  const scale: Record<Axis, number> = {
    yaw: RADIANS,
    pitch: RADIANS,
    roll: RADIANS / 2,
    x: metresPerDegree,
    y: metresPerDegree,
    z: metresPerDegree,
  };
  const gait = gaitSines(spec.gait, seed);
  const sines = (axis: Axis): Sine[] => {
    const noise = SHAKE_BANDS_HZ.flatMap(([low, high], band) => {
      const gaitPower = gait[axis]
        .filter((sine) => sine.hz >= low && sine.hz < high)
        .reduce((sum, sine) => sum + (sine.amplitude * sine.amplitude) / 2, 0);
      const amplitude = Math.sqrt(Math.max(0, (spec.rotationRmsDeg[band] * scale[axis]) ** 2 - gaitPower) * (2 / SINES_PER_BAND));
      const random = stream(seed, AXES.indexOf(axis), band);
      return Array.from({ length: SINES_PER_BAND }, (_, index): Sine => ({
        hz: low * (high / low) ** ((index + 0.25 + 0.5 * random()) / SINES_PER_BAND),
        amplitude,
        phase: 2 * Math.PI * random(),
      }));
    });
    return [...noise, ...gait[axis]];
  };
  return { yaw: sines("yaw"), pitch: sines("pitch"), roll: sines("roll"), x: sines("x"), y: sines("y"), z: sines("z") };
};

/** Sines of the last few profile and seed pairs. A resolve of a whole take asks for the same ones every frame. */
const recentSines = new Map<string, Record<Axis, Sine[]>>();

const sinesOf = (profile: HandheldProfile, seed: number): Record<Axis, Sine[]> => {
  const key = `${profile} ${seed}`;
  const known = recentSines.get(key);
  if (known) return known;
  if (recentSines.size >= 16) recentSines.clear();
  const sines = shakeSines(profile, seed);
  recentSines.set(key, sines);
  return sines;
};

/**
 * Seeded handheld shake of a profile at a time in seconds. Each axis sums, per band, 16 sines with random phases at
 * log-uniform frequencies, one in the middle half of each sixteenth of the band's log range so none sits on a band edge
 * or beats slowly against its neighbour, plus the profile's gait. The value at 0 s is subtracted so second 0 keeps the
 * authored framing: `proceduralShake(p, s, g, 0)` and gain 0 are exactly zero.
 */
export const proceduralShake = (profile: HandheldProfile, seed: number, gain: number, seconds: number): ShakeOffset => {
  const sines = sinesOf(profile, seed);
  const axis = (name: Axis): number =>
    sines[name].reduce(
      (sum, sine) => sum + sine.amplitude * gain * (Math.sin(2 * Math.PI * sine.hz * seconds + sine.phase) - Math.sin(sine.phase)),
      0,
    );
  return { yaw: axis("yaw"), pitch: axis("pitch"), roll: axis("roll"), translation: [axis("x"), axis("y"), axis("z")] };
};

/** Seed for a take's procedural shake: the 32-bit FNV-1a hash of its id, so two takes do not shake alike. */
export const handheldSeed = (id: string): number => {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

/** The camera-local rotation of a shake: the exponential of the rotation vector `[pitch, yaw, roll]`. */
export const shakeQuat = (offset: ShakeOffset): Quat =>
  quatFromAxisAngle([offset.pitch, offset.yaw, offset.roll], Math.hypot(offset.pitch, offset.yaw, offset.roll));

/**
 * The intent pose with a shake laid on in its own axes. Only position and rotation come back: anything derived from
 * them, such as a c2w matrix, has to be rebuilt by the caller.
 */
export const applyShake = (pose: CameraPose, offset: ShakeOffset): { position: Vec3; rotation: Quat } => {
  const moved = quatRotate(asQuat(pose.rotation), asVec3(offset.translation));
  return {
    position: [pose.position[0] + moved[0], pose.position[1] + moved[1], pose.position[2] + moved[2]],
    rotation: quatMul(asQuat(pose.rotation), asQuat(shakeQuat(offset))),
  };
};

const GAUSSIAN_SIGMA_HZ_SECONDS = 0.1325;

/**
 * Zero-phase Gaussian low-pass of a camera path sampled at `fps`, -3 dB at `cutoffHz` (sigma = 0.1325 / cutoffHz
 * seconds, cut at 4 sigma). Past either end the path is mirrored through its end pose, so a steady dolly or pan comes
 * through unchanged up to the ends and the first and last poses stay where they are. Rotations are weighted quaternion
 * sums, each aligned in sign with the pose being filtered, then normalised.
 */
export const lowpassPoses = (poses: readonly CameraPose[], fps: number, cutoffHz: number): CameraPose[] => {
  const sigmaFrames = (GAUSSIAN_SIGMA_HZ_SECONDS / cutoffHz) * fps;
  const radius = Math.ceil(4 * sigmaFrames);
  const weights = Array.from({ length: radius + 1 }, (_, offset) => Math.exp(-(offset * offset) / (2 * sigmaFrames * sigmaFrames)));
  const last = poses.length - 1;
  const at = (index: number): CameraPose => {
    if (index >= 0 && index <= last) return poses[index];
    const end = poses[index < 0 ? 0 : last];
    const mirrored = poses[Math.max(0, Math.min(last, index < 0 ? -index : 2 * last - index))];
    const pivot = asQuat(end.rotation);
    const [x, y, z, w] = mirrored.rotation;
    return {
      position: [2 * end.position[0] - mirrored.position[0], 2 * end.position[1] - mirrored.position[1], 2 * end.position[2] - mirrored.position[2]],
      rotation: quatMul(quatMul(pivot, [-x, -y, -z, w]), pivot),
    };
  };
  return poses.map((center, index) => {
    const position = [0, 0, 0];
    const rotation = [0, 0, 0, 0];
    let total = 0;
    for (let other = index - radius; other <= index + radius; other += 1) {
      const weight = weights[Math.abs(other - index)];
      const pose = at(other);
      const q = pose.rotation;
      const sign = q[0] * center.rotation[0] + q[1] * center.rotation[1] + q[2] * center.rotation[2] + q[3] * center.rotation[3] < 0 ? -1 : 1;
      for (let axis = 0; axis < 3; axis += 1) position[axis] += weight * (pose.position[axis] - center.position[axis]);
      for (let axis = 0; axis < 4; axis += 1) rotation[axis] += weight * sign * q[axis];
      total += weight;
    }
    return {
      position: [
        center.position[0] + position[0] / total,
        center.position[1] + position[1] / total,
        center.position[2] + position[2] / total,
      ],
      rotation: quatNormalize([rotation[0], rotation[1], rotation[2], rotation[3]]),
    };
  });
};

/** The rotation vector of the shortest rotation a quaternion stands for. */
const rotationVector = (q: Quat): Vec3 => {
  const sinHalf = Math.hypot(q[0], q[1], q[2]);
  if (sinHalf === 0) return [0, 0, 0];
  const sign = q[3] < 0 ? -1 : 1;
  const scale = (sign * 2 * Math.atan2(sinHalf, sign * q[3])) / sinHalf;
  return [q[0] * scale, q[1] * scale, q[2] * scale];
};

/**
 * Per frame, the shake that takes `intent` to `raw`: `applyShake(intent[i], residualOffsets(raw, intent)[i])` is
 * `raw[i]` (the same rotation, sign aligned with the intent). Both paths need one pose per frame.
 */
export const residualOffsets = (raw: readonly CameraPose[], intent: readonly CameraPose[]): ShakeOffset[] => {
  if (raw.length !== intent.length) throw new Error(`residualOffsets: ${raw.length} raw poses but ${intent.length} intent poses`);
  return raw.map((pose, index) => {
    const base = intent[index].rotation;
    const inverse: [number, number, number, number] = [-base[0], -base[1], -base[2], base[3]];
    const [pitch, yaw, roll] = rotationVector(quatMul(inverse, asQuat(pose.rotation)));
    const translation = quatRotate(inverse, [
      pose.position[0] - intent[index].position[0],
      pose.position[1] - intent[index].position[1],
      pose.position[2] - intent[index].position[2],
    ]);
    return { yaw, pitch, roll, translation };
  });
};

/** Shake at a time in seconds from per-frame offsets at `fps`, linear between frames and held past either end. */
export const sampleOffsets = (offsets: readonly ShakeOffset[], fps: number, seconds: number): ShakeOffset => {
  if (offsets.length === 0) return ZERO_SHAKE;
  const frame = seconds * fps;
  if (frame <= 0) return offsets[0];
  if (frame >= offsets.length - 1) return offsets[offsets.length - 1];
  const index = Math.floor(frame);
  const t = frame - index;
  const [a, b] = [offsets[index], offsets[index + 1]];
  const mix = (left: number, right: number): number => left + (right - left) * t;
  return {
    yaw: mix(a.yaw, b.yaw),
    pitch: mix(a.pitch, b.pitch),
    roll: mix(a.roll, b.roll),
    translation: [mix(a.translation[0], b.translation[0]), mix(a.translation[1], b.translation[1]), mix(a.translation[2], b.translation[2])],
  };
};

export const scaleOffset = (offset: ShakeOffset, gain: number): ShakeOffset => ({
  yaw: offset.yaw * gain,
  pitch: offset.pitch * gain,
  roll: offset.roll * gain,
  translation: [offset.translation[0] * gain, offset.translation[1] * gain, offset.translation[2] * gain],
});

/**
 * RMS of the part of a signal sampled at `fps` that lies in `[lowHz, highHz)`: the band's power in the DFT of the
 * mean-removed, Hann-windowed signal, rescaled for the window. The window keeps a strong band from leaking into a weak
 * neighbour. A direct DFT over the band's bins: cost is samples times bins in the band.
 */
export const bandRms = (signal: readonly number[], fps: number, [lowHz, highHz]: readonly [number, number]): number => {
  const n = signal.length;
  if (n < 2) return 0;
  const mean = signal.reduce((sum, value) => sum + value, 0) / n;
  const cos = Array.from({ length: n }, (_, index) => Math.cos((2 * Math.PI * index) / n));
  const sin = Array.from({ length: n }, (_, index) => Math.sin((2 * Math.PI * index) / n));
  const window = cos.map((value) => 0.5 - 0.5 * value);
  const windowPower = window.reduce((sum, value) => sum + value * value, 0) / n;
  const tapered = signal.map((value, index) => (value - mean) * window[index]);
  let power = 0;
  for (let bin = 1; bin <= n / 2; bin += 1) {
    const hz = (bin * fps) / n;
    if (hz < lowHz || hz >= highHz) continue;
    let re = 0;
    let im = 0;
    for (let sample = 0, phase = 0; sample < n; sample += 1, phase = (phase + bin) % n) {
      re += tapered[sample] * cos[phase];
      im -= tapered[sample] * sin[phase];
    }
    power += (2 * bin === n ? 1 : 2) * (re * re + im * im);
  }
  return Math.sqrt(power / windowPower) / n;
};
