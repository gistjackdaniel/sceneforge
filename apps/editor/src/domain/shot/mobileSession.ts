import { z } from "zod";
import { isPositiveIntegerFps, secondsToFrame } from "../timeline/timecode";
import { frameToTimecode } from "./timecode";
import { normalizeQuat } from "./cameraRotation";
import { CameraTrackInputError, type CameraTrackCapture, type CameraTrackInputAdapter } from "./cameraTrack";
import { devicePoseToScenePose, poseFromColumnMajor, type DeviceFramework } from "./deviceFrame";
import { trackingEventsForLoss } from "./trackingContinuity";
import type { Quat, Shot, TrackingState, Vec3 } from "./types";

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const quat = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);

const rawTrackingStateSchema = z.enum([
  "normal",
  "limited",
  "not_available",
  "notAvailable",
  "TRACKING",
  "PAUSED",
  "STOPPED",
  "tracked",
  "emulated",
  "lost",
]);

const mobileIntrinsicsSchema = z.object({
  imageSize: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  fx: z.number().finite().optional(),
  fy: z.number().finite().optional(),
  cx: z.number().finite().optional(),
  cy: z.number().finite().optional(),
  K: z.tuple([vec3, vec3, vec3]).optional(),
  focalLengthMm: z.number().positive().optional(),
  sensorSizeMm: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  sensorFit: z.enum(["horizontal", "vertical", "auto"]).optional(),
  distortion: z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
    z.number().finite(),
  ]).optional(),
});

const mobilePoseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("quaternion"), position: vec3, rotation: quat }),
  z.object({ kind: z.literal("matrix"), transform: z.array(z.number().finite()).length(16) }),
]);

/**
 * Recorded mobile session from a device or a fixture.
 * Poses are camera-to-world in the device session frame. Timestamps are monotonic nanoseconds.
 */
export const mobileCameraSessionSchema = z.object({
  framework: z.enum(["arkit", "arcore", "webxr", "marker"]),
  cameraLocal: z.enum(["gl", "opencv"]).optional(),
  frames: z.array(z.object({
    timestampNs: z.number().int().nonnegative(),
    pose: mobilePoseSchema,
    trackingState: rawTrackingStateSchema,
    intrinsics: mobileIntrinsicsSchema.optional(),
  })).min(1),
  intrinsics: mobileIntrinsicsSchema.optional(),
});

export type MobileCameraSession = z.infer<typeof mobileCameraSessionSchema>;

const TRACKING_STATE: Record<z.infer<typeof rawTrackingStateSchema>, TrackingState> = {
  normal: "normal",
  limited: "limited",
  not_available: "not_available",
  notAvailable: "not_available",
  TRACKING: "normal",
  PAUSED: "limited",
  STOPPED: "not_available",
  tracked: "normal",
  emulated: "limited",
  lost: "not_available",
};

const matrixFromPixels = (
  fx: number,
  fy: number,
  cx: number,
  cy: number,
): [[number, number, number], [number, number, number], [number, number, number]] => [
  [fx, 0, cx],
  [0, fy, cy],
  [0, 0, 1],
];

const intrinsicsFrom = (
  value: z.infer<typeof mobileIntrinsicsSchema> | undefined,
): CameraTrackCapture["intrinsics"] => {
  if (!value) return undefined;
  const K = value.K
    ? [
      [value.K[0][0], value.K[0][1], value.K[0][2]] as [number, number, number],
      [value.K[1][0], value.K[1][1], value.K[1][2]] as [number, number, number],
      [value.K[2][0], value.K[2][1], value.K[2][2]] as [number, number, number],
    ] as [[number, number, number], [number, number, number], [number, number, number]]
    : value.fx !== undefined && value.fy !== undefined && value.cx !== undefined && value.cy !== undefined
      ? matrixFromPixels(value.fx, value.fy, value.cx, value.cy)
      : undefined;
  return {
    imageSize: value.imageSize ? [value.imageSize[0], value.imageSize[1]] : undefined,
    K,
    focalLengthMm: value.focalLengthMm,
    sensorSizeMm: value.sensorSizeMm ? [value.sensorSizeMm[0], value.sensorSizeMm[1]] : undefined,
    sensorFit: value.sensorFit,
    distortion: value.distortion
      ? [value.distortion[0], value.distortion[1], value.distortion[2], value.distortion[3], value.distortion[4]]
      : undefined,
  };
};

const poseOf = (framework: DeviceFramework, pose: MobileCameraSession["frames"][number]["pose"], cameraLocal: "gl" | "opencv") => {
  const device = pose.kind === "matrix"
    ? poseFromColumnMajor(pose.transform)
    : { position: pose.position as Vec3, rotation: pose.rotation };
  return devicePoseToScenePose(framework, device, cameraLocal);
};

type MobileSessionClock = { shot: Pick<Shot, "time">; originTimestampNs?: number };

/**
 * Slerp that stays exact for the small turns between device samples, where the usual normalised-lerp shortcut is off
 * by about 1e-6 degrees.
 */
