import { useRef, useState } from "react";
import { many, tr } from "../../domain/language";
import { labFile } from "../../app/labFiles";
import { finishLines } from "../../domain/crew/finishReport";
import { hasLook, looksOf, lookWords, withLook } from "../../domain/crew/looks";
import { turnHead } from "../../domain/crew/orders";
import type { Note } from "../../domain/crew/production";
import { h3ClipUri, h3MasterUri, h3ProxyUri } from "../../domain/render/h3LabJob";
import { editAnchor } from "../../domain/shot/editScope";
import { editReceiptLine } from "../../domain/shot/editReceipt";
import type { ShotRenderJobView } from "../../application/services/runShotRender";
import { Badge } from "./Member";
import { ClipCompare } from "./ClipCompare";
import type { Room } from "./crewContext";
import type { Dailies } from "./useDailies";
import type { Finishing } from "./useFinishing";
import { useHandOver } from "./useHandOver";
import type { LivePrompt } from "./usePromptSheet";

const checkName = (check: string): string => ({
  camera: tr("카메라", "Camera"), layout: tr("자리", "Places"), performance: tr("움직임", "Movement"), identity: tr("인물", "Identity"), photoreal: tr("실사 질감", "Realism"),
  continuity: tr("이어짐", "Continuity"), edit_blend: tr("이음매", "Seams"), direction: tr("감독의 글", "Your writing"),
} as Readonly<Record<string, string>>)[check] ?? check;

const NoteCard = ({ note, room, onSeek }: { note: Note; room: Room; onSeek?: () => void }) => {
  const stale = room.stale.find((item) => item.kind === "note" && item.id === note.id);
  const who = note.subjectId === null ? tr("화면 전체", "Whole frame") : room.stage.shot.subjects.find((subject) => subject.id === note.subjectId)?.name ?? "?";
  const about = room.stage.shot.subjects.find((subject) => subject.id === note.subjectId);
  const actor = about?.kind === "human" ? about : undefined;
  const looks = looksOf(actor?.gazeCues, room.stage.shot.time);
  const nameOf = (id: string) => room.stage.shot.subjects.find((subject) => subject.id === id)?.name ?? id;
  const look = note.look;
  const inScene = look && hasLook(looks, look);
  const put = (next?: Note) => room.decide((now) => ({ ...now, notes: now.notes.flatMap((item) => (item.id === note.id ? (next ? [next] : []) : [item])) }));
  return <li className="crew-note" data-off={!note.on || Boolean(stale) || undefined}>
    <label><input type="checkbox" checked={note.on} aria-label={`${tr("메모 반영", "Use this note")}: ${note.ko}`} onChange={(event) => put({ ...note, on: event.target.checked })} />
      <span><small>{who} · {checkName(note.check)}{stale ? ` · ${stale.lineGone ? tr("고치던 문장이 빠져 빠짐", "out: the line it fixes is gone") : tr("프록시가 바뀌어 빠짐", "out: the proxy changed")}` : ""}</small>{note.ko}</span></label>
    {onSeek && note.seconds !== undefined && <button type="button" onClick={onSeek}>{note.seconds.toFixed(1)}{tr("초", " s")}</button>}
    {look && actor && !stale && <button type="button" disabled={inScene} title={tr(`${nameOf(actor.id)}의 고개가 ${lookWords(look, nameOf)} 향하게 합니다.`, `Turns ${nameOf(actor.id)}'s head ${lookWords(look, nameOf)}.`)}
      onClick={() => turnHead(room.stage.shot, actor, withLook(looks, look)).forEach(room.send)}>{inScene ? tr("프록시에 있음", "In the proxy") : tr("프록시에 시선 넣기", "Put this look in the proxy")}</button>}
    <button type="button" aria-label={tr("메모 지우기", "Delete the note")} onClick={() => put()}>{tr("지우기", "Delete")}</button>
  </li>;
};

