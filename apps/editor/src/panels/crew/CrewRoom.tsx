import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { many, tr } from "../../domain/language";
import { readBrief, unsettled } from "../../domain/crew/brief";
import { crewShotOf } from "../../domain/crew/crewShot";
import { referenceReadiness, shotFacts } from "../../domain/crew/facts";
import { stillFrames } from "../../domain/crew/framing";
import { deskName, DESKS, nextStep, type Desk } from "../../domain/crew/nextStep";
import { EMPTY_PRODUCTION, type Production } from "../../domain/crew/production";
import { withWriting } from "../../domain/crew/reviewNotes";
import { REFERENCE_MEMBERS, SHOT_MEMBERS, TEAM_LABEL, type MemberId } from "../../domain/crew/roster";
import type { CrewSession } from "../../domain/crew/session";
import { TASTE_LIMIT, tasteEntrySchema, tasteLines, type TasteEntry } from "../../domain/crew/taste";
import type { ActorStage } from "../../domain/performance/compose";
import { labBackendSchema, type H3Availability } from "../../domain/render/h3LabJob";
import { generateHash, type ShotCommand } from "../../domain/shot";
import { fetchLabOptions } from "../../infrastructure/connectors/video/createVideoConnector";
import { LAB_BACKEND_KEY } from "../../app/labChoice";
import { useEditorStore } from "../../state/editorStore";
import { Badge, memberName } from "./Member";
import { activeCrewDemo } from "../../demo/crewDemo";
import { DemoStrip } from "../../demo/DemoStrip";
import { DirectionDesk } from "./DirectionDesk";
import { EditingDesk } from "./EditingDesk";
import { WritingDesk } from "./WritingDesk";
import type { Room } from "./crewContext";
import { useCrewSessions } from "./useCrewSessions";
import { useDailies } from "./useDailies";
import { useFinishing } from "./useFinishing";
import { useLostCuts } from "./useLostCuts";
import { useOrders } from "./useOrders";
import { usePromptSheet } from "./usePromptSheet";
import { viewsOf, type StagedTake } from "./useProposalViews";
import type { WorldLook } from "./useWorldLook";
import "./crewRoom.css";

/** Stills of the proxy that the crew looks at. */
const STILL = [896, 512] as const;
const TASTE_KEY = "sceneforge.taste";

