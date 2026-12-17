import { z } from "zod";
import { quatSchema, vec3Schema } from "../sceneAuthoring/contract";
import { quatMul, quatNormalize, quatRotate, quatSlerp, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { KIMODO_FPS, somaMotionSchema, type SomaFrame, type SomaMotion } from "../sceneAuthoring/somaMotion";
import { faceTrackFromFrames, faceTrackSchema, sampleFaceTrack, type FaceTrack } from "./faceTrack";

/** The SOMA-77 skeleton of a Kimodo clip: joint names, parents, and rest offsets. Identity rotations are its bind pose. */
export type SomaSkeleton = Pick<SomaMotion, "joints" | "jointParents" | "jointOffsets">;

/**
 * Bone directions in the actor's own frame: +X is the actor's left, +Y up, +Z the way it faces. Each key is a SOMA
 * joint, and its direction points from that joint toward the next joint down the chain. The webcam reads these.
 */
export type BoneAims = Readonly<Record<string, readonly [number, number, number]>>;

const observedSchema = z.object({ body: z.boolean(), leftHand: z.boolean(), rightHand: z.boolean() });

/**
 * A take's body motion in the rig's own skeleton, SOMA-77 at 30 fps, as a Kimodo clip holds it. The take decides the
 * joints in `decides`, and only their local rotations are stored; every other joint, and the root, follow the shot's
 * motion. The webcam fills it now; a reader of the recorded video can write the same shape.
 */
export const bodyTrackSchema = z.object({
  joints: somaMotionSchema.shape.joints,
  jointParents: somaMotionSchema.shape.jointParents,
  jointOffsets: somaMotionSchema.shape.jointOffsets,
  /** Joints whose local rotation the take sets, one column of `frames[].rotations` each. */
  decides: z.array(z.string().min(1)).min(1),
  /** `upper` decides the torso and arms and leaves the hips and legs to the shot's motion. */
  covers: z.enum(["upper", "full"]),
  hands: z.boolean(),
  fps: z.literal(KIMODO_FPS),
  /** Rate the source was sampled at before it was resampled to `fps`. */
  sourceFps: z.number().positive(),
  /** Shot frame of the first sample. */
  startFrame: z.number().nonnegative(),
  frames: z.array(z.object({
    /** Local rotations `[x, y, z, w]`, in `decides` order. */
    rotations: z.array(quatSchema),
    /** What the source saw in this frame. A joint it did not see holds its last rotation. */
    observed: observedSchema,
  })).min(1),
  /** The performer's own hips position per frame, for diagnosis. The scene decides the actor's root. */
  root: z.array(vec3Schema).optional(),
  /** What read the body, and how. */
  provenance: z.object({ reader: z.string().min(1), options: z.record(z.string(), z.unknown()).optional() }),
})
  .refine((track) => new Set(track.decides).size === track.decides.length && track.decides.every((joint) => track.joints.includes(joint)), "The take decides distinct joints of its skeleton.")
  .refine((track) => track.frames.every((frame) => frame.rotations.length === track.decides.length), "Each frame needs a rotation per decided joint.")
  .refine((track) => !track.root || track.root.length === track.frames.length, "The root needs a position per frame.");

/** Shot frames a take plays, end exclusive. */
export const takeSpanSchema = z.object({
  startFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().positive(),
}).refine((span) => span.endFrame > span.startFrame, "A take needs a non-empty span.");

/** Cheap checks of the body the take recorded. */
export const takeChecksSchema = z.object({
  /** Share of recorded frames in which the camera saw none of the body. */
  lostBody: z.number().min(0).max(1),
  /** Share of steps between samples in which every decided joint turned slower than `STILL_DEGREES_PER_SECOND`. */
  frozen: z.number().min(0).max(1),
  /** Mean angle, in degrees, between each decided joint's rotation and the midpoint of its two neighbouring samples. */
  jitterDegrees: z.number().nonnegative(),
});

/**
 * The webcam recording, kept in this browser's IndexedDB under the SHA-256 of its bytes.
 * Shot frame f is at `preRollMs + (f - span.startFrame) / shotFps * 1000` in the recording.
 */
export const takeVideoSchema = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.string().min(1),
  durationMs: z.number().positive(),
  /** Recording before the span's first frame: the countdown. */
  preRollMs: z.number().nonnegative(),
  /** The camera's frame rate, when it reported one. */
  fps: z.number().positive().optional(),
  audio: z.boolean(),
});

