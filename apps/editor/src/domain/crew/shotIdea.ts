import { z } from "zod";
import { capital, tr } from "../language";
import type { CameraKey, Quat as ShotQuat } from "../shot/types";
import type { ActorStage } from "../performance/compose";
import { asVec3, quatFromAxisAngle, quatMul, quatRotate, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { FRAME_SIZE, HEIGHT, HEIGHTS, MOVE, MOVES, SIDE, SIDES, SIZE, SIZES } from "./framing";
import { actorsOf, personAt, type PersonAt } from "./people";

/**
 * A shot in words: who, how big, from where, and how the camera moves. The model proposes shots only in these words, and
 * `solveIdea` turns them into camera keys against the people and walls of the scene, so a proposal is always a take that
 * can be looked at from inside the world.
 */
export const PLACES = ["left_edge", "left", "centre", "right", "right_edge"] as const;
const PLACE_X: Readonly<Record<(typeof PLACES)[number], number>> = { left_edge: 0.14, left: 0.33, centre: 0.5, right: 0.67, right_edge: 0.86 };
const placeName = (place: (typeof PLACES)[number]): string => ({
  left_edge: tr("화면 왼쪽 끝", "at the left edge"), left: tr("화면 왼쪽", "on the left"), centre: tr("화면 가운데", "in the centre"), right: tr("화면 오른쪽", "on the right"), right_edge: tr("화면 오른쪽 끝", "at the right edge"),
})[place];
export const AMOUNTS = ["small", "medium", "large"] as const;
export const TIMINGS = ["even", "early", "late", "sudden"] as const;
/** The share of the shot in which the camera moves. */
const WINDOW: Readonly<Record<(typeof TIMINGS)[number], [number, number]>> = { even: [0, 1], early: [0, 0.5], late: [0.55, 1], sudden: [0.6, 0.75] };
const timingName = (timing: (typeof TIMINGS)[number]): string => ({
  even: tr("샷 내내", "through the whole shot"), early: tr("앞 절반에", "in the first half"), late: tr("뒤 절반에", "in the second half"), sudden: tr("한순간에", "all at once"),
})[timing];

export const shotIdeaSchema = z.object({
  /** Subject ids, the lead first. More than one means a shared frame. */
  on: z.array(z.string().min(1)).min(1).max(3),
  size: z.enum(SIZES),
  height: z.enum(HEIGHTS),
  side: z.enum(SIDES),
  /** Which side of the lead the camera stands on. */
  hand: z.enum(["left", "right"]),
  /** Shoots past this person's shoulder. `side` and `hand` then follow from where they stand. */
  over: z.string().min(1).nullable(),
  place: z.enum(PLACES),
  /** Roll in degrees. */
  tilt: z.number().min(-20).max(20),
  /** `with` turns to keep the lead where `place` puts them. `still` keeps its aim and lets them leave. */
  aim: z.enum(["with", "still"]),
  move: z.enum(MOVES),
  amount: z.enum(AMOUNTS),
  timing: z.enum(TIMINGS),
  lensMm: z.union([z.literal(18), z.literal(24), z.literal(28), z.literal(35), z.literal(50), z.literal(75), z.literal(100), z.literal(135)]),
  hands: z.enum(["off", "steady", "active", "walk"]),
});
export type ShotIdea = z.infer<typeof shotIdeaSchema>;

/** Free metres from a point along a direction, before a wall. Undefined when the scene has no walls to ask. */
export type Clearance = (from: Vec3, direction: Vec3, upTo: number) => number;

export type SolvedIdea = {
  keys: [CameraKey, ...CameraKey[]];
  /** The lens the frame really uses, wider than asked when a wall is close. */
  lensMm: number;
  /** What the scene made different from the words. For the director. */
  changed: string[];
};

const RAD = Math.PI / 180;
const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const unit = (v: Vec3): Vec3 => { const l = length(v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const flat = (yaw: number): Vec3 => [Math.sin(yaw), 0, Math.cos(yaw)];
const smooth = (t: number) => { const x = Math.max(0, Math.min(1, t)); return x * x * (3 - 2 * x); };

/** Metres of frame height one metre away, per millimetre of lens (36 mm wide sensor, fitted by width). */
const HIGH_AT_1M = (FRAME_SIZE[1] / FRAME_SIZE[0]) * 36;
const distanceFor = (view: number, lensMm: number) => (view * lensMm) / HIGH_AT_1M;

const MOVE_SHARE = { small: 0.18, medium: 0.4, large: 0.75 } as const;
const MOVE_METRES = { small: 0.3, medium: 0.8, large: 1.6 } as const;
const MOVE_DEGREES = { small: 18, medium: 40, large: 80 } as const;
/** The camera does not come nearer to a face than this, or under this above the floor. */
const NEAREST = 0.35;
const LOWEST = 0.12;

/** A camera at `eye` looking along `forward`, rolled. three.js cameras look down their own -Z. */
const lookAlong = (forward: Vec3, rollDegrees: number): Quat => {
  const f = unit(forward);
  const yaw = Math.atan2(-f[0], -f[2]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, f[1])));
  return quatMul(quatMul(quatFromAxisAngle([0, 1, 0], yaw), quatFromAxisAngle([1, 0, 0], pitch)), quatFromAxisAngle([0, 0, 1], rollDegrees * RAD));
};

type Aim = { lead: PersonAt; centre: Vec3; spread: number };

export const solveIdea = (stage: ActorStage, idea: ShotIdea, clearance?: Clearance): SolvedIdea => {
  const { shot } = stage;
  const actors = actorsOf(stage);
  const find = (id: string) => {
    const actor = actors.find((item) => item.id === id);
    if (!actor) throw new Error(`The shot has no visible person "${id}".`);
    return actor;
  };
  const on = idea.on.map(find);
  const shoulder = idea.over ? find(idea.over) : undefined;
  const last = shot.time.durationFrames - 1;
  const changed: string[] = [];
  const { view, drop } = SIZE[idea.size];

  const aimAt = (frame: number): Aim => {
    const people = on.map((actor) => personAt(stage, actor, frame));
    const heads = people.map((person) => person.head);
    const middle: Vec3 = [0, 1, 2].map((axis) => heads.reduce((sum, head) => sum + head[axis], 0) / heads.length) as Vec3;
    const spread = Math.max(0, ...heads.map((head) => Math.hypot(head[0] - middle[0], head[2] - middle[2]))) * 2;
    return { lead: people[0], centre: add(middle, [0, -drop, 0]), spread };
  };
  /** The camera is set for the moment it arrives: a push ends on its size, every other move starts on it. */
  const [begins, ends] = WINDOW[idea.timing].map((share) => share * last) as [number, number];
  const settled = idea.move === "push" || idea.move === "dolly_zoom" ? ends : begins;
  const at = aimAt(settled);
  const wide = on.length > 1 ? Math.max(view, ((at.spread + 0.7) / FRAME_SIZE[0]) * FRAME_SIZE[1]) : view;
  if (wide > view * 1.15) changed.push(tr("두 사람이 다 들어오도록 더 넓게 잡음", "framed wider so that both people fit"));

  let lensMm: number = idea.lensMm;
  let distance = Math.max(NEAREST, distanceFor(wide, lensMm));
  let bearing: number;
  if (shoulder) {
    const back = personAt(stage, shoulder, settled);
    const away = unit(sub([back.head[0], 0, back.head[2]], [at.lead.head[0], 0, at.lead.head[2]]));
    const sideways: Vec3 = [away[2], 0, -away[0]];
    const eye = add(add(back.head, away, 0.75), sideways, idea.hand === "left" ? -0.38 : 0.38);
    const line = sub(eye, at.lead.head);
    bearing = Math.atan2(line[0], line[2]);
    distance = Math.hypot(line[0], line[2]);
    lensMm = Math.max(18, Math.min(135, Math.round((distance * HIGH_AT_1M) / wide)));
    if (Math.abs(lensMm - idea.lensMm) > 3) changed.push(tr(`어깨 너머 거리에 맞춰 렌즈 ${lensMm} mm`, `${lensMm} mm lens to suit the distance over the shoulder`));
  } else {
    bearing = at.lead.heading + (idea.hand === "left" ? 1 : -1) * SIDE[idea.side].degrees * RAD;
  }

  /** Camera height from the angle asked. High and overhead angles lean over the subject, so the distance stays the frame's. */
  const floor = at.lead.root[1];
  const eyes = at.lead.head[1] + 0.07;
  const lean = idea.height === "top" ? 72 * RAD : idea.height === "high" ? 32 * RAD : idea.height === "low" ? -24 * RAD : 0;
  const placeCamera = (centre: Vec3, yaw: number, far: number, lift = 0): Vec3 => {
    const rise = shoulder ? at.lead.head[1] + 0.12 - centre[1] : idea.height === "eye" ? eyes - centre[1] : idea.height === "ground" ? floor + 0.25 - centre[1]
      : idea.height === "low" ? Math.max(floor + 0.6 - centre[1], Math.sin(lean) * far) : Math.sin(lean) * far;
    const run = Math.sqrt(Math.max(far * far * 0.04, far * far - rise * rise));
    const eye = add([centre[0], centre[1] + rise + lift, centre[2]], flat(yaw), run);
    return [eye[0], Math.max(floor + LOWEST, eye[1]), eye[2]];
  };

  if (clearance) {
    const eye = placeCamera(at.centre, bearing, distance);
    const line = sub(eye, at.centre);
    const free = clearance(at.centre, unit(line), length(line) + 0.3);
    if (free < length(line) + 0.2) {
      const near = Math.max(NEAREST, free - 0.2);
      const wider = Math.max(18, Math.min(135, Math.round((lensMm * near) / distance)));
      changed.push(`${tr("벽 때문에", "because of a wall")} ${distance.toFixed(1)} m → ${near.toFixed(1)} m, ${tr("렌즈", "lens")} ${lensMm} → ${wider} mm`);
      if ((near * HIGH_AT_1M) / wider < wide * 0.85) changed.push(tr(`가장 넓은 렌즈로도 ${SIZE[idea.size].ko}보다 가깝게 잡힘`, `closer than a ${SIZE[idea.size].en} even with the widest lens`));
      distance = near;
      lensMm = wider;
    }
  }

  const poseAt = (frame: number): { eye: Vec3; aim: Vec3; lens: number } => {
    const t = ends > begins ? smooth((frame - begins) / (ends - begins)) : 1;
    const now = aimAt(frame);
    const followed = idea.move === "track" ? now.centre : at.centre;
    let far = distance;
    let yaw = bearing;
    let lift = 0;
    let lens = lensMm;
    let shift = 0;
    if (idea.move === "push") far = distance * (1 + MOVE_SHARE[idea.amount] * (1 - t));
    if (idea.move === "pull") far = distance * (1 + MOVE_SHARE[idea.amount] * 1.6 * t);
    if (idea.move === "arc") yaw += (idea.hand === "left" ? 1 : -1) * MOVE_DEGREES[idea.amount] * RAD * (t - 0.5);
    if (idea.move === "rise") lift = MOVE_METRES[idea.amount] * t;
    if (idea.move === "drop") lift = -MOVE_METRES[idea.amount] * t;
    if (idea.move === "slide") shift = MOVE_METRES[idea.amount] * (t - 0.5);
    if (idea.move === "dolly_zoom") {
      far = distance * (1 + MOVE_SHARE[idea.amount] * 1.6 * (1 - t));
      lens = lensMm * (far / distance);
    }
    if (clearance && far > distance) {
      const line = sub(placeCamera(followed, yaw, far, lift), followed);
      const free = clearance(followed, unit(line), length(line) + 0.3) - 0.2;
      if (free < length(line)) far = Math.max(distance, far * (free / length(line)));
      if (idea.move === "dolly_zoom") lens = lensMm * (far / distance);
    }
    const side: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const eye = add(placeCamera(followed, yaw, far, lift), side, shift);
    const watched = idea.aim === "with" ? now.centre : at.centre;
    // A slide keeps its aim parallel, so the foreground passes the frame.
    return { eye, aim: idea.move === "slide" ? add(watched, side, shift) : watched, lens };
  };

  const count = Math.max(2, Math.round((shot.time.durationFrames / shot.time.fps) * 2) + 1);
  const start = poseAt(0);
  const keys = Array.from({ length: count }, (_, index): CameraKey => {
    const frame = Math.round((last * index) / (count - 1));
    const pose = poseAt(frame);
    const aim = idea.move === "pan" ? add(start.aim, sub(pose.aim, start.aim), smooth((frame - begins) / Math.max(1, ends - begins))) : pose.aim;
    let forward = sub(aim, pose.eye);
    // Turning the camera away from the lead puts them at `place`.
    const offset = Math.atan(((PLACE_X[idea.place] - 0.5) * 36) / pose.lens);
    forward = quatRotate(quatFromAxisAngle([0, 1, 0], offset), forward);
    const rotation = lookAlong(forward, idea.tilt);
    return { frame, position: asVec3(pose.eye), rotation: [...rotation] as unknown as ShotQuat, focalLengthMm: Math.round(pose.lens * 10) / 10 };
  });
  return { keys: keys as [CameraKey, ...CameraKey[]], lensMm, changed };
};

/** The proposal in the director's language, from its own words. */
export const ideaSentence = (idea: ShotIdea, nameOf: (id: string) => string): string => {
  const who = idea.on.map(nameOf).join(", ");
  const from = idea.over ? tr(`${nameOf(idea.over)} 어깨 너머`, `over ${nameOf(idea.over)}'s shoulder`)
    : `${tr(SIDE[idea.side].ko, SIDE[idea.side].en)}${idea.side === "front" || idea.side === "back" ? "" : ` (${idea.hand === "left" ? tr("왼편", "their left") : tr("오른편", "their right")})`}`;
  const move = idea.move === "hold" ? tr(MOVE.hold.ko, `camera ${MOVE.hold.en}`) : tr(`${timingName(idea.timing)} ${MOVE[idea.move].ko}`, `camera ${MOVE[idea.move].en} ${timingName(idea.timing)}`);
  return [
    tr(`${who} ${SIZE[idea.size].ko}`, `${capital(SIZE[idea.size].en)} of ${who}`), from, tr(HEIGHT[idea.height].ko, HEIGHT[idea.height].en), idea.place === "centre" ? "" : placeName(idea.place),
    idea.tilt ? tr(`${Math.abs(idea.tilt)}° 기울임`, `tilted ${Math.abs(idea.tilt)}°`) : "", move, idea.aim === "still" && idea.move === "hold" ? tr("따라 돌지 않음", "does not turn to follow") : "",
  ].filter(Boolean).join(" · ");
};
