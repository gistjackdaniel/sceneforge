import { useMemo, useState } from "react";
import { many, tr } from "../../domain/language";
import { readShot, shotSentence } from "../../domain/crew/framing";
import { rebased } from "../../domain/crew/facts";
import type { Choice, Craft } from "../../domain/crew/production";
import { ideaKindName, type Finding, type ShotProposal } from "../../domain/crew/session";
import { ideaSentence } from "../../domain/crew/shotIdea";
import { habitsOf, tasteOf } from "../../domain/crew/taste";
import { Badge, Badges } from "./Member";
import { OrderCard } from "./OrderCard";
import { RoomThread } from "./RoomThread";
import type { Room } from "./crewContext";
import { useDraft } from "./useDraft";
import { useProposalViews, type ProposalView } from "./useProposalViews";

const moods = () => [
  tr("말하지 않은 긴장", "Tension nobody names"), tr("어색한 반가움", "An awkward welcome"), tr("들킨 마음", "A feeling found out"), tr("혼자 남은 느낌", "Left alone"), tr("곧 무슨 일이 날 것 같음", "Something is about to happen"),
];
const craftName = (craft: Craft): string => ({ light: tr("빛", "Light"), colour: tr("색", "Colour"), air: tr("공기", "Air"), depth: tr("깊이", "Depth"), behaviour: tr("몸짓", "Gesture"), sound: tr("소리", "Sound") })[craft];

const Source = ({ finding }: { finding: Finding }) => <li>
  <q lang="en">{finding.quote}</q>
  <span>{finding.ko}</span>
  <a href={finding.url} target="_blank" rel="noreferrer">{finding.film ? `${finding.film} · ` : ""}{finding.title}</a>
</li>;

const Proposal = ({ proposal, view, findings, room, mood }: {
  proposal: ShotProposal; view: ProposalView | { failed: string } | undefined; findings: readonly Finding[]; room: Room; mood: string;
}) => {
  const [refusing, setRefusing] = useState(false);
  const [why, setWhy] = useState("");
  const staged = view && "staged" in view ? view : undefined;
  const showing = room.stagedId === proposal.id;
  const verdict = [...room.taste].reverse().find((entry) => entry.title === proposal.title && entry.mood === mood);
  const nameOf = (id: string) => room.stage.shot.subjects.find((subject) => subject.id === id)?.name ?? id;
  const answer = (kept: boolean) => {
    room.remember(tasteOf(proposal, mood, kept, new Date().toISOString(), why));
    setRefusing(false);
    setWhy("");
  };
  return <article className="crew-proposal" data-showing={showing || undefined} data-refused={verdict && !verdict.kept || undefined}>
    <header><span className="crew-kind" data-kind={proposal.kind}>{ideaKindName(proposal.kind)}</span><h4>{proposal.title}</h4></header>
    <button type="button" className="crew-strip-stills" disabled={!staged} aria-label={`${proposal.title}: ${tr("월드에서 보기", "see it in the world")}`}
      onClick={() => staged && room.onStage(showing ? undefined : staged.staged)}>
      {staged ? staged.stills.map((still, index) => <img key={index} src={still} alt={[tr("시작", "Start"), tr("가운데", "Middle"), tr("끝", "End")][index]} />)
        : view && "failed" in view ? <span>{view.failed}</span> : <span>{tr("월드에 카메라를 세우는 중", "Setting the camera in the world")}</span>}
    </button>
    <p className="crew-mono">{staged?.sentence || ideaSentence(proposal.idea, nameOf)}</p>
    {staged && staged.changed.length > 0 && <p className="crew-quiet">{tr("이 월드에서 달라진 점", "Changed in this world")}: {staged.changed.join(", ")}</p>}
    <p>{proposal.why}</p>
    <dl className="crew-pair"><dt>{tr("잃는 것", "Costs")}</dt><dd>{proposal.cost}</dd><dt>{tr("볼 곳", "Look for")}</dt><dd>{proposal.watch}</dd></dl>
    {proposal.findings.length > 0 && <details><summary>{tr(`근거 ${proposal.findings.length}개`, many(proposal.findings.length, "source"))}</summary>
      <ul className="crew-sources">{findings.filter((finding) => proposal.findings.includes(finding.id)).map((finding) => <Source key={finding.id} finding={finding} />)}</ul></details>}
    <div className="crew-actions">
      <button type="button" aria-pressed={showing} disabled={!staged} onClick={() => staged && room.onStage(showing ? undefined : staged.staged)}>{showing ? tr("내 샷으로 돌아가기", "Back to my shot") : tr("월드에서 보기", "See it in the world")}</button>
      <button type="button" className="scene-primary" disabled={!staged} onClick={() => {
        if (!staged) return;
        room.onStage(undefined);
        room.send(staged.staged.command);
        answer(true);
        room.say(tr(`“${proposal.title}”을 이 샷의 카메라로 정했습니다. 프리비즈가 새 테이크로 넣었습니다.`, `“${proposal.title}” is now this shot's camera. Previs added it as a new take.`));
      }}>{tr("이 샷으로", "Use this shot")}</button>
      <button type="button" onClick={() => setRefusing(!refusing)} aria-expanded={refusing}>{tr("아니요", "No")}</button>
    </div>
    {refusing && <form className="crew-inline" onSubmit={(event) => { event.preventDefault(); answer(false); }}>
      <input aria-label={tr("거절한 이유", "Why not")} placeholder={tr("왜 아닌가요? 다음 제안이 이 말을 읽습니다", "Why not? The next proposals read this")} value={why} onChange={(event) => setWhy(event.target.value)} autoFocus />
      <button type="submit">{tr("남기기", "Save")}</button>
    </form>}
    {verdict && !refusing && <p className="crew-quiet">{verdict.kept ? tr("골랐던 샷", "You chose this one") : `${tr("거절한 샷", "You turned this down")}${verdict.why ? `: ${verdict.why}` : ""}`}</p>}
  </article>;
};

