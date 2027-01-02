import { useCallback, useState } from "react";
import { tr } from "../../domain/language";
import { generateKimodoMotion } from "../../application/services/kimodoMotion";
import { canMove, motionRequest, turnHead } from "../../domain/crew/orders";
import type { Order } from "../../domain/crew/session";
import { defaultAmbient } from "../../domain/performance/ambient";
import { selectedTake, subjectId, type Shot, type ShotCommand } from "../../domain/shot";
import { handheldForChoice } from "../../domain/shot/handheld";

export type OrderState = "asked" | "working" | "done";
export type Orders = {
  of(id: string): OrderState;
  /** Whether the shot still has what the order changes. */
  possible(order: Order): boolean;
  allow(order: Order): void;
  /** A body is being animated. */
  animating: boolean;
};

/** The edits an order comes down to: none when what it changes has left the shot. A motion has to be made first. */
const editsOf = (shot: Shot, { change }: Order): ShotCommand[] => {
  if (change.kind === "hands") {
    const take = selectedTake(shot);
    const layer = take && handheldForChoice(take, change.profile);
    return take ? [{ type: "SET_CAMERA_HANDHELD", shotId: shot.id, takeId: take.id, ...(layer ? { handheld: layer } : {}) }] : [];
  }
  const target = shot.subjects.find((subject) => subject.id === change.subjectId);
  if (change.kind === "light") return target?.kind === "light" ? [{ type: "SET_LIGHT", shotId: shot.id, subjectId: subjectId(change.subjectId), color: change.color, intensity: change.intensity }] : [];
  if (change.kind === "look") {
    const present = change.looks.every(({ at }) => at === "floor" || shot.subjects.some((subject) => subject.id === at.subjectId && subject.visible !== false));
    return target?.kind === "human" && present ? turnHead(shot, target, change.looks) : [];
  }
  if (change.kind === "alive") return target?.kind === "human" ? [{ type: "SET_SUBJECT_AMBIENT", shotId: shot.id, subjectId: target.id, ambient: defaultAmbient(target.instanceId ?? target.id) }] : [];
  return [];
};

/**
 * Carries out what the director allows. An order is an ordinary edit of the shot, so it undoes, and what was decided on
 * the part it changes leaves the prompt until it is looked at again. The state outlives the desk the order was given at.
 */
export function useOrders({ shot, send, say, blocked }: {
  shot: () => Shot; send: (command: ShotCommand) => void; say: (notice: string) => void;
  /** Why the GPU cannot animate now. */
  blocked: () => string | undefined;
}): Orders {
  const [states, setStates] = useState<ReadonlyMap<string, OrderState>>(() => new Map());
  const put = (id: string, state: OrderState) => setStates((known) => new Map(known).set(id, state));
  const allow = useCallback((order: Order) => {
    const { change } = order;
    if (change.kind !== "motion") {
      const commands = editsOf(shot(), order);
      if (!commands.length) return;
      commands.forEach(send);
      put(order.id, "done");
      return;
    }
    const wait = blocked();
    if (wait) return say(wait);
    const animate = async () => {
      put(order.id, "working");
      try {
        const source = await generateKimodoMotion(motionRequest(shot(), change), new AbortController().signal);
        const now = shot();
        const name = now.subjects.find((subject) => subject.id === change.subjectId)?.name;
        if (!name) throw new Error(tr("동작을 만드는 동안 그 사람이 샷에서 빠졌습니다.", "That person left the shot while the motion was being made."));
        send({ type: "SET_TIMELINE_MOTION", shotId: now.id, edits: [{ subjectId: change.subjectId, source, startFrame: 0, endFrame: now.time.durationFrames }] });
        put(order.id, "done");
        say(tr(`애니메이션이 ${name}의 동작을 다시 만들어 샷에 넣었습니다.`, `Animation made ${name}'s motion again and put it in the shot.`));
      } catch (error) {
        put(order.id, "asked");
        say(error instanceof Error ? error.message : tr("동작을 만들지 못했습니다.", "The motion was not made."));
      }
    };
    void animate();
  }, [shot, send, say, blocked]);
  const possible = (order: Order) => {
    const { change } = order;
    if (change.kind !== "motion") return editsOf(shot(), order).length > 0;
    const target = shot().subjects.find((subject) => subject.id === change.subjectId);
    return Boolean(target && canMove(target));
  };
  return { of: (id) => states.get(id) ?? "asked", possible, allow, animating: [...states.values()].includes("working") };
}
