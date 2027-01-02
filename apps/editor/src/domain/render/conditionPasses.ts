import * as THREE from "three";

/**
 * Model-ready condition channels rendered from the live stage scene: the room's and the objects' meshes, and per actor
 * its mesh or the stand-in body of its detail (`conditionBody.ts`).
 * Every channel is an 8-bit RGB image at the video model's resolution.
 */
/** Channels the renderer draws from the scene. */
export const RENDERED_CHANNELS = ["rgb", "rgb_background", "depth", "depth_background", "normal", "world_position", "instance", "tracking"] as const;
export type RenderedChannel = (typeof RENDERED_CHANNELS)[number];
/** Rendered channels plus the skeleton images drawn from the actors' joints. */
export const CONDITION_CHANNELS = [...RENDERED_CHANNELS, "pose", "pose_visible"] as const;
export type ConditionChannel = (typeof CONDITION_CHANNELS)[number];

export const CONDITION_ENCODING = {
  rgb: "sRGB previz render.",
  rgb_background: "The previz render with the actors hidden: the clean plate of the room and objects behind them.",
  depth: "Linear camera z packed in 24 bits: z = depthFar * (R + G/255 + B/65025) / 255. Miss is white.",
  depth_background: "The depth encoding with the actors hidden: the room and objects behind them.",
  normal: "World-space unit normal facing the camera, n * 0.5 + 0.5. Miss is black.",
  world_position: "(world - bounds.min) / (bounds.max - bounds.min), clamped. Miss is black.",
  instance: "Flat color per instance from the manifest table. Miss is black.",
  tracking: "Rest-pose position inside the mesh's rest bounding box. Follows the surface through skinning. Miss is black.",
  pose: "DWPose-style skeleton of the actors' joints on black: OpenPose COCO-18 body and 21-point hands, occluded joints included. An actor at detail `low` is left out and one at `mid` has no hands. Points of every actor are in the manifest's per-camera `people`.",
  pose_visible: "The pose skeleton with joints hidden behind another surface left out.",
} as const satisfies Record<ConditionChannel, string>;

/** The input format one video backbone was trained on. */
export type ConditionSpec = {
  label: string;
  fps: number;
  /** Legal frame counts are `frameStep * k + frameOffset`, set by the video VAE's temporal packing. */
  frameStep: number;
  frameOffset: number;
  minFrames: number;
  maxFrames: number;
  /** Width × height buckets. The export picks the one closest to the output aspect. */
  sizes: ReadonlyArray<readonly [number, number]>;
};

export const CONDITION_SPECS = {
  "wan2.2-fun-5b-camera": {
    label: "Wan2.2 Fun 5B Control-Camera",
    fps: 24, frameStep: 4, frameOffset: 1, minFrames: 1, maxFrames: 121,
    sizes: [[1280, 704], [704, 1280]],
  },
  // ComfyUI's MiniMax H3 nodes snap lengths to 17k + 5. The model card allows 4–15 s.
  "h3-ref2va": {
    label: "MiniMax H3 Ref2VA",
    fps: 24, frameStep: 17, frameOffset: 5, minFrames: 107, maxFrames: 362,
    sizes: [[1344, 768], [768, 1344]],
  },
  "wan2.1-vace-1.3b": {
    label: "Wan2.1 VACE 1.3B",
    fps: 16, frameStep: 4, frameOffset: 1, minFrames: 1, maxFrames: 81,
    sizes: [[832, 480], [480, 832], [624, 624], [704, 544], [544, 704]],
  },
} as const satisfies Record<string, ConditionSpec>;

export type ConditionSpecId = keyof typeof CONDITION_SPECS;

/** The spec's bucket closest to the output aspect. */
export const conditionSize = (spec: ConditionSpec, aspect: number): { width: number; height: number } => {
  const [width, height] = spec.sizes.reduce((best, size) =>
    Math.abs(Math.log(size[0] / size[1] / aspect)) < Math.abs(Math.log(best[0] / best[1] / aspect)) ? size : best);
  return { width, height };
};

