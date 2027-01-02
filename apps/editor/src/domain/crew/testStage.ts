import { readFileSync } from "node:fs";
import { actorStage, type ActorStage } from "../performance/compose";
import { createEvalShot, type EvalShotId, type EvalVariantId } from "../sceneAuthoring/evalShots";
import { somaMotionSchema, type SomaMotion } from "../sceneAuthoring/somaMotion";
import { motionConditionGraph } from "../shot/motionConditions";
import type { Shot } from "../shot/types";

/** Test support: a shot staged with its real clips from `public/motions`, as the editor stages it. */
const loaded = new Map<string, SomaMotion>();
const clip = (uri: string) => {
  const known = loaded.get(uri) ?? somaMotionSchema.parse(JSON.parse(readFileSync(new URL(`../../../public${uri}`, import.meta.url), "utf8")));
  loaded.set(uri, known);
  return known;
};

export const stageOf = (shot: Shot): ActorStage => {
  const graph = motionConditionGraph(shot);
  return actorStage(shot, graph, new Map(Object.entries(graph?.sources ?? {}).map(([id, source]) => [id, clip(source.uri)])));
};

export const evalStage = (id: EvalShotId | EvalVariantId): ActorStage => stageOf(createEvalShot(id));
