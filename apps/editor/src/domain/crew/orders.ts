import { defaultAmbient } from "../performance/ambient";
import { appliedTakeAt } from "../performance/take";
import { placementAt, toClipGround } from "../sceneAuthoring/kimodoDraft";
import { KIMODO_FPS, KIMODO_MAX_FRAMES, KIMODO_MIN_SEGMENT_FRAMES, type SomaGenerationRequest } from "../sceneAuthoring/somaMotion";
import type { PosedSubject, Shot, ShotCommand, Subject } from "../shot/types";
import { motionConditionGraph, motionSpanAt } from "../shot/motionConditions";
import { cuesOf, type Look } from "./looks";
import { FARTHEST, LONGEST_PROMPT, type Order } from "./session";

export type MotionChange = Extract<Order["change"], { kind: "motion" }>;

/** Whether the animation member can give this subject a new motion. */
export const canMove = (subject: Subject): subject is PosedSubject =>
  subject.kind === "human" && Boolean(subject.instanceId && subject.assetRef) && subject.representation === "mesh" && !subject.locked;

/**
 * The edits that give someone these looks. A head turns on a body that plays something, so a person whom nothing moves in
 * those seconds first gets the ambient performance: standing, breathing.
 */
export const turnHead = (shot: Shot, actor: PosedSubject, looks: readonly Look[]): ShotCommand[] => {
  const cues = cuesOf(looks, shot.time);
  const graph = motionConditionGraph(shot);
  const plays = (frame: number) => Boolean(motionSpanAt(graph, actor.id, frame) ?? appliedTakeAt(actor.performanceTakes, frame)?.body);
  const bare = !actor.ambient && cues.some(({ startFrame, endFrame }) => !plays(startFrame) || !plays(endFrame - 1));
  return [
    ...(bare ? [{ type: "SET_SUBJECT_AMBIENT" as const, shotId: shot.id, subjectId: actor.id, ambient: defaultAmbient(actor.instanceId ?? actor.id) }] : []),
    { type: "SET_SUBJECT_GAZE", shotId: shot.id, subjectId: actor.id, cues },
  ];
};

const LONGEST = KIMODO_MAX_FRAMES / KIMODO_FPS;
const SHORTEST = KIMODO_MIN_SEGMENT_FRAMES / KIMODO_FPS;
/** Metres a second. Faster than this is not something a clip of a person walking or jogging shows. */
const FASTEST = 3;
/** Bodies closer than this from hip to hip touch. */
const ARM = 0.6;

/** What is wrong with a motion written for a shot of `seconds`, in words the member can act on. */
export const motionWrong = ({ segments, walk }: Pick<MotionChange, "segments" | "walk">, seconds: number): string | undefined => {
  if (seconds > LONGEST) return `A motion can be ${LONGEST} s at most and this shot is ${seconds} s, so it cannot be ordered.`;
  const stranger = segments.find(({ prompt }) => !/^A person /.test(prompt) || /[{}<>]/.test(prompt));
  if (stranger) return `"${stranger.prompt}" must start with "A person" and name nobody.`;
  const long = segments.find(({ prompt }) => prompt.length > LONGEST_PROMPT);
  if (long) return `"${long.prompt}" is longer than ${LONGEST_PROMPT} characters.`;
  const short = segments.find((segment) => segment.seconds < SHORTEST);
  if (short) return `"${short.prompt}" is shorter than ${SHORTEST} s.`;
  const total = segments.reduce((sum, segment) => sum + segment.seconds, 0);
  if (Math.abs(total - seconds) > 0.15) return `The segments last ${total.toFixed(1)} s together, but the shot is ${seconds} s.`;
  if (!walk) return undefined;
  if (!(walk.metres > 0 && walk.from >= 0 && walk.to > walk.from && walk.to <= seconds + 0.05)) return `The walk must cover some metres between two seconds inside the ${seconds} s shot.`;
  if (walk.metres > FARTHEST) return `${walk.metres} m is farther than ${FARTHEST} m.`;
  return walk.metres / (walk.to - walk.from) > FASTEST ? `${walk.metres} m in ${(walk.to - walk.from).toFixed(1)} s is faster than a person moves.` : undefined;
};

