import { readFileSync } from "node:fs";
import { Bone, Group, Object3D, Quaternion, Vector3 } from "three";
import { expect, it } from "vitest";
import { layBodyTrack, rotationsFromAims, type BodyTrack } from "../../domain/performance/take";
import { placeSomaSample } from "../../domain/sceneAuthoring/sampleTimelineMotion";
import { sampleSomaMotion, somaJointPose, somaMotionSchema } from "../../domain/sceneAuthoring/somaMotion";
import type { Transform } from "../../domain/shot/types";
import { loadPhase1Actor, loadPublicMotion } from "../scene/phase1ActorFixture";
import { bindSomaRig } from "../scene/somaRetarget";
import { bindViewportActorMotion, type ViewportActorMotion } from "./actorMotionBinding";

it("evaluates actor motion in world space without changing editable placement and restores the rig outside the span", () => {
  const motion = somaMotionSchema.parse(JSON.parse(readFileSync(new URL("../../../public/motions/step-and-bow.json", import.meta.url), "utf8")));
  const placement = new Group();
  placement.position.set(1, 2, 3);
  placement.rotation.y = 0.4;
  placement.scale.set(0.65, 0.8, 1);
  const before = placement.position.toArray();
  const previousRotation = placement.quaternion.clone();
  const model = new Group();
  const bones = ["Hips", "Spine", "Neck", "Head"].map((name) => {
    const bone = new Bone();
    bone.name = name;
    bone.position.set(0, 0.3, 0);
    return bone;
  });
  model.add(bones[0]);
  bones.slice(1).forEach((bone, index) => bones[index].add(bone));
  const binding = bindViewportActorMotion(placement, model);
  expect(binding.support.body).toBe(true);
  const pose: ViewportActorMotion = {
    position: [3, 1, -2], rotation: [0, 0, 0, 1], scale: [0.65, 0.8, 1],
    source: { motion, sample: motion.frames[45] },
  };
  binding.update("actor", pose, null);
  expect(model.getWorldPosition(new Vector3()).distanceTo(new Vector3(...pose.position))).toBeLessThan(1e-10);
  expect(model.getWorldQuaternion(new Quaternion()).angleTo(new Quaternion())).toBeLessThan(1e-6);
  expect(placement.position.toArray()).toEqual(before);
  expect(placement.quaternion.equals(previousRotation)).toBe(true);
  expect(bones.some((bone) => bone.quaternion.angleTo(new Quaternion()) > 0.01)).toBe(true);
  binding.update("actor", undefined, null);
  expect(model.getWorldPosition(new Vector3()).toArray()).toEqual(before);
  expect(bones.every((bone) => bone.quaternion.equals(new Quaternion()))).toBe(true);
});

it("moves the rig's arm the way a performance take says, keeps the clip's hips and legs, and returns to the clip outside the take", () => {
  const placement: Transform = { position: [1, 0, -2], rotationEuler: [0, 0.6, 0], scale: [1, 1, 1] };
  const lower = ["Hips", "LeftLeg", "LeftShin", "LeftFoot", "RightLeg", "RightShin", "RightFoot"];
  const wave = loadPublicMotion("step-and-wave");
  const rotations = rotationsFromAims(wave, { LeftArm: [0, 1, 0], LeftForeArm: [0, 0, 1] });
  const take: BodyTrack = {
    joints: wave.joints, jointParents: wave.jointParents, jointOffsets: wave.jointOffsets, decides: ["LeftArm", "LeftForeArm"],
    covers: "upper", hands: false, fps: 30, sourceFps: 24, startFrame: 0, provenance: { reader: "test" },
    frames: [{ rotations: [rotations.LeftArm, rotations.LeftForeArm], observed: { body: true, leftHand: false, rightHand: false } }],
  };
  const holder = new Object3D();
  holder.position.fromArray(placement.position);
  holder.rotation.set(...placement.rotationEuler);
  const binding = bindViewportActorMotion(holder, loadPhase1Actor());
  // The fixture's bones have their own names. The SOMA binding says which bone plays each joint.
  const bones = new Map(bindSomaRig(binding.root).joints.map(({ sourceName, bone }) => [sourceName, bone]));
  const at = (joint: string) => bones.get(joint)!.getWorldPosition(new Vector3());
  const positions = (joints: string[]) => joints.map((joint) => at(joint).toArray());
  const pose = placeSomaSample(placement, wave, sampleSomaMotion(wave, 1.2));

  binding.update("b", pose, null);
  const clipOnly = positions([...lower, "LeftArm", "LeftForeArm", "LeftHand"]);

  const laid = layBodyTrack(pose.source, take, 10, 24);
  binding.update("b", { ...pose, source: laid }, null);
  // Where the take's SOMA pose points the forearm, in the world: the actor's frame without the clip's heading.
  const joints = somaJointPose(wave, laid.sample);
  const [elbow, wrist] = ["LeftForeArm", "LeftHand"].map((joint) => new Vector3(...joints[wave.joints.indexOf(joint)].position));
  const fromSource = new Quaternion().fromArray(pose.rotation).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -laid.sample.rootHeading));
  const expected = wrist.sub(elbow).normalize().applyQuaternion(fromSource);
  expect(at("LeftHand").sub(at("LeftForeArm")).normalize().dot(expected)).toBeGreaterThan(0.9999);
  positions(lower).forEach((point, joint) => point.forEach((value, axis) => expect(value).toBeCloseTo(clipOnly[joint][axis], 6)));
  expect(at("LeftHand").toArray()).not.toEqual(clipOnly[lower.length + 2]);

  binding.update("b", pose, null);
  positions([...lower, "LeftArm", "LeftForeArm", "LeftHand"]).forEach((point, joint) =>
    point.forEach((value, axis) => expect(value).toBeCloseTo(clipOnly[joint][axis], 6)));
});