/** One performer's acting for one actor and one span of the shot. Its actor and shot are where it is stored. */
export const performanceTakeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  span: takeSpanSchema,
  /** Where the take came from; a `score` take is an idiom an actor agent placed (score.ts). */
  source: z.enum(["webcam", "file", "score"]),
  createdAt: z.string().min(1),
  /** The take moves the actor in its span. Applied takes of one actor never overlap. */
  applied: z.boolean(),
  video: takeVideoSchema.optional(),
  body: bodyTrackSchema.optional(),
  face: faceTrackSchema.optional(),
  checks: takeChecksSchema,
}).refine((take) => take.body || take.face, "A take records the body, the face, or both.");

export type BodyTrack = z.infer<typeof bodyTrackSchema>;
export type TakeSpan = z.infer<typeof takeSpanSchema>;
export type TakeVideo = z.infer<typeof takeVideoSchema>;
export type PerformanceTake = z.infer<typeof performanceTakeSchema>;
/** A take before the shot names it and decides whether it plays. */
export type RecordedTake = Omit<PerformanceTake, "id" | "name" | "applied">;

const overlaps = (a: TakeSpan, b: TakeSpan) => a.startFrame < b.endFrame && b.startFrame < a.endFrame;

/** An actor's takes: unique ids, and at most one applied take at any frame. */
export const performanceTakesSchema = z.array(performanceTakeSchema)
  .refine((takes) => new Set(takes.map((take) => take.id)).size === takes.length, "Take ids must be unique.")
  .refine((takes) => {
    const applied = takes.filter((take) => take.applied);
    return applied.every((take, index) => applied.slice(index + 1).every((other) => !overlaps(take.span, other.span)));
  }, "Applied takes of one actor cannot overlap.");

/** The next take's id and name: `take-<n>` and `Take <n>`, past every take the actor has. */
export const nextTakeLabel = (takes: readonly PerformanceTake[]): { id: string; name: string } => {
  const ids = new Set(takes.map((take) => take.id));
  let number = takes.length + 1;
  while (ids.has(`take-${number}`)) number += 1;
  return { id: `take-${number}`, name: `Take ${number}` };
};

/**
 * Applies or releases one take. Applying releases every applied take whose span overlaps it, so the shot plays one
 * take per frame. Undefined when the take is not there.
 */
export const setTakeApplied = (takes: readonly PerformanceTake[], takeId: string, applied: boolean): PerformanceTake[] | undefined => {
  const chosen = takes.find((take) => take.id === takeId);
  if (!chosen) return undefined;
  return takes.map((take) => {
    if (take.id === takeId) return { ...take, applied };
    return applied && take.applied && overlaps(take.span, chosen.span) ? { ...take, applied: false } : take;
  });
};

/** The applied take whose span holds the shot frame. Frames may be fractional. */
export const appliedTakeAt = (takes: readonly PerformanceTake[] | undefined, frame: number): PerformanceTake | undefined =>
  takes?.find((take) => take.applied && frame >= take.span.startFrame && frame < take.span.endFrame);

const IDENTITY: Quat = [0, 0, 0, 1];
const conjugate = (q: readonly number[]): Quat => [-q[0], -q[1], -q[2], q[3]];
const asQuat = (q: readonly number[]): Quat => [q[0], q[1], q[2], q[3]];

