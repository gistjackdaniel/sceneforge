import type { ProxyDetail, Subject } from "../shot/types";

/**
 * The body an actor has in the condition bundle below detail `high`: a mannequin of capsules on SOMA joints, with no
 * clothes, hair or fingers. At `mid` it is on the rig's joints. At `low` it stands with the arms down and moves only
 * with the actor's root. (H3 adapter plan, unit K1.)
 */
type Vec3 = readonly [number, number, number];
export type Joints = (name: string) => Vec3 | undefined;
/** Every point within `radius` of the segment. */
export type Capsule = { from: Vec3; to: Vec3; radius: number };

/** Detail of a subject's condition body. No rule reads the scene yet, so an actor with no hand-set detail is `high`. */
export const proxyDetail = (subject: Subject | undefined): ProxyDetail =>
  (subject?.kind === "human" ? subject.proxyDetail : undefined) ?? "high";

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const size = length(a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
};

const SIDES = ["Left", "Right"] as const;
const LENGTH_BONES = [["LeftLeg", "LeftShin"], ["LeftShin", "LeftFoot"], ["Hips", "Neck1"], ["Neck1", "Head"], ["Head", "HeadEnd"]] as const;

/**
 * Leg, spine and head of a rest pose, end to end: 0.89 of the stature of photo actor A. The mannequin's radii are
 * fractions of it. Undefined when the rig lacks one of the joints.
 */
export const bodyLength = (rest: Joints): number | undefined => {
  let total = 0;
  for (const [from, to] of LENGTH_BONES) {
    const [a, b] = [rest(from), rest(to)];
    if (!a || !b) return undefined;
    total += length(sub(b, a));
  }
  return total;
};

/** A joint, or the point `at` of the way from one joint to another. */
type Point = string | readonly [from: string, to: string, at: number];

/**
 * The mannequin's capsules: two points and a radius as a fraction of the body length. The trunk is a chest bar between
 * the shoulders, a hip bar, a flank down each side and a core that gives it its depth.
 */
const PARTS: ReadonlyArray<readonly [from: Point, to: Point, radius: number]> = [
  [["Head", "HeadEnd", 0.35], ["Head", "HeadEnd", 0.75], 0.062],
  ["Eyes", "Nose", 0.012],
  ["Neck1", "Head", 0.035],
  [["LeftArm", "RightArm", 0.2], ["LeftArm", "RightArm", 0.8], 0.062],
  [["LeftArm", "RightArm", 0.2], "LeftLeg", 0.05],
  [["LeftArm", "RightArm", 0.8], "RightLeg", 0.05],
  ["Hips", ["Hips", "Neck1", 0.65], 0.07],
  ["LeftLeg", "RightLeg", 0.06],
  ...SIDES.flatMap((side) => [
    [`${side}Arm`, `${side}ForeArm`, 0.033], [`${side}ForeArm`, `${side}Hand`, 0.027], [`${side}Hand`, `${side}HandMiddle4`, 0.027],
    [`${side}Leg`, `${side}Shin`, 0.05], [`${side}Shin`, `${side}Foot`, 0.034], [`${side}Heel`, `${side}ToeBase`, 0.026],
  ] as const),
];

/**
 * Points the mannequin needs and the rig has no joint for. The nose tip sits in front of and below the eyes, so the
 * front of the head reads in depth. Each heel continues the shin past the ankle, down to the sole.
 */
const landmarks = (joint: Joints, size: number): Record<string, Vec3 | undefined> => {
  const [head, top, leftEye, rightEye] = [joint("Head"), joint("HeadEnd"), joint("LeftEye"), joint("RightEye")];
  const eyes = leftEye && rightEye && add(leftEye, sub(rightEye, leftEye), 0.5);
  const heel = (side: string) => {
    const [shin, foot] = [joint(`${side}Shin`), joint(`${side}Foot`)];
    return shin && foot && add(foot, unit(sub(foot, shin)), 0.045 * size);
  };
  return {
    Eyes: eyes,
    Nose: head && top && eyes && add(add(eyes, unit(sub(eyes, head)), 0.02 * size), unit(sub(top, head)), -0.025 * size),
    LeftHeel: heel("Left"),
    RightHeel: heel("Right"),
  };
};

/** The mannequin on `joint`, sized by `size`, the body length in the joints' units. A part with a missing joint is left out. */
export const mannequin = (joint: Joints, size: number): Capsule[] => {
  const made = landmarks(joint, size);
  const named = (name: string) => (name in made ? made[name] : joint(name));
  const point = (spec: Point) => {
    if (typeof spec === "string") return named(spec);
    const [from, to] = [named(spec[0]), named(spec[1])];
    return from && to && add(from, sub(to, from), spec[2]);
  };
  return PARTS.flatMap(([from, to, radius]) => {
    const [a, b] = [point(from), point(to)];
    return a && b ? [{ from: a, to: b, radius: radius * size }] : [];
  });
};

/** How far from straight down the arms of the standing body hang, to the side. A choice, not a measurement. */
const ARM_HANG = (6 * Math.PI) / 180;

/**
 * A rest pose with the arms laid straight down from the shoulders, so a rig bound in a T or an A pose stands like one
 * bound with the arms down. Joints are in a frame with +Y up. Legs, spine and head stay as they are.
 */
export const standing = (rest: Joints): Joints => {
  const moved = new Map<string, Vec3>();
  for (const side of SIDES) {
    const [shoulder, other] = [rest(`${side}Arm`), rest(`${side === "Left" ? "Right" : "Left"}Arm`)];
    if (!shoulder || !other) continue;
    const out = unit([shoulder[0] - other[0], 0, shoulder[2] - other[2]]);
    const down: Vec3 = [out[0] * Math.sin(ARM_HANG), -Math.cos(ARM_HANG), out[2] * Math.sin(ARM_HANG)];
    let [previous, placed] = [shoulder, shoulder];
    for (const name of [`${side}ForeArm`, `${side}Hand`, `${side}HandMiddle4`]) {
      const joint = rest(name);
      if (!joint) break;
      placed = add(placed, down, length(sub(joint, previous)));
      moved.set(name, placed);
      previous = joint;
    }
  }
  return (name) => moved.get(name) ?? rest(name);
};