/**
 * Shot-local times to render, one per model frame: `n * shotFps / spec.fps` shot frames.
 * Times stay fractional, so no shot frame repeats when the model runs faster than the shot.
 * Every time stays inside the shot, before `durationFrames`. Past the last frame the camera and clips hold.
 * Throws `RangeError` when the shot is shorter than the spec's minimum.
 */
export const conditionFrameSchedule = (spec: ConditionSpec, time: { fps: number; durationFrames: number }): number[] => {
  const step = time.fps / spec.fps;
  const available = Math.ceil(time.durationFrames / step - 1e-9);
  const capped = Math.min(spec.maxFrames, available);
  const count = Math.max(0, capped - (((capped - spec.frameOffset) % spec.frameStep) + spec.frameStep) % spec.frameStep);
  if (count < spec.minFrames) {
    const seconds = (time.durationFrames / time.fps).toFixed(2);
    throw new RangeError(`${spec.label} needs at least ${spec.minFrames} frames at ${spec.fps} fps. This ${seconds} s shot gives ${count}.`);
  }
  return Array.from({ length: count }, (_, index) => index * step);
};

/** Distinct, never-black color for a 1-based instance index. */
export const instanceColor = (index: number): [number, number, number] => {
  const color = new THREE.Color().setHSL((index * 0.61803398875) % 1, 0.85, 0.55, THREE.LinearSRGBColorSpace);
  return [Math.round(color.r * 255), Math.round(color.g * 255), Math.round(color.b * 255)];
};

export type ConditionInstance = {
  persistentId: string;
  role: "actor" | "object" | "room";
  root: THREE.Object3D;
};

export type ConditionBounds = { min: [number, number, number]; max: [number, number, number] };

export type ConditionCamera = {
  /** OpenCV pinhole intrinsics in pixels. */
  K: [[number, number, number], [number, number, number], [number, number, number]];
  /** OpenCV camera-to-world (x right, y down, z forward), row-major. */
  c2w: number[][];
  /** Meters. The depth channel is normalized by this. */
  depthFar: number;
};

export type RenderedFrame = {
  /** Tightly packed RGB, top row first. */
  channels: Record<RenderedChannel, Uint8Array>;
  camera: ConditionCamera;
};

/** One keypoint: world position, pixel position, camera depth, and whether the actor's own surface shows there. */
export type PoseKeypoint = { world: [number, number, number]; pixel: [number, number]; depth: number; visible: boolean };
export type PosePerson = { persistentId: string; body: (PoseKeypoint | null)[]; leftHand: (PoseKeypoint | null)[]; rightHand: (PoseKeypoint | null)[] };

export type ConditionFrame = {
  /** Tightly packed RGB, top row first. */
  channels: Record<ConditionChannel, Uint8Array>;
  camera: ConditionCamera;
  people: PosePerson[];
};

const vertexShader = /* glsl */`
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vRest;
varying float vViewZ;
void main() {
  vRest = position;
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  vec4 world = modelMatrix * vec4(transformed, 1.0);
  vWorld = world.xyz;
  mat3 model = mat3(modelMatrix);
  vNormal = mat3(cross(model[1], model[2]), cross(model[2], model[0]), cross(model[0], model[1])) * objectNormal;
  vec4 view = viewMatrix * world;
  vViewZ = -view.z;
  gl_Position = projectionMatrix * view;
}
`;

const fragmentShader = /* glsl */`
uniform int uMode;
uniform vec3 uColor;
uniform vec3 uRestMin;
uniform vec3 uRestSize;
uniform vec3 uBoundsMin;
uniform vec3 uBoundsSize;
uniform float uDepthFar;
varying vec3 vWorld;
varying vec3 vNormal;
varying vec3 vRest;
varying float vViewZ;
void main() {
  vec3 value;
  if (uMode == 0) {
    float z = clamp(vViewZ / uDepthFar, 0.0, 1.0) * (16777215.0 / 16777216.0);
    vec3 packed = fract(z * vec3(1.0, 255.0, 65025.0));
    packed.xy -= packed.yz / 255.0;
    value = packed;
  } else if (uMode == 1) {
    vec3 normal = normalize(vNormal);
    if (dot(normal, cameraPosition - vWorld) < 0.0) normal = -normal;
    value = normal * 0.5 + 0.5;
  } else if (uMode == 2) {
    value = clamp((vWorld - uBoundsMin) / uBoundsSize, 0.0, 1.0);
  } else if (uMode == 3) {
    value = uColor;
  } else {
    value = clamp((vRest - uRestMin) / uRestSize, 0.0, 1.0);
  }
  gl_FragColor = vec4(value, 1.0);
}
`;