/** The local rotations of the decided joints at a shot frame, turned evenly between samples. Edge samples hold. */
export const sampleBodyTrack = (track: BodyTrack, shotFrame: number, shotFps: number): Record<string, Quat> => {
  const last = track.frames.length - 1;
  const position = Math.min(last, Math.max(0, ((shotFrame - track.startFrame) / shotFps) * track.fps));
  const index = Math.floor(position);
  const from = track.frames[index].rotations;
  const to = track.frames[Math.min(index + 1, last)].rotations;
  return Object.fromEntries(track.decides.map((joint, column) => [joint, quatSlerp(asQuat(from[column]), asQuat(to[column]), position - index)]));
};

/** Torso joints the take moves by how far it leaves its first second, on top of the shot's own rotation. */
const OFFSET_JOINTS = new Set(["Spine1", "Spine2", "Chest"]);

/**
 * The take's rest torso: the mean rotation of each offset joint over the first second. A performer seated at a laptop
 * leans; laid over a standing actor, only the change from this rest should show.
 */
const restRotations = (track: BodyTrack): Record<string, Quat> => Object.fromEntries(track.decides.flatMap((joint, column) => {
  if (!OFFSET_JOINTS.has(joint)) return [];
  const first = asQuat(track.frames[0].rotations[column]);
  const sum = track.frames.slice(0, track.fps).reduce<Quat>((total, frame) => {
    const rotation = frame.rotations[column];
    const sign = Math.sign(rotation[0] * first[0] + rotation[1] * first[1] + rotation[2] * first[2] + rotation[3] * first[3]) || 1;
    return [total[0] + rotation[0] * sign, total[1] + rotation[1] * sign, total[2] + rotation[2] * sign, total[3] + rotation[3] * sign];
  }, [0, 0, 0, 0]);
  return [[joint, quatNormalize(sum)]];
}));

/**
 * The shot's SOMA pose with a take laid over it: the take's local rotation replaces each decided joint, except torso
 * joints, which turn by the take's change from its rest. The root and the joints the take leaves stay the shot's.
 * With no motion below, the take poses the skeleton's bind pose.
 */
export const layBodyTrack = (
  below: { motion: SomaSkeleton; sample: SomaFrame } | undefined,
  track: BodyTrack,
  shotFrame: number,
  shotFps: number,
): { motion: SomaSkeleton; sample: SomaFrame } => {
  const motion = below?.motion ?? track;
  const take = sampleBodyTrack(track, shotFrame, shotFps);
  const rest = restRotations(track);
  const localRotations = motion.joints.map((joint, index): Quat => {
    const base = below ? asQuat(below.sample.localRotations[index]) : IDENTITY;
    const rotation = take[joint];
    if (!rotation) return base;
    return rest[joint] ? quatNormalize(quatMul(quatMul(rotation, conjugate(rest[joint])), base)) : rotation;
  });
  return {
    motion,
    sample: { rootPosition: below?.sample.rootPosition ?? [0, 0, 0], rootHeading: below?.sample.rootHeading ?? 0, rootRotation: localRotations[0], localRotations },
  };
};

/** What an actor performs at a shot frame: its applied take, and that take's face or else the actor's own face track. */
export const actorPerformanceAt = (
  actor: { performanceTakes?: readonly PerformanceTake[]; face?: FaceTrack },
  shotFrame: number,
  shotFps: number,
): { take?: PerformanceTake; face?: Record<string, number> } => {
  const take = appliedTakeAt(actor.performanceTakes, shotFrame);
  const face = (take?.face && sampleFaceTrack(take.face, shotFrame, shotFps)) ?? (actor.face && sampleFaceTrack(actor.face, shotFrame, shotFps));
  return { take, face };
};

/** The joint each webcam bone points at: its direction is the rest offset of that joint. */
const AIM_ENDS: Readonly<Record<string, string>> = {
  Chest: "Neck1", LeftArm: "LeftForeArm", LeftForeArm: "LeftHand", RightArm: "RightForeArm", RightForeArm: "RightHand",
};

/** The shortest rotation that turns unit vector `from` onto unit vector `to`. */
const swing = (from: Vec3, to: Vec3): Quat => {
  const dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (dot < -0.999999) {
    const axis: Vec3 = Math.abs(from[0]) < 0.9 ? [0, -from[2], from[1]] : [from[2], 0, -from[0]];
    const length = Math.hypot(...axis);
    return [axis[0] / length, axis[1] / length, axis[2] / length, 0];
  }
  return quatNormalize([from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0], 1 + dot]);
};

