import type { Mat4, SceneCoordinateContract } from "../worlds/coordinates";
import type { EditReceipt } from "./editReceipt";
import type { ProxyReview } from "./proxyReview";
import type { LegacyRef, RigPart } from "../worlds/sceneState";
import type { FaceTrack } from "../performance/faceTrack";
import type { PerformanceTake, RecordedTake } from "../performance/take";
import type { Breath } from "../performance/breath";
import type { Ambient } from "../performance/ambient";
import type { GazeCue } from "../performance/gazeCue";
import type { MotionConditionGraph, MotionEdit, MotionSource, MotionSpan } from "./motionConditions";
import type { HandheldLayer, HandheldProfile } from "./handheld";
import type { Production } from "../crew/production";

export type ShotId = string & { readonly __brand: "ShotId" };
export type SubjectId = string & { readonly __brand: "SubjectId" };
export type AssetId = string & { readonly __brand: "AssetId" };
/**
 * Opaque take id. New takes are still minted as `take-${shotId}-${index}`.
 * A later Scene-lane migration may rewrite those to `cam_<ULID>`. Do not parse the string.
 */
export type TakeId = string & { readonly __brand: "TakeId" };

export const shotId = (value: string): ShotId => value as ShotId;
export const subjectId = (value: string): SubjectId => value as SubjectId;
export const takeId = (value: string): TakeId => value as TakeId;

export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

export type Transform = {
  position: Vec3;
  rotationEuler: Vec3;
  scale: Vec3;
};

export type Lens = {
  focalLengthMm: number;
  focusDistanceM?: number;
  aperture?: number;
  sensorPreset?: string;
};

export type ShotTime = {
  fps: number;
  durationFrames: number;
  origin: "clip_local";
};

export type ObjectPoseKey = Transform & { frame: number };

/** Stage-authored keys. The pose was not produced by a motion model. */
export type KeyedMotionProvenance = { kind: "keyed" };

/**
 * Pose written by speech2motion.
 * `source` is the performance source. The action graph and model adapter name the recipe.
 * Model internals are not stored.
 */
export type GeneratedMotionProvenance = {
  kind: "generated";
  source: "generated";
  actionGraph: { shotId: string; graphVersion: string };
  model: { adapterId: string; modelFps: number };
};

export type MotionProvenance = KeyedMotionProvenance | GeneratedMotionProvenance;

/** One SMPL-X frame. Root placement also stays on `ObjectPoseKey`. */
export type SmplxBodyFrame = {
  frame: number;
  pose: {
    global_orient: [number, number, number];
    transl: [number, number, number];
    body_pose: number[];
    left_hand_pose: number[];
    right_hand_pose: number[];
    jaw_pose: [number, number, number];
    expression: number[];
  };
};

export type BodyCurve = {
  model: "smplx";
  frames: readonly [SmplxBodyFrame, ...SmplxBodyFrame[]];
};

export type Motion =
  | { channel: "unset" }
  | { channel: "text"; prompt: string }
  | {
      channel: "explicit";
      interpolation: "linear" | "hold";
      keys: readonly [ObjectPoseKey, ...ObjectPoseKey[]];
      provenance: MotionProvenance;
      /** Full body and face. Absent on Stage keys that only moved the root. */
      body?: BodyCurve;
    };

type SubjectBase = {
  id: SubjectId;
  /** 3D asset identity. Shared by instances of the same primitive or file. */
  assetId: AssetId;
  assetVersion: number;
  name: string;
  uri: string;
  placement: Transform;
  visible: boolean;
  locked: boolean;
};

/** Pinned asset revision. Instances do not follow the asset head. */
export type AssetPin = {
  assetId: string;
  revisionId: string;
};

/**
 * How much of an actor the condition bundle locks. `low` locks the root path and the heading, `mid` the joints too,
 * `high` the hands and the surface too.
 */
export const PROXY_DETAILS = ["low", "mid", "high"] as const;
export type ProxyDetail = (typeof PROXY_DETAILS)[number];

