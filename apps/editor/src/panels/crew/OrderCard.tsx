import { lookKo } from "../../domain/crew/looks";
import type { Order } from "../../domain/crew/session";
import { Badge } from "./Member";
import type { Room } from "./crewContext";

const HANDS_KO = { off: "없음", steady: "차분함", active: "활발함", walk: "걸음" } as const;
const SAID = { asked: "허락", working: "만드는 중", done: "허락함" } as const;

/** A change to the proxy a member asks for. The director only says yes. */
export const OrderCard = ({ order, room }: { order: Order; room: Room }) => {
  const { change } = order;
  const nameOf = (id: string) => room.stage.shot.subjects.find((subject) => subject.id === id)?.name ?? id;
  const name = change.kind === "hands" ? "" : nameOf(change.subjectId);
  const state = room.orders.of(order.id);
  return <li className="crew-order"><Badge member={order.by} />
    <div><p>{order.ko}</p>
      <small>{change.kind === "hands" ? `손떨림 ${HANDS_KO[change.profile]}` : change.kind === "light" ? `${name} 조명 ${change.color}, 세기 ${change.intensity}` : change.kind === "alive" ? `${name} 대기 연기 켜기` : change.kind === "look" ? `${name}: ${change.looks.map((look) => lookKo(look, nameOf)).join(", ")}` : `${name}의 동작 전체를 다시 만듭니다`}</small>
      {change.kind === "motion" && <details><summary>동작 {change.segments.length}마디</summary><ol className="crew-motion">{change.segments.map((segment, index) => <li key={index}><small>{segment.seconds.toFixed(1)}초</small><span lang="en">{segment.prompt}</span></li>)}</ol>
        {change.walk && <small>{change.walk.from.toFixed(1)}–{change.walk.to.toFixed(1)}초에 {nameOf(change.walk.toward)} 쪽으로 {change.walk.metres.toFixed(1)} m</small>}</details>}
    </div>
    <button type="button" disabled={state === "working" || state === "done" || !room.orders.possible(order) || (change.kind === "motion" && room.orders.animating)} onClick={() => room.orders.allow(order)}>{SAID[state]}</button></li>;
};