const DATA_MODES = ["depth", "normal", "world_position", "instance", "tracking"] as const satisfies ReadonlyArray<RenderedChannel>;

const srgbByte = (linear: number): number => {
  const value = Math.min(1, Math.max(0, linear));
  return Math.round(255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055));
};

const cameraRecord = (camera: THREE.PerspectiveCamera, width: number, height: number): ConditionCamera => {
  const projection = camera.projectionMatrix.elements;
  const world = camera.matrixWorld.elements;
  const row = (index: number) => [world[index], -world[index + 4], -world[index + 8], world[index + 12]];
  return {
    K: [
      [(projection[0] * width) / 2, 0, ((1 - projection[8]) * width) / 2],
      [0, (projection[5] * height) / 2, ((1 + projection[9]) * height) / 2],
      [0, 0, 1],
    ],
    c2w: [row(0), row(1), row(2), [0, 0, 0, 1]],
    depthFar: camera.far,
  };
};

/**
 * Renders condition frames from a scene the caller already posed.
 * Holds two render targets and one data material per mesh. Call `dispose` when the export ends.
 */
export class ConditionPassRenderer {
  private readonly data: THREE.WebGLRenderTarget;
  private readonly color: THREE.WebGLRenderTarget;
  private readonly materials = new Map<THREE.Mesh, THREE.ShaderMaterial>();
  private readonly bytes: Uint8Array;
  private readonly floats: Float32Array;

