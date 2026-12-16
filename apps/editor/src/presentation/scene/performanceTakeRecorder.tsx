import { useEffect, useRef, useState, type RefObject } from "react";
import {
  appliedTakeAt, takeFromRecording, type PerformanceTake, type RecordedFrame, type RecordedTake, type SomaSkeleton, type TakeSpan, type TakeVideo,
} from "../../domain/performance/take";
import { somaMotionSchema } from "../../domain/sceneAuthoring/somaMotion";
import type { PosedSubject, Shot, ShotCommand } from "../../domain/shot/types";
import { readTakeVideo, takeVideoSha256, writeTakeVideo } from "../../infrastructure/persistence/takeVideoStore";
import type { LiveFaceFrame } from "./faceRig";
import { VideoFileTake } from "./videoFileTake";

const COUNTDOWN_SECONDS = 3;
/** Every Kimodo clip carries the same SOMA-77 skeleton; this bundled one gives it to takes recorded without a clip. */
const SKELETON_CLIP = "/motions/step-and-wave.json";

const loadSkeleton = async (): Promise<SomaSkeleton> => {
  const response = await fetch(SKELETON_CLIP);
  if (!response.ok) throw new Error("SOMA 골격을 불러오지 못했습니다.");
  const { joints, jointParents, jointOffsets } = somaMotionSchema.parse(await response.json());
  return { joints, jointParents, jointOffsets };
};
const VIDEO_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

type Session =
  | { phase: "idle" }
  | { phase: "countdown"; left: number }
  | { phase: "recording" }
  | { phase: "saving" };

/** One recording in progress: the webcam recorder and the samples taken at each shot frame that played. */
type Capture = {
  span: TakeSpan;
  skeleton?: SomaSkeleton;
  recorder?: MediaRecorder;
  chunks: Blob[];
  microphone?: MediaStream;
  startedAt: number;
  playedAt: number;
  sawPlaying: boolean;
  frames: Map<number, RecordedFrame>;
  lastFrame: number;
};

