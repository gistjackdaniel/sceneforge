import { z } from "zod";
import { lerpVec3, quatFromAxisAngle, quatMul, quatSlerp, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { sampleSomaMotion, type SomaFrame, type SomaMotion } from "../sceneAuthoring/somaMotion";
import type { Breath } from "./breath";
import type { SomaSkeleton } from "./take";

/**
 * How a person nobody directed spends the shot: an idle loop, a breath, and glances at the people around them. Every
 * choice comes from the seed, so each render of the scene plays the same.
 */
export const ambientSchema = z.object({
  version: z.literal(1),
  seed: z.number().int(),
  /** 0 stands patiently; 1 sways a little faster, looks further round, and looks somewhere new more often. */
  energy: z.number().min(0).max(1),
  /** `auto` watches whoever the shot directs and now and then someone else; a subject id watches that subject. */
  gaze: z.union([z.enum(["auto", "none"]), z.object({ subjectId: z.string().min(1) })]),
});

export type Ambient = z.infer<typeof ambientSchema>;

/**
 * Idle windows from the eval clips' second prompt, where the person stands relaxed and shifts their weight. Measured:
 * from 4.6 s both wrists stay below the hips and slower than 0.25 m/s (the wave has dropped; the left hand still sways
 * up to 0.24 m/s with the weight), and each window ends within 2.5 degrees of the body pose it starts in.
 */
export const AMBIENT_IDLE_SOURCES = [
  { uri: "/motions/eval-wave.json", fromSeconds: 4.6, toSeconds: 7.8 },
  { uri: "/motions/eval-bow.json", fromSeconds: 4.6, toSeconds: 7.4 },
] as const;

/**
 * The clip's frames from `fromSeconds` to `toSeconds`, both ends kept, as a clip of its own. Segments, waypoints, and
 * constraints count frames of the uncut clip, so they are dropped; the prompt keeps the segments the slice plays.
 */
export const sliceSomaMotion = (motion: SomaMotion, fromSeconds: number, toSeconds: number): SomaMotion => {
  const first = Math.round(fromSeconds * motion.fps);
  const last = Math.round(toSeconds * motion.fps);
  if (first < 0 || last >= motion.frames.length || last <= first) {
    throw new RangeError(`Frames ${first} to ${last} are not inside a ${motion.frames.length}-frame clip.`);
  }
  const { segments, waypoints, constraints, ...kept } = motion;
  let start = 0;
  const played = (segments ?? []).filter((segment) => {
    const overlaps = start <= last && start + segment.frames > first;
    start += segment.frames;
    return overlaps;
  });
  return {
    ...kept,
    prompt: played.length > 0 ? played.map((segment) => segment.prompt).join(" · ") : motion.prompt,
    frames: motion.frames.slice(first, last + 1),
  };
};

const RADIANS = Math.PI / 180;
const LOOP_CROSSFADE_SECONDS = 0.5;
const wrapAngle = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
const smoothstep = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/** A number in [0, 1) that only the seed and the keys decide. */
const draw = (seed: number, ...keys: readonly (string | number)[]): number => {
  let hash = 2166136261;
  for (const char of [seed, ...keys].join(":")) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32;
};

/** The clip at `seconds` with its drift spread over it: the root's ground position and heading end where they start. */
const withoutDrift = (motion: SomaMotion, seconds: number, duration: number): SomaFrame => {
  const sample = sampleSomaMotion(motion, seconds);
  const first = motion.frames[0];
  const last = motion.frames[motion.frames.length - 1];
  const share = seconds / duration;
  const turn = wrapAngle(last.rootHeading - first.rootHeading) * share;
  const localRotations = sample.localRotations.map((rotation, joint) => (joint === 0 ? quatMul(quatFromAxisAngle([0, 1, 0], -turn), rotation) : rotation));
  return {
    rootPosition: [
      sample.rootPosition[0] - (last.rootPosition[0] - first.rootPosition[0]) * share,
      sample.rootPosition[1],
      sample.rootPosition[2] - (last.rootPosition[2] - first.rootPosition[2]) * share,
    ],
    rootRotation: localRotations[0],
    rootHeading: wrapAngle(sample.rootHeading - turn),
    localRotations,
  };
};

const blendFrames = (from: SomaFrame, to: SomaFrame, t: number): SomaFrame => {
  const localRotations = from.localRotations.map((rotation, joint) => quatSlerp(rotation, to.localRotations[joint], t));
  return {
    rootPosition: lerpVec3(from.rootPosition, to.rootPosition, t),
    rootRotation: localRotations[0],
    rootHeading: wrapAngle(from.rootHeading + wrapAngle(to.rootHeading - from.rootHeading) * t),
    localRotations,
  };
};

/**
 * The idle pose at shot second `seconds`: a clip of the library chosen by the seed, played from a seeded phase at a
 * seeded speed (up to 15% off at full energy), its drift spread over it and its last half second faded into its first
 * so it repeats without a seam. `motion` is the chosen clip, whose first frame `placeSomaSample` anchors to the mark.
 */
export const idleLoop = (library: readonly SomaMotion[], ambient: Ambient, seconds: number): { motion: SomaMotion; sample: SomaFrame } => {
  if (library.length === 0) throw new RangeError("An idle loop needs at least one clip.");
  const motion = library[Math.floor(draw(ambient.seed, "clip") * library.length)];
  const duration = (motion.frames.length - 1) / motion.fps;
  const crossfade = Math.min(LOOP_CROSSFADE_SECONDS, duration / 2);
  const period = duration - crossfade;
  const speed = 1 + (2 * draw(ambient.seed, "speed") - 1) * 0.15 * ambient.energy;
  const time = (((seconds * speed + draw(ambient.seed, "phase") * period) % period) + period) % period;
  const sample = withoutDrift(motion, time, duration);
  if (time >= crossfade) return { motion, sample };
  return { motion, sample: blendFrames(withoutDrift(motion, time + period, duration), sample, smoothstep(time / crossfade)) };
};

/** What an actor can look at, at one moment. */
export type GazeContext = {
  /** Where the actor stands (only x and z count) and the way its body faces, in radians about +Y; 0 faces +Z. */
  self: { position: Vec3; heading: number };
  /** Everyone else and where their head is. `active` ones are what the shot directs: moving, acting, or named. */
  others: readonly { id: string; head: Vec3; active: boolean }[];
  camera?: Vec3;
};

/** People further round than this from the way the body faces are out of sight. */
const GAZE_FIELD = 100 * RADIANS;
/** The gaze stays at least this far from the direction of the lens. */
const LENS_CLEARANCE = 15 * RADIANS;
const GAZE_BLEND_SECONDS = 0.4;

/** The turn from the body's heading to `point`, positive to the actor's left (+X when it faces +Z). */
const yawTo = (self: GazeContext["self"], point: Vec3) =>
  wrapAngle(Math.atan2(point[0] - self.position[0], point[2] - self.position[2]) - self.heading);
const reach = (ambient: Ambient) => (40 + 30 * ambient.energy) * RADIANS;

/** The turn toward the target, or ahead when there is none, no further round than the actor's reach. */
const look = (ambient: Ambient, target: string | undefined, context: GazeContext) => {
  const other = target === undefined ? undefined : context.others.find((candidate) => candidate.id === target);
  return Math.max(-reach(ambient), Math.min(reach(ambient), other ? yawTo(context.self, other.head) : 0));
};

/** A dwell window's target, and the side of the lens its gaze keeps to when the target lines up with the camera. */
type Glance = { target?: string; side: number };

/**
 * Chosen from where everyone is when the window starts. `auto` takes the nearest active person in sight, else by an
 * energy-scaled chance a seeded passive one, else ahead. The lens side is the gaze's side then, so a shaking camera
 * cannot flip it mid-window.
 */
const glanceAt = (ambient: Ambient, index: number, context: GazeContext): Glance => {
  const { gaze, seed, energy } = ambient;
  const inSight = context.others.filter((other) => Math.abs(yawTo(context.self, other.head)) <= GAZE_FIELD);
  const away = (other: { head: Vec3 }) => Math.hypot(other.head[0] - context.self.position[0], other.head[2] - context.self.position[2]);
  const active = inSight.filter((other) => other.active).sort((a, b) => away(a) - away(b));
  const passive = inSight.filter((other) => !other.active);
  const target = typeof gaze === "object"
    ? inSight.find((other) => other.id === gaze.subjectId)
    : active[0] ?? (draw(seed, "glance", index) < 0.2 + 0.5 * energy ? passive[Math.floor(draw(seed, "whom", index) * passive.length)] : undefined);
  const either = draw(seed, "side") < 0.5 ? -1 : 1;
  if (!context.camera) return { target: target?.id, side: either };
  const lens = yawTo(context.self, context.camera);
  const side = Math.sign(wrapAngle(look(ambient, target?.id, context) - lens)) || either;
  return { target: target?.id, side: Math.abs(lens + side * LENS_CLEARANCE) <= reach(ambient) ? side : -side };
};

/** The glance's turn at one moment, following its target, pushed to the edge of the lens clearance on its side. */
const aim = (ambient: Ambient, glance: Glance, context: GazeContext) => {
  const wanted = look(ambient, glance.target, context);
  if (!context.camera) return wanted;
  const lens = yawTo(context.self, context.camera);
  return Math.abs(wrapAngle(wanted - lens)) < LENS_CLEARANCE ? lens + glance.side * LENS_CLEARANCE : wanted;
};

/** The seeded dwell window holding `seconds`, and the start of the one before. Windows last 1.5 s to 4 s, less with energy. */
const dwellAt = (ambient: Ambient, seconds: number) => {
  let [previousStart, start] = [0, 0];
  for (let index = 0; ; index += 1) {
    const end = start + 1.5 + draw(ambient.seed, "dwell", index) * (2.5 - 1.5 * ambient.energy);
    if (seconds < end || !Number.isFinite(seconds)) return { index, start, previousStart };
    [previousStart, start] = [start, end];
  }
};

/**
 * Where the actor looks at shot second `seconds`: radians from its body heading, positive to its left. Each seeded
 * dwell window watches someone chosen when it starts and follows them, at most 40 to 70 degrees round with energy and
 * held 15 degrees off the lens; the next window takes over in 0.4 s, so the head never jumps. `none` looks ahead.
 */
export const gazeYaw = (ambient: Ambient, seconds: number, contextAt: (seconds: number) => GazeContext): number => {
  if (ambient.gaze === "none") return 0;
  const { index, start, previousStart } = dwellAt(ambient, seconds);
  const context = contextAt(seconds);
  const now = aim(ambient, glanceAt(ambient, index, contextAt(start)), context);
  const blend = (seconds - start) / GAZE_BLEND_SECONDS;
  if (index === 0 || blend >= 1) return now;
  const before = aim(ambient, glanceAt(ambient, index - 1, contextAt(previousStart)), context);
  return before + (now - before) * smoothstep(blend);
};

/** Shares of a gaze turn: the neck takes 40%, split over its two joints, and the head 60%. */
const GAZE_SHARES: Readonly<Record<string, number>> = { Neck1: 0.2, Neck2: 0.2, Head: 0.6 };

/** The SOMA pose with the head turned `yaw` radians to the actor's left, about each joint's own up axis. Every other joint and the root stay. */
export const layGaze = (source: { motion: SomaSkeleton; sample: SomaFrame }, yaw: number): { motion: SomaSkeleton; sample: SomaFrame } => {
  const localRotations = source.motion.joints.map((joint, index): Quat => {
    const rotation = source.sample.localRotations[index];
    const share = GAZE_SHARES[joint];
    return share ? quatMul(rotation, quatFromAxisAngle([0, 1, 0], yaw * share)) : rotation;
  });
  return { motion: source.motion, sample: { ...source.sample, localRotations } };
};

/** The ambient performance an actor starts with: seeded by its `id`, so no two actors idle alike, at half energy, watching the shot. */
export const defaultAmbient = (id: string): Ambient => ({ version: 1, seed: Math.floor(draw(0, id) * 2 ** 31), energy: 0.5, gaze: "auto" });

/** A resting breath drawn from the seed: 12 to 18 a minute, the chest leaning 1.5 to 2.5 degrees, the shoulders rising 0.8 to 1.6. */
export const defaultBreath = (ambient: Ambient): Breath => ({
  perMinute: 12 + 6 * draw(ambient.seed, "breath", "rate"),
  chestDegrees: 1.5 + draw(ambient.seed, "breath", "chest"),
  shoulderDegrees: 0.8 + 0.8 * draw(ambient.seed, "breath", "shoulders"),
  startFrame: 0,
});
