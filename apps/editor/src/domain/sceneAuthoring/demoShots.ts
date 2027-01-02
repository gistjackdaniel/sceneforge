import { tr } from "../language";
import type { Shot } from "../shot/types";
import { createEvalShot, EVAL_SHOTS, EVAL_VARIANTS, type EvalShotId, type EvalVariantId } from "./evalShots";
import { createPhase1DemoShot, PHASE1_SHOT_ID } from "./phase1Demo";

/** Built-in classroom shots the shot picker can install. Every one pins the classroom world. */
export const DEMO_SHOTS: Readonly<Record<string, { label: string; create: (timestamp: string) => Shot }>> = {
  [PHASE1_SHOT_ID]: { get label() { return tr("Phase 1 검증 샷", "Phase 1 test shot"); }, create: createPhase1DemoShot },
  ...Object.fromEntries((Object.keys(EVAL_SHOTS) as EvalShotId[]).map((id) => [id, { label: EVAL_SHOTS[id].name, create: (timestamp: string) => createEvalShot(id, timestamp) }])),
  ...Object.fromEntries((Object.keys(EVAL_VARIANTS) as EvalVariantId[]).map((id) => [id, { label: EVAL_VARIANTS[id].name, create: (timestamp: string) => createEvalShot(id, timestamp) }])),
};

export const isDemoShotId = (id: string): boolean => Object.prototype.hasOwnProperty.call(DEMO_SHOTS, id);
