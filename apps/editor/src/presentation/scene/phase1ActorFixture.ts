import { readFileSync } from "node:fs";
import { Bone, Object3D } from "three";
import { somaMotionSchema } from "../../domain/sceneAuthoring/somaMotion";

/** Tests only. The skeleton of the phase 1 actor B GLB, rebuilt from its node tree without a loader. */
export const loadPhase1Actor = () => {
  const bytes = readFileSync(new URL("../../../public/meshes/phase1/actor-b.glb", import.meta.url));
  const glb: {
    nodes: Array<{ name?: string; translation?: number[]; rotation?: number[]; scale?: number[]; children?: number[] }>;
    scenes: Array<{ nodes: number[] }>;
    skins: Array<{ joints: number[] }>;
  } = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));
  const bones = new Set(glb.skins[0].joints);
  const nodes = glb.nodes.map((source, index) => {
    const node = bones.has(index) ? new Bone() : new Object3D();
    node.name = source.name ?? "";
    if (source.translation) node.position.fromArray(source.translation);
    if (source.rotation) node.quaternion.fromArray(source.rotation);
    if (source.scale) node.scale.fromArray(source.scale);
    return node;
  });
  glb.nodes.forEach(({ children }, index) => children?.forEach((id) => nodes[index].add(nodes[id])));
  return new Object3D().add(...glb.scenes[0].nodes.map((id) => nodes[id]));
};

/** Tests only. A Kimodo clip shipped in `public/motions`. */
export const loadPublicMotion = (name: string) => somaMotionSchema.parse(JSON.parse(readFileSync(
  new URL(`../../../public/motions/${name}.json`, import.meta.url), "utf8",
)));
