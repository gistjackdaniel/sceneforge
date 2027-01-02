import { useCallback, useEffect, useRef, useState } from "react";
import { tr } from "../../domain/language";
import { openSessions } from "../../app/crewMemory";
import type { CrewAvailability, CrewSession, SessionOf, SessionRequest } from "../../domain/crew/session";
import { cancelSession, readCrew, readSession, startSession } from "../../infrastructure/connectors/crew/crewClient";

/** How often a running session is read. A member's sentence should appear as it is said. */
const POLL_MS = 700;

export type CrewSessions = {
  availability?: CrewAvailability;
  /** The newest session of a kind on this shot. */
  latest<K extends CrewSession["kind"]>(kind: K): SessionOf<K> | undefined;
  running?: CrewSession;
  /** Undefined when the session could not start; `error` says why. `jobId` is the clip the session is about. */
  start(request: SessionRequest, jobId?: string): Promise<CrewSession | undefined>;
  cancel(id: string): void;
  error: string;
};

/**
 * The crew's sessions on a shot. `onDone` runs once for each session this browser started, however it ended, also when
 * the room was closed at that moment.
 */
export function useCrewSessions(shotId: string, onDone: (session: CrewSession, jobId?: string) => void): CrewSessions {
  const [availability, setAvailability] = useState<CrewAvailability>();
  const [sessions, setSessions] = useState<readonly CrewSession[]>([]);
  const [error, setError] = useState("");
  const done = useRef(onDone);
  done.current = onDone;
  const end = useCallback((session: CrewSession) => {
    const opened = session.status === "running" ? undefined : openSessions.take(session.id);
    if (opened) done.current(session, opened.jobId);
  }, []);
  const put = useCallback((session: CrewSession) => setSessions((known) => [session, ...known.filter((item) => item.id !== session.id)]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))), []);

  useEffect(() => {
    const stop = new AbortController();
    setSessions([]);
    setError("");
    readCrew(shotId, stop.signal).then(({ sessions: found, ...here }) => {
      setAvailability(here);
      setSessions(found);
      [...found].reverse().forEach(end);
    }, (reason: unknown) => {
      if (!stop.signal.aborted) setAvailability({ available: false, reason: reason instanceof Error ? reason.message : tr("제작팀에 닿지 않습니다.", "The crew cannot be reached.") });
    });
    return () => stop.abort();
  }, [shotId, end]);

  const running = sessions.find((session) => session.status === "running");
  const runningId = running?.id;
  useEffect(() => {
    if (!runningId) return;
    const stop = new AbortController();
    let timer = 0;
    const poll = async () => {
      try {
        const session = await readSession(runningId, stop.signal);
        put(session);
        if (session.status !== "running") return end(session);
      } catch (reason) {
        if (stop.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : tr("회의를 읽지 못했습니다.", "The meeting could not be read."));
      }
      timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), POLL_MS);
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [runningId, put, end]);

  const start = useCallback(async (request: SessionRequest, jobId?: string) => {
    setError("");
    try {
      const session = await startSession(request);
      openSessions.put(session.id, { jobId });
      put(session);
      return session;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("회의를 열지 못했습니다.", "The meeting could not be opened."));
      return undefined;
    }
  }, [put]);
  const cancel = useCallback((id: string) => { void cancelSession(id).then(put, () => undefined); }, [put]);
  const latest = <K extends CrewSession["kind"]>(kind: K) => sessions.find((session): session is SessionOf<K> => session.kind === kind);
  return { availability, latest, running, start, cancel, error };
}
