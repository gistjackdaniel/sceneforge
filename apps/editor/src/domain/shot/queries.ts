import { BackboneCameraBuilder } from "../rendering/backboneV01";
import type { SensorPreset } from "../graph/lens";
import { DEFAULT_CLIP_FPS } from "../timeline/timing";
import { resolveVirtualKeyframes } from "./cameraTrack";
import { applyShake, intentCutoffHz, lowpassPoses, proceduralShake, residualOffsets, sampleOffsets, scaleOffset, type CameraPose, type ShakeOffset } from "./handheld";
import { detectTrackingLoss } from "./trackingContinuity";
import { motionConditionGraph } from "./motionConditions";
import { promptRecord } from "../crew/production";
import type { CameraInterpolation, CameraKey, CameraTake, PosedSubject, Quat, Shot, ShotCamera, TrackingState, Transform, Vec3 } from "./types";

/** The only frame rate recording and export may read. */
export const readShotTimeFps = (shot: Pick<Shot, "time">): number => {
  const fps = shot.time.fps;
  if (!(typeof fps === "number" && Number.isFinite(fps) && fps > 0)) {
    throw new Error("Shot time.fps is required.");
  }
  return fps;
};

/**
 * Frame rate for a shot. Reads `Shot.time.fps` only.
 * A missing or non-positive rate uses {@link DEFAULT_CLIP_FPS}.
 */
export const shotFps = (shot: { time?: { fps?: number } } | undefined): number => {
  const fps = shot?.time?.fps;
  if (typeof fps === "number" && Number.isFinite(fps) && fps > 0) return fps;
  return DEFAULT_CLIP_FPS;
};

export const selectedTake = (shot: Shot): CameraTake | undefined => {
  if (shot.camera.status !== "ready") return undefined;
  const selectedId = shot.camera.selectedTakeId;
  return shot.camera.takes.find((take) => take.id === selectedId);
};

export const hasSelectedTake = (shot: Shot): shot is Shot & { camera: Extract<ShotCamera, { status: "ready" }> } => {
  const camera = shot.camera;
  return camera.status === "ready" && camera.takes.some((take) => take.id === camera.selectedTakeId);
};

const clamp = (frame: number, duration: number) => Math.max(0, Math.min(duration - 1, frame));

const mix = (start: number, end: number, amount: number) => start + (end - start) * amount;

const mixVec = (start: Vec3, end: Vec3, amount: number): Vec3 => [
  mix(start[0], end[0], amount),
  mix(start[1], end[1], amount),
  mix(start[2], end[2], amount),
];