export const EditingDesk = ({ room, dailies, live, compared, job, generate, finishing, review }: {
  room: Room; dailies: Dailies; live: LivePrompt;
  /** Whether `live` is measured against the selected clip's text. */
  compared: boolean;
  job?: ShotRenderJobView;
  generate(input: { anchorJobId?: string; until: boolean }): void;
  finishing: Finishing;
  review?: { available: boolean; reason?: string; attempts: number };
}) => {
  const { stage: { shot }, production } = room;
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState<{ seconds: number }>();
  const [until, setUntil] = useState(false);
  const busy = job?.status === "queued" || job?.status === "running";
  const anchor = editAnchor(shot);
  const { selected, job: record } = dailies;
  const { hand, asking, free } = useHandOver(room);
  const verdict = record?.review;
  const notes = [...production.notes].reverse();
  // What another try with the same words does not mend, and who can.
  const asked = notes.filter((note) => note.on && !room.stale.some((item) => item.kind === "note" && item.id === note.id));
  const unseen = asked.filter((note) => note.check === "direction" && production.beats.some(({ en }) => en === note.about));
  const unlit = asked.filter((note) => note.check === "direction" && production.choices.some(({ kept, en }) => kept && en === note.about));
  const tiny = room.facts.filter((fact) => fact.id.endsWith(".small-face") && asked.some((note) => note.subjectId === fact.subjectId && (note.check === "continuity" || note.check === "identity")));
  const finished = selected && finishing.finished(selected.jobId);
  const working = finishing.working ?? (room.crew.running?.kind === "grade" ? tr("컬러와 컴프가 컷을 보는 중", "Colour and Comp are watching the cut") : undefined);
  const told = selected && production.notes.some((note) => note.on && note.jobId === selected.jobId);
  const receipt = selected?.edit && editReceiptLine(selected.edit);
  return <>
    <section className="crew-section" aria-labelledby="crew-make">
      <h3 id="crew-make">{tr("컷 만들기", "Make the cut")}</h3>
      <p className="crew-quiet">{selected ? !compared ? tr("프록시와 글이 지금 말하는 대로 다시 만듭니다.", "Makes it again from what the proxy and the writing say now.") : live.changed ? tr(`지난 컷 뒤로 프롬프트 ${live.changed}문장이 달라졌습니다.`, `${many(live.changed, "sentence")} of the prompt changed since the last cut.`) : tr("지난 컷과 같은 프롬프트입니다.", "The prompt is the same as the last cut's.") : tr("두 팀이 정리한 프록시와 글로 첫 컷을 만듭니다.", "Makes the first cut from the proxy and the writing the two teams settled.")}
        {asked.length ? ` ${tr(`고칠 곳 ${asked.length}개가 들어갑니다.`, `${many(asked.length, "fix", "fixes")} will go in.`)}` : ""}</p>
      <div className="crew-actions">
        {anchor && <button type="button" className="scene-primary" disabled={busy || !room.ready} onClick={() => generate({ anchorJobId: anchor.jobId, until })}>{tr("바뀐 곳만 다시", "Only what changed")}</button>}
        <button type="button" className={anchor ? "" : "scene-primary"} disabled={busy || !room.ready || shot.camera.status !== "ready"} onClick={() => generate({ until })}>{selected ? tr("전체를 다시", "All of it again") : tr("컷 만들기", "Make the cut")}</button>
      </div>
      <label className="crew-check"><input type="checkbox" checked={until} disabled={busy || !review?.available} onChange={(event) => setUntil(event.target.checked)} />
        {tr(`프록시와 글에 맞을 때까지 스스로 고쳐 만들기 (최대 ${review?.attempts ?? 2}번)`, `Correct and make again until it follows the proxy and the writing (at most ${many(review?.attempts ?? 2, "time")})`)}</label>
      {job?.message && <p className={job.status === "failed" ? "crew-warn" : busy ? "crew-live" : "crew-quiet"} role="status">{job.message}</p>}
    </section>

    {selected && <section className="crew-section" aria-labelledby="crew-dailies">
      <h3 id="crew-dailies">{tr("컷 보기", "Watch the cut")}</h3>
      {dailies.clips.length > 1 && <div className="crew-takes" role="group" aria-label={tr("컷 고르기", "Choose a cut")}>{dailies.clips.map((clip, index) => <button type="button" key={clip.jobId} aria-pressed={clip.jobId === selected.jobId} onClick={() => dailies.select(clip.jobId)}>
        {tr(`${dailies.clips.length - index}번 컷`, `Cut ${dailies.clips.length - index}`)}{clip.edit ? tr(" · 일부", " · partial") : ""}</button>)}</div>}
      <ClipCompare clip={labFile(h3ClipUri(selected.jobId))} proxy={labFile(h3ProxyUri(selected.jobId))} video={video} at={at} />
      {receipt && <p className="crew-quiet">{receipt}</p>}
      <div className="crew-verdict">
        <Badge member="cleanup" />
        <p>{dailies.comparing ? tr("컷과 프록시를 프레임마다 견주어 보는 중입니다.", "Comparing the cut with the proxy, frame by frame.")
          : !verdict || verdict.verdict === undefined ? tr("아직 프록시와 견주어 보지 않았습니다.", "Not compared with the proxy yet.")
          : verdict.verdict === null ? `${tr("판정을 받지 못했습니다.", "No verdict came back.")} ${verdict.error ?? ""}`
          : verdict.verdict === "PASS" ? tr("프록시와 감독님 글에 맞습니다.", "It follows the proxy and your writing.") : `${tr(`프록시나 글과 다른 곳이 ${verdict.defects?.length ?? 0}개 있습니다.`, `It differs from the proxy or your writing in ${many(verdict.defects?.length ?? 0, "place")}.`)} ${told ? tr("메모로 적어 다음 프롬프트에 넣었습니다.", "Written down as fixes and put in the next prompt.") : tr("아래 메모를 켜면 다음 프롬프트에 들어갑니다.", "Switch on a note below to put it in the next prompt.")}`}</p>
        <button type="button" disabled={dailies.comparing || !review?.available} title={review?.reason} onClick={dailies.compare}>{verdict?.verdict === undefined ? tr("견주어 보기", "Compare") : tr("다시 보기", "Compare again")}</button>
      </div>
      {dailies.error && <p className="crew-warn">{dailies.error}</p>}
    </section>}

    {notes.length > 0 && <section className="crew-section" aria-labelledby="crew-notes">
      <h3 id="crew-notes">{tr("고칠 곳", "Fixes")}</h3>
      <p className="crew-quiet">{tr("켜 둔 메모는 다음 컷의 프롬프트에 들어갑니다.", "Notes left on go into the next cut's prompt.")}</p>
      {unseen.length > 0 && <div className="crew-ask"><p><Badge member="storyboard" /> {tr(`글에서 ${unseen.length}곳이 컷에 안 나왔어요. 영상 모델은 표정보다 몸을 훨씬 잘 따라와요. 같은 뜻을 몸짓으로 바꿔 볼까요?`, `${many(unseen.length, "line")} of your writing did not show in the cut. The video model follows bodies far better than faces. Shall we say the same thing with the body?`)}</p>
        <button type="button" disabled={!free} onClick={() => void hand()}>{asking || room.crew.running?.kind === "writing" ? tr("바꾸는 중", "Changing it") : tr("몸짓으로 바꿔 줘", "Say it with the body")}</button></div>}
      {unlit.length > 0 && <div className="crew-ask"><p><Badge member="comp" /> {tr(`회의에서 정한 룩 ${unlit.length}개가 컷에 안 나왔어요. 같은 말로는 또 안 나와요. 두 팀이 이 화면에서 더 크게 보이는 것으로 바꿔 볼까요?`, `${many(unlit.length, "look")} from the meeting did not show in the cut. The same words will not show next time either. Shall the two teams change it to something that reads larger in this frame?`)}</p>
        <button type="button" onClick={() => room.go("direction")}>{tr("룩 회의로", "To the look meeting")}</button></div>}
      {tiny.map((fact) => <div key={fact.id} className="crew-ask"><p><Badge member="previs" /> {fact.ko}. {tr("메모로는 잘 안 고쳐져요. 더 가까운 샷을 보여 드릴까요?", "A note rarely fixes that. Shall we show you closer shots?")}</p>
        <button type="button" onClick={() => room.go("direction")}>{tr("샷 제안으로", "To the shot proposals")}</button></div>)}
      <ul className="crew-list">{notes.map((note) => <NoteCard key={note.id} note={note} room={room} onSeek={note.jobId === selected?.jobId && note.seconds !== undefined ? () => setAt({ seconds: note.seconds! }) : undefined} />)}</ul>
    </section>}

    {selected && <section className="crew-section" aria-labelledby="crew-finish">
      <h3 id="crew-finish">{tr("마무리", "Finish")}</h3>
      <p className="crew-quiet">{tr("컬러와 컴프가 컷을 보고 값을 정하고, 클린업·업스케일·마스터링이 실제 파일로 만듭니다. 원본 컷은 그대로 둡니다.", "Colour and Comp watch the cut and set the values; Cleanup, Upscale and Mastering make the real file. The original cut stays as it is.")}</p>
      <div className="crew-actions"><button type="button" className="scene-primary" disabled={Boolean(working)} onClick={() => finishing.start(selected.jobId)}>{finished ? tr("다시 마무리", "Finish again") : tr("마무리 맡기기", "Hand over to finish")}</button></div>
      {working && <p className="crew-live" role="status">{working}</p>}
      {finishing.error && <p className="crew-warn">{finishing.error}</p>}
      {finished && <>
        <video className="crew-master" controls playsInline preload="metadata" src={labFile(h3MasterUri(selected.jobId, finished.key))} aria-label={tr("마스터", "Master")} />
        <ul className="crew-list">{finishLines(finished.report).map((line) => <li key={line.member} className="crew-finish" data-did={line.did || undefined}><Badge member={line.member} /><p>{line.ko}</p></li>)}</ul>
        {finished.notes.map((note, index) => <p key={index} className="crew-quiet"><Badge member={note.by} /> {note.ko}</p>)}
        <a href={labFile(h3MasterUri(selected.jobId, finished.key))} download={`${shot.name || shot.id}-master.mp4`}>{tr("마스터 내려받기", "Download the master")}</a>
      </>}
    </section>}
  </>;
};
