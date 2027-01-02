import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tr } from "../../domain/language";
import type { Fact } from "../../domain/crew/facts";
import type { Production } from "../../domain/crew/production";
import { notesFromReview, withReview } from "../../domain/crew/reviewNotes";
import type { H3Job } from "../../domain/render/h3LabJob";
import { generateHash, type Shot, type ShotRender } from "../../domain/shot";
import { sceneHash } from "../../domain/shot/queries";
import { readLabJob, reviewClip } from "../../infrastructure/connectors/crew/crewClient";

export type Dailies = {
  /** The shot's lab clips, newest first. */
  clips: readonly ShotRender[];
  selected?: ShotRender;
  select(jobId: string): void;
  /** The lab's record of the selected clip: the text it was made with, and its review. */
  job?: H3Job;
  /** The record of the newest clip, once it was read. */
  newest?: H3Job;
  comparing: boolean;
  compare(): void;
  error: string;
};

/** The reviews this page has put on a shot, so one the director undid is not put back. */
const taken = new Set<string>();
/** Comparisons the director asked for, until their notes are on the shot. They outlive the room, which may close meanwhile. */
const comparisons = new Map<string, Promise<H3Job>>();

/**
 * The clips of a shot and the review of each. A clip that arrives while the room is open is compared with its proxy at
 * once, and what the reviewer found becomes notes on the shot, which the next prompt carries.
 */
export function useDailies({ shot, facts, ready, decide, reviewer }: {
  shot: Shot; facts: readonly Fact[];
  /** The motions are loaded. Before that the facts have everyone standing where they were placed. */
  ready: boolean;
  decide: (change: (production: Production) => Production) => void;
  /** Whether the lab can compare a clip with its proxy. */
  reviewer: boolean;
}): Dailies {
  const clips = useMemo(() => shot.renders.filter((render) => render.connectorId === "h3-lab" && render.status === "succeeded").reverse(), [shot.renders]);
  const [picked, setPicked] = useState<string>();
  const [jobs, setJobs] = useState<ReadonlyMap<string, H3Job>>(() => new Map());
  const [comparing, setComparing] = useState<string>();
  const [error, setError] = useState("");
  const selected = clips.find((clip) => clip.jobId === picked) ?? clips[0];
  const jobId = selected?.jobId;
  const job = jobId ? jobs.get(jobId) : undefined;
  const put = useCallback((next: H3Job) => setJobs((known) => new Map(known).set(next.id, next)), []);

  useEffect(() => {
    if (!jobId || job) return;
    const stop = new AbortController();
    setError("");
    readLabJob(jobId, stop.signal).then(put, (reason: unknown) => {
      if (!stop.signal.aborted) setError(reason instanceof Error ? reason.message : tr("컷의 기록을 읽지 못했습니다.", "The cut's record could not be read."));
    });
    return () => stop.abort();
  }, [jobId, job, put]);

  const now = useRef({ shot, facts });
  now.current = { shot, facts };
  const take = useCallback((made: H3Job) => {
    const { shot: here, facts: known } = now.current;
    const clip = here.renders.find((render) => render.jobId === made.id);
    if (!clip || !made.review?.verdict) return;
    // The reviewer saw the proxy of the clip. When the scene has moved on since, its notes wait for the director.
    const same = made.sceneHash === sceneHash(here) || clip.generateHash === generateHash(here);
    taken.add(made.id);
    const notes = notesFromReview(made.review, made.id, here, known).map((note) => ({ ...note, on: same }));
    decide((production) => withReview(production, made.id, notes, here.renders.map((render) => render.jobId)));
  }, [decide]);

  const [asked, setAsked] = useState(0);
  const compare = useCallback(() => {
    if (!jobId || comparisons.has(jobId)) return;
    const going = reviewClip(jobId);
    going.catch(() => undefined);
    comparisons.set(jobId, going);
    setError("");
    setAsked((count) => count + 1);
  }, [jobId]);
  useEffect(() => {
    const going = jobId && comparisons.get(jobId);
    if (!going || !ready) return;
    let here = true;
    const end = (then: () => void) => {
      if (!here) return;
      comparisons.delete(jobId);
      setComparing(undefined);
      then();
    };
    setComparing(jobId);
    going.then((made) => end(() => { put(made); take(made); }), (reason: unknown) => end(() => setError(reason instanceof Error ? reason.message : tr("비교하지 못했습니다.", "The cut could not be compared."))));
    return () => { here = false; };
  }, [jobId, ready, asked, put, take]);

  // A clip made while this room is open is compared without being asked, once.
  const seen = useRef<ReadonlySet<string>>(undefined);
  seen.current ??= new Set(clips.map((clip) => clip.jobId));
  const newest = clips[0]?.jobId;
  useEffect(() => setPicked(undefined), [newest]);
  useEffect(() => {
    if (!newest || seen.current!.has(newest) || !job || job.id !== newest) return;
    seen.current = new Set([...seen.current!, newest]);
    if (reviewer && job.review?.verdict === undefined) compare();
  }, [newest, job, reviewer, compare]);

  const reviewed = shot.production?.reviewed;
  useEffect(() => {
    if (ready && job && !reviewed?.includes(job.id) && !taken.has(job.id)) take(job);
  }, [ready, job, reviewed, take]);

  return { clips, selected, select: setPicked, job, newest: newest ? jobs.get(newest) : undefined, comparing: Boolean(jobId && comparing === jobId), compare, error };
}