const slerp = (start: Quat, end: Quat, amount: number): Quat => {
  let bx = end[0];
  let by = end[1];
  let bz = end[2];
  let bw = end[3];
  let dot = start[0] * bx + start[1] * by + start[2] * bz + start[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (dot > 0.9995) {
    const mixed: Quat = [
      mix(start[0], bx, amount),
      mix(start[1], by, amount),
      mix(start[2], bz, amount),
      mix(start[3], bw, amount),
    ];
    const length = Math.hypot(mixed[0], mixed[1], mixed[2], mixed[3]) || 1;
    return [mixed[0] / length, mixed[1] / length, mixed[2] / length, mixed[3] / length];
  }
  const theta = Math.acos(Math.min(1, dot));
  const scaleStart = Math.sin((1 - amount) * theta) / Math.sin(theta);
  const scaleEnd = Math.sin(amount * theta) / Math.sin(theta);
  return [
    start[0] * scaleStart + bx * scaleEnd,
    start[1] * scaleStart + by * scaleEnd,
    start[2] * scaleStart + bz * scaleEnd,
    start[3] * scaleStart + bw * scaleEnd,
  ];
};

const catmull = (p0: number, p1: number, p2: number, p3: number, amount: number) => {
  const amount2 = amount * amount;
  const amount3 = amount2 * amount;
  return 0.5 * ((2 * p1) + (-p0 + p2) * amount + (2 * p0 - 5 * p1 + 4 * p2 - p3) * amount2 + (-p0 + 3 * p1 - 3 * p2 + p3) * amount3);
};

const catmullVec = (p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, amount: number): Vec3 => [
  catmull(p0[0], p1[0], p2[0], p3[0], amount),
  catmull(p0[1], p1[1], p2[1], p3[1], amount),
  catmull(p0[2], p1[2], p2[2], p3[2], amount),
];

type SampledCameraPose = { position: Vec3; rotation: Quat; focalLengthMm: number; focusDistanceM?: number; aperture?: number };

const byFrame = (keys: readonly CameraKey[]): CameraKey[] => [...keys].sort((left, right) => left.frame - right.frame);

export const sampleCameraPose = (take: CameraTake, frame: number, interpolation: CameraInterpolation): SampledCameraPose =>
  poseOnKeys(byFrame(take.keys), frame, interpolation);

/** {@link sampleCameraPose} on keys already sorted by frame, so a caller that samples many frames sorts once. */
const poseOnKeys = (keys: readonly CameraKey[], frame: number, interpolation: CameraInterpolation): SampledCameraPose => {
  const first = keys[0];
  if (keys.length === 1 || frame <= first.frame) return first;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last;
  const after = keys.findIndex((key) => key.frame > frame);
  const right = keys[after];
  const left = keys[after - 1];
  const amount = (frame - left.frame) / (right.frame - left.frame);
  const position = interpolation === "catmull_rom"
    ? catmullVec(keys[Math.max(0, after - 2)].position, left.position, right.position, keys[Math.min(keys.length - 1, after + 1)].position, amount)
    : mixVec(left.position, right.position, amount);
  return {
    position,
    rotation: slerp(left.rotation, right.rotation, amount),
    focalLengthMm: left.focalLengthMm,
    focusDistanceM: left.focusDistanceM,
    aperture: left.aperture,
  };
};

export const sampleSubjectPose = (subject: Shot["subjects"][number], frame: number): Transform => {
  if (subject.kind === "light" || subject.motion.channel !== "explicit") return subject.placement;
  const keys = [...subject.motion.keys].sort((left, right) => left.frame - right.frame);
  const first = keys[0];
  if (frame <= first.frame) return first;
  const last = keys[keys.length - 1];
  if (frame >= last.frame) return last;
  const after = keys.findIndex((key) => key.frame > frame);
  const right = keys[after];
  const left = keys[after - 1];
  if (subject.motion.interpolation === "hold") return left;
  const amount = (frame - left.frame) / (right.frame - left.frame);
  return {
    position: mixVec(left.position, right.position, amount),
    rotationEuler: [
      mix(left.rotationEuler[0], right.rotationEuler[0], amount),
      mix(left.rotationEuler[1], right.rotationEuler[1], amount),
      mix(left.rotationEuler[2], right.rotationEuler[2], amount),
    ],
    scale: mixVec(left.scale, right.scale, amount),
  };
};

export const subjectPoseKeys = (subject: Shot["subjects"][number]): readonly number[] =>
  subject.kind === "light" || subject.motion.channel !== "explicit" ? [] : subject.motion.keys.map((key) => key.frame);

const sensorPresetOf = (value: string | undefined): SensorPreset =>
  value === "super35" || value === "micro-four-thirds" || value === "full-frame" ? value : "full-frame";

/** Per-frame camera. Numbers only — no take id, calibration id, or shot id. */
export type ResolvedCameraIntrinsics = {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  K: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
};

export type ResolvedCameraFrame = {
  frame: number;
  position: Vec3;
  rotation: Quat;
  focalLengthMm: number;
  focusDistanceM?: number;
  aperture?: number;
  intrinsics: ResolvedCameraIntrinsics;
  /** OpenCV c2w, row-major. Same composition as `BackboneCameraBuilder`. */
  c2w: readonly [
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number],
  ];
};

