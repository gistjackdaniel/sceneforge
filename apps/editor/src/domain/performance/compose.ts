import { eulerToQuaternion } from "../shot/eulerAdapter";
import { motionSpanAt, type MotionConditionGraph } from "../shot/motionConditions";
import { resolveCameraTakeFrames, sampleSubjectPose, selectedTake } from "../shot/queries";
import type { PosedSubject, Shot } from "../shot/types";
import { asQuat, asVec3, lerpVec3, quatFromAxisAngle, quatMul, quatRotate, type Quat, type Vec3 } from "../sceneAuthoring/math";
import { placeSomaSample, sampleTimelineMotion } from "../sceneAuthoring/sampleTimelineMotion";
import { somaHeading, somaJointPose, type SomaFrame, type SomaMotion } from "../sceneAuthoring/somaMotion";
import { defaultBreath, gazeYaw, idleLoop, layGaze, type GazeContext } from "./ambient";
import { layBreath } from "./breath";
import { layGazeCues } from "./gazeCue";
import { appliedTakeAt, layBodyTrack, type SomaSkeleton } from "./take";

/** An actor's placement at a shot frame and the SOMA pose its bones take. Without a pose the rig keeps its bind pose. */
export type ActorPose = Omit<ReturnType<typeof sampleTimelineMotion>, "source"> & { source?: { motion: SomaSkeleton; sample: SomaFrame } };

/**
 * What moves an actor's body at a shot frame: the shot's direction (a motion span or an applied take), the actor's
 * ambient performance, or nothing.
 */
export type ActorDirection = "directed" | "ambient" | "still";

/** What composing a shot's actors reads, gathered once per shot. */
export type ActorStage = {
  shot: Shot;
  graph: MotionConditionGraph | undefined;
  clips: ReadonlyMap<string, SomaMotion>;
  /** Idle clips cut by `sliceSomaMotion`. Without them an actor with an ambient performance stands still. */
  idle?: readonly SomaMotion[];
  /** The selected take's position at each shot frame without its hand shake. Only gazes read it. */
  lens: readonly Vec3[];
};

/** The stage of a shot. Pass `idle` only when an actor has an ambient performance; the lens is resolved only then. */
export const actorStage = (
  shot: Shot,
  graph: MotionConditionGraph | undefined,
  clips: ReadonlyMap<string, SomaMotion>,
  idle?: readonly SomaMotion[],
): ActorStage => {
  const take = selectedTake(shot);
  const lens = take && idle ? resolveCameraTakeFrames(take, shot, { layers: "intent" }).map((frame) => asVec3(frame.position)) : [];
  return { shot, graph, clips, idle, lens };
};

const directed = (stage: ActorStage, actor: PosedSubject, frame: number) =>
  Boolean(motionSpanAt(stage.graph, actor.id, frame) ?? appliedTakeAt(actor.performanceTakes, frame));

/**
 * The actor's ambient performance and the idle clips it plays, when they fill the frame: no motion span or applied
 * take's body moves it there. A take that records only the face leaves the body to them.
 */
const ambientAt = (stage: ActorStage, actor: PosedSubject, frame: number) =>
  actor.ambient && stage.idle?.length && !motionSpanAt(stage.graph, actor.id, frame) && !appliedTakeAt(actor.performanceTakes, frame)?.body
    ? { ambient: actor.ambient, idle: stage.idle }
    : undefined;

/** Frames may be fractional. */
export const actorDirection = (stage: ActorStage, actor: PosedSubject, frame: number): ActorDirection =>
  ambientAt(stage, actor, frame) ? "ambient" : directed(stage, actor, frame) ? "directed" : "still";

/** How far above a person's root the gaze aims for their head. */
const HEAD_HEIGHT = 1.6;

const lensAt = (lens: readonly Vec3[], frame: number): Vec3 | undefined => {
  if (lens.length === 0) return undefined;
  const index = Math.max(0, Math.min(lens.length - 1, Math.floor(frame)));
  return lerpVec3(lens[index], lens[Math.min(lens.length - 1, index + 1)], Math.min(1, Math.max(0, frame - index)));
};