const unit = (v: readonly number[]): Vec3 => {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};

/**
 * SOMA local rotations that point each aimed bone along its direction, parents first, each turned the least from its
 * parent. Joints without an aim keep the bind pose. Only aimed joints are returned.
 */
export const rotationsFromAims = (skeleton: SomaSkeleton, aims: BoneAims): Record<string, Quat> => {
  const index = new Map(skeleton.joints.map((joint, position) => [joint, position]));
  const world: Quat[] = [];
  const local: Record<string, Quat> = {};
  skeleton.joints.forEach((joint, position) => {
    const parent = skeleton.jointParents[position];
    const parentWorld = parent < 0 ? IDENTITY : world[parent];
    const aim = aims[joint];
    const end = index.get(AIM_ENDS[joint] ?? "");
    if (!aim || end === undefined) {
      world[position] = parentWorld;
      return;
    }
    const turned = quatNormalize(quatMul(swing(quatRotate(parentWorld, unit(skeleton.jointOffsets[end])), unit(aim)), parentWorld));
    world[position] = turned;
    local[joint] = quatNormalize(quatMul(conjugate(parentWorld), turned));
  });
  return local;
};

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
const angleBetween = (a: readonly number[], b: readonly number[]) =>
  2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180 / Math.PI;

/**
 * A joint turning slower than this is still. At the tip of a 25 cm forearm it is about 4 mm/s, near the 5 mm/s that
 * the bundle's naturalness check (scripts/motion_naturalness.py) calls still.
 */
export const STILL_DEGREES_PER_SECOND = 1;

const bodyChecks = (track: BodyTrack | undefined): Omit<z.infer<typeof takeChecksSchema>, "lostBody"> => {
  if (!track || track.frames.length < 2) return { frozen: 0, jitterDegrees: 0 };
  const at = (row: number, column: number) => asQuat(track.frames[row].rotations[column]);
  const columns = track.decides.map((_, column) => column);
  let still = 0;
  for (let row = 1; row < track.frames.length; row += 1) {
    if (columns.every((column) => angleBetween(at(row - 1, column), at(row, column)) * track.fps < STILL_DEGREES_PER_SECOND)) still += 1;
  }
  const wobble: number[] = [];
  for (let row = 1; row + 1 < track.frames.length; row += 1) {
    for (const column of columns) wobble.push(angleBetween(at(row, column), quatSlerp(at(row - 1, column), at(row + 1, column), 0.5)));
  }
  return {
    frozen: round(still / (track.frames.length - 1), 4),
    jitterDegrees: round(wobble.length ? wobble.reduce((sum, value) => sum + value, 0) / wobble.length : 0, 2),
  };
};

/** What the webcam gave at one shot frame. A part it did not see is left out. */
export type RecordedFrame = { face?: Readonly<Record<string, number>>; body?: BoneAims };

/** The live reader of the webcam body: MediaPipe Pose Landmarker lite, bone directions turned into SOMA rotations. */
export const WEBCAM_BODY_READER = "mediapipe-pose-landmarker-lite";

/**
 * A body track from webcam bone directions at the shot frames the recorder reached, resampled to 30 fps from the first
 * frame that saw the body. Between two frames that saw a joint, its rotation turns evenly; past the last it holds. A
 * sample is observed when the nearest recorded frame saw the body. Frames playback skipped are not lost frames.
 */
