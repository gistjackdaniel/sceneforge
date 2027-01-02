import * as THREE from "three";
import type { Ambient } from "../performance/ambient";
import type { Breath } from "../performance/breath";
import type { FaceTrack } from "../performance/faceTrack";
import { applyShotCommand } from "../shot/evolve";
import type { HandheldLayer, HandheldProfile } from "../shot/handheld";
import type { MotionSource } from "../shot/motionConditions";
import type { ProxyDetail, Quat, Shot, Transform, Vec3 } from "../shot/types";
import { createPersistentIdFactory } from "../worlds/ids";
import { CLASSROOM_CASTS, classroomActorPlacement, createClassroomShot, PHASE1_ACTORS } from "./phase1Demo";

/**
 * Moving-camera shots of the Phase 0 evaluation set (`docs/phase0/02-evaluation-protocol.md` §9) in the classroom.
 * Clock is 16 fps, 128 frames, like the protocol shot. Cameras are `manual` takes with linear keys.
 *
 * The H, P and E performances (handshake, cup, hand edit) have no motion data yet. Each shot plays a wave, a bow or a
 * walk in their place and keeps the camera move and the occlusion the protocol asks for.
 */

const KIMODO = "Kimodo-SOMA-RP-ArdyRep-v1.2";
const IDLE = "A person stands relaxed in place, breathing naturally, shifting their weight from one foot to the other and glancing around.";
const WAVE = "A person stands in place and warmly waves their right hand high toward someone in front of them, then relaxes their arm.";
const BOW = "A person stands with hands at their sides, makes a deep polite forward bow, then slowly stands straight again.";
const WALK = "A person walks forward at a steady pace and stops.";
const clip = (name: string, sha256: string, seed: number, segments: ReadonlyArray<[string, number]>,
  waypoints: MotionSource["waypoints"] = []): MotionSource => ({
  uri: `/motions/eval-${name}.json`, sha256, model: KIMODO, seed, fps: 30,
  prompt: segments.map(([prompt]) => prompt).join(" · "),
  frameCount: segments.reduce((total, [, frames]) => total + frames, 0),
  segments: segments.map(([prompt, frames]) => ({ prompt, frames })),
  waypoints,
  constraints: [],
});

/**
 * Kimodo clips of the eval shots, 8 s each (`.local/n1/requests`). Each plays the protocol action at its time with
 * natural idle around it, so no actor holds a pose because a clip ended. The earlier clips were 2–4 s and left the
 * actors still for 49–74% of the shot (docs/research/2026-12-04-performance-naturalness.md).
 */