  constructor(private readonly renderer: THREE.WebGLRenderer, readonly width: number, readonly height: number) {
    this.data = new THREE.WebGLRenderTarget(width, height, { type: THREE.UnsignedByteType, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
    this.color = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
    this.bytes = new Uint8Array(width * height * 4);
    this.floats = new Float32Array(width * height * 4);
  }

  /** World bounds of the instances as posed now, padded so moving actors stay inside. */
  static bounds(instances: readonly ConditionInstance[], padding = 1): ConditionBounds {
    const box = new THREE.Box3();
    for (const instance of instances) box.expandByObject(instance.root);
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    box.expandByScalar(padding);
    return { min: box.min.toArray(), max: box.max.toArray() };
  }

  render(input: {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    /** 1-based table order. The instance color is `instanceColor(index + 1)`. */
    instances: readonly ConditionInstance[];
    /** Helpers and gizmos that are in the scene but not in the shot. */
    hidden: readonly THREE.Object3D[];
    bounds: ConditionBounds;
  }): RenderedFrame {
    const { scene, camera, instances, hidden, bounds } = input;
    const { renderer, width, height } = this;
    const restore: Array<() => void> = [];
    const hide = (object: THREE.Object3D) => {
      if (!object.visible) return;
      object.visible = false;
      restore.push(() => { object.visible = true; });
    };
    const previousTarget = renderer.getRenderTarget();
    const previousClear = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    const previousScissor = renderer.getScissorTest();
    const background = scene.background;
    const channels = {} as Record<RenderedChannel, Uint8Array>;
    try {
      hidden.forEach(hide);
      scene.updateMatrixWorld(true);
      camera.updateMatrixWorld(true);
      renderer.setScissorTest(false);

      renderer.setRenderTarget(this.color);
      const previz = () => {
        renderer.clear();
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(this.color, 0, 0, width, height, this.floats);
        return this.flip((source, target) => {
          target[0] = srgbByte(this.floats[source]);
          target[1] = srgbByte(this.floats[source + 1]);
          target[2] = srgbByte(this.floats[source + 2]);
        });
      };
      channels.rgb = previz();
      const actors = instances.filter((instance) => instance.role === "actor" && instance.root.visible).map((instance) => instance.root);
      for (const root of actors) root.visible = false;
      channels.rgb_background = previz();
      for (const root of actors) root.visible = true;

      const members = new Set<THREE.Object3D>();
      const boundsSize = new THREE.Vector3().fromArray(bounds.max).sub(new THREE.Vector3().fromArray(bounds.min));
      const active: THREE.ShaderMaterial[] = [];
      const actorMeshes: THREE.Object3D[] = [];
      instances.forEach((instance, index) => {
        const [r, g, b] = instanceColor(index + 1);
        instance.root.traverseVisible((object) => {
          if (!(object instanceof THREE.Mesh)) return;
          members.add(object);
          if (instance.role === "actor") actorMeshes.push(object);
          const material = this.materialFor(object);
          material.uniforms.uColor.value.setRGB(r / 255, g / 255, b / 255);
          material.uniforms.uBoundsMin.value.fromArray(bounds.min);
          material.uniforms.uBoundsSize.value.copy(boundsSize);
          material.uniforms.uDepthFar.value = camera.far;
          const original = object.material;
          object.material = material;
          restore.push(() => { object.material = original; });
          active.push(material);
        });
      });
      scene.traverseVisible((object) => {
        const drawable = object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points || object instanceof THREE.Sprite;
        if (drawable && !members.has(object)) hide(object);
      });
      scene.background = null;
      renderer.setRenderTarget(this.data);
      for (const channel of DATA_MODES) {
        const mode = DATA_MODES.indexOf(channel);
        for (const material of active) material.uniforms.uMode.value = mode;
        const miss = channel === "depth" ? 1 : 0;
        renderer.setClearColor(new THREE.Color(miss, miss, miss), 1);
        renderer.clear();
        renderer.render(scene, camera);
        channels[channel] = this.readData();
      }
      for (const material of active) material.uniforms.uMode.value = DATA_MODES.indexOf("depth");
      actorMeshes.forEach(hide);
      renderer.setClearColor(new THREE.Color(1, 1, 1), 1);
      renderer.clear();
      renderer.render(scene, camera);
      channels.depth_background = this.readData();
    } finally {
      for (let index = restore.length - 1; index >= 0; index -= 1) restore[index]();
      scene.background = background;
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousClear, previousAlpha);
      renderer.setScissorTest(previousScissor);
    }
    return { channels, camera: cameraRecord(camera, width, height) };
  }

  dispose(): void {
    this.data.dispose();
    this.color.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }

  private materialFor(mesh: THREE.Mesh): THREE.ShaderMaterial {
    const cached = this.materials.get(mesh);
    if (cached) return cached;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const rest = mesh.geometry.boundingBox ?? new THREE.Box3(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
    const restSize = rest.getSize(new THREE.Vector3()).max(new THREE.Vector3(1e-6, 1e-6, 1e-6));
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: THREE.DoubleSide,
      toneMapped: false,
      uniforms: {
        uMode: { value: 0 },
        uColor: { value: new THREE.Color() },
        uRestMin: { value: rest.min.clone() },
        uRestSize: { value: restSize },
        uBoundsMin: { value: new THREE.Vector3() },
        uBoundsSize: { value: new THREE.Vector3(1, 1, 1) },
        uDepthFar: { value: 100 },
      },
    });
    this.materials.set(mesh, material);
    return material;
  }

  private readData(): Uint8Array {
    this.renderer.readRenderTargetPixels(this.data, 0, 0, this.width, this.height, this.bytes);
    return this.flip((source, target) => {
      target[0] = this.bytes[source];
      target[1] = this.bytes[source + 1];
      target[2] = this.bytes[source + 2];
    });
  }

  /** WebGL rows are bottom-up RGBA. The bundle stores top-down RGB. */
  private flip(write: (source: number, target: Uint8Array) => void): Uint8Array {
    const { width, height } = this;
    const out = new Uint8Array(width * height * 3);
    const pixel = new Uint8Array(3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        write(((height - 1 - y) * width + x) * 4, pixel);
        out.set(pixel, (y * width + x) * 3);
      }
    }
    return out;
  }
}
