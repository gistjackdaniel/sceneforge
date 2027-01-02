import { rebased } from "../../domain/crew/facts";
import { many, tr } from "../../domain/language";
import { unsettled, type Stale } from "../../domain/crew/brief";
import { Badge } from "./Member";
import { cuesOf, looksOf, lookWords } from "../../domain/crew/looks";
import { OrderCard } from "./OrderCard";
import { PromptSheetView } from "./PromptSheetView";
import type { Room } from "./crewContext";
import { useDraft } from "./useDraft";
import { useHandOver } from "./useHandOver";
import type { LivePrompt } from "./usePromptSheet";

const second = (value: number) => `${value.toFixed(1)}${tr("초", " s")}`;

const LIST = { beat: "beats", line: "lines", choice: "choices", note: "notes" } as const;

const StaleCard = ({ stale, room }: { stale: Stale; room: Room }) => {
  const list = LIST[stale.kind];
  const keep = () => room.decide((now) => ({ ...now, [list]: now[list].map((item) => (item.id === stale.id ? { ...item, basis: rebased(item.basis, room.facts) } : item)) }));
  const drop = () => room.decide((now) => ({ ...now, [list]: (now[list] as { id: string }[]).filter((item) => item.id !== stale.id) }));
  return <li className="crew-stale">
    <p>{stale.ko}</p>
    {stale.moved.length > 0 ? <dl className="crew-pair">{stale.moved.map((moved) => <div key={moved.id}><dt>{tr("그때", "Then")}</dt><dd>{moved.was.ko ?? moved.was.en}</dd><dt>{tr("지금", "Now")}</dt><dd>{moved.now?.ko ?? tr("없어짐", "Gone")}</dd></div>)}</dl> : <p className="crew-quiet">{tr("말하던 사람이 샷에 없습니다.", "The person it was about is not in the shot.")}</p>}
    <div className="crew-actions">{stale.moved.length > 0 && <button type="button" onClick={keep}>{tr("그대로 유지", "Keep as it is")}</button>}<button type="button" onClick={drop}>{tr("버리기", "Drop")}</button></div>
  </li>;
};