export const EVAL_MOTIONS = {
  wave: clip("wave", "537bbe21491f9afc48c0db6500a3b3278c615f7234cb63cb7c6a39827fe0d962", 2, [[WAVE, 120], [IDLE, 120]]),
  bow: clip("bow", "3a9e7d0ee7f7d6a02e30f76b72e881e805d2e2ef1886a8a4911bc2f8dda4702a", 3, [[BOW, 120], [IDLE, 120]]),
  bowAfterHalfSecond: clip("bow-after-15f", "ee66a9c8846f64da4ddb688d9776eca40e28dd7aa822c61f9c344f27852bd188", 3, [[IDLE, 15], [BOW, 120], [IDLE, 105]]),
  bowAfterOneSecond: clip("bow-after-30f", "3228abba3751cc15623fb8516b48c79c562cc35dc665e746c305793475208f1e", 3, [[IDLE, 30], [BOW, 120], [IDLE, 90]]),
  walkAfterTwoSeconds: clip("walk-after-60f", "3c995dab6378cafd10292ea0a0327afc11e6eb1568d497814f0ab9a70e87d21b", 0, [[IDLE, 60], [WALK, 60], [IDLE, 120]],
    // The old walk's end point, so B still stops behind A.
    [{ frame: 119, x: -0.399, z: 2.486 }, { frame: 239, x: -0.399, z: 2.486 }]),
  // RW: the two-shot performances of the realistic-world clips (Kimodo, seed 0, docs/research/2026-12-21-realistic-worlds.md).
  rwBookstoreA: clip("rw-bookstore-a", "fae9d99f72b6db583268618a088d581452f7596a1a013ed25b3e880889fc4cd1", 0, [["A person stands in place, listening curiously with her head tilted to one side.", 90], ["A person stands in place, leans in to listen and covers her mouth with one hand, stifling a laugh.", 75], ["A person stands in place and laughs quietly, her shoulders shaking, then lowers her hand.", 75]]),
  rwBookstoreB: clip("rw-bookstore-b", "58edd809929f64165dfe9e77b49dc37d1c03d5e2579b813e9eafe3e2b787243a", 0, [["A person stands in place, holding an open book in both hands and presenting it.", 90], ["A person stands in place, leans in and whispers with one hand raised beside his mouth.", 60], ["A person stands in place, stands back up straight, smiling and raising his eyebrows, hands at his sides.", 90]]),
  rwCafeA: clip("rw-cafe-a", "6e827f78c6c084eae06c3f06faeb517a528a31b6b336d987560fb037dc13677a", 0, [["A person stands in place and tells an exciting story, gesturing expressively with both hands and arms.", 135], ["A person stands in place and laughs, putting one hand on her chest and leaning back slightly.", 60], ["A person stands in place relaxed, smiling and shifting her weight.", 45]]),
  rwCafeB: clip("rw-cafe-b", "3aaa48c7d92a6ece61c05050514a5d79b90f083d357f8a0975afe1e189eb8eac", 0, [["A person stands in place with arms relaxed, listening and nodding slowly.", 90], ["A person stands in place, throws both hands up in surprise, then claps his hands once.", 60], ["A person stands in place and laughs heartily, leaning back and then forward, hands on his stomach.", 90]]),
  rwOfficeA: clip("rw-office-a", "800bbaf3deddad286ff8134c687787235dcb9e4145edb8107e2b715433dec153", 0, [["A person stands in place with her arms crossed, listening skeptically and shifting her weight.", 105], ["A person stands in place and puts one hand on her forehead in disbelief, then lowers it.", 60], ["A person stands in place, laughs and shakes her head, gesturing with one open hand.", 75]]),
  rwOfficeB: clip("rw-office-b", "cc1ce1ce1a39b201f2d9dee76f76d111f25f157ce6c0b55b943b8157dc2068f9", 0, [["A person stands in place and explains something, counting points on the fingers of one hand with the other hand.", 105], ["A person stands in place and shrugs apologetically with both palms turned up.", 45], ["A person stands in place, relaxes, smiles and gestures with open hands as he talks.", 90]]),
  rwParkA: clip("rw-park-a", "2d3c60c5fd79333fe79b37b9f279db5d9155e38f5fe773255d1610d010e94174", 0, [["A person stands in place thinking, with one hand on her chin and the other arm across her waist.", 90], ["A person stands in place and suddenly raises one hand with the index finger pointing up, as if she had an idea.", 45], ["A person stands in place and explains eagerly, gesturing with both open hands.", 105]]),
  rwParkB: clip("rw-park-b", "2f42ff97708ff685b7b0c0293bf9b5aa9094fed4598384abc75da806607683e4", 0, [["A person stands in place with his hands in his pockets, listening attentively.", 135], ["A person stands in place, nods eagerly and gives a thumbs up with one hand.", 60], ["A person stands in place relaxed, smiling, arms at his sides.", 45]]),
  rwStreetA: clip("rw-street-a", "fe89ea34ab07aaefe71901827a4375100c5f99a80f8868c17b2807366c0d39db", 0, [["A person stands in place, notices someone and raises both hands to her cheeks in surprise.", 60], ["A person stands in place and waves excitedly with one hand.", 60], ["A person stands in place, laughs and talks, gesturing with her hands.", 120]]),
  rwStreetB: clip("rw-street-b", "6cbb7e80e83063ec866c32febacad1b0510b004dd7855dfc298c55f55d2da658", 0, [["A person stands in place and opens both arms wide in a warm welcoming gesture.", 60], ["A person stands in place, laughs and points at the person in front of him with one hand.", 60], ["A person stands in place and talks, gesturing calmly with his hands.", 120]]),
} as const;