/** The way a rotation turns +Z, in radians about +Y; 0 faces +Z. */
const headingOf = (rotation: Quat) => {
  const forward = quatRotate(rotation, [0, 0, 1]);
  return Math.atan2(forward[0], forward[2]);
};

/**
 * What the actor can look at, at a shot frame: the other visible humans, their heads 1.6 m above their roots and
 * active while the shot directs them, and the lens without its shake, so the head does not twitch with it.
 */
const gazeContext = (stage: ActorStage, actor: PosedSubject, frame: number): GazeContext => {
  const own = sampleSubjectPose(actor, frame);
  const camera = lensAt(stage.lens, frame);
  return {
    self: { position: asVec3(own.position), heading: headingOf(asQuat(eulerToQuaternion(own.rotationEuler))) },
    others: stage.shot.subjects.flatMap((other): GazeContext["others"][number][] => {
      if (other.kind !== "human" || other.id === actor.id || !other.visible) return [];
      const { position } = sampleTimelineMotion(stage.shot, other, frame, stage.graph, stage.clips);
      return [{ id: other.id, head: [position[0], position[1] + HEAD_HEIGHT, position[2]], active: directed(stage, other, frame) }];
    }),
    ...(camera ? { camera } : {}),
  };
};

/** The pose with the head where the director's gaze cues put it. The eye is where the body is now, not where it was placed. */
const watching = (stage: ActorStage, actor: PosedSubject, frame: number, pose: ActorPose): ActorPose => {
  if (!actor.gazeCues?.length || !pose.source) return pose;
  const others = gazeContext(stage, actor, frame).others;
  const floor = sampleSubjectPose(actor, frame).position[1];
  const body = {
    turn: quatMul(pose.rotation, quatFromAxisAngle([0, 1, 0], -somaHeading(pose.source.sample))),
    heading: headingOf(pose.rotation), eye: [pose.position[0], floor + HEAD_HEIGHT, pose.position[2]] as Vec3,
  };
  return { ...pose, source: layGazeCues(pose.source, actor.gazeCues, frame, stage.shot.time.fps, body, (id) => others.find((other) => other.id === id)?.head) };
};

/**
 * The actor's pose at a shot frame. A directed frame plays the shot's clip with an applied take's body laid over it
 * inside the take's span, then the actor's breath. A frame no span or take's body directs plays the actor's ambient
 * performance: the idle loop on its authored placement, the head turned to its gaze, then its breath or one drawn from
 * its seed. The director's gaze cues turn the head last.
 */
export const composeActorPose = (stage: ActorStage, actor: PosedSubject, frame: number): ActorPose =>
  watching(stage, actor, frame, performedPose(stage, actor, frame));

const performedPose = (stage: ActorStage, actor: PosedSubject, frame: number): ActorPose => {
  const fps = stage.shot.time.fps;
  const filled = ambientAt(stage, actor, frame);
  if (!filled) {
    const pose = sampleTimelineMotion(stage.shot, actor, frame, stage.graph, stage.clips);
    const body = appliedTakeAt(actor.performanceTakes, frame)?.body;
    const taken = body ? layBodyTrack(pose.source, body, frame, fps) : pose.source;
    return { ...pose, source: taken && actor.breath ? layBreath(taken, actor.breath, frame, fps) : taken };
  }
  const { ambient, idle } = filled;
  const seconds = frame / fps;
  const loop = idleLoop(idle, ambient, seconds);
  const placement = sampleSubjectPose(actor, frame);
  const placed = placeSomaSample(placement, loop.motion, loop.sample);
  const { motion, sample } = placed.source;
  // The gaze is measured from the body's heading; the idle clip holds the head a little aside of it, which the turn takes back.
  const head = quatMul(quatMul(placed.rotation, quatFromAxisAngle([0, 1, 0], -somaHeading(sample))), somaJointPose(motion, sample)[motion.joints.indexOf("Head")].rotation);
  const aside = headingOf(head) - headingOf(asQuat(eulerToQuaternion(placement.rotationEuler)));
  const turn = gazeYaw(ambient, seconds, (at) => gazeContext(stage, actor, at * fps)) - Math.atan2(Math.sin(aside), Math.cos(aside));
  return { ...placed, source: layBreath(layGaze(placed.source, turn), actor.breath ?? defaultBreath(ambient), frame, fps) };
};