const readTaste = (): TasteEntry[] => {
  try {
    const parsed = tasteEntrySchema.array().safeParse(JSON.parse(globalThis.localStorage?.getItem(TASTE_KEY) ?? "[]"));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

type MemberState = { ko: string; tone: "idle" | "ready" | "partial" | "missing" | "talking" | "listening" };

/**
 * The production room. The director has three desks: direction, writing and editing. Everything else belongs to the
 * two teams, whose work is read from the shot itself.
 */
export const CrewRoom = ({ stage, ready, world, stagedId, onStage, onSeek }: {
  stage: ActorStage; ready: boolean; world: WorldLook; stagedId?: string;
  onStage(take?: StagedTake): void; onSeek(frame: number): void;
}) => {
  const { state: { ui }, dispatch } = useEditorStore();
  const { shot } = stage;
  const [desk, go] = useState<Desk>(activeCrewDemo()?.from === "finished" ? "editing" : "direction");
  const [notice, setNotice] = useState("");
  const setDesk = (next: Desk) => { if (next !== desk) setNotice(""); go(next); };
  const [taste, setTaste] = useState(readTaste);
  const [lab, setLab] = useState<Pick<H3Availability, "backends" | "review">>();
  const production = shot.production ?? EMPTY_PRODUCTION;
  const facts = useMemo(() => shotFacts(stage), [stage]);
  const { stale } = useMemo(() => readBrief(shot, facts), [shot, facts]);
  const waiting = unsettled(stale).length;
  const latest = useRef(stage);
  latest.current = stage;
  useEffect(() => { void fetchLabOptions().then(setLab); }, []);

  const send = useCallback((command: ShotCommand) => dispatch({ type: "shot", command }), [dispatch]);
  const decide = useCallback((change: (production: Production) => Production) => {
    const { shot: now } = latest.current;
    send({ type: "SET_PRODUCTION", shotId: now.id, production: change(now.production ?? EMPTY_PRODUCTION) });
  }, [send]);

  const ended = (session: CrewSession, jobId?: string) => {
    if (session.kind === "grade") return jobId ? finishing.graded(session, jobId) : undefined;
    if (session.status !== "succeeded") return;
    if (session.kind === "writing" && session.result) {
      const { beats, lines } = session.result;
      decide((now) => withWriting(now, beats, lines));
      setNotice(tr(`스토리보드가 비트 ${beats.length}개를, 보이스가 대사 ${lines.length}줄을 샷에 넣었습니다.`, `Storyboard put ${many(beats.length, "beat")} and Voice put ${many(lines.length, "line")} into the shot.`));
    }
  };
  const crew = useCrewSessions(shot.id, ended);
  const crewNow = useRef(crew);
  crewNow.current = crew;
  const finishing = useFinishing({
    crew: useCallback(() => crewNow.current, []),
    brief: useCallback(() => crewShotOf(latest.current, [], []), []),
    choices: useCallback(() => (latest.current.shot.production?.choices ?? []).filter((choice) => choice.kept).slice(0, 8).map((choice) => choice.ko), []),
  });
  const following = ui.shotRenderJob?.status === "queued" || ui.shotRenderJob?.status === "running";
  const lost = useLostCuts({ shot, following, send, say: setNotice });
  const cut = lost ? { status: "running" as const, message: `${tr("랩에서 이 샷의 컷을 만드는 중입니다.", "The lab is making this shot's cut.")} ${lost.message}` } : ui.shotRenderJob;
  const rendering = following || Boolean(lost);
  const orders = useOrders({
    shot: useCallback(() => latest.current.shot, []), send, say: setNotice,
    blocked: useCallback(() => (rendering ? tr("컷을 만드는 동안에는 동작을 만들 수 없습니다. 컷이 끝나면 다시 허락해 주세요.", "Motion cannot be made while a cut is being made. Allow it again when the cut is done.") : undefined), [rendering]),
  });
  const dailies = useDailies({ shot, facts, ready, decide, reviewer: Boolean(lab?.review?.available) });
  // Another renderer reads another text, so only H3's is comparable with the sheet.
  const before = dailies.job?.backend === "h3" ? dailies.job.prompt : undefined;
  const live = usePromptSheet(stage, before);

  const room: Room = {
    stage, production, facts, stale, crew, orders, world, ready, send, decide, taste, stagedId, onStage, onSeek, say: setNotice, go: setDesk,
    brief: async () => {
      const views = viewsOf(stage, STILL);
      const pictures = views.length ? await world.look(views, STILL) : [];
      return crewShotOf(latest.current, pictures.map((image, index) => ({ seconds: stillFrames(stage)[index] / shot.time.fps, image })), tasteLines(taste));
    },
    remember: (entry) => setTaste((known) => {
      const next = [...known, entry].slice(-TASTE_LIMIT);
      globalThis.localStorage?.setItem(TASTE_KEY, JSON.stringify(next));
      return next;
    }),
  };

  const talking = crew.running?.said[crew.running.said.length - 1];
  const readiness = useMemo(() => new Map(referenceReadiness(stage).map((item) => [item.member as MemberId, item])), [stage]);
  const openNotes = production.notes.filter((note) => note.on && !stale.some((item) => item.id === note.id)).length;
  const stateOf = (member: MemberId): MemberState => {
    if (talking?.from === member) return { ko: tr("말하는 중", "Speaking"), tone: "talking" };
    if (talking?.to.includes(member)) return { ko: tr("듣는 중", "Listening"), tone: "listening" };
    if (member === "animation" && orders.animating) return { ko: tr("동작 만드는 중", "Making motion"), tone: "talking" };
    const ref = readiness.get(member);
    if (ref) return { ko: ref.ko, tone: ref.state };
    const mine = production.choices.filter((choice) => choice.kept && choice.by[0] === member).length;
    if (member === "cleanup") return openNotes ? { ko: tr(`고칠 곳 ${openNotes}개`, many(openNotes, "fix", "fixes")), tone: "partial" } : { ko: tr("고칠 곳 없음", "Nothing to fix"), tone: "idle" };
    if (dailies.selected && finishing.finished(dailies.selected.jobId) && (member === "upscale" || member === "master")) return { ko: tr("마스터 완성", "Master done"), tone: "ready" };
    if (member === "upscale") return { ko: tr("컷을 기다림", "Waits for a cut"), tone: "idle" };
    return mine ? { ko: tr(`안 ${mine}개 채택`, `${many(mine, "idea")} adopted`), tone: "ready" } : { ko: tr("안을 기다림", "No idea adopted"), tone: "idle" };
  };

  const clip = dailies.selected && dailies.clips[0];
  const open = clip ? production.notes.filter((note) => note.on && note.jobId === clip.jobId && !stale.some((item) => item.id === note.id)).length : 0;
  const step = nextStep({
    production, camera: shot.camera.status === "ready", stale: waiting,
    ...(clip ? { clip: { current: clip.generateHash === generateHash(shot), verdict: dailies.newest?.review?.verdict ?? undefined, open } } : {}),
  });
  const usage = crew.running?.usage;
  const backend = labBackendSchema.safeParse(globalThis.localStorage?.getItem(LAB_BACKEND_KEY));

  return <aside className="crew-room" aria-label={tr("제작실", "Crew room")}>
    <DemoStrip />
    <div className="crew-teams">
      {([["reference", REFERENCE_MEMBERS], ["shot", SHOT_MEMBERS]] as const).map(([team, members]) => <section key={team} data-team={team} aria-label={TEAM_LABEL[team]}>
        <h3>{TEAM_LABEL[team]}</h3>
        <ul>{members.map((member) => {
          const state = stateOf(member);
          return <li key={member} data-tone={state.tone} title={`${memberName(member)}: ${state.ko}`}><span><Badge member={member} />{memberName(member)}</span><small>{state.ko}</small></li>;
        })}</ul>
      </section>)}
    </div>
    <button type="button" className="crew-next" onClick={() => setDesk(step.desk)}><small>{tr("감독님 차례", "Your move")}</small>{step.ko}</button>
    <nav className="crew-desks" aria-label={tr("감독의 자리", "The director's desks")}>
      {DESKS.map((item) => <button type="button" key={item} aria-pressed={desk === item} onClick={() => setDesk(item)}>{deskName(item)}
        {item === "writing" && waiting > 0 && <em>{waiting}</em>}{item === "editing" && open > 0 && <em>{open}</em>}</button>)}
    </nav>
    <div className="crew-desk" key={desk}>
      {crew.availability && !crew.availability.available && <p className="crew-warn">{crew.availability.reason}</p>}
      {crew.error && <p className="crew-warn" role="alert">{crew.error}</p>}
      {notice && <p className="crew-notice" role="status">{notice}<button type="button" aria-label={tr("알림 지우기", "Dismiss")} onClick={() => setNotice("")}>{tr("확인", "OK")}</button></p>}
      {desk === "direction" && <DirectionDesk room={room} />}
      {desk === "writing" && <WritingDesk room={room} live={live} compared={before !== undefined} />}
      {desk === "editing" && <EditingDesk room={room} dailies={dailies} live={live} compared={before !== undefined} job={cut} finishing={finishing} review={lab?.review}
        generate={({ anchorJobId, until }) => {
          onStage(undefined);
          dispatch({ type: "request-shot-render", shotId: shot.id, outputAspect: ui.outputAspect, anchorJobId, review: until, ...(backend.success ? { backend: backend.data } : {}) });
        }} />}
    </div>
    {usage && <footer className="crew-usage">{crew.running!.message} · {tr(`호출 ${usage.calls}번`, many(usage.calls, "call"))}{usage.costUsd ? ` · $${usage.costUsd.toFixed(2)}` : ""}</footer>}
  </aside>;
};