type EvalShotSpec = {
  name: string;
  /** What stands in for the protocol performance. */
  performance: string;
  camera: string;
  placement: { a: { at: Vec3; yaw: number }; b: { at: Vec3; yaw: number } };
  motions: ReadonlyArray<{ actor: "a" | "b"; clip: keyof typeof EVAL_MOTIONS }>;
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
    motions: [{ actor: "a", clip: "wave" }, { actor: "b", clip: "walkAfterTwoSeconds" }],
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
    motions: [{ actor: "a", clip: "bowAfterHalfSecond" }, { actor: "b", clip: "wave" }],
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
    motions: [{ actor: "a", clip: "wave" }, { actor: "b", clip: "bowAfterOneSecond" }],
    keys: orbitKeys([1.3, 1.0, -0.8], 3.6, 1.5, -30, 30, 9),
  },
  "eval-e-move": {
    name: "Eval · E · moving",
    performance: "B bows (the edited performance). A waves beside B.",
    camera: "Push in from the right with a pan, 2.1 m.",
    placement: { a: { at: [0.6, 0, -0.6], yaw: 0 }, b: { at: [1.9, 0, -0.2], yaw: 0 } },
    motions: [{ actor: "a", clip: "wave" }, { actor: "b", clip: "bowAfterOneSecond" }],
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
    motions: [{ actor: "a", clip: "wave" }, { actor: "b", clip: "bow" }],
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

/** A face track on the shot clock that eases each expression in and out over 0.25 s. It stands in for a webcam take. */
const keyedFace = (events: ReadonlyArray<{ from: number; to: number; weights: Readonly<Record<string, number>> }>): FaceTrack => {
  const channels = [...new Set(events.flatMap((event) => Object.keys(event.weights)))];
  const ramp = 0.25;
  const samples = Array.from({ length: EVAL_DURATION_FRAMES }, (_, frame) => channels.map((channel) => {
    const seconds = frame / EVAL_FPS;
    const levels = events.map((event) => (event.weights[channel] ?? 0)
      * Math.min(1, Math.max(0, Math.min(seconds - event.from, event.to - seconds) / ramp)));
    return Math.round(Math.max(...levels) * 1000) / 1000;
  }));
  return { fps: EVAL_FPS, startFrame: 0, channels, samples };
};

const BOX: Transform = { position: [1.0, 0.25, 0.6], rotationEuler: [0, 0.4, 0], scale: [0.5, 0.5, 0.5] };

/**
 * I2 of the actor identity plan: does breathing reach the clip, and from what shot size? One breath every 4 s, so A's
 * idle after the wave (4-8 s) holds one whole breath, deepest at 6 s. The chest leans 3 degrees and each shoulder rises
 * 5 degrees, about 1.5 cm at the shoulder: a full breath at rest, not a gasp.
 */
const BREATH: Breath = { perMinute: 15, chestDegrees: 3, shoulderDegrees: 5, startFrame: 0 };
/** A from the waist up, 1.5 m away, closing in 10 cm. */
const WAIST_UP = {
  name: "A from the waist up, slow push in, 1.5 m to 1.4 m.",
  keys: [
    { frame: 0, eye: [0.75, 1.38, 0.85] as Vec3, target: [0.6, 1.3, -0.6] as Vec3 },
    { frame: 127, eye: [0.73, 1.37, 0.75] as Vec3, target: [0.6, 1.3, -0.6] as Vec3 },
  ],
};

type EvalVariantSpec = {
  base: EvalShotId;
  name: string;
  /** Clips in place of the base's. `none` leaves that actor without a motion span. */
  motions?: { a?: keyof typeof EVAL_MOTIONS | "none"; b?: keyof typeof EVAL_MOTIONS | "none" };
  box?: Transform;
  /** Face tracks of actor A and actor B. */
  face?: FaceTrack;
  faceB?: FaceTrack;
  detail?: ProxyDetail;
  /** Breathing laid on actor A. */
  breath?: Breath;
  /** Ambient performance of actor B. */
  ambient?: Ambient;
  /** A camera of its own in place of the base's. */
  camera?: { name: string; keys: EvalShotSpec["keys"] };
  /** Where the actors stand in place of the base's. */
  placement?: EvalShotSpec["placement"];
  /** Hand shake laid on the take. */
  handheld?: HandheldLayer;
};

/** J1's shake: one profile at seed 1 and gain 1 on the base camera. */
const j1Shake = (profile: HandheldProfile): HandheldLayer => ({ kind: "procedural", profile, seed: 1, gain: 1 });

/** ARKit weights of the expressions the RW two-shots key. h3_prompt names smiles, surprise and frowns. */
const SMILE = { mouthSmileLeft: 0.75, mouthSmileRight: 0.75, cheekSquintLeft: 0.35, cheekSquintRight: 0.35 };
const LAUGH = { mouthSmileLeft: 1, mouthSmileRight: 1, jawOpen: 0.45, cheekSquintLeft: 0.6, cheekSquintRight: 0.6, eyeSquintLeft: 0.5, eyeSquintRight: 0.5 };
const SURPRISE = { browInnerUp: 0.9, browOuterUpLeft: 0.8, browOuterUpRight: 0.8, eyeWideLeft: 0.7, eyeWideRight: 0.7, jawOpen: 0.5 };
const FROWN = { browDownLeft: 0.6, browDownRight: 0.6, mouthFrownLeft: 0.5, mouthFrownRight: 0.5 };

/** The RW two-shot: side by side, 1 m apart, each turned 23 degrees toward the other. */
const TWO_SHOT: EvalShotSpec["placement"] = { a: { at: [-0.5, 0, 0], yaw: 0.4 }, b: { at: [0.5, 0, 0], yaw: -0.4 } };

/** A camera of the two-shot: push in from 2.2 m to 1.8 m at eye height `y`, pitched to stay inside the world photo. */
const pushIn = (name: string, y: number, pitchDeg: number) => {
  const pitch = THREE.MathUtils.degToRad(pitchDeg);
  const ahead = (z: number): Vec3 => [0, y + 3 * Math.sin(pitch), z - 3 * Math.cos(pitch)];
  return { name, keys: [{ frame: 0, eye: [0, y, 2.2] as Vec3, target: ahead(2.2) }, { frame: LAST, eye: [0, y, 1.8] as Vec3, target: ahead(1.8) }] };
};

/** A camera of the two-shot: arc around the pair from `fromDeg` to `toDeg` (positive to the right) at 2.2 m, five keys. */
const orbitArc = (name: string, y: number, pitchDeg: number, fromDeg: number, toDeg: number) => {
  const pitch = THREE.MathUtils.degToRad(pitchDeg);
  const turn = (p: Vec3, a: number): Vec3 => [p[0] * Math.cos(a) + p[2] * Math.sin(a), p[1], -p[0] * Math.sin(a) + p[2] * Math.cos(a)];
  const eye: Vec3 = [0, y, 2.2];
  const target: Vec3 = [0, y + 3 * Math.sin(pitch), 2.2 - 3 * Math.cos(pitch)];
  const keys = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const a = THREE.MathUtils.degToRad(fromDeg + (toDeg - fromDeg) * t);
    return { frame: Math.round(LAST * t), eye: turn(eye, a), target: turn(target, a) };
  });
  return { name, keys };
};