export type PosedSubject = SubjectBase & {
  kind: "human" | "object";
  representation: "box" | "sphere" | "mesh" | "marker";
  motion: Motion;
  /** Facial performance on the shot clock. Humans only. An applied performance take's face plays over it. */
  face?: FaceTrack;
  /**
   * Performances recorded for this actor, each on one span of the shot clock. An applied take moves the actor's body
   * in its span on top of the shot's motion; the root stays the scene's. Humans only.
   */
  performanceTakes?: readonly PerformanceTake[];
  /** Breathing laid on the body over everything else that moves it. Humans only. */
  breath?: Breath;
  /** How the actor lives through the frames no motion span or applied take directs. Absent, it stands still. Humans only. */
  ambient?: Ambient;
  /** Where the director has the actor look, and when. The head turns there over whatever moves the body. Humans only. */
  gazeCues?: readonly GazeCue[];
  /** Detail of the actor's body in the condition bundle, set by hand. Absent means `high`. Humans only. */
  proxyDetail?: ProxyDetail;
  /**
   * Persistent instance id. Human maps to an actor, object to an object.
   * Absent on shots saved before the world-lane link; load fills it.
   */
  instanceId?: string;
  /** `{assetId, revisionId}` pin. `assetVersion` is the integer ordinal of `revisionId`. */
  assetRef?: AssetPin;
  /** Earlier `subject-*`, `primitive:*`, and `file:*` ids. The live subject id is copied here too. */
  legacyRefs?: LegacyRef[];
  /** Set only by clone. The source instance id. */
  clonedFrom?: string;
};

export type LightSubject = SubjectBase & {
  kind: "light";
  representation: "light";
  intensity: number;
  color: string;
};

export type Subject = PosedSubject | LightSubject;

export type CameraKey = {
  frame: number;
  position: Vec3;
  rotation: Quat;
  focalLengthMm: number;
  focusDistanceM?: number;
  aperture?: number;
};

/** Previous take id kept so a deterministic migration can be repeated. Same shape as a World legacy ref. */
export type CameraTakeLegacyRef = {
  kind: "camera_take";
  shotId: string;
  takeId: string;
};

export type TrackingState = "normal" | "limited" | "not_available";

/** Original sample. Calibration and mapping never write back into this list. */
export type CameraSample = {
  frame: number;
  position: Vec3;
  rotation: Quat;
  deviceTimestampNs?: number;
  timecode?: string;
  trackingState: TrackingState;
  focalLengthMm?: number;
  focusDistanceM?: number;
  aperture?: number;
};

/** Pixel K plus the lens data it was built from. K is omitted until an image size is known. */
export type CameraIntrinsics = {
  imageSize?: readonly [number, number];
  K?: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  focalLengthMm?: number;
  sensorSizeMm?: readonly [number, number];
  sensorFit?: "horizontal" | "vertical" | "auto";
  /** OpenCV order k1, k2, p1, p2, k3. Kept from the device unchanged. */
  distortion?: readonly [number, number, number, number, number];
};

/**
 * Similarity `T_world_device`. Scene position is `scale * R * p_device + translation`.
 * Scene orientation is `rotation * deviceRotation`.
 */
export type DeviceCalibration = {
  calibrationId: string;
  arFramework: "arkit" | "arcore" | "webxr" | "marker" | "viewport" | "other";
  scale: number;
  rotation: Quat;
  translation: Vec3;
  method: "manual_anchor" | "marker" | "plane_fit" | "identity";
  residualRmsM?: number;
  createdAt: string;
};

export type TrackingEvent = {
  kind: "tracking_lost" | "tracking_recovered" | "relocalized" | "drift_correction";
  frame: number;
  deviceTimestampNs?: number;
  correction?: { translation: Vec3; rotation: Quat };
  estimatedDriftM?: number;
};

/**
 * Physical camera → virtual camera. Stored beside the original samples.
 * Only `mode` is applied; the other numbers stay so switching mode does not drop them.
 */
export type CameraMotionMapping = {
  mode: "one_to_one" | "gain" | "smoothing" | "retiming";
  translationGain: Vec3;
  rotationGain: number;
  /** 0 copies the pose. 1 holds the previous pose. */
  smoothing: number;
  timeScale: number;
  timeOffsetFrames: number;
  /**
   * How virtual keys fill samples whose tracking state is limited or lost.
   * `preserve` keeps the recorded pose. The original samples are not rewritten.
   */
  lossPolicy?: "preserve" | "hold" | "interpolate";
  /** When false or omitted, `drift_correction` events are ignored. */
  applyDriftCorrection?: boolean;
};

