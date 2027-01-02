import { useEffect, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { readImportedShotWorld } from "../../application/services/importShotWorld";
import { tr } from "../../domain/language";
import { importedActorHash } from "../../domain/worlds/photoActor";
import { readGeometry } from "../../infrastructure/persistence/geometryStore";
import { disposeMeshResources } from "../../infrastructure/renderers/disposeMeshResources";
import {
  overlayKindForElement,
  viewportPreviewBadge,
  type OverlayKind,
  type ViewportLoadState,
  type ViewportRepresentationPlan,
} from "../../domain/worlds/viewportRepresentation";
import {
  createGaussianSplatPreview,
  createPointCloudPreview,
  parsePly,
} from "../../infrastructure/renderers/viewport";
import type { WorldAsset } from "../../domain/worlds/types";
import type { Vec3 } from "../../domain/sceneAuthoring/math";
import type { ViewportTool, ViewportWorkspace, CameraVizState } from "../../state/editorStore";
import type { CameraKeyframe } from "../../domain/graph/cameraPath";
import { EULER_ORDER } from "../../domain/shot/euler";
import type { SceneObject } from "../../domain/worlds/sceneObjects";
import { quaternionToAxisAngle } from "../../domain/utils/quaternion";
import type { JointTarget } from "../../domain/performance/poseTrack";
import { smplxJointForRigPart } from "../../domain/performance/rigJoints";
import { JointPickPriority } from "../../presentation/pose/pickPriority";
import type { LiveFaceFrame } from "../../presentation/scene/faceRig";
import { bindViewportActorMotion, type ViewportActorMotion } from "../../presentation/viewport/actorMotionBinding";
import { ConditionBodyMesh } from "../../presentation/viewport/conditionBodyMesh";
import { StillRenderer } from "../../infrastructure/renderers/stillRenderer";
import { readGlbRig, type GlbRigRead } from "./readSkinnedMesh";
import { bodyLength, mannequin, standing, type Joints } from "../../domain/render/conditionBody";
import { ConditionPassRenderer, instanceColor, type ConditionBounds, type ConditionFrame, type ConditionInstance } from "../../domain/render/conditionPasses";
import { poseFrame } from "../../domain/render/poseKeypoints";
import type { ProxyDetail } from "../../domain/shot/types";

export type ConditionCaptureSession = {
  /** `detail` is what an actor was rendered at: `high` when its rig cannot carry the stand-in body it was asked for. */
  instances: ReadonlyArray<Pick<ConditionInstance, "persistentId" | "role"> & { detail?: ProxyDetail }>;
  bounds: ConditionBounds;
  /**
   * Renders the shot camera's view through `intrinsics`, pixels at the session size.
   * Undefined until the viewport shows shot-local `time`.
   */
  frame(time: number, intrinsics: { fx: number; fy: number; cx: number; cy: number }): ConditionFrame | undefined;
  dispose(): void;
};
export type OpenConditionCapture = (input: { width: number; height: number; detail: (persistentId: string) => ProxyDetail }) => ConditionCaptureSession;

/** Looks at the open world without moving the view or the shot. */
export type WorldProbe = {
  /** The shot at shot-local `time` through another camera, as a JPEG data URL. Undefined until the viewport shows that time. */
  still(time: number, camera: Pick<StageCameraPose, "position" | "quaternion" | "projection">, size: readonly [number, number]): string | undefined;
  /** Metres from a point to the world's nearest surface along a direction, at most `upTo`. */
  clear(from: Vec3, direction: Vec3, upTo: number): number;
};

export interface StageObjectTransform {
  id: string;
  kind: "actor" | "prop" | "light";
  position: [number, number, number];
  rotation: [number, number, number];
  scale?: [number, number, number];
}

export interface StageCameraPose {
  position: [number, number, number];
  rotation: [number, number, number];
  /** Stored camera orientation. Wins over `rotation` so the Euler order cannot change the shot. */
  quaternion?: [number, number, number, number];
  focalLength: number;
  projection?: { width: number; height: number; fx: number; fy: number; cx: number; cy: number };
}

const updateCameraProjection = (camera: THREE.PerspectiveCamera, projection?: StageCameraPose["projection"]) => {
  camera.updateProjectionMatrix();
  if (!projection) return;
  const { width, height, fx, fy, cx, cy } = projection;
  const matrix = camera.projectionMatrix.elements;
  matrix[0] = 2 * fx / width;
  matrix[5] = 2 * fy / height;
  matrix[8] = 1 - 2 * cx / width;
  matrix[9] = 2 * cy / height - 1;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
};

export interface ViewportSelection {
  id: string;
  kind: "actor" | "prop" | "light" | "camera";
  layer: "clip";
  position: [number, number, number];
  rotation: [number, number, number];
}

interface CameraDrag {
  mode: "rotate" | "translate" | "both";
  handle: "ring-x" | "ring-y" | "ring-z" | "axis-x" | "axis-y" | "axis-z" | "center";
  startX: number;
  startY: number;
  startPosition: THREE.Vector3;
  startRotation: THREE.Euler;
}

interface StageSceneApi {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  orbit: OrbitControls;
  transform: TransformControls;
  /** Moves the target of the hand or foot constraint selected on the Kimodo timeline. */
  kimodoTransform: TransformControls;
  renderer: THREE.WebGLRenderer;
  objects: Map<string, THREE.Object3D>;
  objectKinds: Map<string, "actor" | "prop" | "light" | "camera">;
  actorBindings: Map<string, ReturnType<typeof bindViewportActorMotion>>;
  worldRoot: THREE.Object3D | null;
  shotCamera: THREE.Object3D;
  shotBody: THREE.Object3D;
  helperCam: THREE.PerspectiveCamera;
  frustumHelper: THREE.CameraHelper;
  pathLine: THREE.Line;
  lookAtLine: THREE.Line;
  playheadMarker: THREE.Mesh;
  keyframeGroup: THREE.Group;
  kimodoGroup: THREE.Group;
  stageFloor: THREE.Object3D;
  grid: THREE.Object3D;
  dragging: boolean;
  keyLight: THREE.DirectionalLight;
  jointGroup: THREE.Group | null;
  cameraGizmo: THREE.Group;
  cameraDrag: CameraDrag | null;
}

interface StageViewportProps {
  sceneObjects?: SceneObject[];
  actorMotion?: ReadonlyMap<string, ViewportActorMotion>;
  /** Expressions from the shot's face tracks at the current frame, by subject. The webcam overrides its subject's. */
  actorFaces?: ReadonlyMap<string, LiveFaceFrame>;
  liveFace?: RefObject<LiveFaceFrame | null>;
  onActorSupport?: (id: string, support: { body: boolean; face: boolean } | null) => void;
  selectedId?: string;
  showCameraPreview?: boolean;
  readOnly?: boolean;
  lighting?: { intensity: number; color: string };
  world?: WorldAsset;
  worldName?: string;
  previewPlan: ViewportRepresentationPlan;
  fallbackImageUri?: string;
  overlays: Record<OverlayKind, boolean>;
  tool: ViewportTool;
  workspace: ViewportWorkspace;
  outputAspect: number;
  outputAspectLabel?: string;
  cameraViz: CameraVizState;
  cameraPose?: StageCameraPose;
  cameraLocked?: boolean;
  objectTransforms?: StageObjectTransform[];
  keyframes?: CameraKeyframe[];
  pathSamples?: Array<[number, number, number]>;
  /** RGB 0..1, one color per path sample. Loss intervals use a different tint. */
  pathColors?: Array<[number, number, number]>;
  lookAtTargetId?: string;
  fovDegrees?: number;
  playheadFrame?: number;
  onTransformCommit?: (payload: {
    worldElementId: string;
    kind: "actor" | "prop" | "light" | "camera";
    position: [number, number, number];
    rotation: [number, number, number];
    scale?: [number, number, number];
  }) => void;
  onJointRotateCommit?: (payload: {
    actorElementId: string;
    target: JointTarget;
    axisAngle: [number, number, number];
    frame: number;
  }) => void;
  onSelectionChange?: (selection: ViewportSelection | undefined) => void;
  onLoadStateChange?: (state: ViewportLoadState, message?: string) => void;
  /** Rigged glTF actor. Empty when the file has no SkinnedMesh. */
  onRiggedModelLoaded?: (payload: GlbRigRead & { objectId: string }) => void;
  /** Unmapped bones. Shown as warnings, not load errors. */
  rigWarnings?: readonly string[];
  onCapturePose?: (payload: { camera: StageCameraPose; objects: StageObjectTransform[] }) => void;
  onLiveCameraPose?: (camera: StageCameraPose) => void;
  captureSignal?: number;
  focusSignal?: number;
  resetSignal?: number;
  /**
   * Kimodo waypoints, pose constraints and the generated root path of the actor being directed, in shot metres.
   * A full-body constraint marks its hips; a hand or foot constraint marks its effector's target.
   */
  kimodoOverlay?: {
    waypoints: ReadonlyArray<{ frame: number; position: Vec3 }>;
    constraints: ReadonlyArray<{ label: string; position: Vec3; effector: boolean; selected: boolean }>;
    path: readonly Vec3[];
  };
  /** Set while a hand or foot constraint is selected: a translate gizmo on its sphere reports where it is dropped. */
  onKimodoTarget?: (position: Vec3) => void;
  /** Set while placing waypoints: a click on the ground reports its point instead of selecting. */
  onGroundPick?: (point: Vec3) => void;
  /** The pose of an actor steered live, read every animation frame without re-rendering the panel. */
  liveMotion?: RefObject<{ subjectId: string; pose: ViewportActorMotion } | null>;
  /** Filled while the viewport is mounted. Opens a condition render of the shot camera's view. */
  conditionCapture?: { current: OpenConditionCapture | null };
  /** Filled while the viewport is mounted. */
  worldProbe?: { current: WorldProbe | null };
  /** The shot has no camera and nobody places one by hand here, so the camera to drag is not drawn. */
  withoutCamera?: boolean;
}

const disposeObject = (object: THREE.Object3D) => object.traverse((child) => {
  if (child instanceof THREE.Mesh) {
    child.geometry.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach((material) => material.dispose());
  }
});

const resolveMediaUri = (uri: string): string =>
  uri.startsWith("data:") || uri.startsWith("blob:") || uri.startsWith("http") || uri.startsWith("/")
    ? uri
    : `/${uri}`;

type FlyKeys = {
  w: boolean;
  a: boolean;
  s: boolean;
  d: boolean;
  q: boolean;
  e: boolean;
  shift: boolean;
  yawL: boolean;
  yawR: boolean;
  pitchU: boolean;
  pitchD: boolean;
  rollL: boolean;
  rollR: boolean;
};

const emptyFlyKeys = (): FlyKeys => ({
  w: false,
  a: false,
  s: false,
  d: false,
  q: false,
  e: false,
  shift: false,
  yawL: false,
  yawR: false,
  pitchU: false,
  pitchD: false,
  rollL: false,
  rollR: false,
});

const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

const applyRecordFly = (camera: THREE.PerspectiveCamera, keys: FlyKeys, delta: number): boolean => {
  const moving =
    keys.w ||
    keys.a ||
    keys.s ||
    keys.d ||
    keys.q ||
    keys.e ||
    keys.yawL ||
    keys.yawR ||
    keys.pitchU ||
    keys.pitchD ||
    keys.rollL ||
    keys.rollR;
  if (!moving) {
    return false;
  }
  const speed = (keys.shift ? 6.5 : 2.6) * delta;
  const forward = new THREE.Vector3();
  camera.getWorldDirection(forward);
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  right.y = 0;
  if (right.lengthSq() > 1e-6) {
    right.normalize();
  } else {
    right.set(1, 0, 0);
  }
  const worldUp = new THREE.Vector3(0, 1, 0);
  if (keys.w) camera.position.addScaledVector(forward, speed);
  if (keys.s) camera.position.addScaledVector(forward, -speed);
  if (keys.d) camera.position.addScaledVector(right, speed);
  if (keys.a) camera.position.addScaledVector(right, -speed);
  if (keys.e) camera.position.addScaledVector(worldUp, speed);
  if (keys.q) camera.position.addScaledVector(worldUp, -speed);
  // constant-velocity rotations
  const rot = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
  const rotSpeed = 1.6 * delta; // rad/sec
  if (keys.yawL) rot.y += rotSpeed;
  if (keys.yawR) rot.y -= rotSpeed;
  if (keys.pitchU) rot.x += rotSpeed;
  if (keys.pitchD) rot.x -= rotSpeed;
  if (keys.rollL) rot.z -= rotSpeed * 0.8;
  if (keys.rollR) rot.z += rotSpeed * 0.8;
  if (keys.yawL || keys.yawR || keys.pitchU || keys.pitchD || keys.rollL || keys.rollR) {
    rot.x = Math.max(-Math.PI / 2 + 0.04, Math.min(Math.PI / 2 - 0.04, rot.x));
    camera.quaternion.setFromEuler(rot);
  }
  return true;
};

const cameraGizmoHandle = (object: THREE.Object3D | undefined): CameraDrag["handle"] | undefined => {
  let current = object;
  while (current) {
    const name = current.name;
    if (name.includes("ring-x")) return "ring-x";
    if (name.includes("ring-y")) return "ring-y";
    if (name.includes("ring-z")) return "ring-z";
    if (name.includes("axis-x")) return "axis-x";
    if (name.includes("axis-y")) return "axis-y";
    if (name.includes("axis-z")) return "axis-z";
    if (name === "center" || name.endsWith("center")) return "center";
    if (name === "camera-gizmo") return undefined;
    current = current.parent ?? undefined;
  }
  return undefined;
};

const applyRecordLook = (camera: THREE.PerspectiveCamera, dx: number, dy: number): void => {
  const euler = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
  euler.y -= dx * 0.0022;
  euler.x -= dy * 0.0022;
  euler.x = Math.max(-Math.PI / 2 + 0.04, Math.min(Math.PI / 2 - 0.04, euler.x));
  camera.quaternion.setFromEuler(euler);
};

export const StageViewport = ({
  sceneObjects = [], selectedId, showCameraPreview = false, readOnly = false,
  actorMotion,
  actorFaces,
  liveFace,
  onActorSupport,
  lighting = { intensity: 1.2, color: "#ffffff" },
  world,
  worldName,
  previewPlan,
  fallbackImageUri,
  overlays,
  tool,
  workspace,
  outputAspect = 16 / 9,
  outputAspectLabel = "16:9",
  cameraViz = {
    frustum: true,
    path: true,
    lookAtLine: true,
    keyframeMarkers: true,
  },
  cameraPose,
  cameraLocked = false,
  objectTransforms = [],
  keyframes = [],
  pathSamples = [],
  pathColors,
  lookAtTargetId,
  fovDegrees = 50,
  playheadFrame = 0,
  onTransformCommit,
  onJointRotateCommit,
  onSelectionChange,
  onLoadStateChange,
  onRiggedModelLoaded,
  rigWarnings = [],
  onCapturePose,
  onLiveCameraPose,
  captureSignal = 0,
  focusSignal = 0,
  resetSignal = 0,
  kimodoOverlay,
  onKimodoTarget,
  onGroundPick,
  liveMotion,
  conditionCapture,
  worldProbe,
  withoutCamera,
}: StageViewportProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef(showCameraPreview);
  const readOnlyRef = useRef(readOnly);
  previewRef.current = showCameraPreview;
  readOnlyRef.current = readOnly;
  const lastCaptureRef = useRef(0);
  const onTransformCommitRef = useRef(onTransformCommit);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onLoadStateChangeRef = useRef(onLoadStateChange);
  const onRiggedModelLoadedRef = useRef(onRiggedModelLoaded);
  const onCapturePoseRef = useRef(onCapturePose);
  const onJointRotateCommitRef = useRef(onJointRotateCommit);
  const onLiveCameraPoseRef = useRef(onLiveCameraPose);
  const actorMotionRef = useRef(actorMotion);
  const actorFacesRef = useRef(actorFaces);
  const liveFaceRef = useRef(liveFace);
  const onActorSupportRef = useRef(onActorSupport);
  const cameraLockedRef = useRef(cameraLocked);
  const groundPickRef = useRef(onGroundPick);
  groundPickRef.current = onGroundPick;
  const kimodoTargetRef = useRef(onKimodoTarget);
  kimodoTargetRef.current = onKimodoTarget;
  const liveMotionRef = useRef(liveMotion);
  liveMotionRef.current = liveMotion;
  onTransformCommitRef.current = onTransformCommit;
  onSelectionChangeRef.current = onSelectionChange;
  onLoadStateChangeRef.current = onLoadStateChange;
  onRiggedModelLoadedRef.current = onRiggedModelLoaded;
  onCapturePoseRef.current = onCapturePose;
  onJointRotateCommitRef.current = onJointRotateCommit;
  onLiveCameraPoseRef.current = onLiveCameraPose;
  actorMotionRef.current = actorMotion;
  actorFacesRef.current = actorFaces;
  liveFaceRef.current = liveFace;
  onActorSupportRef.current = onActorSupport;
  cameraLockedRef.current = cameraLocked;
  const workspaceRef = useRef(workspace);
  const toolRef = useRef(tool);
  const outputAspectRef = useRef(outputAspect);
  const shotProjectionRef = useRef(cameraPose?.projection);
  const flyKeysRef = useRef<FlyKeys>(emptyFlyKeys());
  const liveOverrideRef = useRef(false);
  const lastPlayheadRef = useRef(playheadFrame);
  const lookingRef = useRef(false);
  const buildViewRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const [showingImageProxy, setShowingImageProxy] = useState(false);
  workspaceRef.current = workspace;
  toolRef.current = tool;
  outputAspectRef.current = outputAspect;
  shotProjectionRef.current = cameraPose?.projection;

  const recording = workspace === "record";
  const sceneApiRef = useRef<StageSceneApi | null>(null);
  const loadTokenRef = useRef(0);
  const [hud, setHud] = useState(worldName ?? "No world");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const width = container.clientWidth;
    const height = container.clientHeight || 320;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0e14);

    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 100);
    camera.position.set(2.5, 1.8, 3.2);
    camera.lookAt(0, 0.6, 0);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.domElement.setAttribute("aria-label", tr("편집 가능한 3D 샷", "Editable 3D shot"));
    container.appendChild(renderer.domElement);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.target.set(0, 0.6, 0);

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setMode("translate");
    scene.add(transform.getHelper());
    const kimodoTransform = new TransformControls(camera, renderer.domElement);
    kimodoTransform.setMode("translate");
    scene.add(kimodoTransform.getHelper());

    scene.add(new THREE.AmbientLight(0xffffff, 0.45));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(3, 5, 2);
    scene.add(keyLight);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(12, 12),
      new THREE.MeshStandardMaterial({ color: 0x151b24 }),
    );
    floor.rotation.x = -Math.PI / 2;
    const grid = new THREE.GridHelper(12, 24, 0x46504e, 0x232a2c);
    scene.add(floor);
    scene.add(grid);

    const shotCamera = new THREE.Group();
    shotCamera.name = "shot-camera";
    shotCamera.rotation.order = EULER_ORDER;
    shotCamera.position.set(2.5, 1.8, 3.2);
    const shotBody = new THREE.Mesh(
      new THREE.ConeGeometry(0.12, 0.28, 12),
      new THREE.MeshStandardMaterial({ color: 0x79c0ff }),
    );
    shotBody.rotation.x = Math.PI / 2;
    shotCamera.add(shotBody);
    const helperCam = new THREE.PerspectiveCamera(50, outputAspect, 0.12, 100);
    shotCamera.add(helperCam);
    scene.add(shotCamera);
    const frustumHelper = new THREE.CameraHelper(helperCam);
    scene.add(frustumHelper);
    const pathLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x79c0ff }),
    );
    scene.add(pathLine);
    const lookAtLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xffa657 }),
    );
    scene.add(lookAtLine);
    const playheadMarker = new THREE.Mesh(
      new THREE.SphereGeometry(0.08, 12, 12),
      new THREE.MeshStandardMaterial({ color: 0xff7b72, emissive: 0x4d1f1c }),
    );
    scene.add(playheadMarker);

    const keyframeGroup = new THREE.Group();
    scene.add(keyframeGroup);
    const kimodoGroup = new THREE.Group();
    scene.add(kimodoGroup);

    const objects = new Map<string, THREE.Object3D>([["shot-camera", shotCamera]]);
    const objectKinds = new Map<string, "actor" | "prop" | "light" | "camera">([["shot-camera", "camera"]]);

    // Camera gizmo (rings + axes + center)
    const cameraGizmo = new THREE.Group();
    cameraGizmo.name = "camera-gizmo";
    const ringMatX = new THREE.MeshBasicMaterial({ color: 0xff7b72, transparent: true, opacity: 0.8, depthTest: false });
    const ringMatY = new THREE.MeshBasicMaterial({ color: 0x79c0ff, transparent: true, opacity: 0.8, depthTest: false });
    const ringMatZ = new THREE.MeshBasicMaterial({ color: 0xffa657, transparent: true, opacity: 0.8, depthTest: false });
    const makeRing = (name: string, axis: "x" | "y" | "z", mat: THREE.Material) => {
      const geom = new THREE.TorusGeometry(0.36, 0.005, 8, 64);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = name;
      if (axis === "x") mesh.rotation.y = Math.PI / 2;
      if (axis === "y") mesh.rotation.x = Math.PI / 2;
      // z ring stays in XY plane
      mesh.renderOrder = 2;
      return mesh;
    };
    cameraGizmo.add(makeRing("ring-x", "x", ringMatX));
    cameraGizmo.add(makeRing("ring-y", "y", ringMatY));
    cameraGizmo.add(makeRing("ring-z", "z", ringMatZ));
    const axisMatX = new THREE.MeshBasicMaterial({ color: 0xff7b72, depthTest: false });
    const axisMatY = new THREE.MeshBasicMaterial({ color: 0x79c0ff, depthTest: false });
    const axisMatZ = new THREE.MeshBasicMaterial({ color: 0xffa657, depthTest: false });
    const makeAxis = (name: string, axis: "x" | "y" | "z", mat: THREE.Material) => {
      const group = new THREE.Group();
      group.name = name;
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.42, 6), mat);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.06, 10), mat);
      cyl.position.z = 0.21;
      cone.position.z = 0.42;
      group.add(cyl);
      group.add(cone);
      if (axis === "x") group.rotation.y = -Math.PI / 2;
      if (axis === "y") group.rotation.x = Math.PI / 2;
      group.renderOrder = 2;
      return group;
    };
    cameraGizmo.add(makeAxis("axis-x", "x", axisMatX));
    cameraGizmo.add(makeAxis("axis-y", "y", axisMatY));
    cameraGizmo.add(makeAxis("axis-z", "z", axisMatZ));
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0.25, transparent: true, depthTest: false }));
    center.name = "center";
    center.renderOrder = 2;
    cameraGizmo.add(center);
    shotCamera.add(cameraGizmo);

    const api: StageSceneApi = {
      scene,
      camera,
      orbit,
      transform,
      kimodoTransform,
      renderer,
      objects,
      objectKinds,
      actorBindings: new Map(),
      worldRoot: null,
      shotCamera,
      shotBody,
      helperCam,
      frustumHelper,
      pathLine,
      lookAtLine,
      playheadMarker,
      keyframeGroup,
      kimodoGroup,
      stageFloor: floor,
      grid,
      dragging: false,
      keyLight,
      jointGroup: null,
      cameraGizmo,
      cameraDrag: null,
    };
    sceneApiRef.current = api;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    // While waypoints are being placed, a click (not an orbit drag) lands on the ground plane.
    const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    let groundPress: { x: number; y: number } | null = null;
    const pressGround = (event: PointerEvent) => {
      groundPress = groundPickRef.current && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    };
    const releaseGround = (event: PointerEvent) => {
      const onPick = groundPickRef.current;
      const press = groundPress;
      groundPress = null;
      if (!onPick || !press || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.ray.intersectPlane(ground, new THREE.Vector3());
      if (hit) onPick([hit.x, 0, hit.z]);
    };
    renderer.domElement.addEventListener("pointerdown", pressGround);
    renderer.domElement.addEventListener("pointerup", releaseGround);

    const pickObject = (event: PointerEvent) => {
      if (groundPickRef.current || readOnlyRef.current || api.dragging || workspaceRef.current === "record" || toolRef.current === "navigate" || event.button !== 0) {
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const gizmoHits = raycaster.intersectObjects(api.cameraGizmo.children, true);
      const gizmoHit = gizmoHits.find((hit) => cameraGizmoHandle(hit.object));
      const handleName = cameraGizmoHandle(gizmoHit?.object);
      const jointChildren = api.jointGroup?.children ?? [];
      const jointHits = jointChildren.length > 0 ? raycaster.intersectObjects(jointChildren, true) : [];
      const objectPickables = Array.from(objects.values()).filter((object) => object.visible && !object.userData.locked);
      const objectHits = raycaster.intersectObjects(objectPickables, true);
      const winner = JointPickPriority.winner({
        cameraGizmoDistance: handleName ? gizmoHit?.distance : undefined,
        jointDistance: jointHits[0]?.distance,
        objectDistance: objectHits[0]?.distance,
        workspace: workspaceRef.current,
        tool: toolRef.current,
      });
      if (winner === "camera-gizmo" && handleName) {
        api.dragging = true;
        api.orbit.enabled = false;
        const mode: CameraDrag["mode"] =
          event.shiftKey ? "both" : handleName.startsWith("ring-") ? "rotate" : "translate";
        api.cameraDrag = {
          mode,
          handle: handleName,
          startX: event.clientX,
          startY: event.clientY,
          startPosition: api.shotCamera.position.clone(),
          startRotation: new THREE.Euler().setFromQuaternion(api.shotCamera.quaternion, EULER_ORDER),
        };
        return;
      }
      if (winner === "joint") {
        let picked: THREE.Object3D | undefined = jointHits[0]?.object;
        while (picked && !picked.userData?.joint && picked.parent) {
          picked = picked.parent;
        }
        if (!picked?.userData?.joint) {
          return;
        }
        transform.attach(picked);
        const actorId = String(picked.userData.actorElementId ?? "");
        if (actorId) {
          onSelectionChangeRef.current?.({
            id: actorId,
            kind: "actor",
            layer: "clip",
            position: [0, 0, 0],
            rotation: [0, 0, 0],
          });
        }
        return;
      }
      const raw = objectHits[0]?.object;
      if (!raw || winner !== "object") {
        return;
      }
      let picked: THREE.Object3D | undefined = raw;
      while (picked && !objects.has(picked.name) && picked.parent) {
        picked = picked.parent;
      }
      if (!picked || !objects.has(picked.name) || picked.userData.locked) {
        return;
      }
      transform.attach(picked);
      const id = picked.name;
      const kind = objectKinds.get(id);
      if (kind) {
        onSelectionChangeRef.current?.({
          id,
          kind,
          layer: "clip",
          position: [picked.position.x, picked.position.y, picked.position.z],
          rotation: [picked.rotation.x, picked.rotation.y, picked.rotation.z],
        });
      }
    };

    transform.addEventListener("dragging-changed", (event) => {
      api.dragging = Boolean(event.value);
      api.orbit.enabled =
        !api.dragging && workspaceRef.current === "build" && toolRef.current === "navigate";
      if (!api.dragging) {
        const attached = transform.object;
        if (!attached) {
          return;
        }
        if (attached.userData?.joint && onJointRotateCommitRef.current) {
          const q = attached.quaternion;
          const axisAngle = quaternionToAxisAngle([q.x, q.y, q.z, q.w]);
          const actorElementId = String(attached.userData.actorElementId ?? "");
          const target = JointPickPriority.readJointTarget(attached.userData.target);
          if (actorElementId && target) {
            onJointRotateCommitRef.current({
              actorElementId,
              target,
              axisAngle,
              frame: lastPlayheadRef.current ?? 0,
            });
          }
        } else if (onTransformCommitRef.current) {
          const id = attached.name;
          const kind = objectKinds.get(id);
          if (!kind) {
            return;
          }
          if (kind === "camera" && workspaceRef.current !== "build") {
            return;
          }
          onTransformCommitRef.current({
            worldElementId: id,
            kind,
            position: [attached.position.x, attached.position.y, attached.position.z],
            rotation: [attached.rotation.x, attached.rotation.y, attached.rotation.z],
            scale: [attached.scale.x, attached.scale.y, attached.scale.z],
          });
        }
      }
    });
    renderer.domElement.addEventListener("pointerdown", pickObject);
    kimodoTransform.addEventListener("dragging-changed", (event) => {
      api.dragging = Boolean(event.value);
      api.orbit.enabled = !api.dragging && workspaceRef.current === "build" && toolRef.current === "navigate";
      const target = kimodoTransform.object;
      if (!api.dragging && target) kimodoTargetRef.current?.([target.position.x, target.position.y, target.position.z]);
    });
    const onPointerMoveGizmo = (event: PointerEvent) => {
      if (!api.cameraDrag || workspaceRef.current !== "build") return;
      const dx = event.clientX - api.cameraDrag.startX;
      const dy = event.clientY - api.cameraDrag.startY;
      const rot = new THREE.Euler().copy(api.cameraDrag.startRotation);
      const pos = new THREE.Vector3().copy(api.cameraDrag.startPosition);
      const rotScale = 0.005;
      const moveScale = 0.003;
      const handle = api.cameraDrag.handle;
      if (api.cameraDrag.mode === "rotate" || api.cameraDrag.mode === "both") {
        if (handle === "ring-x") rot.x += dy * rotScale;
        if (handle === "ring-y") rot.y += dx * rotScale;
        if (handle === "ring-z") rot.z += dx * rotScale;
      }
      if (api.cameraDrag.mode === "translate" || api.cameraDrag.mode === "both") {
        if (handle === "axis-x") pos.x += dx * moveScale;
        if (handle === "axis-y") pos.y -= dy * moveScale;
        if (handle === "axis-z") pos.z -= dy * moveScale;
        if (handle === "center" || api.cameraDrag.mode === "both") {
          pos.x += dx * moveScale * 0.6;
          pos.y -= dy * moveScale * 0.6;
        }
      }
      api.shotCamera.position.copy(pos);
      api.shotCamera.rotation.copy(rot);
      api.shotCamera.updateMatrixWorld(true);
    };
    const onPointerUpGizmo = (event: PointerEvent) => {
      if (!api.cameraDrag) return;
      const drag = api.cameraDrag;
      api.cameraDrag = null;
      api.dragging = false;
      api.orbit.enabled = toolRef.current === "navigate" && workspaceRef.current === "build";
      if (!onTransformCommitRef.current) return;
      const attached = api.shotCamera;
      onTransformCommitRef.current({
        worldElementId: "shot-camera",
        kind: "camera",
        position: [attached.position.x, attached.position.y, attached.position.z],
        rotation: [attached.rotation.x, attached.rotation.y, attached.rotation.z],
        scale: [attached.scale.x, attached.scale.y, attached.scale.z],
      });
    };
    renderer.domElement.addEventListener("pointermove", onPointerMoveGizmo);
    renderer.domElement.addEventListener("pointerup", onPointerUpGizmo);

    const setFlyKey = (event: KeyboardEvent, pressed: boolean) => {
      // Keyup always clears so stuck look/move cannot happen after focus changes.
      if (pressed && (isTypingTarget(event.target) || workspaceRef.current !== "record" || cameraLockedRef.current)) {
        return;
      }
      const key = event.key.toLowerCase();
      const fly = flyKeysRef.current;
      if (key === "w") fly.w = pressed;
      else if (key === "a") fly.a = pressed;
      else if (key === "s") fly.s = pressed;
      else if (key === "d") fly.d = pressed;
      else if (key === "q") fly.q = pressed;
      else if (key === "e") fly.e = pressed;
      else if (key === "shift") fly.shift = pressed;
      else if (key === "arrowleft") fly.yawL = pressed;
      else if (key === "arrowright") fly.yawR = pressed;
      else if (key === "arrowup") fly.pitchU = pressed;
      else if (key === "arrowdown") fly.pitchD = pressed;
      else if (key === "z" || key === ",") fly.rollL = pressed;
      else if (key === "x" || key === ".") fly.rollR = pressed;
      else return;
      if (pressed) event.preventDefault();
    };
    const onKeyDown = (event: KeyboardEvent) => setFlyKey(event, true);
    const onKeyUp = (event: KeyboardEvent) => setFlyKey(event, false);
    const onBlur = () => {
      flyKeysRef.current = emptyFlyKeys();
      lookingRef.current = false;
    };
    const onContextMenu = (event: Event) => {
      if (workspaceRef.current === "record" && !cameraLockedRef.current) {
        event.preventDefault();
      }
    };
    const onPointerDownLook = (event: PointerEvent) => {
      if (workspaceRef.current !== "record" || cameraLockedRef.current || event.button !== 2) {
        return;
      }
      lookingRef.current = true;
      renderer.domElement.setPointerCapture(event.pointerId);
    };
    const onPointerUpLook = (event: PointerEvent) => {
      if (event.button === 2) {
        lookingRef.current = false;
      }
    };
    const onPointerMoveLook = (event: PointerEvent) => {
      if (!lookingRef.current || workspaceRef.current !== "record" || cameraLockedRef.current) {
        return;
      }
      applyRecordLook(camera, event.movementX, event.movementY);
      liveOverrideRef.current = true;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    renderer.domElement.addEventListener("contextmenu", onContextMenu);
    renderer.domElement.addEventListener("pointerdown", onPointerDownLook);
    renderer.domElement.addEventListener("pointerup", onPointerUpLook);
    renderer.domElement.addEventListener("pointermove", onPointerMoveLook);

    const shotHelpers = () => [shotBody, frustumHelper, pathLine, lookAtLine, playheadMarker, keyframeGroup, kimodoGroup, transform.getHelper(),
      kimodoTransform.getHelper(), grid,
      ...Array.from(objects.values()).filter((object) => object.userData.marker)];
    const openConditionCapture: OpenConditionCapture = ({ width, height, detail }) => {
      const subjects = [...objects.entries()]
        .filter(([id, object]) => object.visible && !object.userData.marker && objectKinds.get(id) !== "camera")
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([id, root]): ConditionInstance => ({ persistentId: id, role: objectKinds.get(id) === "actor" ? "actor" : "object", root }));
      const placed: ConditionInstance[] = [{ persistentId: "room", role: "room", root: api.worldRoot ?? floor }, ...subjects];
      const passes = new ConditionPassRenderer(renderer, width, height);
      const bounds = ConditionPassRenderer.bounds(placed);
      const point = new THREE.Vector3();
      const frameMatrix = new THREE.Matrix4();
      /** The stand-in body of an actor below detail `high`, or undefined when the rig lacks the joints it is built on. */
      const standIn = (wanted: ProxyDetail, persistentId: string, placement: THREE.Object3D, joint: Joints) => {
        const binding = api.actorBindings.get(persistentId);
        if (wanted === "high" || !binding) return undefined;
        const rest: Joints = (name) => binding.restJoints.get(name)?.toArray();
        const size = bodyLength(rest);
        if (size === undefined) return undefined;
        const stood = standing(rest);
        const mesh = new ConditionBodyMesh();
        mesh.group.visible = false;
        scene.add(mesh.group);
        return {
          mesh,
          pose: () => {
            binding.root.updateWorldMatrix(true, false);
            frameMatrix.copy(binding.root.matrixWorld);
            const length = size * point.setFromMatrixScale(frameMatrix).y;
            if (wanted === "mid") {
              mesh.set(mannequin(joint, length));
              return;
            }
            // The low body stands on the actor's floor: the root's rise and fall belongs to the joints it does not carry.
            frameMatrix.elements[13] = placement.getWorldPosition(point).y;
            mesh.set(mannequin((name) => {
              const local = stood(name);
              return local && point.fromArray(local).applyMatrix4(frameMatrix).toArray();
            }, length));
          },
        };
      };
      const actors = placed.flatMap((instance, index) => {
        if (instance.role !== "actor") return [];
        // Joints come from the rig's own bones by SOMA name, so fingertips and eyes are there too.
        const bones = new Map<string, THREE.Bone>();
        instance.root.traverse((node) => {
          if (node instanceof THREE.Bone) bones.set(node.name.replace(/^mixamorig\d*:?/, ""), node);
        });
        const joint: Joints = (name) => bones.get(name)?.getWorldPosition(point).toArray();
        const wanted = detail(instance.persistentId);
        const body = standIn(wanted, instance.persistentId, instance.root, joint);
        return [{ persistentId: instance.persistentId, color: instanceColor(index + 1), joint, detail: body ? wanted : "high", placement: instance.root, body }];
      });
      const bodies = actors.flatMap(({ placement, body }) => (body ? [{ ...body, placement }] : []));
      const instances = placed.map((instance) => ({ ...instance, root: bodies.find((body) => body.placement === instance.root)?.mesh.group ?? instance.root }));
      return {
        instances: placed.map(({ persistentId, role }) => ({ persistentId, role, detail: actors.find((actor) => actor.persistentId === persistentId)?.detail })),
        bounds,
        frame: (time, intrinsics) => {
          if (lastPlayheadRef.current !== time) return undefined;
          // The bundle carries neutral faces at every detail. Expressions travel in the performance stream.
          for (const [id, binding] of api.actorBindings) binding.update(id, actorMotionRef.current?.get(id), null);
          const hidden = [...shotHelpers(), cameraGizmo, ...(api.jointGroup ? [api.jointGroup] : []), ...bodies.map((body) => body.placement)];
          updateCameraProjection(helperCam, { width, height, ...intrinsics });
          for (const body of bodies) {
            body.pose();
            body.mesh.group.visible = true;
          }
          try {
            const rendered = passes.render({ scene, camera: helperCam, instances, hidden, bounds });
            const { people, pose, poseVisible } = poseFrame({
              width, height, camera: rendered.camera, depth: rendered.channels.depth, instance: rendered.channels.instance,
              actors,
            });
            return { channels: { ...rendered.channels, pose, pose_visible: poseVisible }, camera: rendered.camera, people };
          } finally {
            for (const body of bodies) body.mesh.group.visible = false;
            updateCameraProjection(helperCam, shotProjectionRef.current);
          }
        },
        dispose: () => {
          passes.dispose();
          for (const body of bodies) body.mesh.dispose();
        },
      };
    };
    if (conditionCapture) conditionCapture.current = openConditionCapture;

    const stills = new StillRenderer(renderer);
    const probeCamera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, camera.far);
    const probeRay = new THREE.Raycaster();
    if (worldProbe) {
      worldProbe.current = {
        still: (time, pose, size) => {
          if (lastPlayheadRef.current !== time) return undefined;
          for (const [id, binding] of api.actorBindings) binding.update(id, actorMotionRef.current?.get(id), actorFacesRef.current?.get(id) ?? null);
          probeCamera.position.fromArray(pose.position);
          probeCamera.quaternion.fromArray(pose.quaternion ?? [0, 0, 0, 1]);
          updateCameraProjection(probeCamera, pose.projection);
          const shown = [...shotHelpers(), cameraGizmo, ...(api.jointGroup ? [api.jointGroup] : [])].filter((helper) => helper.visible);
          for (const helper of shown) helper.visible = false;
          try {
            return stills.render(scene, probeCamera, size);
          } finally {
            for (const helper of shown) helper.visible = true;
          }
        },
        clear: (from, direction, upTo) => {
          if (!api.worldRoot) return upTo;
          probeRay.set(new THREE.Vector3().fromArray(from), new THREE.Vector3().fromArray(direction).normalize());
          probeRay.far = upTo;
          return probeRay.intersectObject(api.worldRoot, true)[0]?.distance ?? upTo;
        },
      };
    }

    let lastFrame = performance.now();
    let frameId = 0;
    const animate = () => {
      frameId = requestAnimationFrame(animate);
      const now = performance.now();
      const delta = Math.min(0.05, (now - lastFrame) / 1000);
      lastFrame = now;
      if (workspaceRef.current === "record" && !cameraLockedRef.current) {
        const moved = applyRecordFly(camera, flyKeysRef.current, delta);
        if (moved) {
          liveOverrideRef.current = true;
        }
        api.shotCamera.position.copy(camera.position);
        api.shotCamera.quaternion.copy(camera.quaternion);
        api.shotCamera.rotation.order = EULER_ORDER;
        api.shotCamera.rotation.setFromQuaternion(camera.quaternion, EULER_ORDER);
        api.shotCamera.updateMatrixWorld(true);
        if (onLiveCameraPoseRef.current) {
          onLiveCameraPoseRef.current({
            position: [api.shotCamera.position.x, api.shotCamera.position.y, api.shotCamera.position.z],
            rotation: [api.shotCamera.rotation.x, api.shotCamera.rotation.y, api.shotCamera.rotation.z],
            quaternion: [api.shotCamera.quaternion.x, api.shotCamera.quaternion.y, api.shotCamera.quaternion.z, api.shotCamera.quaternion.w],
            focalLength: 35,
          });
        }
      } else if (workspaceRef.current === "build") {
        orbit.update();
      }
      if (!api.dragging) {
        const live = liveFaceRef.current?.current ?? null;
        const steered = liveMotionRef.current?.current;
        for (const [id, binding] of api.actorBindings) {
          const expression = live?.subjectId === id ? live : actorFacesRef.current?.get(id) ?? live;
          binding.update(id, steered?.subjectId === id ? steered.pose : actorMotionRef.current?.get(id), expression);
        }
      }
      const size = renderer.getSize(new THREE.Vector2());
      renderer.setViewport(0, 0, size.x, size.y);
      renderer.setScissorTest(false);
      renderer.render(scene, camera);
      if (previewRef.current && workspaceRef.current === "build") {
        const previewWidth = Math.min(280, size.x * 0.32);
        const previewHeight = previewWidth / outputAspectRef.current;
        const helpers = shotHelpers();
        const visibility = helpers.map((helper) => helper.visible);
        helpers.forEach((helper) => { helper.visible = false; });
        renderer.setViewport(size.x - previewWidth - 16, 16, previewWidth, previewHeight);
        renderer.setScissor(size.x - previewWidth - 16, 16, previewWidth, previewHeight);
        renderer.setScissorTest(true);
        renderer.clearDepth();
        renderer.render(scene, helperCam);
        helpers.forEach((helper, index) => { helper.visible = visibility[index]; });
        renderer.setScissorTest(false);
      }
    };
    animate();

    const handleResize = () => {
      const nextWidth = container.clientWidth;
      const nextHeight = container.clientHeight || 320;
      if (nextWidth < 2 || nextHeight < 2) {
        return;
      }
      camera.aspect =
        workspaceRef.current === "record" ? outputAspectRef.current : nextWidth / nextHeight;
      updateCameraProjection(camera, workspaceRef.current === "record" && !liveOverrideRef.current ? shotProjectionRef.current : undefined);
      renderer.setSize(nextWidth, nextHeight);
    };
    window.addEventListener("resize", handleResize);
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    return () => {
      if (conditionCapture) conditionCapture.current = null;
      if (worldProbe) worldProbe.current = null;
      stills.dispose();
      cancelAnimationFrame(frameId);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointerdown", pickObject);
      renderer.domElement.removeEventListener("pointerdown", pressGround);
      renderer.domElement.removeEventListener("pointerup", releaseGround);
      renderer.domElement.removeEventListener("contextmenu", onContextMenu);
      renderer.domElement.removeEventListener("pointerdown", onPointerDownLook);
      renderer.domElement.removeEventListener("pointerup", onPointerUpLook);
      renderer.domElement.removeEventListener("pointermove", onPointerMoveLook);
      renderer.domElement.removeEventListener("pointermove", onPointerMoveGizmo);
      renderer.domElement.removeEventListener("pointerup", onPointerUpGizmo);
      transform.dispose();
      kimodoTransform.dispose();
      orbit.dispose();
      renderer.dispose();
      container.removeChild(renderer.domElement);
      sceneApiRef.current = null;
    };
  }, []);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    const recording = workspace === "record";
    flyKeysRef.current = emptyFlyKeys();
    lookingRef.current = false;
    if (recording) {
      if (!buildViewRef.current) {
        buildViewRef.current = {
          position: api.camera.position.clone(),
          target: api.orbit.target.clone(),
        };
      }
      liveOverrideRef.current = false;
      api.camera.position.copy(api.shotCamera.position);
      api.camera.quaternion.copy(api.shotCamera.quaternion);
      api.orbit.enabled = false;
      api.transform.detach();
      api.transform.enabled = false;
      return;
    }
    const saved = buildViewRef.current;
    if (saved) {
      api.camera.position.copy(saved.position);
      api.orbit.target.copy(saved.target);
      buildViewRef.current = null;
    }
    liveOverrideRef.current = false;
    const size = api.renderer.getSize(new THREE.Vector2());
    api.camera.aspect = size.x / Math.max(1, size.y);
    api.camera.updateProjectionMatrix();
    const navigate = tool === "navigate";
    api.orbit.enabled = navigate && !api.dragging;
    if (tool === "translate" || tool === "rotate" || tool === "scale") {
      api.transform.setMode(tool === "translate" ? "translate" : tool);
      api.transform.enabled = !readOnly;
    } else if (tool === "select") {
      api.transform.enabled = !readOnly;
    } else {
      api.transform.detach();
      api.transform.enabled = false;
    }
  }, [tool, workspace, readOnly, cameraLocked]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    api.helperCam.aspect = outputAspect;
    updateCameraProjection(api.helperCam, cameraPose?.projection);
    api.frustumHelper.update();
    if (workspace === "record") {
      api.camera.aspect = outputAspect;
      updateCameraProjection(api.camera, liveOverrideRef.current ? undefined : cameraPose?.projection);
    }
  }, [outputAspect, workspace, cameraPose?.projection]);

  // Build pickable joint helpers when an actor is selected
  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) return;
    // Clean up previous
    if (api.jointGroup) {
      api.scene.remove(api.jointGroup);
      api.jointGroup.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      });
      api.jointGroup = null;
    }
    if (!selectedId || workspace === "record") return;
    const selected = api.objects.get(selectedId);
    const kind = api.objectKinds.get(selectedId);
    if (!selected || kind !== "actor") return;
    const group = new THREE.Group();
    group.position.copy(selected.position);
    group.rotation.copy(selected.rotation);
    const JOINTS: Array<{ name: string; target: JointTarget; pos: [number, number, number] }> = [
      { name: smplxJointForRigPart("pelvis"), target: { kind: "global_orient" }, pos: [0, 0.9, 0] },
      { name: "spine", target: { kind: "body", index: 0 }, pos: [0, 1.1, 0] },
      { name: "neck", target: { kind: "body", index: 3 }, pos: [0, 1.45, 0] },
      { name: "jaw", target: { kind: "jaw" }, pos: [0, 1.55, 0.08] },
      { name: "shoulder_l", target: { kind: "body", index: 5 }, pos: [-0.18, 1.38, 0] },
      { name: "shoulder_r", target: { kind: "body", index: 8 }, pos: [0.18, 1.38, 0] },
      { name: "elbow_l", target: { kind: "body", index: 6 }, pos: [-0.45, 1.25, 0] },
      { name: "elbow_r", target: { kind: "body", index: 9 }, pos: [0.45, 1.25, 0] },
      { name: "hip_l", target: { kind: "body", index: 12 }, pos: [-0.12, 0.95, 0] },
      { name: "hip_r", target: { kind: "body", index: 15 }, pos: [0.12, 0.95, 0] },
      { name: "knee_l", target: { kind: "body", index: 13 }, pos: [-0.12, 0.55, 0] },
      { name: "knee_r", target: { kind: "body", index: 16 }, pos: [0.12, 0.55, 0] },
    ];
    JOINTS.forEach((j, i) => {
      const node = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), new THREE.MeshStandardMaterial({ color: 0x6cb6ff }));
      node.position.set(...j.pos);
      node.userData.joint = true;
      node.userData.target = j.target;
      node.userData.actorElementId = selectedId;
      node.name = `joint-${j.name}-${i}`;
      group.add(node);
    });
    api.scene.add(group);
    api.jointGroup = group;
  }, [selectedId, sceneObjects, workspace]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    for (const [id, object] of api.objects) {
      if (id === "shot-camera") {
        continue;
      }
      const element = world?.elements.find((item) => item.id === id);
      const overlay = element ? overlayKindForElement(element.kind) : undefined;
      if (object.userData.marker && !object.userData.light) object.visible = overlay ? overlays[overlay] : object.visible;
    }
  }, [overlays, world]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api || api.dragging) {
      return;
    }
    objectTransforms.forEach((item) => {
      const object = api.objects.get(item.id);
      if (!object) {
        return;
      }
      object.position.set(...item.position);
      object.rotation.order = EULER_ORDER;
      object.rotation.set(...item.rotation);
      if (item.scale) object.scale.set(...item.scale);
    });
  }, [objectTransforms]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api || api.dragging) {
      return;
    }
    if (!cameraPose) {
      // The actors still follow the playhead, and the crew's stills wait for it.
      lastPlayheadRef.current = playheadFrame;
      return;
    }
    if (workspace === "record" && (cameraLocked || playheadFrame !== lastPlayheadRef.current)) {
      liveOverrideRef.current = false;
    }
    lastPlayheadRef.current = playheadFrame;
    if (workspace === "record" && liveOverrideRef.current) {
      api.camera.fov = fovDegrees;
      api.camera.aspect = outputAspect;
      api.camera.updateProjectionMatrix();
      api.helperCam.fov = fovDegrees;
      api.helperCam.aspect = outputAspect;
      updateCameraProjection(api.helperCam, cameraPose.projection);
      return;
    }
    api.shotCamera.position.set(...cameraPose.position);
    api.shotCamera.rotation.order = EULER_ORDER;
    if (cameraPose.quaternion) api.shotCamera.quaternion.set(...cameraPose.quaternion);
    else api.shotCamera.rotation.set(...cameraPose.rotation);
    const lookTarget = lookAtTargetId ? api.objects.get(lookAtTargetId) : undefined;
    if (lookTarget) {
      api.shotCamera.lookAt(lookTarget.position);
    }
    api.shotCamera.updateMatrixWorld(true);
    api.helperCam.fov = fovDegrees;
    api.helperCam.aspect = outputAspect;
    updateCameraProjection(api.helperCam, cameraPose.projection);
    api.frustumHelper.update();
    // Keep gizmo aligned with camera
    api.cameraGizmo.position.set(0, 0, 0);
    api.cameraGizmo.rotation.set(0, 0, 0);
    if (workspace === "record") {
      api.camera.position.copy(api.shotCamera.position);
      api.camera.quaternion.copy(api.shotCamera.quaternion);
      api.camera.fov = fovDegrees;
      api.camera.aspect = outputAspect;
      updateCameraProjection(api.camera, cameraPose.projection);
    } else {
      api.camera.fov = 55;
      api.camera.updateProjectionMatrix();
    }
  }, [cameraPose, workspace, fovDegrees, lookAtTargetId, playheadFrame, outputAspect, cameraLocked]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    api.shotBody.visible = workspace === "build" && !withoutCamera;
    api.frustumHelper.visible = cameraViz.frustum && workspace === "build";
    api.keyframeGroup.visible = cameraViz.keyframeMarkers && workspace === "build";
    api.pathLine.visible = cameraViz.path && pathSamples.length > 1 && workspace === "build";
    api.lookAtLine.visible = Boolean(cameraViz.lookAtLine && lookAtTargetId) && workspace === "build";
    api.playheadMarker.visible = (cameraViz.path || cameraViz.keyframeMarkers) && workspace === "build";
    api.cameraGizmo.visible = workspace === "build" && !readOnly && !withoutCamera;

    api.keyframeGroup.children.forEach((child) => {
      if (child instanceof THREE.Mesh) { child.geometry.dispose(); (child.material as THREE.Material).dispose(); }
    });
    api.keyframeGroup.clear();
    if (cameraViz.keyframeMarkers) {
      keyframes.forEach((keyframe) => {
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(0.06, 12, 12),
          new THREE.MeshStandardMaterial({
            color: keyframe.frame === playheadFrame ? 0xffa657 : 0x79c0ff,
          }),
        );
        marker.position.set(...keyframe.position);
        api.keyframeGroup.add(marker);
      });
    }

    if (pathSamples.length > 0) {
      const geometry = new THREE.BufferGeometry().setFromPoints(
        pathSamples.map((point) => new THREE.Vector3(...point)),
      );
      const material = api.pathLine.material as THREE.LineBasicMaterial;
      if (pathColors && pathColors.length === pathSamples.length) {
        const colors = new Float32Array(pathColors.length * 3);
        pathColors.forEach((color, index) => {
          colors[index * 3] = color[0];
          colors[index * 3 + 1] = color[1];
          colors[index * 3 + 2] = color[2];
        });
        geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        material.vertexColors = true;
        material.color.setHex(0xffffff);
      } else {
        material.vertexColors = false;
        material.color.setHex(0x79c0ff);
      }
      material.needsUpdate = true;
      api.pathLine.geometry.dispose();
      api.pathLine.geometry = geometry;
      const current = cameraPose?.position ?? pathSamples[0];
      api.playheadMarker.position.set(...current);
    }

    const lookTarget = lookAtTargetId ? api.objects.get(lookAtTargetId) : undefined;
    if (lookTarget) {
      api.lookAtLine.geometry.dispose();
      api.lookAtLine.geometry = new THREE.BufferGeometry().setFromPoints([
        api.shotCamera.position.clone(),
        lookTarget.position.clone(),
      ]);
    }
  }, [keyframes, playheadFrame, cameraViz, pathSamples, pathColors, lookAtTargetId, workspace, cameraPose, withoutCamera]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) return;
    const group = api.kimodoGroup;
    group.traverse((child) => {
      if (!(child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.Sprite)) return;
      if (!(child instanceof THREE.Sprite)) child.geometry.dispose();
      const material = child.material as THREE.Material & { map?: THREE.Texture | null };
      material.map?.dispose();
      material.dispose();
    });
    group.clear();
    const label = (text: string, position: Vec3) => {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 64;
      const context = canvas.getContext("2d");
      if (context) {
        context.fillStyle = "rgba(255,255,255,0.88)";
        context.fillRect(0, 8, 256, 48);
        context.fillStyle = "#1f1b2e";
        context.font = "600 30px sans-serif";
        context.textBaseline = "middle";
        context.fillText(text, 12, 33);
      }
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
      sprite.scale.set(0.64, 0.16, 1);
      sprite.position.set(...position);
      sprite.renderOrder = 11;
      group.add(sprite);
    };
    for (const point of kimodoOverlay?.waypoints ?? []) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.12, 0.2, 32),
        new THREE.MeshBasicMaterial({ color: 0x8b5cf6, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(point.position[0], 0.02, point.position[2]);
      ring.renderOrder = 10;
      group.add(ring);
      label(`2D Root @ ${point.frame}`, [point.position[0], 0.32, point.position[2]]);
    }
    let target: THREE.Object3D | undefined;
    for (const constraint of kimodoOverlay?.constraints ?? []) {
      const marker = new THREE.Mesh(
        constraint.effector ? new THREE.SphereGeometry(0.06, 16, 12) : new THREE.OctahedronGeometry(0.09),
        new THREE.MeshBasicMaterial({ color: constraint.selected ? 0x22d3ee : constraint.effector ? 0xf59e0b : 0x10b981, depthTest: false, transparent: true, opacity: 0.9 }),
      );
      marker.position.set(...constraint.position);
      marker.renderOrder = 10;
      group.add(marker);
      label(constraint.label, [constraint.position[0], constraint.position[1] + 0.16, constraint.position[2]]);
      if (constraint.selected && constraint.effector) target = marker;
    }
    if (target && kimodoTargetRef.current) api.kimodoTransform.attach(target);
    else api.kimodoTransform.detach();
    const path = kimodoOverlay?.path ?? [];
    if (path.length > 1) {
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(path.map(([x, , z]) => new THREE.Vector3(x, 0.03, z))),
        new THREE.LineBasicMaterial({ color: 0xef4444, depthTest: false }),
      );
      line.renderOrder = 9;
      group.add(line);
    }
  }, [kimodoOverlay, Boolean(onKimodoTarget)]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    for (const [id, object] of [...api.objects.entries()]) {
      if (id === "shot-camera") {
        continue;
      }
      api.scene.remove(object);
      api.objects.delete(id);
      api.objectKinds.delete(id);
    }
    let disposed = false;
    const loaded: THREE.Object3D[] = [];
    const actorIds: string[] = [];
    sceneObjects.forEach((item) => {
      const group = new THREE.Group();
      group.name = item.id;
      group.userData.marker = item.representation === "marker";
      group.userData.light = item.kind === "light";
      const geometry = item.representation === "sphere" ? new THREE.SphereGeometry(0.35, 24, 16)
        : item.representation === "box" ? new THREE.BoxGeometry(0.6, 0.6, 0.6)
        : new THREE.CylinderGeometry(0.12, 0.12, 0.04, 20);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: item.color }));
      group.add(mesh);
      if (item.kind === "light") group.add(new THREE.PointLight(item.color, item.intensity, 20));
      if (item.representation === "mesh" && item.uri) {
        const hash = importedActorHash(item.uri);
        const loader = new GLTFLoader();
        const glb = hash ? readGeometry(hash).then((bytes) => loader.parseAsync(bytes, "")) : loader.loadAsync(resolveMediaUri(item.uri));
        void glb.then((gltf) => {
          if (disposed) { disposeMeshResources(gltf.scene); return; }
          group.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
          if (item.kind !== "actor") { group.add(gltf.scene); return; }
          const binding = bindViewportActorMotion(group, gltf.scene);
          api.actorBindings.set(item.id, binding);
          onActorSupportRef.current?.(item.id, binding.support);
          const rig = readGlbRig(gltf.scene);
          if (rig.bones.length === 0) return;
          onRiggedModelLoadedRef.current?.({ objectId: item.id, ...rig });
        }).catch(() => {
          if (!disposed) {
            if (item.kind === "actor") onActorSupportRef.current?.(item.id, { body: false, face: false });
            onLoadStateChangeRef.current?.("missing_artifact", `${item.name}: 3D 에셋을 불러올 수 없습니다.`);
          }
        });
      } else if (item.kind === "actor") {
        onActorSupportRef.current?.(item.id, { body: false, face: false });
      }
      if (item.kind === "actor") actorIds.push(item.id);
      group.position.set(...item.position);
      group.rotation.order = EULER_ORDER;
      group.rotation.set(...item.rotation);
      group.scale.set(...item.scale);
      group.visible = item.visible;
      group.userData.locked = item.locked;
      api.scene.add(group);
      api.objects.set(item.id, group);
      api.objectKinds.set(item.id, item.kind);
      loaded.push(group);
    });
    return () => {
      disposed = true;
      api.transform.detach();
      for (const id of actorIds) {
        api.actorBindings.delete(id);
        onActorSupportRef.current?.(id, null);
      }
      loaded.forEach((object) => { api.scene.remove(object); disposeMeshResources(object); });
    };
  }, [sceneObjects.map((item) => `${item.id}:${item.representation}:${item.uri}:${item.kind}`).join("|"), world?.id]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) return;
    api.keyLight.color.set(lighting.color);
    api.keyLight.intensity = lighting.intensity;
    sceneObjects.forEach((item) => {
      const object = api.objects.get(item.id);
      if (!object) return;
      object.visible = item.visible;
      object.userData.locked = item.locked;
      if (!api.dragging) {
        object.position.set(...item.position);
        object.rotation.order = EULER_ORDER;
        object.rotation.set(...item.rotation);
        object.scale.set(...item.scale);
      }
      object.traverse((child) => {
        if (child instanceof THREE.PointLight) { child.color.set(item.color); child.intensity = item.intensity; }
        if (child instanceof THREE.Mesh && item.representation !== "mesh") (child.material as THREE.MeshStandardMaterial).color.set(item.color);
      });
    });
    const selected = selectedId ? api.objects.get(selectedId) : undefined;
    if (selected && selected.visible && !selected.userData.locked && !readOnly && workspace === "build" && tool !== "navigate") api.transform.attach(selected);
    else api.transform.detach();
  }, [sceneObjects, selectedId, tool, workspace, readOnly, lighting]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api) {
      return;
    }
    const token = ++loadTokenRef.current;
    if (api.worldRoot) {
      api.scene.remove(api.worldRoot);
      api.worldRoot = null;
    }
    api.stageFloor.visible = true;
    api.grid.visible = true;
    setHud(worldName ?? "No world");
    setShowingImageProxy(previewPlan.kind === "image_proxy");
    if (previewPlan.kind === "unsupported" || !previewPlan.uri) {
      onLoadStateChangeRef.current?.(
        previewPlan.reason?.includes("매니페스트") ? "malformed" : previewPlan.uri ? "unsupported" : world ? "missing_artifact" : "idle",
        previewPlan.reason,
      );
      return;
    }
    onLoadStateChangeRef.current?.("loading");
    const previewUri = previewPlan.uri;
    const attachWorldRoot = (object: THREE.Object3D) => {
      if (!sceneApiRef.current) {
        return;
      }
      sceneApiRef.current.scene.add(object);
      sceneApiRef.current.worldRoot = object;
      sceneApiRef.current.stageFloor.visible = false;
      sceneApiRef.current.grid.visible = false;
    };
    const attachImageProxy = (uri: string, message?: string) => {
      const textureLoader = new THREE.TextureLoader();
      textureLoader.load(
        resolveMediaUri(uri),
        (texture) => {
          if (token !== loadTokenRef.current || !sceneApiRef.current) {
            return;
          }
          const plane = new THREE.Mesh(
            new THREE.PlaneGeometry(2.4, 1.6),
            new THREE.MeshBasicMaterial({ map: texture }),
          );
          plane.position.y = 0.9;
          attachWorldRoot(plane);
          setShowingImageProxy(true);
          onLoadStateChangeRef.current?.("ready", message);
        },
        undefined,
        () => {
          if (token !== loadTokenRef.current) {
            return;
          }
          setShowingImageProxy(false);
          onLoadStateChangeRef.current?.("missing_artifact", "미리보기 이미지를 불러올 수 없습니다.");
        },
      );
    };
    if (previewPlan.kind === "image_proxy") {
      attachImageProxy(previewUri);
      return () => {
        loadTokenRef.current += 1;
      };
    }

    if (previewPlan.kind === "gaussian_splat" || previewPlan.kind === "point_cloud") {
      void (async () => {
        try {
          const response = await fetch(resolveMediaUri(previewUri));
          if (!response.ok) {
            throw new Error("missing");
          }
          const buffer = await response.arrayBuffer();
          if (token !== loadTokenRef.current || !sceneApiRef.current) {
            return;
          }
          const parsed = parsePly(buffer);
          const object =
            previewPlan.kind === "gaussian_splat"
              ? createGaussianSplatPreview(parsed)
              : createPointCloudPreview(parsed);
          setShowingImageProxy(false);
          attachWorldRoot(object);
          onLoadStateChangeRef.current?.("ready");
        } catch {
          if (token !== loadTokenRef.current) {
            return;
          }
          if (fallbackImageUri) {
            attachImageProxy(
              fallbackImageUri,
              previewPlan.kind === "gaussian_splat"
                ? "Splat artifact missing; showing image proxy."
                : "Point cloud artifact missing; showing image proxy.",
            );
            return;
          }
          onLoadStateChangeRef.current?.(
            "missing_artifact",
            previewPlan.kind === "gaussian_splat"
              ? "Gaussian splat artifact를 찾을 수 없습니다."
              : "Point cloud artifact를 찾을 수 없습니다.",
          );
        }
      })();
      return () => {
        loadTokenRef.current += 1;
      };
    }

    const loader = new GLTFLoader();
    const uri = resolveMediaUri(previewUri);
    void readImportedShotWorld(previewUri).then((bytes) => bytes ? loader.parseAsync(bytes, "") : loader.loadAsync(uri)).then((gltf) => {
        if (token !== loadTokenRef.current || !sceneApiRef.current) {
          disposeObject(gltf.scene);
          return;
        }
        setShowingImageProxy(false);
        attachWorldRoot(gltf.scene);
        onLoadStateChangeRef.current?.("ready");
      }).catch((error: unknown) => {
        if (token !== loadTokenRef.current || !sceneApiRef.current) {
          return;
        }
        console.error("World mesh failed to load", error);
        if (fallbackImageUri) {
          attachImageProxy(fallbackImageUri, "Mesh artifact missing; showing image proxy.");
          return;
        }
        setShowingImageProxy(false);
        onLoadStateChangeRef.current?.("missing_artifact", "메시 artifact를 찾을 수 없습니다.");
      });
    return () => {
      loadTokenRef.current += 1;
    };
  }, [previewPlan, worldName, world, fallbackImageUri]);

  useEffect(() => {
    if (!captureSignal || captureSignal === lastCaptureRef.current || !onCapturePose || !sceneApiRef.current) {
      return;
    }
    lastCaptureRef.current = captureSignal;
    const { objects, objectKinds } = sceneApiRef.current;
    const objectTransformsCaptured: StageObjectTransform[] = [];
    objects.forEach((object, id) => {
      const kind = objectKinds.get(id);
      if (!kind || kind === "camera") {
        return;
      }
      objectTransformsCaptured.push({
        id,
        kind,
        position: [object.position.x, object.position.y, object.position.z],
        rotation: [object.rotation.x, object.rotation.y, object.rotation.z],
        scale: [object.scale.x, object.scale.y, object.scale.z],
      });
    });
    const shot = sceneApiRef.current.shotCamera;
    const source = workspaceRef.current === "record" ? sceneApiRef.current.camera : shot;
    source.updateMatrixWorld(true);
    source.rotation.order = EULER_ORDER;
    source.rotation.setFromQuaternion(source.quaternion, EULER_ORDER);
    onCapturePose({
      camera: {
        position: [source.position.x, source.position.y, source.position.z],
        rotation: [source.rotation.x, source.rotation.y, source.rotation.z],
        quaternion: [source.quaternion.x, source.quaternion.y, source.quaternion.z, source.quaternion.w],
        focalLength: cameraPose?.focalLength ?? 35,
      },
      objects: objectTransformsCaptured,
    });
    liveOverrideRef.current = false;
  }, [captureSignal, onCapturePose, cameraPose?.focalLength]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api || !focusSignal) {
      return;
    }
    if (workspaceRef.current === "record") {
      return;
    }
    const attached = api.transform.object;
    if (!attached) {
      return;
    }
    api.orbit.target.copy(attached.position);
    api.camera.position.set(attached.position.x + 2.2, attached.position.y + 1.4, attached.position.z + 2.2);
  }, [focusSignal]);

  useEffect(() => {
    const api = sceneApiRef.current;
    if (!api || !resetSignal) {
      return;
    }
    if (workspace === "record") {
      liveOverrideRef.current = false;
      if (cameraPose) {
        api.camera.position.set(...cameraPose.position);
        api.camera.rotation.order = EULER_ORDER;
        if (cameraPose.quaternion) api.camera.quaternion.set(...cameraPose.quaternion);
        else api.camera.rotation.set(...cameraPose.rotation);
        api.shotCamera.position.copy(api.camera.position);
        api.shotCamera.quaternion.copy(api.camera.quaternion);
      }
      return;
    }
    const saved = buildViewRef.current;
    if (saved) {
      api.camera.position.copy(saved.position);
      api.orbit.target.copy(saved.target);
      return;
    }
    api.camera.position.set(2.5, 1.8, 3.2);
    api.orbit.target.set(0, 0.6, 0);
  }, [resetSignal, workspace, cameraPose]);

  useEffect(() => {
    setHud(worldName ?? "No world");
  }, [worldName]);

  return (
    <div className="stage-viewport" ref={containerRef}>
      <div className="viewport-overlay">
        <span className={workspace === "record" ? "rec-badge mode-record" : "mode-build"}>
          {cameraLocked ? "CAMERA" : recording ? "RECORD" : "BUILD"}
        </span>
        {workspace === "record" && <span className="record-aspect-hud">{outputAspectLabel}</span>}
        <span>{hud}</span>
        <span>{viewportPreviewBadge(previewPlan, showingImageProxy)}</span>
      </div>
      {rigWarnings.length > 0 && (
        <div className="viewport-rig-warnings" role="status" aria-live="polite">
          {rigWarnings.map((warning, index) => <p key={`${warning}:${index}`}>{warning}</p>)}
        </div>
      )}
      {showCameraPreview && workspace === "build" && (
        <div className="scene-camera-preview-label">Camera preview · {outputAspectLabel}</div>
      )}
    </div>
  );
};