/**
 * One-change variants of an eval shot for the moat units of the H3 adapter plan. E1 regenerates only the edited part
 * of an approved clip: B's action changes, or a box comes in (taking it out again is `eval-e1-box` back to its base).
 * X1 gives actor A a face track and asks whether the expressions reach the clip at their times.
 * X2 frames A's head close and moves the same expressions after the wave, where A stands still.
 * K1 gives both actors one detail of the condition body and asks what the video model makes of what the bundle leaves out.
 * `eval-e-move` has no walk, so K1 also runs on `eval-h-cross`, where B walks.
 * J1 lays one handheld profile on the camera and asks whether the video model keeps the shake; `eval-j1-none` is the
 * same shot without it.
 * AMB takes B's clip away, so nothing directs B: `eval-amb-still` is the frozen bystander every bundle had until now,
 * `eval-amb-alive` the same shot with B's ambient performance, and the question is whether the video model keeps it.
 * RW puts two made-up people in a realistic world and asks whether their expressions and gestures reach the clip.
 */
export const EVAL_VARIANTS = {
  "eval-e1-wave": { base: "eval-e-move", name: "Eval · E1 · B waves instead of bowing", motions: { b: "wave" } },
  "eval-e1-box": { base: "eval-e-move", name: "Eval · E1 · a box in front", box: BOX },
  "eval-x1-face": {
    base: "eval-e-move",
    name: "Eval · X1 · A smiles, then looks surprised",
    face: keyedFace([
      { from: 1.5, to: 3.5, weights: { mouthSmileLeft: 0.9, mouthSmileRight: 0.9, cheekSquintLeft: 0.4, cheekSquintRight: 0.4 } },
      { from: 5, to: 6.5, weights: { browInnerUp: 0.9, browOuterUpLeft: 0.8, browOuterUpRight: 0.8, eyeWideLeft: 0.7, eyeWideRight: 0.7, jawOpen: 0.6 } },
    ]),
  },
  "eval-x2-close": {
    base: "eval-e-move",
    name: "Eval · X2 · close on A, who smiles, then looks surprised after the wave",
    // A's wave ends by 3.3 s. The rest of the clip is standing idle, so both expressions sit in it.
    face: keyedFace([
      { from: 4, to: 5.75, weights: { mouthSmileLeft: 0.9, mouthSmileRight: 0.9, cheekSquintLeft: 0.4, cheekSquintRight: 0.4 } },
      { from: 6.25, to: 7.75, weights: { browInnerUp: 0.9, browOuterUpLeft: 0.8, browOuterUpRight: 0.8, eyeWideLeft: 0.7, eyeWideRight: 0.7, jawOpen: 0.6 } },
    ]),
    camera: {
      name: "Slow push in on A's head, 1.05 m to 0.85 m.",
      keys: [
        { frame: 0, eye: [0.72, 1.62, 0.45], target: [0.6, 1.5, -0.6] },
        { frame: LAST, eye: [0.66, 1.6, 0.25], target: [0.6, 1.5, -0.6] },
      ],
    },
  },
  "eval-k1-low": { base: "eval-e-move", name: "Eval · K1 · low condition bodies", detail: "low" },
  "eval-k1-mid": { base: "eval-e-move", name: "Eval · K1 · mid condition bodies", detail: "mid" },
  "eval-k1-high": { base: "eval-e-move", name: "Eval · K1 · high condition bodies", detail: "high" },
  "eval-k1-h-cross-low": { base: "eval-h-cross", name: "Eval · K1 · H cross · low condition bodies", detail: "low" },
  "eval-k1-h-cross-mid": { base: "eval-h-cross", name: "Eval · K1 · H cross · mid condition bodies", detail: "mid" },
  "eval-k1-h-cross-high": { base: "eval-h-cross", name: "Eval · K1 · H cross · high condition bodies", detail: "high" },
  "eval-i2-breath": { base: "eval-e-move", name: "Eval · I2 · A breathes, wide", detail: "high", breath: BREATH },
  "eval-i2-medium": { base: "eval-e-move", name: "Eval · I2 · A from the waist up, no breath", detail: "high", camera: WAIST_UP },
  "eval-i2-breath-medium": { base: "eval-e-move", name: "Eval · I2 · A breathes, from the waist up", detail: "high", camera: WAIST_UP, breath: BREATH },
  "eval-j1-none": { base: "eval-e-move", name: "Eval · J1 · no hand shake", detail: "high" },
  "eval-j1-steady": { base: "eval-e-move", name: "Eval · J1 · steady hand shake", detail: "high", handheld: j1Shake("steady") },
  "eval-j1-active": { base: "eval-e-move", name: "Eval · J1 · active hand shake", detail: "high", handheld: j1Shake("active") },
  "eval-j1-walk": { base: "eval-e-move", name: "Eval · J1 · walking hand shake", detail: "high", handheld: j1Shake("walk") },
  "eval-amb-still": { base: "eval-e-move", name: "Eval · AMB · B undirected, still", detail: "high", motions: { b: "none" } },
  "eval-amb-alive": {
    base: "eval-e-move", name: "Eval · AMB · B undirected, alive", detail: "high", motions: { b: "none" },
    ambient: { version: 1, seed: 1, energy: 0.5, gaze: "auto" },
  },
  /*
   * RW: one two-shot per realistic world. Each world is a photo turned into a mesh (`artifacts/realworld/world_mesh.py`)
   * whose frame-0 view is that photo; the editor imports it as the shot's 3D background. The camera height and pitch
   * are the photo's, so the push in stays inside it.
   */
  "eval-rw-cafe": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · café, good news", detail: "high",
    motions: { a: "rwCafeA", b: "rwCafeB" }, camera: pushIn("Café two-shot, push in 2.2 m to 1.8 m.", 1.35, -1.43),
    face: keyedFace([{ from: 0.5, to: 4.4, weights: SMILE }, { from: 4.5, to: 6.5, weights: LAUGH }, { from: 6.6, to: 7.8, weights: SMILE }]),
    faceB: keyedFace([{ from: 3, to: 4.4, weights: SURPRISE }, { from: 5, to: 7.8, weights: LAUGH }]),
  },
  /* The café two-shot with a camera that walks around the pair, for a world grown to hold from the side. */
  "eval-rw-cafe-orbit": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · café, good news, orbit", detail: "high",
    motions: { a: "rwCafeA", b: "rwCafeB" }, camera: orbitArc("Café two-shot, orbit -20 to +20 degrees around the pair.", 1.35, -1.43, -20, 20),
    face: keyedFace([{ from: 0.5, to: 4.4, weights: SMILE }, { from: 4.5, to: 6.5, weights: LAUGH }, { from: 6.6, to: 7.8, weights: SMILE }]),
    faceB: keyedFace([{ from: 3, to: 4.4, weights: SURPRISE }, { from: 5, to: 7.8, weights: LAUGH }]),
  },
  "eval-rw-office": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · office, bad news then relief", detail: "high",
    motions: { a: "rwOfficeA", b: "rwOfficeB" }, camera: pushIn("Office two-shot, push in 2.2 m to 1.8 m.", 1.35, -1.74),
    face: keyedFace([{ from: 0.5, to: 5.4, weights: FROWN }, { from: 5.7, to: 7.8, weights: LAUGH }]),
    faceB: keyedFace([{ from: 5.2, to: 7.8, weights: SMILE }]),
  },
  "eval-rw-park": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · park, an idea", detail: "high",
    motions: { a: "rwParkA", b: "rwParkB" }, camera: pushIn("Park two-shot, push in 2.2 m to 1.8 m.", 1.615, -3.2),
    face: keyedFace([{ from: 3, to: 4.3, weights: SURPRISE }, { from: 4.5, to: 7.8, weights: SMILE }]),
    faceB: keyedFace([{ from: 4.6, to: 7.8, weights: SMILE }]),
  },
  "eval-rw-street": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · street, an unexpected meeting", detail: "high",
    motions: { a: "rwStreetA", b: "rwStreetB" }, camera: pushIn("Street two-shot, push in 2.2 m to 1.8 m.", 1.65, -2.01),
    face: keyedFace([{ from: 0.4, to: 2.4, weights: SURPRISE }, { from: 2.6, to: 7.8, weights: SMILE }]),
    faceB: keyedFace([{ from: 0.4, to: 2.4, weights: SMILE }, { from: 2.5, to: 4.5, weights: LAUGH }, { from: 4.6, to: 7.8, weights: SMILE }]),
  },
  "eval-rw-bookstore": {
    base: "eval-e-move", placement: TWO_SHOT, name: "Eval · RW · bookstore, a whispered tip", detail: "high",
    motions: { a: "rwBookstoreA", b: "rwBookstoreB" }, camera: pushIn("Bookstore two-shot, push in 2.2 m to 1.8 m.", 1.35, -1.74),
    face: keyedFace([{ from: 3.6, to: 7.8, weights: SMILE }]),
    faceB: keyedFace([{ from: 0.3, to: 3, weights: SMILE }, { from: 5, to: 7.8, weights: SMILE }]),
  },
} as const satisfies Record<string, EvalVariantSpec>;

