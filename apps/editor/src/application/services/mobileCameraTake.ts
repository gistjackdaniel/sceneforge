import { commitFieldsFromCapture } from "./cameraCapture";
import { calibrateSamples } from "../../domain/shot/cameraTrack";
import { rotateVec3 } from "../../domain/shot/cameraRotation";
import { RECORDED_HAND } from "../../domain/shot/handheld";
import type { HeldTake } from "../../domain/shot/mobileCaptureProtocol";
import { captureMobileSession } from "../../domain/shot/mobileSession";
import { resolveCameraTakeFrames, selectedTake } from "../../domain/shot/queries";
import { cameraLayersFromSamples } from "../../domain/shot/trackingContinuity";
import { solveWorldCalibration } from "../../domain/shot/worldCalibration";
import type { DeviceCalibration, Quat, Shot, ShotCommand, TakeAudio, Vec3 } from "../../domain/shot/types";

const heading = (rotation: Quat): Vec3 => {
  const forward = rotateVec3(rotation, [0, 0, -1]);
  const length = Math.hypot(forward[0], forward[2]);
  if (length > 1e-6) return [forward[0] / length, 0, forward[2] / length];
  const right = rotateVec3(rotation, [1, 0, 0]);
  return [right[2], 0, -right[0]];
};

const ahead = (position: Vec3, direction: Vec3): Vec3 => [position[0] + direction[0], position[1], position[2] + direction[2]];

type Pose = { position: Vec3; rotation: Quat };

/**
 * Where the phone's tracking world meets the shot: a phone pose (scene axes, before calibration)
 * and the shot camera it stands for. Takes and the live view in one session share it.
 */
export type SessionMark = { device: Pose; scene: Pose };

/** The shot camera at frame 0 of the selected take's intent path, where a new mark lands. Its hand shake stays off. */
export const markAnchor = (shot: Shot): Pose => {
  const take = selectedTake(shot);
  const frame = take ? resolveCameraTakeFrames(take, shot, { frames: [0], layers: "intent" })[0] : undefined;
  return { position: frame?.position ?? [0, 1.6, 4], rotation: frame?.rotation ?? [0, 0, 0, 1] };
};

/** Yaw-only, unit-scale: the mark's phone pose lands on its scene pose and the phone's heading on the camera's. */
export const markCalibration = (mark: SessionMark, framework: DeviceCalibration["arFramework"], createdAt: string, calibrationId = "cal_phone_mark") =>
  solveWorldCalibration({
    kind: "points",
    rotation: "yaw_only",
    framework,
    calibrationId,
    createdAt,
    scale: { mode: "fixed", scale: 1 },
    pairs: [
      { device: mark.device.position, scene: mark.scene.position },
      { device: ahead(mark.device.position, heading(mark.device.rotation)), scene: ahead(mark.scene.position, heading(mark.scene.rotation)) },
    ],
  });

/** The shot camera the phone's live pose stands for. The same map takes use, without their drift layer. */
export const liveCameraPose = (calibration: DeviceCalibration, device: Pose): Pose => {
  const [pose] = calibrateSamples([{ frame: 0, position: device.position, rotation: device.rotation, trackingState: "normal" }], calibration);
  return { position: pose.position, rotation: pose.rotation };
};

/**
 * Turn a delivered phone take into a camera take on the shot's current clock.
 * Sample timestamps count from action, so frame 0 is action at whatever fps and length the shot has now.
 * The take is named from its slate, and repeating the command with the same take adds nothing.
 * With a session mark, the take is placed the way the live view showed it. Without one, its first
 * tracked pose lands on the shot camera at frame 0. The take carries the operator's hand as its
 * recorded hand shake at gain 1, which gives back the path as recorded.
 */
export const mobileCameraTakeCommand = (input: {
  take: HeldTake;
  shot: Shot;
  capturedAt: string;
  audio?: TakeAudio;
  mark?: SessionMark;
}): Extract<ShotCommand, { type: "COMMIT_CAMERA_TAKE" }> => {
  const { shot, take } = input;
  const capture = captureMobileSession(take.session, { shot, originTimestampNs: 0 });
  const fields = commitFieldsFromCapture({
    ...capture,
    intrinsics: { ...capture.intrinsics, focalLengthMm: capture.intrinsics?.focalLengthMm ?? shot.camera.lens.focalLengthMm },
    samples: capture.samples.filter((sample) => sample.frame < shot.time.durationFrames),
  });
  const first = fields.samples?.find((sample) => sample.trackingState === "normal");
  if (!first || !fields.samples) throw new Error("The phone take has no tracked pose on the shot clock.");
  const calibration = input.mark
    ? markCalibration(input.mark, take.session.framework, input.capturedAt)
    : markCalibration({ device: first, scene: markAnchor(shot) }, take.session.framework, input.capturedAt, "cal_phone_start");
  const layers = cameraLayersFromSamples({ samples: fields.samples, calibration, lossPolicy: "hold", applyDriftCorrection: true, jumpThresholdM: 0.05 });
  return {
    type: "COMMIT_CAMERA_TAKE",
    shotId: shot.id,
    source: "record",
    ...(take.slate ? { name: `Take ${take.slate.takeNumber}` } : {}),
    ...fields,
    calibration,
    ...layers,
    captureId: take.takeId,
    ...(input.audio ? { audio: input.audio } : {}),
    handheld: { ...RECORDED_HAND },
  };
};
