import type { ProxyDetail } from "../shot/types";

/**
 * OpenPose keypoints from a SOMA-77 rig, and the DWPose-style skeleton image that pose ControlNets read
 * (MiniMax H3 Fun ControlNet Union "Pose"). Body is COCO-18 order, each hand is the 21-point hand order.
 * Face points are left out: the rigs carry no face landmarks.
 */
type Vec3 = readonly [number, number, number];

export const OPENPOSE_BODY = [
  "nose", "neck", "right_shoulder", "right_elbow", "right_wrist", "left_shoulder", "left_elbow", "left_wrist",
  "right_hip", "right_knee", "right_ankle", "left_hip", "left_knee", "left_ankle", "right_eye", "left_eye", "right_ear", "left_ear",
] as const;

const FINGERS = ["Thumb", "Index", "Middle", "Ring", "Pinky"] as const;
/** SOMA joints of the 21 hand points: wrist, then base to tip per finger. SOMA's Index1 is the metacarpal, so fingers start at 2. */
const handJoints = (side: "Left" | "Right") => [
  `${side}Hand`,
  ...FINGERS.flatMap((finger) => finger === "Thumb"
    ? [`${side}HandThumb1`, `${side}HandThumb2`, `${side}HandThumb3`, `${side}HandThumbEnd`]
    : [`${side}Hand${finger}2`, `${side}Hand${finger}3`, `${side}Hand${finger}4`, `${side}Hand${finger}End`]),
];
export const OPENPOSE_HAND_JOINTS = { left: handJoints("Left"), right: handJoints("Right") };

const BODY_JOINTS: Partial<Record<(typeof OPENPOSE_BODY)[number], string>> = {
  right_shoulder: "RightArm", right_elbow: "RightForeArm", right_wrist: "RightHand",
  left_shoulder: "LeftArm", left_elbow: "LeftForeArm", left_wrist: "LeftHand",
  right_hip: "RightLeg", right_knee: "RightShin", right_ankle: "RightFoot",
  left_hip: "LeftLeg", left_knee: "LeftShin", left_ankle: "LeftFoot",
  right_eye: "RightEye", left_eye: "LeftEye",
};

export type PoseKeypoints<T> = { body: (T | undefined)[]; left: (T | undefined)[]; right: (T | undefined)[] };

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/**
 * World keypoints from SOMA joint positions. SOMA has no nose or ear joints: the nose sits 3 cm in front of and 4 cm
 * below the eyes, the ears 7 cm to each side of the head joint. Neck is the midpoint of the shoulders, as OpenPose labels it.
 */
export const openposeKeypoints = (joint: (name: string) => Vec3 | undefined): PoseKeypoints<Vec3> => {
  const body = OPENPOSE_BODY.map((name) => {
    const source = BODY_JOINTS[name];
    return source ? joint(source) : undefined;
  });
  const [rightShoulder, leftShoulder] = [joint("RightArm"), joint("LeftArm")];
  if (rightShoulder && leftShoulder) body[1] = add(rightShoulder, sub(leftShoulder, rightShoulder), 0.5);
  const [head, top, rightEye, leftEye] = [joint("Head"), joint("HeadEnd"), joint("RightEye"), joint("LeftEye")];
  if (head && top && rightEye && leftEye) {
    const eyes = add(rightEye, sub(leftEye, rightEye), 0.5);
    const up = unit(sub(top, head));
    const forward = unit(sub(eyes, head));
    const side = unit(sub(leftEye, rightEye));
    body[0] = add(add(eyes, forward, 0.03), up, -0.04);
    body[16] = add(head, side, -0.07);
    body[17] = add(head, side, 0.07);
  }
  return {
    body,
    left: OPENPOSE_HAND_JOINTS.left.map(joint),
    right: OPENPOSE_HAND_JOINTS.right.map(joint),
  };
};

