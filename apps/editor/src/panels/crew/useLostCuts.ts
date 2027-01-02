import { useEffect, useState } from "react";
import { many, tr } from "../../domain/language";
import { askedCuts } from "../../app/crewMemory";
import { lostCuts, receiptOf } from "../../domain/crew/lostCuts";
import type { H3Job } from "../../domain/render/h3LabJob";
import type { Shot, ShotCommand } from "../../domain/shot";
import { readLabJobs } from "../../infrastructure/connectors/crew/crewClient";

const POLL_MS = 5000;
/** The cuts that have been on a shot while this page was open. One the director undid is not put back. */
const seen = new Set<string>();

/**
 * Puts a cut back on its shot when the page was not there to receive it. Returns the job the lab still works on.
 * `following` means this page follows its own job already.
 */
export function useLostCuts({ shot, following, send, say }: {
  shot: Shot; following: boolean; send: (command: ShotCommand) => void; say: (text: string) => void;
}): H3Job | undefined {
  const [working, setWorking] = useState<H3Job>();
  const { id, renders } = shot;
  useEffect(() => {
    for (const render of renders) seen.add(render.jobId);
    if (following) return setWorking(undefined);
    const stop = new AbortController();
    let timer = 0;
    let watched: string | undefined;
    const look = async () => {
      let again = true;
      try {
        const jobs = await readLabJobs(stop.signal);
        if (stop.signal.aborted) return;
        const found = lostCuts({ id, renders }, jobs.filter((job) => !seen.has(job.id)), askedCuts());
        for (const job of found.done) send({ type: "RECORD_SHOT_RENDER", shotId: id, receipt: receiptOf(job) });
        if (found.done.length) say(tr(`자리를 비운 사이 끝난 컷 ${found.done.length}개를 샷에 붙였습니다.`, `${many(found.done.length, "cut")} finished while you were away and now belong to the shot.`));
        const ended = jobs.find((job) => job.id === watched);
        if (ended?.status === "failed") say(`${tr("랩이 컷을 끝내지 못했습니다.", "The lab did not finish the cut.")} ${ended.message}`);
        watched = found.working?.id;
        setWorking(found.working);
        again = Boolean(found.working);
      } catch {
        // The lab did not answer this time. It is asked again as long as the room is open.
      }
      if (again && !stop.signal.aborted) timer = window.setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [id, renders, following, send, say]);
  return working;
}