export type CameraTake = {
  schemaVersion: 1;
  id: TakeId;
  name: string;
  source: "record" | "manual" | "preset";
  /** Virtual camera keys. Viewport playback reads these. */
  keys: readonly [CameraKey, ...CameraKey[]];
  createdAt: string;
  /** Original samples. Calibration and mapping never replace this list. */
  samples: readonly CameraSample[];
  intrinsics?: CameraIntrinsics;
  calibration: DeviceCalibration;
  trackingEvents: readonly TrackingEvent[];
  mapping: CameraMotionMapping;
  /** Earlier ids this take was migrated from. Not a second live id. */
  legacyRefs: readonly CameraTakeLegacyRef[];
  /** Present after the one-time ZYX → XYZ quaternion migration. */
  rotationStorage: "quaternion_xyzw";
  /** The phone's id for this take. Delivering the same capture again does not add a second take. */
  captureId?: string;
  /** Scratch audio recorded with the take. The bytes live in the browser's IndexedDB under `hash`. */
  audio?: TakeAudio;
  /** Hand shake laid on the path in the camera's own axes. Absent, the camera follows its path exactly. */
  handheld?: HandheldLayer;
};

/** `preRollMs` is the recording time before action, which is frame 0. */
export type TakeAudio = {
  hash: string;
  mime: string;
  preRollMs: number;
  durationMs: number;
};

export type CameraInterpolation = "linear" | "catmull_rom";

export type EmptyCamera = {
  status: "empty";
  lens: Lens;
  interpolation: CameraInterpolation;
  /** Deleted take ids. A later mint will not return them. */
  retiredTakeIds: readonly TakeId[];
};

export type ReadyCamera = {
  status: "ready";
  lens: Lens;
  interpolation: CameraInterpolation;
  selectedTakeId: TakeId;
  takes: readonly [CameraTake, ...CameraTake[]];
  retiredTakeIds: readonly TakeId[];
};

export type ShotCamera = EmptyCamera | ReadyCamera;

export type ShotWithSelectedTake = Shot & { camera: ReadyCamera };

export type ShotRenderStatus = "succeeded" | "failed" | "stubbed" | "cancelled";

export type ShotRender = {
  id: string;
  jobId: string;
  connectorId: string;
  modelVersion: string;
  generateHash: string;
  status: ShotRenderStatus;
  artifactUri?: string;
  recordedAt: string;
  message: string;
  /** Set when the render regenerated only what changed since an anchor clip, with its preservation receipt. */
  edit?: EditReceipt;
  /** Set when the clip was reviewed against its proxy (`clip_review.py`). */
  review?: ProxyReview;
};

/**
 * Same pair as a world `AssetRef`. Shot-record asset ids include `primitive:*`,
 * so the pin keeps those strings instead of the world persistent-id pattern.
 */
export type ShotAssetRef = {
  assetId: string;
  revisionId: string;
};

export type ShotContact = {
  id: string;
  actorId: SubjectId;
  targetActorId?: SubjectId;
  effector: RigPart;
};

/** Structured edit. `preserve` and `recompute` stay opaque strings. */
export type ShotOverrideEvent = {
  id: string;
  operation: "change_contact_effector";
  contactId: string;
  actorId: SubjectId;
  effector: RigPart;
  preserve: readonly string[];
  recompute: readonly string[];
};

export type ShotRevision = {
  id: string;
  parentId?: string;
  createdAt: string;
  overrides: readonly ShotOverrideEvent[];
  assetRefs: readonly ShotAssetRef[];
  motionSpans?: readonly MotionSpan[];
};

export type ShotApproval = {
  revisionId: string;
  status: "pending" | "approved" | "rejected";
  at?: string;
};

export type Shot = {
  schemaVersion: 1;
  id: ShotId;
  name: string;
  /** `time.fps` is the only frame rate. `origin` stays `clip_local`. Frames are integers. */
  time: ShotTime;
  /**
   * Canonical scene frame (`SCENE_COORDINATE_CONTRACT`).
   * Placements stay in this frame. Object rotation stays `rotationEuler`.
   */
  coordinateContract?: SceneCoordinateContract;
  subjects: readonly Subject[];
  camera: ShotCamera;
  environment?: { worldId: string; revisionId?: string };
  renders: readonly ShotRender[];
  /** Base contacts. Override events do not replace this list. */
  contacts?: readonly ShotContact[];
  overrides?: readonly ShotOverrideEvent[];
  revisions?: readonly ShotRevision[];
  headRevisionId?: string;
  motionSources?: Record<string, MotionSource>;
  /** Data only. No approval UI. */
  approvals?: readonly ShotApproval[];
  /** What the director and the crew decided beyond the 3D scene. */
  production?: Production;
};