const slerp = (from: Quat, to: Quat, amount: number): [number, number, number, number] => {
  const sign = from[0] * to[0] + from[1] * to[1] + from[2] * to[2] + from[3] * to[3] < 0 ? -1 : 1;
  const end = to.map((value) => value * sign);
  const angle = 2 * Math.atan2(
    Math.hypot(...end.map((value, axis) => value - from[axis])),
    Math.hypot(...end.map((value, axis) => value + from[axis])),
  );
  if (angle === 0) return normalizeQuat(from);
  const left = Math.sin((1 - amount) * angle) / Math.sin(angle);
  const right = Math.sin(amount * angle) / Math.sin(angle);
  return normalizeQuat(from.map((value, axis) => value * left + end[axis] * right));
};

/**
 * Read a recorded ARKit, ARCore, or WebXR session as a `CameraTrackCapture`.
 * Axis conversion happens here. World calibration, loss fill, and drift stay layers.
 * The clock is the shot's integer frame rate at the time of the call, so a take recorded
 * against an older clock still lands on the current one.
 * Every shot frame from the one nearest the first sample to the one nearest the last (`secondsToFrame`, half up)
 * gets a sample. Its pose is the device's at the frame's own time: position lerped and rotation slerped between the
 * two samples around it, and its `deviceTimestampNs` is that time on the device clock, rounded to the nanosecond.
 * Past either end, or when the two samples are not both tracked normally, the frame takes the nearer sample as it is,
 * with that sample's timestamp and tracking state. Samples before the origin are dropped. The origin defaults to the
 * first sample.
 */
export const captureMobileSession = (session: MobileCameraSession, clock: MobileSessionClock): CameraTrackCapture => {
  const fps = clock.shot.time?.fps;
  if (!isPositiveIntegerFps(fps)) throw new CameraTrackInputError("Mobile session needs Shot.time.fps.");
  const ordered = [...session.frames].sort((left, right) => left.timestampNs - right.timestampNs);
  const first = ordered[0];
  const origin = clock.originTimestampNs ?? first?.timestampNs ?? 0;
  const recorded = ordered.filter((frame) => frame.timestampNs >= origin).map((frame) => {
    const scene = poseOf(session.framework, frame.pose, session.cameraLocal ?? "gl");
    return {
      timestampNs: frame.timestampNs,
      position: scene.position,
      rotation: normalizeQuat(scene.rotation),
      trackingState: TRACKING_STATE[frame.trackingState],
      focalLengthMm: frame.intrinsics?.focalLengthMm ?? session.intrinsics?.focalLengthMm,
    };
  });
  const last = recorded[recorded.length - 1];
  if (!last) throw new CameraTrackInputError("Mobile session has no frames on the shot clock.");
  type SessionSample = CameraTrackCapture["samples"][number] & { trackingState: TrackingState };
  const samples: SessionSample[] = [];
  let after = 0;
  for (let index = secondsToFrame((recorded[0].timestampNs - origin) / 1e9, fps); index <= secondsToFrame((last.timestampNs - origin) / 1e9, fps); index += 1) {
    const time = origin + (index * 1e9) / fps;
    while (after < recorded.length - 1 && recorded[after].timestampNs < time) after += 1;
    const next = recorded[after];
    const previous = recorded[Math.max(0, next.timestampNs >= time ? after - 1 : after)];
    const between = previous.timestampNs < time && time < next.timestampNs
      && previous.trackingState === "normal" && next.trackingState === "normal";
    const nearer = time - previous.timestampNs <= next.timestampNs - time ? previous : next;
    const amount = between ? (time - previous.timestampNs) / (next.timestampNs - previous.timestampNs) : 0;
    const mix = (axis: number) => previous.position[axis] + (next.position[axis] - previous.position[axis]) * amount;
    samples.push({
      frame: index,
      position: between ? [mix(0), mix(1), mix(2)] : [nearer.position[0], nearer.position[1], nearer.position[2]],
      rotation: between ? slerp(previous.rotation, next.rotation, amount) : nearer.rotation,
      deviceTimestampNs: between ? Math.round(time) : nearer.timestampNs,
      timecode: frameToTimecode(index, fps),
      trackingState: between ? "normal" : nearer.trackingState,
      focalLengthMm: nearer.focalLengthMm,
    });
  }
  return {
    samples,
    intrinsics: intrinsicsFrom(session.intrinsics ?? first?.intrinsics),
    trackingEvents: trackingEventsForLoss(samples).map(({ kind, frame, deviceTimestampNs }) => ({ kind, frame, deviceTimestampNs })),
  };
};

export const createMobileSessionAdapter = (session: unknown, clock: MobileSessionClock): CameraTrackInputAdapter => ({
  id: "mobile-session",
  readCapture: async (signal) => {
    if (signal?.aborted) throw new CameraTrackInputError("Camera track capture was cancelled.");
    const parsed = mobileCameraSessionSchema.safeParse(session);
    if (!parsed.success) throw new CameraTrackInputError("Mobile session did not match the scene contract.");
    return captureMobileSession(parsed.data, clock);
  },
});