export type ResolveCameraTakeOptions = {
  /** Shot-local integer frames. Defaults to every frame in `shot.time`. */
  frames?: readonly number[];
  /** Pixel size for K. Defaults to the take's stored image size. */
  imageSize?: readonly [number, number];
  /**
   * `all`, the default, lays the take's hand shake on its intent path. `intent` leaves the shake off: the keyed path,
   * or where the layer splits the path ({@link intentCutoffHz}) the low-passed path.
   */
  layers?: "intent" | "all";
};

const asMat3 = (
  rows: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]],
): ResolvedCameraIntrinsics["K"] => rows;

const asMat4 = (rows: number[][]): ResolvedCameraFrame["c2w"] => [
  [rows[0]?.[0] ?? 0, rows[0]?.[1] ?? 0, rows[0]?.[2] ?? 0, rows[0]?.[3] ?? 0],
  [rows[1]?.[0] ?? 0, rows[1]?.[1] ?? 0, rows[1]?.[2] ?? 0, rows[1]?.[3] ?? 0],
  [rows[2]?.[0] ?? 0, rows[2]?.[1] ?? 0, rows[2]?.[2] ?? 0, rows[2]?.[3] ?? 0],
  [rows[3]?.[0] ?? 0, rows[3]?.[1] ?? 0, rows[3]?.[2] ?? 0, rows[3]?.[3] ?? 1],
];

export const recordedCameraProjection = (take: CameraTake) => {
  const { K, imageSize } = take.intrinsics ?? {};
  return K && imageSize && K[0][0] > 0 && K[1][1] > 0 ? { K, imageSize } : undefined;
};

const intrinsicsFor = (
  take: CameraTake,
  shot: Pick<Shot, "camera">,
  focalLengthMm: number,
  imageSize: readonly [number, number] | undefined,
): ResolvedCameraIntrinsics => {
  const measured = recordedCameraProjection(take);
  if (measured) {
    const [sourceWidth, sourceHeight] = measured.imageSize;
    const [width, height] = imageSize ?? measured.imageSize;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const fx = measured.K[0][0] * scale;
    const fy = measured.K[1][1] * scale;
    const cx = (measured.K[0][2] - sourceWidth / 2) * scale + width / 2;
    const cy = (measured.K[1][2] - sourceHeight / 2) * scale + height / 2;
    return { fx, fy, cx, cy, K: [[fx, 0, cx], [0, fy, cy], [0, 0, 1]] };
  }
  const size = imageSize ?? take.intrinsics?.imageSize;
  if (size) {
    const fit = take.intrinsics?.sensorFit;
    const K = BackboneCameraBuilder.computeIntrinsicsK(
      { focalLengthMm, sensorPreset: sensorPresetOf(shot.camera.lens.sensorPreset) },
      [size[0], size[1]],
      fit === "vertical" || fit === "auto" ? fit : "horizontal",
    );
    return { fx: K[0][0], fy: K[1][1], cx: K[0][2], cy: K[1][2], K };
  }
  const stored = take.intrinsics?.K;
  if (stored) return { fx: stored[0][0], fy: stored[1][1], cx: stored[0][2], cy: stored[1][2], K: asMat3(stored) };
  const K = BackboneCameraBuilder.computeIntrinsicsK(
    { focalLengthMm, sensorPreset: sensorPresetOf(shot.camera.lens.sensorPreset) },
    [1280, 720],
    "horizontal",
  );
  return { fx: K[0][0], fy: K[1][1], cx: K[0][2], cy: K[1][2], K };
};

/** The take with its keys re-derived from its samples and layers, or undefined when that leaves no key. */
const virtualTake = (take: CameraTake): CameraTake | undefined => {
  const keys = resolveVirtualKeyframes(take);
  if (keys.length === 0) return undefined;
  return { ...take, keys: [keys[0], ...keys.slice(1)] };
};

/** The recorded take a `borrowed` hand shake of `take` comes from. */
export const borrowedShakeSource = (shot: Pick<Shot, "camera">, take: CameraTake): CameraTake | undefined => {
  const layer = take.handheld;
  if (layer?.kind !== "borrowed" || shot.camera.status !== "ready") return undefined;
  return shot.camera.takes.find((item) => item.id === layer.sourceTakeId);
};