export const WritingDesk = ({ room, live, compared }: { room: Room; live: LivePrompt; compared: boolean }) => {
  const { production, crew, stage } = room;
  const { hand, asking, free } = useHandOver(room);
  const writing = useDraft(production.writing ?? "", (text) => room.decide((now) => ({ ...now, writing: text.trim() || undefined })));
  const session = crew.latest("writing");
  const nameOf = (id: string | null) => (id === null ? tr("장면", "Scene") : stage.shot.subjects.find((subject) => subject.id === id)?.name ?? "?");
  const length = stage.shot.time.durationFrames / stage.shot.time.fps;
  const canHand = free && Boolean(writing.text.trim());
  const left = unsettled(room.stale);
  const staleBeats = new Set(left.filter((item) => item.kind === "beat" || item.kind === "line").map((item) => item.id));
  const conflicts = production.writing ? session?.result?.conflicts ?? [] : [];
  const looking = stage.shot.subjects.flatMap((actor) => (actor.kind === "human" && actor.gazeCues?.length ? [{ actor, looks: looksOf(actor.gazeCues, stage.shot.time) }] : []));
  const seek = (seconds: number) => room.onSeek(Math.min(stage.shot.time.durationFrames - 1, Math.round(seconds * stage.shot.time.fps)));
  return <>
    <section className="crew-section">
      <label className="crew-field">{tr("글 연출", "What happens in the shot")}
        <textarea rows={7} value={writing.text} placeholder={tr("예: A가 먼저 손을 든다. 아직도 여기 있을 줄 알았다는 얼굴.\nB는 고개를 드는 대신 깊이 숙인다. 숙인 채로 숨을 한 번 고른다.\nA가 작게 말한다. “늦었네.”", "For example: A raises a hand first, with the face of someone who knew B would still be here.\nB bows low instead of looking up, and takes one breath down there.\nA says quietly, “You're late.”")} onChange={(event) => writing.change(event.target.value)} onBlur={writing.commit} /></label>
      <div className="crew-actions"><button type="button" className="scene-primary" disabled={!canHand} onClick={() => void hand(writing.text)}>
        {asking ? tr("프록시를 찍는 중", "Photographing the proxy") : tr("스토리보드와 보이스에게 넘기기", "Hand it to Storyboard and Voice")}</button></div>
      {session?.status === "running" && <p className="crew-live" role="status">{session.message}</p>}
      {session?.status === "failed" && <p className="crew-warn">{session.message}</p>}
    </section>

    {left.length > 0 && <section className="crew-section" aria-labelledby="crew-stale">
      <h3 id="crew-stale">{tr("프록시가 바뀌어 빠진 결정", "Decisions the changed proxy left out")}</h3>
      <p className="crew-quiet">{tr("이 결정들이 기대던 장면이 달라졌습니다. 정할 때까지 프롬프트에 넣지 않습니다.", "The scene these decisions stood on has changed. They stay out of the prompt until you decide.")}</p>
      {staleBeats.size > 0 && <div className="crew-actions"><button type="button" className="scene-primary" disabled={!canHand} onClick={() => void hand(writing.text)}>{asking || crew.running?.kind === "writing" ? tr("다시 맞추는 중", "Fitting them again") : tr("스토리보드가 지금 프록시에 다시 맞추기", "Let Storyboard fit them to the proxy as it is")}</button></div>}
      <ul className="crew-list">{left.map((stale) => <StaleCard key={`${stale.kind}-${stale.id}`} stale={stale} room={room} />)}</ul>
    </section>}

    {(production.beats.length > 0 || production.lines.length > 0) && <section className="crew-section" aria-labelledby="crew-beats">
      <h3 id="crew-beats">{tr("비트와 대사", "Beats and lines")}</h3>
      <div className="crew-beats" style={{ "--crew-length": length } as React.CSSProperties}>
        {[...production.beats].sort((a, b) => a.from - b.from).map((beat) => <button type="button" key={beat.id} className="crew-beat" data-stale={staleBeats.has(beat.id) || undefined} onClick={() => seek(beat.from)}>
          <span className="crew-span" style={{ left: `${(beat.from / length) * 100}%`, width: `${((beat.to - beat.from) / length) * 100}%` }} />
          <small>{second(beat.from)}–{second(beat.to)} · {nameOf(beat.subjectId)}</small>{beat.ko}
        </button>)}
        {production.lines.map((line) => <button type="button" key={line.id} className="crew-beat" data-stale={staleBeats.has(line.id) || undefined} onClick={() => seek(line.at)}>
          <span className="crew-span" data-kind="line" style={{ left: `${(line.at / length) * 100}%`, width: "3px" }} />
          <small>{second(line.at)} · {nameOf(line.subjectId)} {tr("대사", "speaks")}</small>“{line.text}”
        </button>)}
      </div>
    </section>}

    {looking.length > 0 && <section className="crew-section" aria-labelledby="crew-looks">
      <h3 id="crew-looks">{tr("프록시에 넣은 시선", "Looks put in the proxy")}</h3>
      <ul className="crew-list">{looking.map(({ actor, looks }) => looks.map((look, index) => <li key={`${actor.id}-${index}`} className="crew-look">
        <span>{tr(`${actor.name}: ${lookWords(look, nameOf)} 봅니다.`, `${actor.name} looks ${lookWords(look, nameOf)}.`)}</span>
        <button type="button" onClick={() => seek(look.from + 0.4)}>{second(look.from)}</button>
        <button type="button" onClick={() => room.send({ type: "SET_SUBJECT_GAZE", shotId: stage.shot.id, subjectId: actor.id, cues: cuesOf(looks.filter((other) => other !== look), stage.shot.time) })}>{tr("빼기", "Remove")}</button></li>))}</ul>
    </section>}

    {conflicts.length > 0 && <section className="crew-section" aria-labelledby="crew-conflicts">
      <h3 id="crew-conflicts">{tr("글과 프록시가 다른 곳", "Where the writing and the proxy differ")}</h3>
      <ul className="crew-list">{conflicts.map((conflict, index) => <li key={index} className="crew-conflict"><div><Badge member="storyboard" /><p>{conflict.ko}</p></div>
        {conflict.order && <ul className="crew-orders"><OrderCard order={conflict.order} room={room} /></ul>}</li>)}</ul>
    </section>}

    <section className="crew-section" aria-labelledby="crew-prompt">
      <h3 id="crew-prompt">{tr("영상 모델이 읽을 글", "What the video model will read")}</h3>
      <PromptSheetView live={live} compared={compared} />
    </section>
  </>;
};
