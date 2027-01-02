import type { ActorStage } from "../performance/compose";
import { shotFacts } from "./facts";
import { looksOf } from "./looks";
import { canMove } from "./orders";
import { actorsOf } from "./people";
import type { CrewShot, Still } from "./session";

/** The shot as the crew is shown it: its facts, the director's words, and frames of the proxy. */
export const crewShotOf = (stage: ActorStage, stills: readonly Still[], taste: readonly string[]): CrewShot => {
  const { shot } = stage;
  const missed = new Set((shot.production?.notes ?? []).filter((note) => note.on && note.check === "direction").map(({ about }) => about));
  return {
    shotId: shot.id, name: shot.name, seconds: shot.time.durationFrames / shot.time.fps,
    direction: shot.production?.direction ?? "", writing: shot.production?.writing ?? "",
    facts: shotFacts(stage), people: actorsOf(stage).map((actor) => ({ id: actor.id, name: actor.name, movable: canMove(actor), looks: looksOf(actor.gazeCues, shot.time) })),
    lights: shot.subjects.flatMap((subject) => (subject.kind === "light" && subject.visible !== false ? [{ id: subject.id, name: subject.name, color: subject.color, intensity: subject.intensity }] : [])),
    stills: [...stills], taste: [...taste],
    missedLooks: (shot.production?.choices ?? []).filter(({ kept, en }) => kept && missed.has(en)).map(({ en }) => en),
    missed: (shot.production?.beats ?? []).filter(({ en }) => missed.has(en)).map(({ en }) => en),
  };
};