type PathSplit = { intent: readonly CameraPose[]; shake: readonly ShakeOffset[] };

/** Splits by take object, then by shot clock and cutoff. A take is never changed in place, so its splits stay right. */
const splits = new WeakMap<CameraTake, Map<string, PathSplit>>();

/**
 * A take's virtual path at every integer frame of the shot, split at `cutoffHz` into its low-passed intent and the
 * shake left over. Computed once per take, shot clock, and cutoff.
 */
const splitPath = (take: CameraTake, shot: Pick<Shot, "time" | "camera">, cutoffHz: number): PathSplit => {
  const key = `${shot.time.fps} ${shot.time.durationFrames} ${shot.camera.interpolation} ${cutoffHz}`;
  const known = splits.get(take)?.get(key);
  if (known) return known;
  const virtual = virtualTake(take);
  const keys = virtual && byFrame(virtual.keys);
  const count = Math.max(0, Math.floor(shot.time.durationFrames));
  const raw: CameraPose[] = keys
    ? Array.from({ length: count }, (_, frame) => poseOnKeys(keys, frame, shot.camera.interpolation))
    : [];
  const intent = lowpassPoses(raw, shot.time.fps, cutoffHz);
  const split = { intent, shake: residualOffsets(raw, intent) };
  const byClock = splits.get(take) ?? new Map<string, PathSplit>();
  byClock.set(key, split);
  splits.set(take, byClock);
  return split;
};

/** A per-frame path at a fractional frame: position lerped, rotation slerped, held past either end. */
const pathAt = (path: readonly CameraPose[], frame: number): CameraPose => {
  const index = Math.max(0, Math.min(path.length - 1, Math.floor(frame)));
  const amount = Math.min(1, Math.max(0, frame - index));
  const next = path[Math.min(path.length - 1, index + 1)];
  if (amount === 0) return path[index];
  return { position: mixVec(path[index].position, next.position, amount), rotation: slerp(path[index].rotation, next.rotation, amount) };
};

/** A take's hand shake at a time in seconds, or undefined when it has no layer. */
const shakeOf = (take: CameraTake, shot: Pick<Shot, "time" | "camera">): ((seconds: number) => ShakeOffset) | undefined => {
  const layer = take.handheld;
  const fps = shot.time.fps;
  if (!layer) return undefined;
  if (layer.kind === "procedural") return (seconds) => proceduralShake(layer.profile, layer.seed, layer.gain, seconds);
  if (layer.kind === "recorded") {
    const { shake } = splitPath(take, shot, layer.cutoffHz);
    return (seconds) => scaleOffset(sampleOffsets(shake, fps, seconds), layer.gain);
  }
  const source = borrowedShakeSource(shot, take);
  if (!source) throw new Error(`Take ${take.id} borrows the hand shake of take ${layer.sourceTakeId}, which is not in the shot.`);
  const { shake } = splitPath(source, shot, layer.cutoffHz);
  return (seconds) => scaleOffset(sampleOffsets(shake, fps, seconds + layer.offsetSeconds), layer.gain);
};

/**
 * Original samples, then calibration, tracking-loss fill, drift correction, and
 * motion mapping, in that order, then the take's hand shake at second `frame / fps`
 * unless `layers` is `intent`. Frames may be fractional. Each requested frame is
 * the OpenCV c2w and the intrinsics of that pose. The returned objects contain no id strings.
 * Viewport playback and recorded-take playback both call this.
 * A missing `Shot.time.fps` throws. This path does not use the display fallback.
 */