export type EvalVariantId = keyof typeof EVAL_VARIANTS;

const isVariant = (id: string): id is EvalVariantId => Object.prototype.hasOwnProperty.call(EVAL_VARIANTS, id);

export const createEvalShot = (id: EvalShotId | EvalVariantId, timestamp = STAMP): Shot => {
  const variant: EvalVariantSpec | undefined = isVariant(id) ? EVAL_VARIANTS[id] : undefined;
  const spec: EvalShotSpec = EVAL_SHOTS[variant?.base ?? (id as EvalShotId)];
  const motions = spec.motions.flatMap((motion) => {
    const clip = variant?.motions?.[motion.actor];
    return clip === "none" ? [] : [clip ? { ...motion, clip } : motion];
  });
  const camera = variant?.camera ? { id, ...variant.camera } : { id: variant?.base ?? id, name: spec.camera, keys: spec.keys };
  const placement = variant?.placement ?? spec.placement;
  const [first, ...rest] = camera.keys.map((key) => ({ frame: key.frame, position: key.eye, rotation: lookRotation(key.eye, key.target), focalLengthMm: FOCAL_MM }));
  const classroom = createClassroomShot({
    id,
    name: variant?.name ?? spec.name,
    time: { fps: EVAL_FPS, durationFrames: EVAL_DURATION_FRAMES, origin: "clip_local" },
    placement: {
      a: classroomActorPlacement(placement.a.at, placement.a.yaw, CLASSROOM_CASTS.photoreal.a.scale),
      b: classroomActorPlacement(placement.b.at, placement.b.yaw, CLASSROOM_CASTS.photoreal.b.scale),
    },
    cast: "photoreal",
    take: { id: `cam_${camera.id.replace(/-/g, "_")}`, name: camera.name, source: "manual", keys: [first, ...rest] },
    focalLengthMm: FOCAL_MM,
    motions: motions.map((motion) => ({ actor: motion.actor, source: EVAL_MOTIONS[motion.clip], startFrame: 0, endFrame: EVAL_DURATION_FRAMES })),
    timestamp,
  });
  const shaken = variant?.handheld && applyShotCommand(classroom, { type: "SET_CAMERA_HANDHELD", shotId: classroom.id, handheld: variant.handheld }, timestamp);
  if (shaken && !shaken.ok) throw new Error(shaken.reason);
  const shot = shaken ? shaken.shot : classroom;
  const { face, faceB, detail, box, breath, ambient } = variant ?? {};
  if (face || faceB || detail || breath || ambient) {
    return { ...shot, subjects: shot.subjects.map((subject) => subject.kind !== "human" ? subject : {
      ...subject,
      ...(detail ? { proxyDetail: detail } : {}),
      ...(subject.id === PHASE1_ACTORS.a && face ? { face } : {}),
      ...(subject.id === PHASE1_ACTORS.b && faceB ? { face: faceB } : {}),
      ...(subject.id === PHASE1_ACTORS.a && breath ? { breath } : {}),
      ...(subject.id === PHASE1_ACTORS.b && ambient ? { ambient } : {}),
    }) };
  }
  if (box) {
    // Fixed id clock and bytes, so the box has the same instance id in every export.
    const ids = createPersistentIdFactory({ now: () => 0, randomBytes: (length) => new Uint8Array(length) });
    const added = applyShotCommand(shot, { type: "ADD_SUBJECT", shotId: shot.id, draft: { kind: "object", id: "subject-eval-box", name: "Box", primitive: "box", placement: box } }, timestamp, { ids });
    if (!added.ok) throw new Error(added.reason);
    return added.shot;
  }
  return shot;
};