const ChoiceCard = ({ choice, room }: { choice: Choice; room: Room }) => {
  const mine = room.production.choices.find((item) => item.id === choice.id);
  const kept = Boolean(mine?.kept);
  const stale = kept ? room.stale.find((item) => item.kind === "choice" && item.id === choice.id) : undefined;
  const missed = kept && room.production.notes.some((note) => note.on && note.check === "direction" && note.about === choice.en);
  const put = (next: Choice) => room.decide((production) => ({ ...production, choices: [...production.choices.filter((item) => item.id !== next.id), next] }));
  return <article className="crew-choice" data-kept={kept || undefined}>
    <header><span className="crew-craft">{craftName(choice.craft)}</span><Badges members={choice.by} /></header>
    <p>{choice.ko}</p>
    <p className="crew-quiet">{choice.why}</p>
    <p className="crew-breaks">{tr("뻔한 버전", "The obvious version")}: <s>{choice.breaks}</s></p>
    {stale && <p className="crew-warn">{tr("프록시가 바뀌어 지금은 프롬프트에서 빠져 있습니다.", "The proxy changed, so this is out of the prompt for now.")}</p>}
    {missed && !stale && <p className="crew-warn">{tr("지난 컷에 안 나왔습니다. 같은 말로는 또 안 나오니, 빼거나 회의를 다시 모아 바꾸세요.", "It did not show in the last cut. The same words will not show it next time either, so remove it or meet again and change it.")}</p>}
    <details><summary>{tr("영상 모델이 읽는 문장", "What the video model reads")}</summary><p lang="en" className="crew-mono">{choice.en}</p></details>
    <div className="crew-actions">
      <button type="button" aria-pressed={kept} className={kept ? "" : "scene-primary"} onClick={() => put({ ...(mine ?? choice), kept: !kept })}>{kept ? tr("빼기", "Remove") : tr("채택", "Adopt")}</button>
      {stale && <button type="button" onClick={() => put({ ...mine!, basis: rebased(mine!.basis, room.facts) })}>{tr("바뀐 프록시에서도 유지", "Keep it on the changed proxy")}</button>}
    </div>
  </article>;
};