export const bodyTrackFromFrames = (skeleton: SomaSkeleton, recorded: ReadonlyMap<number, BoneAims>, shotFps: number): BodyTrack | undefined => {
  const sampled = [...recorded.keys()].sort((a, b) => a - b);
  const read = new Map(sampled.flatMap((frame) => {
    const aims = recorded.get(frame) ?? {};
    return Object.keys(aims).length > 0 ? [[frame, rotationsFromAims(skeleton, aims)] as const] : [];
  }));
  const keys = new Map(skeleton.joints.map((joint) => [joint, [...read].flatMap(([frame, rotations]) => (rotations[joint] ? [{ frame, rotation: rotations[joint] }] : []))]));
  const decides = skeleton.joints.filter((joint) => keys.get(joint)?.length);
  if (decides.length === 0) return undefined;
  const at = (joint: string, frame: number): Quat => {
    const list = keys.get(joint) ?? [];
    const next = list.findIndex((key) => key.frame >= frame);
    if (next === 0) return list[0].rotation;
    if (next < 0) return list[list.length - 1].rotation;
    const [from, to] = [list[next - 1], list[next]];
    return quatSlerp(from.rotation, to.rotation, (frame - from.frame) / (to.frame - from.frame));
  };
  const nearest = (frame: number) => sampled.reduce((best, candidate) => (Math.abs(candidate - frame) < Math.abs(best - frame) ? candidate : best));
  const first = Math.min(...read.keys());
  const count = Math.floor(((sampled[sampled.length - 1] - first) / shotFps) * KIMODO_FPS + 1e-9) + 1;
  const frames = Array.from({ length: count }, (_, sample) => {
    const frame = first + (sample / KIMODO_FPS) * shotFps;
    return {
      rotations: decides.map((joint) => quatNormalize(at(joint, frame)).map((value) => round(value, 6)) as Quat),
      observed: { body: read.has(nearest(frame)), leftHand: false, rightHand: false },
    };
  });
  return {
    joints: skeleton.joints, jointParents: skeleton.jointParents, jointOffsets: skeleton.jointOffsets,
    decides, covers: "upper", hands: false, fps: KIMODO_FPS, sourceFps: shotFps, startFrame: first, frames,
    provenance: { reader: WEBCAM_BODY_READER },
  };
};

/**
 * A take from a video file whose body a reader after recording (GEM-X) wrote: the track starts at the span's first frame.
 * A frame the reader filled in, not saw, counts as a lost one.
 */
export const takeFromBodyTrack = (input: { span: TakeSpan; body: BodyTrack; video?: TakeVideo; createdAt: string }): RecordedTake => {
  const body = { ...input.body, startFrame: input.span.startFrame };
  const lost = body.frames.filter((frame) => !frame.observed.body).length / body.frames.length;
  return {
    span: input.span,
    source: "file",
    createdAt: input.createdAt,
    ...(input.video ? { video: input.video } : {}),
    body,
    checks: { lostBody: round(lost, 4), ...bodyChecks(body) },
  };
};

/** A take from webcam samples at shot frames inside the span. Undefined when it saw neither the body nor the face. */
export const takeFromRecording = (input: {
  span: TakeSpan;
  shotFps: number;
  skeleton: SomaSkeleton;
  frames: ReadonlyMap<number, RecordedFrame>;
  createdAt: string;
  video?: TakeVideo;
}): RecordedTake | undefined => {
  const { span, shotFps } = input;
  const inSpan = [...input.frames].filter(([frame]) => frame >= span.startFrame && frame < span.endFrame);
  const seen = <T extends object>(part: T | undefined): part is T => Boolean(part && Object.keys(part).length > 0);
  const face = faceTrackFromFrames(new Map(inSpan.flatMap(([frame, { face }]) => (seen(face) ? [[frame, face] as const] : []))), shotFps);
  const body = bodyTrackFromFrames(input.skeleton, new Map(inSpan.map(([frame, { body }]) => [frame, body ?? {}])), shotFps);
  if (!face && !body) return undefined;
  const bodyFrames = inSpan.filter(([, frame]) => seen(frame.body)).length;
  return {
    span,
    source: "webcam",
    createdAt: input.createdAt,
    ...(input.video ? { video: input.video } : {}),
    ...(body ? { body } : {}),
    ...(face ? { face } : {}),
    checks: { lostBody: round(1 - bodyFrames / inSpan.length, 4), ...bodyChecks(body) },
  };
};
