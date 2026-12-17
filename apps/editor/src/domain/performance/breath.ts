import { z } from "zod";
import { quatFromAxisAngle, quatMul, type Quat, type Vec3 } from "../sceneAuthoring/math";
import type { SomaFrame } from "../sceneAuthoring/somaMotion";
import type { SomaSkeleton } from "./take";

/**
 * An actor's breathing at rest, laid on top of whatever moves the body: the shot's clip, a take, or neither. It is the
 * body half of the breath track of the actor identity plan (docs/research/2026-12-15-actor-identity-agent.md); sighs
 * and held breaths are events it does not have yet.
 */
export const breathSchema = z.object({
  /** Breaths a minute. People at rest take 12 to 20. */
  perMinute: z.number().min(4).max(40),
  /** How far the chest leans back at the top of a breath, split over Spine2 and Chest. */
  chestDegrees: z.number().min(0).max(10),
  /** How far each shoulder rises at the top of a breath, turning the collarbone joint. */
  shoulderDegrees: z.number().min(0).max(10),
  /** Shot frame where a breath begins. */
  startFrame: z.number().default(0),
});

export type Breath = z.infer<typeof breathSchema>;

/** How full the lungs are at a shot frame, 0 (out) to 1 (in), easing in and out like a breath. */
export const inhaled = (breath: Breath, shotFrame: number, shotFps: number): number => {
  const cycles = ((shotFrame - breath.startFrame) / shotFps) * (breath.perMinute / 60);
  return (1 - Math.cos(2 * Math.PI * cycles)) / 2;
};

const RADIANS = Math.PI / 180;
// SOMA rest frames are world-aligned: +X is the actor's left, +Y up, +Z the way it faces. A turn about +X by a negative
// angle leans a joint back; a turn about +Z lifts a bone that points to +X and lowers one that points to -X.
const LEANS: Readonly<Record<string, { axis: Vec3; share: (breath: Breath) => number }>> = {
  Spine2: { axis: [1, 0, 0], share: (breath) => -breath.chestDegrees / 2 },
  Chest: { axis: [1, 0, 0], share: (breath) => -breath.chestDegrees / 2 },
  LeftShoulder: { axis: [0, 0, 1], share: (breath) => breath.shoulderDegrees },
  RightShoulder: { axis: [0, 0, 1], share: (breath) => -breath.shoulderDegrees },
};

/** The SOMA pose with one breath turned into the chest and shoulders. Every other joint and the root stay. */
export const layBreath = (
  source: { motion: SomaSkeleton; sample: SomaFrame },
  breath: Breath,
  shotFrame: number,
  shotFps: number,
): { motion: SomaSkeleton; sample: SomaFrame } => {
  const amount = inhaled(breath, shotFrame, shotFps);
  const localRotations = source.motion.joints.map((joint, index): Quat => {
    const rotation = source.sample.localRotations[index] as Quat;
    const lean = LEANS[joint];
    return lean ? quatMul(rotation, quatFromAxisAngle(lean.axis, lean.share(breath) * amount * RADIANS)) : rotation;
  });
  return { motion: source.motion, sample: { ...source.sample, rootRotation: localRotations[0], localRotations } };
};
