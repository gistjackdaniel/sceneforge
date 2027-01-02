import { useEffect, useRef } from "react";
import { many, tr } from "../../domain/language";
import type { Fact } from "../../domain/crew/facts";
import { teamOf } from "../../domain/crew/roster";
import type { RoomMessage, SessionOf, Stance } from "../../domain/crew/session";
import { Badge, memberName } from "./Member";

const stanceName = (stance: Stance): string => ({ build: tr("보태기", "Builds on it"), trade: tr("바꾸자", "Trades"), block: tr("막기", "Blocks") })[stance];
const outcomeName = (outcome: NonNullable<RoomMessage["outcome"]>): string => ({ kept: tr("살림", "Kept"), withdrawn: tr("거둠", "Withdrawn"), cut: tr("버림", "Cut") })[outcome];

const Line = ({ message, facts }: { message: RoomMessage; facts: ReadonlyMap<string, Fact> }) => {
  const from = message.from;
  const cited = message.cites.map((id) => facts.get(id)?.ko).filter(Boolean);
  return <li className="crew-line" data-team={from === "director" ? "director" : teamOf(from)}>
    <Badge member={from} />
    <div>
      <p className="crew-who">{memberName(from)}
        {message.step === "reply" && message.to[0] && <span> → {memberName(message.to[0])}</span>}
        {message.stance && <em data-stance={message.stance}>{stanceName(message.stance)}</em>}
        {message.outcome && <em data-outcome={message.outcome}>{outcomeName(message.outcome)}</em>}
      </p>
      <p>{message.ko}</p>
      {cited.length > 0 && <p className="crew-cites" title={cited.join("\n")}>{tr(`근거 ${cited.length}개`, `Based on ${many(cited.length, "fact")}`)}</p>}
    </div>
  </li>;
};

/** The meeting. Each pitch keeps its own thread, so an answer stands under what it answers. */
export const RoomThread = ({ session, facts }: { session: SessionOf<"room">; facts: readonly Fact[] }) => {
  const known = new Map(facts.map((fact) => [fact.id, fact]));
  const running = session.status === "running";
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (running && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [running, session.said.length]);
  const pitches = [...new Set(session.said.flatMap((message) => (message.pitch ? [message.pitch] : [])))];
  const outside = session.said.filter((message) => !message.pitch);
  const obvious = session.result?.obvious ?? [];
  if (running) return <div className="crew-meeting" ref={list} aria-live="polite">
    <ol>{session.said.map((message) => <Line key={message.id} message={message} facts={known} />)}</ol>
    <p className="crew-live" role="status">{session.message}</p>
  </div>;
  return <div className="crew-meeting-notes">
    {session.status !== "succeeded" && <p className="crew-warn">{session.message}</p>}
    {obvious.length > 0 && <details><summary>{tr(`먼저 버린 뻔한 그림 ${obvious.length}개`, `${many(obvious.length, "obvious picture")} thrown out first`)}</summary><ul className="crew-obvious">{obvious.map((item) => <li key={item}><s>{item}</s></li>)}</ul></details>}
    {session.said.length > 0 && <details open><summary>{tr(`오간 말 ${session.said.length}마디`, `${many(session.said.length, "line")} said`)}</summary><div className="crew-meeting">
      <ol>{outside.map((message) => <Line key={message.id} message={message} facts={known} />)}</ol>
      {pitches.map((pitch) => <ol key={pitch} className="crew-pitch">{session.said.filter((message) => message.pitch === pitch).map((message) => <Line key={message.id} message={message} facts={known} />)}</ol>)}
    </div></details>}
  </div>;
};
