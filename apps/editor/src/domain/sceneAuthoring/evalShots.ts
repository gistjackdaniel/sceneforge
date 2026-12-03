import * as THREE from "three";
import type { Quat, Shot, Vec3 } from "../shot/types";
import { CLASSROOM_CASTS, classroomActorPlacement, createClassroomShot, PHASE1_MOTIONS } from "./phase1Demo";

/**
 * Moving-camera shots of the Phase 0 evaluation set (`docs/phase0/02-evaluation-protocol.md` §9) in the classroom.
 * Clock is 16 fps, 128 frames, like the protocol shot. Cameras are `manual` takes with linear keys.
 *
 * The H, P and E performances (handshake, cup, hand edit) have no motion data yet. Each shot plays the
 * classroom clips (wave, bow, walk) in their place and keeps the camera move and the occlusion the protocol asks for.
 */
type EvalShotSpec = {
  name: string;
  /** What stands in for the protocol performance. */
  performance: string;
  camera: string;
  placement: { a: { at: Vec3; yaw: number }; b: { at: Vec3; yaw: number } };
  motions: ReadonlyArray<{ actor: "a" | "b"; clip: keyof typeof PHASE1_MOTIONS; startFrame: number }>;
  /** Linear camera keys. Each key aims the camera from `eye` at `target`. */
  keys: ReadonlyArray<{ frame: number; eye: Vec3; target: Vec3 }>;
};

export const EVAL_FPS = 16;
export const EVAL_DURATION_FRAMES = 128;
const FOCAL_MM = 28;
const STAMP = "2026-12-01T00:00:00.000Z";
const LAST = EVAL_DURATION_FRAMES - 1;

/** `count` keys on an arc around `center`, from `fromDeg` to `toDeg` (0 looks down -Z). */
const orbitKeys = (center: Vec3, radius: number, height: number, fromDeg: number, toDeg: number, count: number) =>
  Array.from({ length: count }, (_, index) => {
    const angle = THREE.MathUtils.degToRad(fromDeg + ((toDeg - fromDeg) * index) / (count - 1));
    const eye: Vec3 = [center[0] + radius * Math.sin(angle), height, center[2] + radius * Math.cos(angle)];
    return { frame: Math.round((LAST * index) / (count - 1)), eye, target: center };
  });