export type EnvironmentView = {
  worldId: string;
  representation: string;
  geometryUri?: string;
  coordinateSystem: "Y_UP" | "Z_UP";
  unitScaleMeters: number;
  /** Source-file handedness. Omitted values use the world default (`right`). */
  handedness?: "right" | "left";
  /** Source-file forward axis. Omitted values use `+Z` for Y-up and `-Y` for Z-up. */
  frontAxis?: "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z";
};

/** Contract-boundary pose. Rotation is a quaternion. The shot document still stores euler. */
export type CanonicalPlacement = {
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
};

export type ModelSubject =
  | {
      id: SubjectId;
      assetId: AssetId;
      kind: "human" | "object";
      uri: string;
      placement: Transform;
      canonicalPlacement: CanonicalPlacement;
      motion: Motion;
    }
  | {
      id: SubjectId;
      assetId: AssetId;
      kind: "light";
      uri: string;
      placement: Transform;
      canonicalPlacement: CanonicalPlacement;
      intensity: number;
      color: string;
    };

/** Single payload derived from a shot. Not a second stored document. */
export type ShotModelInput = {
  schemaVersion: 2;
  source: "editable_scene";
  rasterKeyframes: "forbidden";
  shotId: ShotId;
  time: ShotTime;
  /** Same canonical frame as the shot. Camera export samples this take as OpenCV `c2w`. */
  coordinateContract: SceneCoordinateContract;
  outputAspect: string;
  subjects: readonly ModelSubject[];
  camera: {
    takeId: TakeId;
    interpolation: CameraInterpolation;
    keys: readonly CameraKey[];
    lens: Lens;
  };
  environment?: {
    worldId: string;
    revisionId?: string;
    geometryUri: string;
    /** Source-file up axis. Not the canonical frame. */
    coordinateSystem: "Y_UP" | "Z_UP";
    unitScaleMeters: number;
    /** Present when the source file is not already the canonical scene, including `Z_UP`. */
    importTransform?: Mat4;
  };
  motionConditions?: MotionConditionGraph;
  recipe: { generateHash: string };
};

export type GenerateBlocker =
  | { code: "no_selected_take"; message: string }
  | { code: "proxy_world"; message: string }
  | { code: "marker_only"; message: string };

export type SubjectDraft =
  | { kind: "object"; id?: string; name: string; primitive: "box" | "sphere"; placement?: Transform }
  | { kind: "object"; id?: string; name: string; fileUri: string; placement?: Transform }
  | { kind: "human"; id?: string; name: string; fileUri: string; placement?: Transform }
  | { kind: "light"; id?: string; name: string; placement?: Transform }
  | { kind: "marker"; id?: string; name: string; role: "human" | "object"; placement?: Transform };