export const DirectionDesk = ({ room }: { room: Room }) => {
  const { stage, production, crew, world } = room;
  const direction = useDraft(production.direction ?? "", (text) => room.decide((now) => ({ ...now, direction: text.trim() || undefined })));
  const shots = crew.latest("shots");
  const meeting = crew.latest("room");
  const [mood, setMood] = useState("");
  const [said, setSaid] = useState("");
  const [asking, setAsking] = useState<"shots" | "room">();
  const reading = useMemo(() => readShot(stage), [stage]);
  const now = reading && shotSentence(reading);
  const chosen = room.taste.filter((entry) => entry.kept).length;
  const proposals = shots?.result?.proposals;
  const views = useProposalViews({ stage, proposals, world, ready: room.ready });
  const habits = useMemo(() => habitsOf(room.taste), [room.taste]);
  const closed = !crew.availability?.available;
  const busy = Boolean(crew.running) || Boolean(asking);
  const ask = async (kind: "shots" | "room") => {
    setAsking(kind);
    try {
      room.onStage(undefined);
      const shot = await room.brief();
      if (kind === "shots") await crew.start({ kind, shot, mood: mood.trim() || production.direction?.trim().slice(0, 200) || tr("긴장", "Tension") });
      else {
        await crew.start({ kind, shot, keep: production.choices.filter((choice) => choice.kept).slice(0, 8), ...(said.trim() ? { said: said.trim() } : {}) });
        setSaid("");
      }
    } catch (error) {
      room.say(error instanceof Error ? error.message : tr("팀을 부르지 못했습니다.", "The crew could not be called."));
    } finally {
      setAsking(undefined);
    }
  };
  // Choices of earlier meetings that are still on the shot stay in view.
  const choices = [...(meeting?.result?.choices ?? []), ...production.choices.filter((choice) => choice.kept && !meeting?.result?.choices.some((item) => item.id === choice.id))];

  return <>
    <section className="crew-section">
      <label className="crew-field">{tr("관객이 느껴야 할 것", "What the audience should feel")}
        <textarea rows={3} value={direction.text} placeholder={tr("예: 반갑게 인사하는데, 말하지 않은 일이 있다는 게 새어 나온다.", "For example: a warm greeting, and something unsaid leaks out of it.")} onChange={(event) => direction.change(event.target.value)} onBlur={direction.commit} /></label>
      <div className="crew-now"><Badge member="previs" /><p>{now ? <>{tr("지금 샷은 ", "Your shot now: ")}<strong>{tr(now.ko, now.en)}</strong>{tr("입니다.", ".")}</> : tr("아직 카메라가 없습니다.", "There is no camera yet.")}</p></div>
    </section>

    <section className="crew-section" aria-labelledby="crew-shots">
      <h3 id="crew-shots">{tr("샷 제안", "Shot proposals")}</h3>
      <p className="crew-quiet">{tr("프리비즈와 스토리보드가 그 감정을 만들어 온 샷을 웹에서 찾아 읽고, 이 월드에 직접 세워 보여 줍니다.", "Previs and Storyboard read on the web how films have made that feeling, then set each shot up in this world to show you.")}</p>
      <form className="crew-inline" onSubmit={(event) => { event.preventDefault(); void ask("shots"); }}>
        <input aria-label={tr("원하는 분위기", "The mood you want")} list="crew-moods" placeholder={tr("어떤 분위기인가요?", "What is the mood?")} value={mood} onChange={(event) => setMood(event.target.value)} />
        <datalist id="crew-moods">{moods().map((item) => <option key={item} value={item} />)}</datalist>
        <button type="submit" className="scene-primary" disabled={closed || busy || !room.ready}>{asking === "shots" ? tr("프록시를 찍는 중", "Photographing the proxy") : tr("제안받기", "Propose shots")}</button>
      </form>
      {shots?.status === "running" && <p className="crew-live" role="status">{shots.message}</p>}
      {(shots?.status === "failed") && <p className="crew-warn">{shots.message}</p>}
      {proposals && shots?.result && <p className="crew-quiet">“{shots.result.mood}” · {tr(`근거 ${shots.result.findings.length}개 · ${proposals.length}개 샷`, `${many(shots.result.findings.length, "source")} · ${many(proposals.length, "shot")}`)}</p>}
      {proposals?.map((proposal) => <Proposal key={`${shots!.id}-${proposal.id}`} proposal={proposal} view={views.get(proposal.id)} findings={shots!.result!.findings} room={room} mood={shots!.result!.mood} />)}
    </section>

    <section className="crew-section" aria-labelledby="crew-room">
      <h3 id="crew-room">{tr("룩 회의", "Look meeting")}</h3>
      <p className="crew-quiet">{tr("샷 팀이 안을 내면 레퍼런스 팀이 프록시를 근거로 되받습니다. 누구나 떠올릴 그림은 회의에서 먼저 버립니다.", "The shot team pitches, and the reference team answers from the proxy. Pictures anyone would think of are thrown out first.")}</p>
      <form className="crew-inline" onSubmit={(event) => { event.preventDefault(); void ask("room"); }}>
        <input aria-label={tr("두 팀에게 한마디", "A word to both teams")} placeholder={meeting ? tr("방금 안에 대해 한마디 (선택)", "A word on these looks (optional)") : tr("두 팀에게 한마디 (선택)", "A word to both teams (optional)")} value={said} onChange={(event) => setSaid(event.target.value)} />
        {crew.running?.kind === "room" ? <button type="button" onClick={() => crew.cancel(crew.running!.id)}>{tr("멈추기", "Stop")}</button>
          : <button type="submit" className="scene-primary" disabled={closed || busy || !room.ready || !reading}>{asking === "room" ? tr("프록시를 찍는 중", "Photographing the proxy") : meeting ? tr("다시 모으기", "Meet again") : tr("회의 열기", "Open the meeting")}</button>}
      </form>
      {meeting && <RoomThread session={meeting} facts={room.facts} />}
      {choices.length > 0 && <div className="crew-choices">{choices.map((choice) => <ChoiceCard key={choice.id} choice={choice} room={room} />)}</div>}
      {Boolean(meeting?.result?.orders.length) && <><h4>{tr("프록시를 이렇게 바꿔도 될까요?", "May we change the proxy like this?")}</h4><ul className="crew-orders">{meeting!.result!.orders.map((order) => <OrderCard key={order.id} order={order} room={room} />)}</ul></>}
      {Boolean(meeting?.result?.dropped.length) && <details><summary>{tr(`회의에서 버린 안 ${meeting!.result!.dropped.length}개`, `${many(meeting!.result!.dropped.length, "idea")} dropped in the meeting`)}</summary>
        <ul className="crew-dropped">{meeting!.result!.dropped.map((item, index) => <li key={index}><span>{item.ko}</span><small>{item.why}</small></li>)}</ul></details>}
    </section>

    <section className="crew-section" aria-labelledby="crew-taste">
      <h3 id="crew-taste">{tr("감각 노트", "Your taste")}</h3>
      {room.taste.length === 0 ? <p className="crew-quiet">{tr("고르고 거절한 샷이 여기에 쌓이고, 다음 제안이 이 기록을 읽습니다.", "The shots you choose and turn down are kept here, and the next proposals read them.")}</p> : <>
        <p className="crew-quiet">{tr(`고른 샷 ${chosen}개, 거절한 샷 ${room.taste.length - chosen}개. 다음 제안이 이 기록을 읽습니다.`, `${many(chosen, "shot")} chosen, ${room.taste.length - chosen} turned down. The next proposals read this.`)}</p>
        {habits.length > 0 && <ul className="crew-habits">{habits.slice(0, 5).map((habit) => <li key={`${habit.trait}-${habit.ko}`}>{habit.ko} <small>{tr(`고름 ${habit.kept} · 거절 ${habit.turnedDown}`, `chosen ${habit.kept} · turned down ${habit.turnedDown}`)}</small></li>)}</ul>}
      </>}
    </section>
  </>;
};
