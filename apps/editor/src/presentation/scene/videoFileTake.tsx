import { useEffect, useRef, useState } from "react";
import { takeFromBodyTrack, type TakeSpan, type TakeVideo } from "../../domain/performance/take";
import { TAKE_BODY_ENDPOINT, takeBodyResponseSchema, type TakeBodyQuery } from "../../domain/performance/takeBodyRequest";
import type { PosedSubject, Shot, ShotCommand } from "../../domain/shot/types";
import { takeVideoSha256, writeTakeVideo } from "../../infrastructure/persistence/takeVideoStore";

type Covers = TakeBodyQuery["covers"];

/** A chosen video and where its performance starts. Reading adds when it began, for the elapsed time. */
type Chosen = { file: File; url: string; seconds: number; start: number; covers: Covers; movingOnly: boolean };
type Session =
  | { phase: "idle" }
  | ({ phase: "aligning" } & Chosen)
  | ({ phase: "reading"; startedAt: number } & Chosen);

/** The span's frames the video can fill from `start`: the whole span, or as much of it as the video has left. */
const filled = (span: TakeSpan, shotFps: number, videoSeconds: number, start: number): TakeSpan => {
  const frames = Math.floor(Math.min(span.endFrame - span.startFrame, Math.max(0, videoSeconds - start) * shotFps, 60 * shotFps));
  return { startFrame: span.startFrame, endFrame: span.startFrame + Math.max(1, frames) };
};

const hasSound = async (bytes: ArrayBuffer) => {
  try {
    return (await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(bytes.slice(0))).duration > 0;
  } catch {
    return false;
  }
};

async function readBody(file: File, query: TakeBodyQuery, signal: AbortSignal) {
  const search = new URLSearchParams({ covers: query.covers, start: String(query.start), duration: String(query.duration), parts: query.parts });
  const response = await fetch(`${TAKE_BODY_ENDPOINT}?${search}`, {
    method: "POST", headers: { "Content-Type": file.type || "video/mp4" }, body: file, signal,
  });
  const payload = await response.json().catch(() => null) as unknown;
  if (!response.ok) {
    const error = (payload as { error?: unknown } | null)?.error;
    throw new Error(typeof error === "string" ? error : "영상에서 몸을 읽지 못했습니다.");
  }
  return takeBodyResponseSchema.parse(payload);
}

interface VideoFileTakeProps {
  shot: Shot;
  actor: PosedSubject;
  span: TakeSpan;
  disabled: boolean;
  onCommand: (command: ShotCommand) => void;
  onSeek: (frame: number) => void;
  onNotice: (notice: string) => void;
  /** True while the server reads the body: the span and the webcam recorder wait. */
  onBusy: (busy: boolean) => void;
}

/**
 * A performance take from a video file: the performer's body read after the fact by GEM-X on the editor server. The
 * user picks where in the video the span starts, side by side with the shot at the span's first frame.
 */
