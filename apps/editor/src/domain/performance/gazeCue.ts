import { z } from "zod";
import { quatFromAxisAngle, quatMul, quatRotate, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { somaJointPose, type SomaFrame } from "../sceneAuthoring/somaMotion";
import type { SomaSkeleton } from "./take";

/**
 * Where the director has an actor look, on shot frames [startFrame, endFrame). The scene knows where that person stands
 * at each frame, so the head follows them; words in a prompt lose to a proxy whose head is turned elsewhere.
 */
export const gazeCueSchema = z.object({
  startFrame: z.number().int().min(0), endFrame: z.number().int().positive(),
  at: z.union([z.literal("floor"), z.object({ subjectId: z.string().min(1) })]),
}).refine(({ startFrame, endFrame }) => endFrame > startFrame, "A look ends after it starts.");
export const MAX_GAZE_CUES = 8;
export const gazeCuesSchema = z.array(gazeCueSchema).min(1).max(MAX_GAZE_CUES);
export type GazeCue = z.infer<typeof gazeCueSchema>;

const RADIANS = Math.PI / 180;
/** How far the neck turns from the way the body faces, how far it tips toward a face, and how low the floor is. */
const TURN = 75 * RADIANS;
const TIP = 35 * RADIANS;
const FLOOR = 40 * RADIANS;
const BLEND_SECONDS = 0.4;

const wrap = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians));
const within = (value: number, most: number) => Math.max(-most, Math.min(most, value));
const smoothstep = (t: number) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
const conjugate = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];

/** Rises over the look's first 0.4 s and falls over the 0.4 s after it. One that starts the shot is there from the start. */
const weightAt = (cue: GazeCue, frame: number, fps: number) => {
  const blend = BLEND_SECONDS * fps;
  return (cue.startFrame === 0 ? 1 : smoothstep((frame - cue.startFrame) / blend)) * (1 - smoothstep((frame - cue.endFrame) / blend));
};

/** The joints a look turns, parent first, and how much of the turn each has made by then. */
const CARRIED = [["Neck1", 0.2], ["Neck2", 0.4], ["Head", 1]] as const;

/** Where the actor is in the shot: `turn` takes the clip's rotations there, `heading` is the way the body faces. */
export type GazeBody = { turn: Quat; heading: number; eye: Vec3 };

/** The SOMA pose with the head on what each cue looks at. The body, the root and every other joint stay. */
export const layGazeCues = (
  source: { motion: SomaSkeleton; sample: SomaFrame }, cues: readonly GazeCue[], frame: number, fps: number, body: GazeBody,
  faceOf: (subjectId: string) => Vec3 | undefined,
): { motion: SomaSkeleton; sample: SomaFrame } => {
  const { motion } = source;
  const indexOf = (name: string) => motion.joints.indexOf(name);
  return cues.reduce((laid, cue) => {
    const weight = weightAt(cue, frame, fps);
    const face = cue.at === "floor" ? undefined : faceOf(cue.at.subjectId);
    if (weight === 0 || (cue.at !== "floor" && !face)) return laid;
    const joints = somaJointPose(motion, laid.sample);
    const forward = quatRotate(quatMul(body.turn, joints[indexOf("Head")].rotation), [0, 0, 1]);
    const yaw = Math.atan2(forward[0], forward[2]);
    const pitch = Math.asin(within(forward[1], 1));
    const [dx, dy, dz] = face ? [face[0] - body.eye[0], face[1] - body.eye[1], face[2] - body.eye[2]] : [0, 0, 0];
    const wantedYaw = face ? body.heading + within(wrap(Math.atan2(dx, dz) - body.heading), TURN) : yaw;
    const wantedPitch = face ? within(Math.atan2(dy, Math.hypot(dx, dz)), TIP) : Math.min(pitch, -FLOOR);
    /** The part of the turn in the clip's own frame: the tip about the head's level axis, then the turn about up. */
    const part = (share: number): Quat => {
      const inShot = quatMul(
        quatFromAxisAngle([0, 1, 0], wrap(wantedYaw - yaw) * weight * share),
        quatFromAxisAngle([Math.cos(yaw), 0, -Math.sin(yaw)], (pitch - wantedPitch) * weight * share),
      );
      return quatMul(quatMul(conjugate(body.turn), inShot), body.turn);
    };
    const localRotations = [...laid.sample.localRotations];
    const turned = new Map<number, Quat>();
    for (const [name, share] of CARRIED) {
      const index = indexOf(name);
      if (index < 0) continue;
      const world = quatMul(part(share), joints[index].rotation);
      const parent = motion.jointParents[index];
      turned.set(index, world);
      localRotations[index] = quatMul(conjugate(turned.get(parent) ?? joints[parent].rotation), world);
    }
    return { motion, sample: { ...laid.sample, localRotations } };
  }, source);
};