export const resolveCameraTakeFrames = (
  take: CameraTake,
  shot: Pick<Shot, "time" | "camera">,
  options?: ResolveCameraTakeOptions,
): ResolvedCameraFrame[] => {
  const fps = readShotTimeFps(shot);
  const virtual = virtualTake(take);
  if (!virtual) return [];
  const keys = byFrame(virtual.keys);
  const cutoffHz = intentCutoffHz(take);
  const intentPath = cutoffHz === undefined ? undefined : splitPath(take, shot, cutoffHz).intent;
  const shake = (options?.layers ?? "all") === "all" ? shakeOf(take, shot) : undefined;
  const frames = options?.frames ?? Array.from({ length: Math.max(0, Math.floor(shot.time.durationFrames)) }, (_, frame) => frame);
  return frames.map((frame) => {
    const pose = poseOnKeys(keys, frame, shot.camera.interpolation);
    const intent = intentPath ? pathAt(intentPath, frame) : pose;
    const placed = shake ? applyShake(intent, shake(frame / fps)) : intent;
    const rotation: [number, number, number, number] = [placed.rotation[0], placed.rotation[1], placed.rotation[2], placed.rotation[3]];
    const position: [number, number, number] = [placed.position[0], placed.position[1], placed.position[2]];
    const c2w = BackboneCameraBuilder.composeC2W(
      position,
      BackboneCameraBuilder.glToOpenCvRotation(BackboneCameraBuilder.quatToMat3(rotation)),
    );
    return {
      frame,
      position,
      rotation,
      focalLengthMm: pose.focalLengthMm,
      focusDistanceM: pose.focusDistanceM,
      aperture: pose.aperture,
      intrinsics: intrinsicsFor(take, shot, pose.focalLengthMm, options?.imageSize),
      c2w: asMat4(c2w),
    };
  });
};

const posesFromFrames = (frames: readonly ResolvedCameraFrame[]): ReturnType<typeof sampleCameraPose>[] =>
  frames.map((frame) => ({
    position: frame.position,
    rotation: frame.rotation,
    focalLengthMm: frame.focalLengthMm,
    focusDistanceM: frame.focusDistanceM,
    aperture: frame.aperture,
  }));

/** Viewport playback. Same frames as recorded-take playback. */
export const viewportPlaybackPoses = (shot: Shot, frameCount: number): ReturnType<typeof sampleCameraPose>[] => {
  const take = selectedTake(shot);
  if (!take || shot.camera.status !== "ready") return [];
  const count = Math.max(0, Math.floor(frameCount));
  return posesFromFrames(resolveCameraTakeFrames(take, shot, { frames: Array.from({ length: count }, (_, frame) => frame) }));
};

/**
 * Recorded-take playback. Re-derived from samples and layers, not from stored keys.
 */
export const recordedTakePlaybackPoses = (shot: Shot, frameCount: number, take: CameraTake | undefined = selectedTake(shot)): ReturnType<typeof sampleCameraPose>[] => {
  if (!take || shot.camera.status !== "ready") return [];
  const count = Math.max(0, Math.floor(frameCount));
  return posesFromFrames(resolveCameraTakeFrames(take, shot, { frames: Array.from({ length: count }, (_, frame) => frame) }));
};

/** The path the viewport draws: the selected take's intent, without its hand shake. */
export const sampleCameraPathPositions = (shot: Shot, count = 64): Vec3[] => {
  const take = selectedTake(shot);
  if (!take || shot.camera.status !== "ready") return [];
  const end = Math.max(take.keys[take.keys.length - 1]?.frame ?? 0, 1);
  const frames = Array.from({ length: count }, (_, index) => (end * index) / Math.max(1, count - 1));
  return resolveCameraTakeFrames(take, shot, { frames, layers: "intent" }).map((frame) => frame.position);
};

/** Tracking state of the original samples along the same path samples the viewport draws. */
export const sampleCameraPathStates = (shot: Shot, count = 64): TrackingState[] => {
  const take = selectedTake(shot);
  if (!take || shot.camera.status !== "ready") return [];
  const intervals = detectTrackingLoss(take.samples);
  const end = Math.max(take.keys[take.keys.length - 1]?.frame ?? 0, 1);
  return Array.from({ length: count }, (_, index) => {
    const frame = (end * index) / Math.max(1, count - 1);
    const hit = intervals.find((interval) => frame >= interval.startFrame && frame < interval.endFrame);
    return hit?.state ?? "normal";
  });
};