export const EVAL_SHOTS = {
  "eval-h-cross": {
    name: "Eval · H cross · dolly",
    performance: "A waves in front. B walks away from the camera and stops behind A. The dolly's sideways drift brings B back into view on the right.",
    camera: "Slow dolly in, 0.6 m, drifting 1.2 m right.",
    placement: { a: { at: [1.2, 0, 0.9], yaw: 0 }, b: { at: [-0.23, 0, -0.4], yaw: Math.PI - 0.35 } },
    motions: [{ actor: "a", clip: "wave", startFrame: 0 }, { actor: "b", clip: "walk", startFrame: 32 }],
    keys: [
      { frame: 0, eye: [0.7, 1.45, 4.4], target: [1.0, 1.0, -0.5] },
      { frame: LAST, eye: [1.9, 1.4, 3.8], target: [1.4, 1.0, -0.5] },
    ],
  },
  "eval-p-occlude": {
    name: "Eval · P occlude · moving",
    performance: "A bows in front with the back to the camera, B waves behind. A's body hides B while the camera moves.",
    camera: "Truck right to left, 2.2 m, with a small pan.",
    placement: { a: { at: [1.5, 0, 0.9], yaw: Math.PI }, b: { at: [1.0, 0, -1.4], yaw: 0 } },
    motions: [{ actor: "a", clip: "bow", startFrame: 8 }, { actor: "b", clip: "wave", startFrame: 0 }],
    keys: [
      { frame: 0, eye: [3.0, 1.45, 4.2], target: [1.8, 1.0, -0.4] },
      { frame: LAST, eye: [0.8, 1.45, 4.2], target: [1.1, 1.0, -0.4] },
    ],
  },
  "eval-both-orbit": {
    name: "Eval · H+P · orbit",
    performance: "A waves and B bows, side by side.",
    camera: "Orbit 60 degrees around the pair at 3.6 m.",
    placement: { a: { at: [0.7, 0, -0.8], yaw: 0 }, b: { at: [1.9, 0, -0.8], yaw: 0 } },
    motions: [{ actor: "a", clip: "wave", startFrame: 0 }, { actor: "b", clip: "bow", startFrame: 16 }],
    keys: orbitKeys([1.3, 1.0, -0.8], 3.6, 1.5, -30, 30, 9),
  },
  "eval-e-move": {
    name: "Eval · E · moving",
    performance: "B bows (the edited performance). A waves beside B.",
    camera: "Push in from the right with a pan, 2.1 m.",
    placement: { a: { at: [0.6, 0, -0.6], yaw: 0 }, b: { at: [1.9, 0, -0.2], yaw: 0 } },
    motions: [{ actor: "a", clip: "wave", startFrame: 0 }, { actor: "b", clip: "bow", startFrame: 16 }],
    keys: [
      { frame: 0, eye: [2.8, 1.5, 4.0], target: [1.2, 1.0, -0.4] },
      { frame: LAST, eye: [1.5, 1.35, 2.4], target: [1.4, 1.0, -0.4] },
    ],
  },
  "eval-e-cross": {
    name: "Eval · E cross · moving",
    performance: "B bows (the edited performance) and straightens. The truck then hides B behind A for about one second. A waves in front.",
    camera: "Truck left to right, 1.2 m, with a small pan.",
    placement: { a: { at: [1.0, 0, 1.8], yaw: 0 }, b: { at: [1.6, 0, -1.4], yaw: 0 } },
    motions: [{ actor: "a", clip: "wave", startFrame: 0 }, { actor: "b", clip: "bow", startFrame: 0 }],
    keys: [
      { frame: 0, eye: [-0.3, 1.45, 4.3], target: [0.7, 1.0, -0.5] },
      { frame: LAST, eye: [0.9, 1.45, 4.3], target: [1.3, 1.0, -0.5] },
    ],
  },
} as const satisfies Record<string, EvalShotSpec>;

export type EvalShotId = keyof typeof EVAL_SHOTS;

/** Camera.lookAt aims local -Z at the target with +Y up. */
const lookRotation = (eye: Vec3, target: Vec3): Quat => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(...eye);
  camera.lookAt(...target);
  return [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w];
};

export const createEvalShot = (id: EvalShotId, timestamp = STAMP): Shot => {
  const spec: EvalShotSpec = EVAL_SHOTS[id];
  const [first, ...rest] = spec.keys.map((key) => ({ frame: key.frame, position: key.eye, rotation: lookRotation(key.eye, key.target), focalLengthMm: FOCAL_MM }));
  return createClassroomShot({
    id,
    name: spec.name,
    time: { fps: EVAL_FPS, durationFrames: EVAL_DURATION_FRAMES, origin: "clip_local" },
    placement: {
      a: classroomActorPlacement(spec.placement.a.at, spec.placement.a.yaw, CLASSROOM_CASTS.photoreal.a.scale),
      b: classroomActorPlacement(spec.placement.b.at, spec.placement.b.yaw, CLASSROOM_CASTS.photoreal.b.scale),
    },
    cast: "photoreal",
    take: { id: `cam_${id.replace(/-/g, "_")}`, name: spec.camera, source: "manual", keys: [first, ...rest] },
    focalLengthMm: FOCAL_MM,
    motions: spec.motions.map((motion) => ({ actor: motion.actor, source: PHASE1_MOTIONS[motion.clip], startFrame: motion.startFrame, endFrame: EVAL_DURATION_FRAMES })),
    timestamp,
  });
};