/** Pixel position and camera depth of a world point, or undefined behind the camera. OpenCV `c2w`, row-major. */
export const projectPoint = (point: Vec3, K: readonly (readonly number[])[], c2w: readonly (readonly number[])[]): [number, number, number] | undefined => {
  const d = sub(point, [c2w[0][3], c2w[1][3], c2w[2][3]]);
  // Camera coordinates are R^T (p - t).
  const x = c2w[0][0] * d[0] + c2w[1][0] * d[1] + c2w[2][0] * d[2];
  const y = c2w[0][1] * d[0] + c2w[1][1] * d[1] + c2w[2][1] * d[2];
  const z = c2w[0][2] * d[0] + c2w[1][2] * d[1] + c2w[2][2] * d[2];
  if (z <= 1e-3) return undefined;
  return [K[0][0] * x / z + K[0][2], K[1][1] * y / z + K[1][2], z];
};

/** OpenPose body colors, one per keypoint and per limb. */
const COLORS: readonly (readonly [number, number, number])[] = [
  [255, 0, 0], [255, 85, 0], [255, 170, 0], [255, 255, 0], [170, 255, 0], [85, 255, 0], [0, 255, 0], [0, 255, 85], [0, 255, 170],
  [0, 255, 255], [0, 170, 255], [0, 85, 255], [0, 0, 255], [85, 0, 255], [170, 0, 255], [255, 0, 255], [255, 0, 170], [255, 0, 85],
];
const LIMBS = [[1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17]] as const;
const HAND_EDGES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16], [0, 17], [17, 18], [18, 19], [19, 20]] as const;

const hsv = (hue: number): [number, number, number] => {
  const sector = Math.floor(hue * 6) % 6;
  const f = hue * 6 - Math.floor(hue * 6);
  const values: [number, number, number][] = [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]];
  return values[sector].map((value) => Math.round(value * 255)) as [number, number, number];
};

type Point = readonly [number, number];

class Raster {
  readonly pixels: Uint8Array;
  constructor(readonly width: number, readonly height: number) {
    this.pixels = new Uint8Array(width * height * 3);
  }

  /** Fill pixels within `radius` of the segment a–b. */
  segment(a: Point, b: Point, radius: number, color: readonly [number, number, number]) {
    const [minX, maxX] = [Math.max(0, Math.floor(Math.min(a[0], b[0]) - radius)), Math.min(this.width - 1, Math.ceil(Math.max(a[0], b[0]) + radius))];
    const [minY, maxY] = [Math.max(0, Math.floor(Math.min(a[1], b[1]) - radius)), Math.min(this.height - 1, Math.ceil(Math.max(a[1], b[1]) + radius))];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const lengthSq = dx * dx + dy * dy;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const t = lengthSq > 0 ? Math.min(1, Math.max(0, ((x + 0.5 - a[0]) * dx + (y + 0.5 - a[1]) * dy) / lengthSq)) : 0;
        const [px, py] = [a[0] + t * dx - x - 0.5, a[1] + t * dy - y - 0.5];
        if (px * px + py * py > radius * radius) continue;
        const offset = (y * this.width + x) * 3;
        this.pixels[offset] = color[0];
        this.pixels[offset + 1] = color[1];
        this.pixels[offset + 2] = color[2];
      }
    }
  }
}

/**
 * DWPose-style skeleton on black: body limbs 4 px wide at 60% color, body points 4 px, hand edges 2 px in HSV
 * steps, hand points 4 px blue. Points are pixel positions; undefined points and their limbs are skipped.
 */