export type ShotCommand =
  | { type: "ADD_SUBJECT"; shotId: ShotId; draft: SubjectDraft }
  | { type: "REMOVE_SUBJECT"; shotId: ShotId; subjectId: SubjectId }
  | { type: "SET_SUBJECT_PLACEMENT"; shotId: ShotId; subjectId: SubjectId; placement: Transform }
  | { type: "SET_SUBJECT_FLAGS"; shotId: ShotId; subjectId: SubjectId; visible?: boolean; locked?: boolean }
  | { type: "SET_LIGHT"; shotId: ShotId; subjectId: SubjectId; intensity?: number; color?: string }
  | { type: "SET_TEXT_POSE"; shotId: ShotId; subjectId: SubjectId; prompt: string }
  | { type: "KEY_SUBJECT_POSE"; shotId: ShotId; subjectId: SubjectId; key: ObjectPoseKey }
  | { type: "DELETE_SUBJECT_POSE_KEY"; shotId: ShotId; subjectId: SubjectId; frame: number }
  /** `index` places a subject that is not in the shot. The undo of a removal passes the old position. */
  | { type: "REPLACE_SUBJECT"; shotId: ShotId; subject: Subject; index?: number }
  | { type: "REPLACE_CAMERA"; shotId: ShotId; camera: ShotCamera }
  | { type: "REPLACE_SHOT"; shotId: ShotId; shot: Shot }
  | { type: "DROP_RENDER"; shotId: ShotId; renderId: string }
  | {
      type: "COMMIT_CAMERA_TAKE";
      shotId: ShotId;
      source: "record" | "manual";
      keys: readonly [CameraKey, ...CameraKey[]];
      name?: string;
      samples?: readonly CameraSample[];
      intrinsics?: CameraIntrinsics;
      calibration?: DeviceCalibration;
      trackingEvents?: readonly TrackingEvent[];
      mapping?: CameraMotionMapping;
      captureId?: string;
      audio?: TakeAudio;
      /** Hand shake of the new take. A phone take commits with its own hand as `RECORDED_HAND`. */
      handheld?: HandheldLayer;
    }
  | {
      type: "SET_CAMERA_TRACK_MAPPING";
      shotId: ShotId;
      takeId?: TakeId;
      mapping: CameraMotionMapping;
    }
  | {
      type: "SET_DEVICE_CALIBRATION";
      shotId: ShotId;
      takeId?: TakeId;
      calibration: DeviceCalibration;
    }
  | { type: "KEY_CAMERA"; shotId: ShotId; key: CameraKey }
  | { type: "DELETE_CAMERA_KEY"; shotId: ShotId; frame: number }
  | { type: "SELECT_CAMERA_TAKE"; shotId: ShotId; takeId: TakeId }
  | { type: "DELETE_CAMERA_TAKE"; shotId: ShotId; takeId: TakeId }
  | { type: "SET_LENS"; shotId: ShotId; lens: Lens }
  | { type: "SET_CAMERA_INTERPOLATION"; shotId: ShotId; interpolation: CameraInterpolation }
  /** `handheld` lays that profile's procedural shake at gain 1 on the new take, seeded from its id. */
  | { type: "APPLY_CAMERA_PRESET"; shotId: ShotId; keys: readonly [CameraKey, ...CameraKey[]]; handheld?: HandheldProfile }
  /** Sets the hand shake of `takeId`, or of the selected take, and clears it when `handheld` is absent. */
  | { type: "SET_CAMERA_HANDHELD"; shotId: ShotId; takeId?: TakeId; handheld?: HandheldLayer }
  | { type: "TRIM_KEYS"; shotId: ShotId }
  | { type: "SET_SHOT_TIME"; shotId: ShotId; fps: number; durationFrames: number }
  | { type: "RECORD_SHOT_RENDER"; shotId: ShotId; receipt: ShotRender }
  | {
      type: "ADD_SHOT_OVERRIDE";
      shotId: ShotId;
      contactId: string;
      actorSubjectId: SubjectId;
      targetSubjectId?: SubjectId;
      newEffector: string;
      preserve: readonly string[];
      recompute: readonly string[];
    }
  | { type: "UPDATE_SHOT_OVERRIDE"; shotId: ShotId; eventId: string; newEffector: string }
  | { type: "REMOVE_SHOT_OVERRIDE"; shotId: ShotId; eventId: string }
  | { type: "SET_TIMELINE_MOTION"; shotId: ShotId; edits: readonly MotionEdit[] }
  /** Adds the take to the actor and applies it, releasing the applied takes its span overlaps. */
  | { type: "RECORD_PERFORMANCE_TAKE"; shotId: ShotId; subjectId: SubjectId; take: RecordedTake }
  | { type: "APPLY_PERFORMANCE_TAKE"; shotId: ShotId; subjectId: SubjectId; takeId: string; applied: boolean }
  /** Replaces the shot's production, and clears it when absent. */
  | { type: "SET_PRODUCTION"; shotId: ShotId; production?: Production }
  /** Sets an actor's ambient performance, and clears it when `ambient` is absent. */
  | { type: "SET_SUBJECT_AMBIENT"; shotId: ShotId; subjectId: SubjectId; ambient?: Ambient }
  /** Sets where an actor looks through the shot. No cues leave the head to the motion. */
  | { type: "SET_SUBJECT_GAZE"; shotId: ShotId; subjectId: SubjectId; cues: readonly GazeCue[] }
  | { type: "REVERT_SHOT_REVISION"; shotId: ShotId; revisionId: string };
