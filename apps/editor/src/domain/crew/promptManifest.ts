import { actorDirection, type ActorStage } from "../performance/compose";
import { openposeKeypoints, projectPoint } from "../render/poseKeypoints";
import { resolveCameraTakeFrames, selectedTake } from "../shot/queries";
import { shotFacts } from "./facts";
import { FRAME_SIZE } from "./framing";
import { actorsOf, personAt } from "./people";
import { readBrief, type Brief } from "./brief";

/** Samples a second. The prompt says when someone turns away to a tenth of a second, over runs of half a second. */
const RATE = 12;

/**
 * The part of a bundle's manifest that the prompt is written from, without rendering: where each body is in the frame,
 * whether the shot directs it, and the brief. The sheet the director reads comes from it (`h3_prompt.py sheet`), so it
 * follows the proxy as it is edited. A render's own manifest carries the same fields at the model's rate.
 */
export type PromptManifest = {
  width: number; height: number; fps: number; shotFps: number; shotDurationFrames: number;
  cameras: { index: number; seconds: number; people: { persistentId: string; body: ({ pixel: [number, number] } | null)[]; direction: string }[] }[];
  brief: Brief;
};

export const promptManifest = (stage: ActorStage): PromptManifest | undefined => {
  const { shot } = stage;
  const take = selectedTake(shot);
  if (!take) return undefined;
  const [width, height] = FRAME_SIZE;
  const { fps, durationFrames } = shot.time;
  const frames = Array.from({ length: Math.max(1, Math.floor((durationFrames / fps) * RATE)) }, (_, index) => (index * fps) / RATE);
  const cameras = resolveCameraTakeFrames(take, shot, { frames, imageSize: FRAME_SIZE });
  const actors = actorsOf(stage);
  return {
    width, height, fps: RATE, shotFps: fps, shotDurationFrames: durationFrames,
    cameras: frames.map((frame, index) => ({
      index, seconds: frame / fps,
      people: actors.map((actor) => ({
        persistentId: actor.id, direction: actorDirection(stage, actor, frame),
        body: openposeKeypoints(personAt(stage, actor, frame).joint).body.map((point) => {
          const seen = point && projectPoint(point, cameras[index].intrinsics.K, cameras[index].c2w);
          return seen ? { pixel: [Math.round(seen[0] * 100) / 100, Math.round(seen[1] * 100) / 100] as [number, number] } : null;
        }),
      })),
    })),
    brief: readBrief(shot, shotFacts(stage)).brief,
  };
};