interface PerformanceTakeRecorderProps {
  shot: Shot;
  actor: PosedSubject;
  frame: number;
  playing: boolean;
  /** The open webcam, or null while it is off. */
  webcam: MediaStream | null;
  liveFace: RefObject<LiveFaceFrame | null>;
  onCommand: (command: ShotCommand) => void;
  onSeek: (frame: number) => void;
  onPlay: () => void;
  onPause: () => void;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

const describeTake = (take: RecordedTake) => [
  `${take.span.startFrame}–${take.span.endFrame}f`,
  take.body ? `몸 ${take.body.decides.length}관절` : "몸 없음",
  ...(take.face ? ["표정"] : []),
  ...(take.video ? [`영상 ${(take.video.durationMs / 1000).toFixed(1)}초`] : []),
  ...(take.body ? [`몸 놓침 ${percent(take.checks.lostBody)}`, `정지 ${percent(take.checks.frozen)}`, `떨림 ${take.checks.jitterDegrees.toFixed(1)}°`] : []),
].join(" · ");

/**
 * Records a performance take for one actor and span: a countdown, then the shot plays from the span's start while the
 * webcam video, the live face and the live upper body are kept on the shot clock. The take is applied when it saves.
 */
export const PerformanceTakeRecorder = ({ shot, actor, frame, playing, webcam, liveFace, onCommand, onSeek, onPlay, onPause }: PerformanceTakeRecorderProps) => {
  const duration = shot.time.durationFrames;
  const [span, setSpan] = useState<TakeSpan>({ startFrame: 0, endFrame: duration });
  const [session, setSession] = useState<Session>({ phase: "idle" });
  const [notice, setNotice] = useState("");
  const [reading, setReading] = useState(false);
  const capture = useRef<Capture | null>(null);
  const takes = actor.performanceTakes ?? [];
  const busy = session.phase !== "idle" || reading;

  const release = (run: Capture) => {
    run.microphone?.getTracks().forEach((track) => track.stop());
    if (run.recorder && run.recorder.state !== "inactive") run.recorder.stop();
  };
  // Leaving the actor or the panel drops a recording that has not saved.
  useEffect(() => () => {
    if (capture.current) release(capture.current);
    capture.current = null;
  }, []);

  const start = async () => {
    if (capture.current) return;
    if (!webcam) {
      setNotice("먼저 웹캠 표정 켜기로 웹캠을 켜세요.");
      return;
    }
    if (!(span.startFrame >= 0 && span.endFrame <= duration && span.endFrame > span.startFrame)) {
      setNotice(`구간은 0에서 ${duration} 프레임 사이여야 합니다.`);
      return;
    }
    const run: Capture = { span, chunks: [], startedAt: 0, playedAt: 0, sawPlaying: false, frames: new Map(), lastFrame: -1 };
    capture.current = run;
    onPause();
    onSeek(span.startFrame);
    setNotice("마이크를 여는 중입니다.");
    [run.microphone, run.skeleton] = await Promise.all([
      navigator.mediaDevices?.getUserMedia({ audio: true }).catch(() => undefined),
      loadSkeleton().catch((cause: unknown) => { console.error(cause); return undefined; }),
    ]);
    if (capture.current !== run || !run.skeleton) {
      release(run);
      if (capture.current !== run) return;
      capture.current = null;
      setNotice("SOMA 골격을 불러오지 못해 녹화할 수 없습니다.");
      return;
    }
    // The recording starts with the countdown, so the video holds the performer getting ready before the span.
    const mimeType = typeof MediaRecorder === "undefined" ? undefined : VIDEO_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    if (mimeType) {
      run.recorder = new MediaRecorder(new MediaStream([...webcam.getVideoTracks(), ...(run.microphone?.getAudioTracks() ?? [])]), { mimeType });
      run.recorder.addEventListener("dataavailable", (event) => { if (event.data.size > 0) run.chunks.push(event.data); });
      run.recorder.start(500);
    }
    run.startedAt = performance.now();
    setSession({ phase: "countdown", left: COUNTDOWN_SECONDS });
    setNotice("카운트다운 뒤 샷이 재생됩니다. 다른 배우와 카메라에 맞춰 연기하세요.");
  };

  const cancel = () => {
    if (capture.current) release(capture.current);
    capture.current = null;
    setSession({ phase: "idle" });
    setNotice("녹화를 취소했습니다.");
  };

  /** Saves the take. Reaching the span's end keeps the whole span; stopping early keeps the frames that played. */
  const finish = async (reachedEnd: boolean) => {
    const run = capture.current;
    if (!run) return;
    capture.current = null;
    onPause();
    setSession({ phase: "saving" });
    setNotice("연기 take를 저장하는 중입니다.");
    const recorder = run.recorder;
    const stopped = recorder && recorder.state !== "inactive" ? new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true })) : undefined;
    release(run);
    await stopped;
    const endedAt = performance.now();
    try {
      let video: TakeVideo | undefined;
      if (recorder && run.chunks.length > 0) {
        const bytes = await new Blob(run.chunks, { type: recorder.mimeType }).arrayBuffer();
        const hash = await takeVideoSha256(bytes);
        await writeTakeVideo(hash, bytes);
        const fps = webcam?.getVideoTracks()[0]?.getSettings().frameRate;
        video = {
          hash, mime: recorder.mimeType.split(";")[0], durationMs: Math.round(endedAt - run.startedAt), preRollMs: Math.round(run.playedAt - run.startedAt),
          ...(fps ? { fps } : {}), audio: Boolean(run.microphone?.getAudioTracks().length),
        };
      }
      const recordedSpan = reachedEnd ? run.span : { startFrame: run.span.startFrame, endFrame: Math.min(run.span.endFrame, Math.max(run.span.startFrame + 1, run.lastFrame + 1)) };
      if (!run.skeleton) throw new Error("SOMA 골격이 없어 몸을 저장하지 못했습니다.");
      const take = takeFromRecording({ span: recordedSpan, shotFps: shot.time.fps, skeleton: run.skeleton, frames: run.frames, createdAt: new Date().toISOString(), video });
      if (!take) {
        setNotice("웹캠이 몸도 표정도 찾지 못해 저장하지 않았습니다. 카메라에 상체가 보이게 서 주세요.");
        return;
      }
      onCommand({ type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: actor.id, take });
      setNotice(`연기 take를 저장하고 적용했습니다. ${describeTake(take)}`);
    } catch (cause) {
      console.error("연기 take 저장 실패", cause);
      setNotice(cause instanceof Error ? cause.message : "연기 take를 저장하지 못했습니다.");
    } finally {
      setSession({ phase: "idle" });
    }
  };

  // Count down one second at a time, then play the shot from the span's start.
  useEffect(() => {
    if (session.phase !== "countdown") return;
    const timer = window.setTimeout(() => {
      const run = capture.current;
      if (!run) return;
      if (session.left > 1) {
        setSession({ phase: "countdown", left: session.left - 1 });
        return;
      }
      run.playedAt = performance.now();
      onSeek(run.span.startFrame);
      onPlay();
      setSession({ phase: "recording" });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [session]);

  // One sample per shot frame that plays. Playback may skip frames. The take ends when the playhead passes the span's
  // end or wraps, or early when playback pauses.
  useEffect(() => {
    const run = capture.current;
    if (session.phase !== "recording" || !run) return;
    if (playing) run.sawPlaying = true;
    if (frame < run.lastFrame || frame >= run.span.endFrame) {
      void finish(true);
      return;
    }
    if (run.sawPlaying && !playing) {
      void finish(false);
      return;
    }
    const live = liveFace.current?.subjectId === actor.id ? liveFace.current : null;
    run.frames.set(frame, {
      ...(live && Object.keys(live.weights).length > 0 ? { face: { ...live.weights } } : {}),
      ...(live?.body && Object.keys(live.body).length > 0 ? { body: { ...live.body } } : {}),
    });
    run.lastFrame = frame;
    if (frame >= run.span.endFrame - 1) void finish(true);
  }, [session, frame, playing]);

  const clearFace = () => {
    const { face: _removed, ...rest } = actor;
    onCommand({ type: "REPLACE_SUBJECT", shotId: shot.id, subject: rest });
  };
  const shown = appliedTakeAt(takes, frame);

  return (
    <div className="performance-take" role="group" aria-label="연기 take">
      <div className="production-row">
        <label>연기 시작 프레임<input type="number" min={0} max={duration - 1} value={span.startFrame} disabled={busy}
          onChange={(event) => setSpan({ ...span, startFrame: Number(event.target.value) })} /></label>
        <label>연기 끝 프레임 미포함<input type="number" min={1} max={duration} value={span.endFrame} disabled={busy}
          onChange={(event) => setSpan({ ...span, endFrame: Number(event.target.value) })} /></label>
      </div>
      <button type="button" aria-pressed={session.phase !== "idle"} disabled={actor.locked || session.phase === "saving" || reading}
        onClick={() => (session.phase === "countdown" ? cancel() : session.phase === "recording" ? void finish(false) : void start())}>
        {session.phase === "countdown" ? "녹화 취소" : session.phase === "recording" ? "녹화 멈추기" : "연기 녹화"}
      </button>
      <VideoFileTake shot={shot} actor={actor} span={span} disabled={actor.locked || session.phase !== "idle"}
        onCommand={onCommand} onSeek={onSeek} onNotice={setNotice} onBusy={setReading} />
      {session.phase === "countdown" && <output className="performance-countdown" aria-label="녹화 카운트다운">{session.left}</output>}
      <span role="status">{notice}</span>
      {takes.length > 0 && <ul className="performance-takes" aria-label="연기 take 목록">
        {takes.map((take) => <li key={take.id}>
          <button type="button" aria-pressed={take.applied} aria-label={`${take.name} 적용`} disabled={actor.locked || busy}
            onClick={() => onCommand({ type: "APPLY_PERFORMANCE_TAKE", shotId: shot.id, subjectId: actor.id, takeId: take.id, applied: !take.applied })}>
            {take.applied ? "적용됨" : "적용"}
          </button>
          <small><strong>{take.name}</strong> {describeTake(take)}</small>
        </li>)}
      </ul>}
      {shown?.video && <TakeVideoPlayer take={shown} video={shown.video} frame={frame} playing={playing} shotFps={shot.time.fps} />}
      {actor.face && <button type="button" disabled={actor.locked || busy} onClick={clearFace}>표정 트랙 지우기</button>}
    </div>
  );
};

/** Playback drifts this far from the shot clock before it is moved back. */
const DRIFT_SECONDS = 0.15;

/** The take's webcam video in step with the shot: shot frame f is `preRollMs + (f - span start) / fps` into it. */
const TakeVideoPlayer = ({ take, video, frame, playing, shotFps }: { take: PerformanceTake; video: TakeVideo; frame: number; playing: boolean; shotFps: number }) => {
  const player = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string>();
  const { hash, mime } = video;

  useEffect(() => {
    let objectUrl: string | undefined;
    let current = true;
    readTakeVideo(hash).then((bytes) => {
      if (!current) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setUrl(objectUrl);
    }).catch((cause: unknown) => console.error("연기 take 영상 읽기 실패", cause));
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(undefined);
    };
  }, [hash, mime]);

  const at = (video.preRollMs + ((frame - take.span.startFrame) / shotFps) * 1000) / 1000;
  useEffect(() => {
    const element = player.current;
    if (!element || !url) return;
    if (Math.abs(element.currentTime - at) > (playing ? DRIFT_SECONDS : 1 / shotFps)) element.currentTime = at;
    if (!playing) element.pause();
    else if (element.paused) void element.play().catch(() => undefined);
  }, [playing, url, at]);

  return url ? <video ref={player} src={url} muted playsInline preload="auto" aria-label={`${take.name} 웹캠 영상`} /> : null;
};
