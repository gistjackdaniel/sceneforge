import { useRef, useState } from "react";
import { finishLines } from "../../domain/crew/finishReport";
import { hasLook, lookKo, looksOf, withLook } from "../../domain/crew/looks";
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

const CHECK_KO: Readonly<Record<string, string>> = {
  camera: "카메라", layout: "자리", performance: "움직임", identity: "인물", photoreal: "실사 질감", continuity: "이어짐", edit_blend: "이음매", direction: "감독의 글",
};

const NoteCard = ({ note, room, onSeek }: { note: Note; room: Room; onSeek?: () => void }) => {
  const stale = room.stale.find((item) => item.kind === "note" && item.id === note.id);
  const who = note.subjectId === null ? "화면 전체" : room.stage.shot.subjects.find((subject) => subject.id === note.subjectId)?.name ?? "?";
  const about = room.stage.shot.subjects.find((subject) => subject.id === note.subjectId);
  const actor = about?.kind === "human" ? about : undefined;
  const looks = looksOf(actor?.gazeCues, room.stage.shot.time);
  const nameOf = (id: string) => room.stage.shot.subjects.find((subject) => subject.id === id)?.name ?? id;
  const look = note.look;
  const inScene = look && hasLook(looks, look);
  const put = (next?: Note) => room.decide((now) => ({ ...now, notes: now.notes.flatMap((item) => (item.id === note.id ? (next ? [next] : []) : [item])) }));
  return <li className="crew-note" data-off={!note.on || Boolean(stale) || undefined}>
    <label><input type="checkbox" checked={note.on} aria-label={`메모 반영: ${note.ko}`} onChange={(event) => put({ ...note, on: event.target.checked })} />
      <span><small>{who} · {CHECK_KO[note.check] ?? note.check}{stale ? ` · ${stale.lineGone ? "고치던 문장이 빠져" : "프록시가 바뀌어"} 빠짐` : ""}</small>{note.ko}</span></label>
    {onSeek && note.seconds !== undefined && <button type="button" onClick={onSeek}>{note.seconds.toFixed(1)}초</button>}
    {look && actor && !stale && <button type="button" disabled={inScene} title={`${nameOf(actor.id)}의 고개가 ${lookKo(look, nameOf)} 향하게 합니다.`}
      onClick={() => turnHead(room.stage.shot, actor, withLook(looks, look)).forEach(room.send)}>{inScene ? "프록시에 있음" : "프록시에 시선 넣기"}</button>}
    <button type="button" aria-label="메모 지우기" onClick={() => put()}>지우기</button>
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
  const working = finishing.working ?? (room.crew.running?.kind === "grade" ? "컬러와 컴프가 컷을 보는 중" : undefined);
  const told = selected && production.notes.some((note) => note.on && note.jobId === selected.jobId);
  const receipt = selected?.edit && editReceiptLine(selected.edit);
  return <>
    <section className="crew-section" aria-labelledby="crew-make">
      <h3 id="crew-make">컷 만들기</h3>
      <p className="crew-quiet">{selected ? !compared ? "프록시와 글이 지금 말하는 대로 다시 만듭니다." : live.changed ? `지난 컷 뒤로 프롬프트 ${live.changed}문장이 달라졌습니다.` : "지난 컷과 같은 프롬프트입니다." : "두 팀이 정리한 프록시와 글로 첫 컷을 만듭니다."}
        {production.notes.some((note) => note.on) ? ` 고칠 곳 ${production.notes.filter((note) => note.on).length}개가 들어갑니다.` : ""}</p>
      <div className="crew-actions">
        {anchor && <button type="button" className="scene-primary" disabled={busy || !room.ready} onClick={() => generate({ anchorJobId: anchor.jobId, until })}>바뀐 곳만 다시</button>}
        <button type="button" className={anchor ? "" : "scene-primary"} disabled={busy || !room.ready || shot.camera.status !== "ready"} onClick={() => generate({ until })}>{selected ? "전체를 다시" : "컷 만들기"}</button>
      </div>
      <label className="crew-check"><input type="checkbox" checked={until} disabled={busy || !review?.available} onChange={(event) => setUntil(event.target.checked)} />
        프록시와 글에 맞을 때까지 스스로 고쳐 만들기 (최대 {review?.attempts ?? 2}번)</label>
      {job?.message && <p className={job.status === "failed" ? "crew-warn" : busy ? "crew-live" : "crew-quiet"} role="status">{job.message}</p>}
    </section>

    {selected && <section className="crew-section" aria-labelledby="crew-dailies">
      <h3 id="crew-dailies">컷 보기</h3>
      {dailies.clips.length > 1 && <div className="crew-takes" role="group" aria-label="컷 고르기">{dailies.clips.map((clip, index) => <button type="button" key={clip.jobId} aria-pressed={clip.jobId === selected.jobId} onClick={() => dailies.select(clip.jobId)}>
        {dailies.clips.length - index}번 컷{clip.edit ? " · 일부" : ""}</button>)}</div>}
      <ClipCompare clip={h3ClipUri(selected.jobId)} proxy={h3ProxyUri(selected.jobId)} video={video} at={at} />
      {receipt && <p className="crew-quiet">{receipt}</p>}
      <div className="crew-verdict">
        <Badge member="cleanup" />
        <p>{dailies.comparing ? "컷과 프록시를 프레임마다 견주어 보는 중입니다."
          : !verdict || verdict.verdict === undefined ? "아직 프록시와 견주어 보지 않았습니다."
          : verdict.verdict === null ? `판정을 받지 못했습니다. ${verdict.error ?? ""}`
          : verdict.verdict === "PASS" ? "프록시와 감독님 글에 맞습니다." : `프록시나 글과 다른 곳이 ${verdict.defects?.length ?? 0}개 있습니다. ${told ? "메모로 적어 다음 프롬프트에 넣었습니다." : "아래 메모를 켜면 다음 프롬프트에 들어갑니다."}`}</p>
        <button type="button" disabled={dailies.comparing || !review?.available} title={review?.reason} onClick={dailies.compare}>{verdict?.verdict === undefined ? "견주어 보기" : "다시 보기"}</button>
      </div>
      {dailies.error && <p className="crew-warn">{dailies.error}</p>}
    </section>}

    {notes.length > 0 && <section className="crew-section" aria-labelledby="crew-notes">
      <h3 id="crew-notes">고칠 곳</h3>
      <p className="crew-quiet">켜 둔 메모는 다음 컷의 프롬프트에 들어갑니다.</p>
      {unseen.length > 0 && <div className="crew-ask"><p><Badge member="storyboard" /> 글에서 {unseen.length}곳이 컷에 안 나왔어요. 영상 모델은 표정보다 몸을 훨씬 잘 따라와요. 같은 뜻을 몸짓으로 바꿔 볼까요?</p>
        <button type="button" disabled={!free} onClick={() => void hand()}>{asking || room.crew.running?.kind === "writing" ? "바꾸는 중" : "몸짓으로 바꿔 줘"}</button></div>}
      {unlit.length > 0 && <div className="crew-ask"><p><Badge member="comp" /> 회의에서 정한 룩 {unlit.length}개가 컷에 안 나왔어요. 같은 말로는 또 안 나와요. 두 팀이 이 화면에서 더 크게 보이는 것으로 바꿔 볼까요?</p>
        <button type="button" onClick={() => room.go("direction")}>룩 회의로</button></div>}
      {tiny.map((fact) => <div key={fact.id} className="crew-ask"><p><Badge member="previs" /> {fact.ko}. 메모로는 잘 안 고쳐져요. 더 가까운 샷을 보여 드릴까요?</p>
        <button type="button" onClick={() => room.go("direction")}>샷 제안으로</button></div>)}
      <ul className="crew-list">{notes.map((note) => <NoteCard key={note.id} note={note} room={room} onSeek={note.jobId === selected?.jobId && note.seconds !== undefined ? () => setAt({ seconds: note.seconds! }) : undefined} />)}</ul>
    </section>}

    {selected && <section className="crew-section" aria-labelledby="crew-finish">
      <h3 id="crew-finish">마무리</h3>
      <p className="crew-quiet">컬러와 컴프가 컷을 보고 값을 정하고, 클린업·업스케일·마스터링이 실제 파일로 만듭니다. 원본 컷은 그대로 둡니다.</p>
      <div className="crew-actions"><button type="button" className="scene-primary" disabled={Boolean(working)} onClick={() => finishing.start(selected.jobId)}>{finished ? "다시 마무리" : "마무리 맡기기"}</button></div>
      {working && <p className="crew-live" role="status">{working}</p>}
      {finishing.error && <p className="crew-warn">{finishing.error}</p>}
      {finished && <>
        <video className="crew-master" controls playsInline preload="metadata" src={h3MasterUri(selected.jobId, finished.key)} aria-label="마스터" />
        <ul className="crew-list">{finishLines(finished.report).map((line) => <li key={line.member} className="crew-finish" data-did={line.did || undefined}><Badge member={line.member} /><p>{line.ko}</p></li>)}</ul>
        {finished.notes.map((note, index) => <p key={index} className="crew-quiet"><Badge member={note.by} /> {note.ko}</p>)}
        <a href={h3MasterUri(selected.jobId, finished.key)} download={`${shot.name || shot.id}-master.mp4`}>마스터 내려받기</a>
      </>}
    </section>}
  </>;
};
