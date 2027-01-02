import { eulerToQuaternion } from "../shot/euler";
import { sampleSubjectPose } from "../shot/queries";
import type { PosedSubject } from "../shot/types";
import { composeActorPose, type ActorStage } from "../performance/compose";
import { addVec3, asQuat, asVec3, quatFromAxisAngle, quatMul, quatRotate, type Vec3 } from "../sceneAuthoring/math";
import { somaHeading, somaJointPose } from "../sceneAuthoring/somaMotion";

/** Where a person's head joint is when no motion moves the body, above the actor's floor. */
const HEAD_REST = 1.6;

/** A person at one shot frame, from the pose the viewport composes. No GPU: joints come from the SOMA skeleton. */
export type PersonAt = { id: string; name: string; head: Vec3; root: Vec3; /** Radians about +Y, 0 faces +Z. */ heading: number; joint: (name: string) => Vec3 | undefined };

export const personAt = (stage: ActorStage, actor: PosedSubject, frame: number): PersonAt => {
  const pose = composeActorPose(stage, actor, frame);
  const floor = sampleSubjectPose(actor, frame).position[1];
  const root: Vec3 = [pose.position[0], floor, pose.position[2]];
  const forward = quatRotate(pose.rotation, [0, 0, 1]);
  const heading = Math.atan2(forward[0], forward[2]);
  if (!pose.source) return { id: actor.id, name: actor.name, root, heading, head: addVec3(root, [0, HEAD_REST, 0]), joint: () => undefined };
  const { motion, sample } = pose.source;
  const turn = quatMul(asQuat(pose.rotation), quatFromAxisAngle([0, 1, 0], -somaHeading(sample)));
  const joints = somaJointPose(motion, sample);
  const joint = (name: string): Vec3 | undefined => {
    const at = joints[motion.joints.indexOf(name)]?.position;
    if (!at) return undefined;
    return addVec3(root, quatRotate(turn, [at[0] - sample.rootPosition[0], at[1], at[2] - sample.rootPosition[2]]));
  };
  return { id: actor.id, name: actor.name, root, heading, head: joint("Head") ?? addVec3(root, [0, HEAD_REST, 0]), joint };
};

export const actorsOf = (stage: ActorStage): PosedSubject[] =>
  stage.shot.subjects.filter((subject): subject is PosedSubject => subject.kind === "human" && subject.visible !== false);

/** The way an authored rotation faces, for callers without a stage. */
export const yawOf = (rotationEuler: readonly [number, number, number]): number => {
  const forward = quatRotate(asQuat(eulerToQuaternion(asVec3(rotationEuler))), [0, 0, 1]);
  return Math.atan2(forward[0], forward[2]);
};
