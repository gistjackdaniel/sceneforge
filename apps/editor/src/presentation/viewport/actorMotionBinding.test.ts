import { Object3D, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { layBodyTrack, rotationsFromAims, type BodyTrack } from "../../domain/performance/take";
import { placeSomaSample } from "../../domain/sceneAuthoring/sampleTimelineMotion";
import { sampleSomaMotion, somaJointPose } from "../../domain/sceneAuthoring/somaMotion";
import type { Transform } from "../../domain/shot/types";
import { loadPhase1Actor, loadPublicMotion } from "../scene/phase1ActorFixture";
import { bindSomaRig } from "../scene/somaRetarget";
import { bindViewportActorMotion } from "./actorMotionBinding";

const placement: Transform = { position: [1, 0, -2], rotationEuler: [0, 0.6, 0], scale: [1, 1, 1] };
const LOWER = ["Hips", "LeftLeg", "LeftShin", "LeftFoot", "RightLeg", "RightShin", "RightFoot"];
const wave = loadPublicMotion("step-and-wave");
const take = (): BodyTrack => {
  const rotations = rotationsFromAims(wave, { LeftArm: [0, 1, 0], LeftForeArm: [0, 0, 1] });
  return {
    joints: wave.joints, jointParents: wave.jointParents, jointOffsets: wave.jointOffsets, decides: ["LeftArm", "LeftForeArm"],
    covers: "upper", hands: false, fps: 30, sourceFps: 24, startFrame: 0, provenance: { reader: "test" },
    frames: [{ rotations: [rotations.LeftArm, rotations.LeftForeArm], observed: { body: true, leftHand: false, rightHand: false } }],
  };
};

describe("actor motion binding with a performance take", () => {
  it("moves the rig's arm the way the take says, keeps the clip's hips and legs, and returns to the clip outside the take", () => {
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
    const clipOnly = positions([...LOWER, "LeftArm", "LeftForeArm", "LeftHand"]);

    const laid = layBodyTrack(pose.source, take(), 10, 24);
    binding.update("b", { ...pose, source: laid }, null);
    // Where the take's SOMA pose points the forearm, in the world: the actor's frame without the clip's heading.
    const joints = somaJointPose(wave, laid.sample);
    const [elbow, wrist] = ["LeftForeArm", "LeftHand"].map((joint) => new Vector3(...joints[wave.joints.indexOf(joint)].position));
    const fromSource = new Quaternion().fromArray(pose.rotation).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -laid.sample.rootHeading));
    const expected = wrist.sub(elbow).normalize().applyQuaternion(fromSource);
    expect(at("LeftHand").sub(at("LeftForeArm")).normalize().dot(expected)).toBeGreaterThan(0.9999);
    positions(LOWER).forEach((point, joint) => point.forEach((value, axis) => expect(value).toBeCloseTo(clipOnly[joint][axis], 6)));
    expect(at("LeftHand").toArray()).not.toEqual(clipOnly[LOWER.length + 2]);

    binding.update("b", pose, null);
    positions([...LOWER, "LeftArm", "LeftForeArm", "LeftHand"]).forEach((point, joint) =>
      point.forEach((value, axis) => expect(value).toBeCloseTo(clipOnly[joint][axis], 6)));
  });
});