export const VideoFileTake = ({ shot, actor, span, disabled, onCommand, onSeek, onNotice, onBusy }: VideoFileTakeProps) => {
  const [session, setSession] = useState<Session>({ phase: "idle" });
  const [now, setNow] = useState(() => performance.now());
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const job = useRef<AbortController | null>(null);
  const shotFps = shot.time.fps;

  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    if (session.phase === "idle") return;
    return () => URL.revokeObjectURL(session.url);
  }, [session.phase === "idle" ? undefined : session.url]);
  useEffect(() => onBusy(session.phase === "reading"), [session.phase]);
  useEffect(() => {
    if (session.phase !== "reading") return;
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [session.phase]);

  const choose = (file: File | undefined) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
        URL.revokeObjectURL(url);
        onNotice("이 영상의 길이를 읽지 못했습니다. MP4나 WebM 영상을 고르세요.");
        return;
      }
      setSession({ phase: "aligning", file, url, seconds: probe.duration, start: 0, covers: "full", movingOnly: true });
      onSeek(span.startFrame);
      onNotice("영상에서 연기가 시작하는 곳을 고르세요. 그 시각이 구간의 첫 프레임이 됩니다.");
    };
    probe.onerror = () => {
      URL.revokeObjectURL(url);
      onNotice("이 영상을 열지 못했습니다. MP4나 WebM 영상을 고르세요.");
    };
    probe.src = url;
  };

  const setStart = (start: number) => {
    if (session.phase !== "aligning") return;
    const clamped = Math.min(Math.max(0, start), Math.max(0, session.seconds - 0.5));
    setSession({ ...session, start: Math.round(clamped * 100) / 100 });
    if (preview.current) preview.current.currentTime = clamped;
  };

  const read = async () => {
    if (session.phase !== "aligning") return;
    const target = filled(span, shotFps, session.seconds, session.start);
    const duration = (target.endFrame - target.startFrame) / shotFps;
    if (duration < 0.5) {
      onNotice("고른 시각 뒤에 영상이 0.5초도 남지 않았습니다.");
      return;
    }
    const controller = new AbortController();
    job.current = controller;
    const reading = { ...session, phase: "reading" as const, startedAt: performance.now() };
    setSession(reading);
    setNow(reading.startedAt);
    onNotice("영상에서 몸을 읽는 중입니다. 영상 1초에 10초쯤 걸립니다.");
    try {
      const [{ body }, bytes] = await Promise.all([
        readBody(session.file, { covers: session.covers, start: session.start, duration, parts: session.movingOnly ? "moving" : "all" }, controller.signal),
        session.file.arrayBuffer(),
      ]);
      const hash = await takeVideoSha256(bytes);
      await writeTakeVideo(hash, bytes);
      const video: TakeVideo = {
        hash, mime: session.file.type || "video/mp4", durationMs: Math.round(session.seconds * 1000), preRollMs: Math.round(session.start * 1000),
        fps: body.sourceFps, audio: await hasSound(bytes),
      };
      const take = takeFromBodyTrack({ span: target, body, video, createdAt: new Date().toISOString() });
      onCommand({ type: "RECORD_PERFORMANCE_TAKE", shotId: shot.id, subjectId: actor.id, take });
      const short = target.endFrame < span.endFrame ? ` 영상이 짧아 ${target.startFrame}–${target.endFrame}f만 채웠습니다.` : "";
      onNotice(`영상에서 연기 take를 만들고 적용했습니다. 몸 ${body.decides.length}관절, 놓친 프레임 ${Math.round(take.checks.lostBody * 100)}%.${short}`);
      setSession({ phase: "idle" });
    } catch (cause) {
      if (controller.signal.aborted) {
        onNotice("몸 읽기를 취소했습니다.");
        setSession({ ...session });
      } else {
        console.error("영상 take 실패", cause);
        onNotice(cause instanceof Error ? cause.message : "영상에서 몸을 읽지 못했습니다.");
        setSession({ ...session });
      }
    } finally {
      job.current = null;
    }
  };

  if (session.phase === "idle") {
    return (
      <>
        <button type="button" disabled={disabled} onClick={() => input.current?.click()}>영상 파일로 연기 take</button>
        <input ref={input} type="file" accept="video/*" hidden aria-label="연기 영상 파일"
          onChange={(event) => { choose(event.target.files?.[0]); event.target.value = ""; }} />
      </>
    );
  }

  const target = filled(span, shotFps, session.seconds, session.start);
  const end = session.start + (target.endFrame - target.startFrame) / shotFps;
  const reading = session.phase === "reading";
  return (
    <div className="video-file-take" role="group" aria-label="영상 파일로 연기 take">
      <video ref={preview} src={session.url} controls muted playsInline preload="auto" aria-label="연기 영상 미리보기" />
      <div className="production-row">
        <label>영상의 연기 시작 (초)
          <input type="number" min={0} max={session.seconds} step={0.01} value={session.start} disabled={reading}
            onChange={(event) => setStart(Number(event.target.value))} />
        </label>
        <button type="button" disabled={reading} onClick={() => setStart(preview.current?.currentTime ?? 0)}>지금 위치를 시작으로</button>
      </div>
      <fieldset className="production-row" disabled={reading}>
        <legend>영상이 정하는 몸</legend>
        {(["full", "upper"] as const).map((covers) => <label key={covers}>
          <input type="radio" name="video-take-covers" checked={session.covers === covers}
            onChange={() => setSession({ ...session, covers })} />
          {covers === "full" ? "전신 (다리까지)" : "상체 (다리는 샷의 모션)"}
        </label>)}
      </fieldset>
      <label>
        <input type="checkbox" checked={session.movingOnly} disabled={reading}
          onChange={(event) => setSession({ ...session, movingOnly: event.target.checked })} />
        움직인 부위만 얹기 (가만히 있던 팔은 샷의 모션)
      </label>
      <small>
        샷 {target.startFrame}–{target.endFrame}f ↔ 영상 {session.start.toFixed(2)}–{end.toFixed(2)}초
        {target.endFrame < span.endFrame ? ` · 영상이 짧아 구간 끝 ${span.endFrame}f까지 채우지 못합니다` : ""}
      </small>
      <div className="production-row">
        {reading
          ? <button type="button" onClick={() => job.current?.abort()}>몸 읽기 취소 ({Math.round((now - session.startedAt) / 1000)}초)</button>
          : <button type="button" disabled={disabled} onClick={() => void read()}>몸 읽기</button>}
        <button type="button" disabled={reading} onClick={() => { setSession({ phase: "idle" }); onNotice(""); }}>닫기</button>
      </div>
    </div>
  );
};