export const clipLocalFrame = (playhead: number, shot: Shot) =>
  clamp(Math.round(playhead), shot.time.durationFrames);

const stable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, stable(item)]));
  }
  return value;
};

const fnv = (text: string) => {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

/** Spans and body tracks of the actor's applied takes, which the condition render shows. Faces render neutral. */
const appliedBodies = (subject: PosedSubject) => {
  const bodies = (subject.performanceTakes ?? []).flatMap((take) => (take.applied && take.body ? [{ span: take.span, body: take.body }] : []));
  return bodies.length > 0 ? bodies : undefined;
};

/** What resolving a take's path reads. */
const takePathRecord = (take: CameraTake) => ({
  keys: take.keys,
  samples: take.samples,
  calibration: take.calibration,
  mapping: take.mapping,
  intrinsics: take.intrinsics ?? null,
  trackingEvents: take.trackingEvents,
});

/**
 * The faces the prompt reads: the actor's face track and its applied takes' faces. The bundle renders faces neutral,
 * but `h3_prompt.py` writes them as timed sentences. Undefined when there is none, so such shots keep their old hash.
 */
const promptFaces = (subject: PosedSubject) => {
  const takes = (subject.performanceTakes ?? []).flatMap((take) => (take.applied && take.face ? [{ span: take.span, face: take.face }] : []));
  if (!subject.face && takes.length === 0) return undefined;
  return { track: subject.face ?? null, takes };
};

/**
 * What the condition render and the prompt read of one subject. Ignores its id, display name and receipts. A hidden
 * subject is not in the bundle; `hidden` is set only then, so a shot whose subjects all show keeps its old hash.
 */
export const subjectRecord = (subject: Shot["subjects"][number]) => {
  const hidden = subject.visible === false ? { hidden: true } : {};
  if (subject.kind === "light") {
    return { assetId: subject.assetId, assetVersion: subject.assetVersion, uri: subject.uri, kind: subject.kind, placement: subject.placement, intensity: subject.intensity, color: subject.color, ...hidden };
  }
  const faces = promptFaces(subject);
  return {
    ...hidden,
    ...(faces ? { faces } : {}),
    assetId: subject.assetId,
    assetVersion: subject.assetVersion,
    uri: subject.uri,
    kind: subject.kind,
    representation: subject.representation,
    placement: subject.placement,
    motion: subject.motion,
    proxyDetail: subject.proxyDetail,
    performance: appliedBodies(subject),
    breath: subject.breath,
    ambient: subject.ambient,
    gazeCues: subject.gazeCues,
  };
};

/** What the condition render reads of the shot's camera: the selected take's path, lens and hand. */
export const cameraRecord = (shot: Shot) => {
  const take = selectedTake(shot);
  const lender = take && borrowedShakeSource(shot, take);
  return take
    ? {
        interpolation: shot.camera.interpolation,
        lens: shot.camera.lens,
        takeId: take.id,
        ...takePathRecord(take),
        ...(take.handheld ? { handheld: take.handheld } : {}),
        ...(lender ? { handheldSource: takePathRecord(lender) } : {}),
      }
    : { interpolation: shot.camera.interpolation, lens: shot.camera.lens, takeId: null };
};

/** Stable text of a record, the same order for the same content. */
export const stableJson = (value: unknown): string => JSON.stringify(stable(value));

/**
 * Ignores display names, take names, and render receipts. A borrowed hand shake adds its source take's path. A production
 * counts only when it puts something in the prompt.
 */
export const generateHash = (shot: Shot): string => {
  const production = promptRecord(shot.production);
  const body = {
    time: shot.time,
    environment: shot.environment?.revisionId ? shot.environment : shot.environment?.worldId ?? null,
    motionConditions: motionConditionGraph(shot),
    subjects: shot.subjects.map(subjectRecord),
    camera: cameraRecord(shot),
    ...(production ? { production } : {}),
  };
  return fnv(stableJson(body));
};

/** The hash of the scene alone, whatever was decided on it. */
export const sceneHash = (shot: Shot): string => generateHash({ ...shot, production: undefined });
