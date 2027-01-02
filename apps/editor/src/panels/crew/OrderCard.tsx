import { hasLook, looksOf, lookWords } from "../../domain/crew/looks";
import { many, tr } from "../../domain/language";
import type { Order } from "../../domain/crew/session";
import { Badge } from "./Member";
import type { Room } from "./crewContext";

const handsName = (hands: "off" | "steady" | "active" | "walk") => ({ off: tr("없음", "none"), steady: tr("차분함", "steady"), active: tr("활발함", "active"), walk: tr("걸음", "walking") })[hands];
const stateName = (state: "asked" | "working" | "done") => ({ asked: tr("허락", "Allow"), working: tr("만드는 중", "Making it"), done: tr("허락함", "Allowed") })[state];

/** A change to the proxy a member asks for. The director only says yes. */
export const OrderCard = ({ order, room }: { order: Order; room: Room }) => {
  const { change } = order;
  const nameOf = (id: string) => room.stage.shot.subjects.find((subject) => subject.id === id)?.name ?? id;
  const name = change.kind === "hands" ? "" : nameOf(change.subjectId);
  const actor = change.kind === "look" ? room.stage.shot.subjects.find((subject) => subject.id === change.subjectId) : undefined;
  // The room forgets what was allowed when it is opened again. The scene does not.
  const turned = change.kind === "look" && actor?.kind === "human" && change.looks.every((look) => hasLook(looksOf(actor.gazeCues, room.stage.shot.time), look));
  const state = turned ? "done" : room.orders.of(order.id);
  return <li className="crew-order"><Badge member={order.by} />
    <div><p>{order.ko}</p>
      <small>{change.kind === "hands" ? `${tr("손떨림", "Hand shake:")} ${handsName(change.profile)}` : change.kind === "light" ? tr(`${name} 조명 ${change.color}, 세기 ${change.intensity}`, `Light ${name}: ${change.color}, intensity ${change.intensity}`) : change.kind === "alive" ? tr(`${name} 대기 연기 켜기`, `Turn on idle acting for ${name}`) : change.kind === "look" ? `${name}: ${change.looks.map((look) => lookWords(look, nameOf)).join(", ")}` : tr(`${name}의 동작 전체를 다시 만듭니다`, `Makes all of ${name}'s motion again`)}</small>
      {change.kind === "motion" && <details><summary>{tr(`동작 ${change.segments.length}마디`, many(change.segments.length, "movement"))}</summary><ol className="crew-motion">{change.segments.map((segment, index) => <li key={index}><small>{segment.seconds.toFixed(1)}{tr("초", " s")}</small><span lang="en">{segment.prompt}</span></li>)}</ol>
        {change.walk && <small>{change.walk.from.toFixed(1)}–{change.walk.to.toFixed(1)}{tr(`초에 ${nameOf(change.walk.toward)} 쪽으로`, ` s, toward ${nameOf(change.walk.toward)}:`)} {change.walk.metres.toFixed(1)} m</small>}</details>}
    </div>
    <button type="button" disabled={state === "working" || state === "done" || !room.orders.possible(order) || (change.kind === "motion" && room.orders.animating)} onClick={() => room.orders.allow(order)}>{stateName(state)}</button></li>;
};