export const drawPoseSkeleton = (width: number, height: number, people: readonly PoseKeypoints<Point>[]): Uint8Array => {
  const raster = new Raster(width, height);
  for (const person of people) {
    LIMBS.forEach(([from, to], index) => {
      const [a, b] = [person.body[from], person.body[to]];
      if (a && b) raster.segment(a, b, 2, COLORS[index].map((value) => Math.round(value * 0.6)) as [number, number, number]);
    });
    person.body.forEach((point, index) => {
      if (point) raster.segment(point, point, 4, COLORS[index]);
    });
    for (const hand of [person.left, person.right]) {
      HAND_EDGES.forEach(([from, to], index) => {
        const [a, b] = [hand[from], hand[to]];
        if (a && b) raster.segment(a, b, 1, hsv(index / HAND_EDGES.length));
      });
      for (const point of hand) if (point) raster.segment(point, point, 4, [0, 0, 255]);
    }
  }
  return raster.pixels;
};

/** A keypoint is visible when its pixel shows the actor's own surface no more than this far in front of the joint. */
const SELF_OCCLUSION_M = 0.15;

type PoseActor = { persistentId: string; color: readonly [number, number, number]; joint: (name: string) => Vec3 | undefined; detail: ProxyDetail };

/** What the skeleton images show of an actor at each detail of its condition body. */
const DRAWN: Record<ProxyDetail, { body: boolean; hands: boolean }> = {
  low: { body: false, hands: false },
  mid: { body: true, hands: false },
  high: { body: true, hands: true },
};
type FrameCamera = { K: readonly (readonly number[])[]; c2w: readonly (readonly number[])[]; depthFar: number };
type ProjectedKeypoint = { world: [number, number, number]; pixel: [number, number]; depth: number; visible: boolean };

/**
 * Keypoints of every actor in one condition frame and the two skeleton images. Visibility reads the frame's
 * `depth` and `instance` channels: another instance at the pixel, or the actor's own surface more than
 * `SELF_OCCLUSION_M` in front of the joint, hides it. `people` lists every actor. The images leave out what
 * the actor's `detail` does not lock.
 */
export const poseFrame = (input: {
  width: number;
  height: number;
  camera: FrameCamera;
  depth: Uint8Array;
  instance: Uint8Array;
  actors: readonly PoseActor[];
}) => {
  const { width, height, camera, depth, instance } = input;
  const project = (point: Vec3 | undefined, color: readonly [number, number, number]): ProjectedKeypoint | null => {
    if (!point) return null;
    const projected = projectPoint(point, camera.K, camera.c2w);
    if (!projected) return null;
    const [u, v, z] = projected;
    const [x, y] = [Math.floor(u), Math.floor(v)];
    let visible = false;
    if (x >= 0 && y >= 0 && x < width && y < height) {
      const offset = (y * width + x) * 3;
      const own = instance[offset] === color[0] && instance[offset + 1] === color[1] && instance[offset + 2] === color[2];
      const surface = camera.depthFar * (depth[offset] + depth[offset + 1] / 255 + depth[offset + 2] / 65025) / 255;
      visible = own && surface + SELF_OCCLUSION_M >= z;
    }
    const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;
    return { world: [round(point[0], 4), round(point[1], 4), round(point[2], 4)], pixel: [round(u, 2), round(v, 2)], depth: round(z, 4), visible };
  };
  const people = input.actors.map((actor) => {
    const points = openposeKeypoints(actor.joint);
    return {
      persistentId: actor.persistentId,
      body: points.body.map((point) => project(point, actor.color)),
      leftHand: points.left.map((point) => project(point, actor.color)),
      rightHand: points.right.map((point) => project(point, actor.color)),
    };
  });
  const skeletons = (onlyVisible: boolean) => people.map((person, index) => {
    const pick = (point: ProjectedKeypoint | null) => (point && (!onlyVisible || point.visible) ? point.pixel : undefined);
    const { body, hands } = DRAWN[input.actors[index].detail];
    return { body: body ? person.body.map(pick) : [], left: hands ? person.leftHand.map(pick) : [], right: hands ? person.rightHand.map(pick) : [] };
  });
  return {
    people,
    pose: drawPoseSkeleton(width, height, skeletons(false)),
    poseVisible: drawPoseSkeleton(width, height, skeletons(true)),
  };
};