/** Frames between the ground points of a walk, and between those that hold the person where it ended. */
const STEP = 10;
const HOLD = 15;

/**
 * The walk as ground points of the clip: standing until it starts, there when it ends, and staying there. The points are
 * close together because the generator makes each segment on its own, and one without a point inside it walks anywhere.
 * The person turns toward the other in the first third of the walk; without a heading the generator walks them sideways.
 */
const waypointsOf = (shot: Shot, { subjectId, walk }: MotionChange, frames: number): SomaGenerationRequest["waypoints"] => {
  const at = (id: string) => shot.subjects.find((subject): subject is PosedSubject => subject.id === id && subject.kind !== "light");
  const [actor, other] = [at(subjectId), walk && at(walk.toward)];
  if (!walk || !actor || !other) return [];
  const start = placementAt(actor, 0);
  const goal = placementAt(other, 0).position;
  const [dx, dz] = [goal[0] - start.position[0], goal[2] - start.position[2]];
  const apart = Math.hypot(dx, dz);
  const go = Math.min(walk.metres, apart - ARM);
  if (go <= 0) return [];
  const { x, z } = toClipGround(start, start.position[0] + (dx / apart) * go, start.position[2] + (dz / apart) * go);
  const millimetres = (value: number) => Math.round(value * 1000) / 1000 || 0;
  const ease = (part: number) => part * part * (3 - 2 * part);
  const point = (frame: number, done: number) => ({
    frame, x: millimetres(x * ease(done)), z: millimetres(z * ease(done)),
    ...(done > 0 ? { heading: millimetres(Math.atan2(x, z) * ease(Math.min(1, done * 3))) } : {}),
  });
  const [first, last] = [Math.round(walk.from * KIMODO_FPS), Math.min(frames - 1, Math.round(walk.to * KIMODO_FPS))];
  const every = (from: number, to: number, step: number) => Array.from({ length: Math.ceil((to - from) / step) }, (_, index) => from + index * step);
  const path = every(first, last, Math.max(STEP, Math.ceil((last - first) / 20))).map((frame) => point(frame, (frame - first) / (last - first)));
  return [...path.filter(({ frame }) => frame >= 1), ...[...every(last, frames - 1, HOLD), frames - 1].map((frame) => point(frame, 1))];
};

/** The order as the motion generator takes it: the whole shot, back to back, on its own frame rate. */
export const motionRequest = (shot: Shot, change: MotionChange): SomaGenerationRequest => {
  const seconds = shot.time.durationFrames / shot.time.fps;
  const total = change.segments.reduce((sum, segment) => sum + segment.seconds, 0);
  const edge = (at: number) => Math.round((at / total) * Math.min(seconds, LONGEST) * KIMODO_FPS);
  let at = 0;
  const segments = change.segments.map(({ prompt, seconds: length }) => {
    const from = edge(at);
    at += length;
    return { prompt, frames: Math.max(KIMODO_MIN_SEGMENT_FRAMES, edge(at) - from) };
  });
  const waypoints = waypointsOf(shot, change, segments.reduce((sum, segment) => sum + segment.frames, 0));
  // The same words again mean the director wants another take of them.
  const graph = motionConditionGraph(shot);
  const words = JSON.stringify([segments, waypoints]);
  const seeds = Object.values(graph?.sources ?? {}).filter((source) => JSON.stringify([source.segments, source.waypoints ?? []]) === words).map(({ seed }) => seed);
  return { segments, waypoints, constraints: [], seed: seeds.length ? Math.max(...seeds) + 1 : 0 };
};

/** How a member writes a motion. The words go to the motion generator, and later to the video model in the person's name. */
export const MOTION_WORDS = `A motion covers the whole shot in 1 to 5 segments whose \`seconds\` add up to its length. Each \`prompt\` starts with "A person" and says one plain body movement anyone could act from the words alone: legs, trunk, arms. No names, feelings, faces, camera or props. Repeat the parts of the old motion that should stay word for word. When the person goes toward someone, \`walk\` says toward whom, how many metres (a step is about 0.6), and from which second to which; the scene then gives the direction and turns them to face that person, so the prompt only says how they walk. Otherwise \`walk\` is null.`;
