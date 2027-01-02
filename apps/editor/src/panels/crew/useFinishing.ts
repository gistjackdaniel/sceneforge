import { useCallback, useEffect, useState } from "react";
import { tr } from "../../domain/language";
import { masters, type Master } from "../../app/crewMemory";
import { labFile } from "../../app/labFiles";
import type { FinishRecipe } from "../../domain/crew/production";
import type { CrewShot, GradeResult, SessionOf } from "../../domain/crew/session";
import { h3ClipUri } from "../../domain/render/h3LabJob";
import { finishClip } from "../../infrastructure/connectors/crew/crewClient";
import { clipStills } from "./ClipCompare";
import type { CrewSessions } from "./useCrewSessions";

export type Finished = NonNullable<Master["made"]> & Pick<Master, "notes">;
export type Finishing = {
  /** What is happening, while a clip is being finished. */
  working?: string;
  error: string;
  finished(jobId: string): Finished | undefined;
  start(jobId: string): void;
  /** The grade session about a clip has ended. */
  graded(session: SessionOf<"grade">, jobId: string): void;
};

/** Without the crew the clip is still cleaned, enlarged and levelled, and its colour is left alone. */
const PLAIN: FinishRecipe = { clean: { deflicker: "auto" }, upscale: { height: 1080, method: "lanczos" }, master: { lufs: -16, truePeakDb: -1, crf: 14 } };

/** Hands a clip to grade and comp for a recipe, then renders the master with it. */
export function useFinishing({ crew, brief, choices }: { crew: () => CrewSessions; brief: () => CrewShot; choices: () => string[] }): Finishing {
  const [working, setWorking] = useState<string>();
  const [error, setError] = useState("");
  const [known, setKnown] = useState<ReadonlyMap<string, Master>>(() => new Map(masters.all()));
  const fail = (reason: unknown) => {
    setWorking(undefined);
    setError(reason instanceof Error ? reason.message : tr("마무리하지 못했습니다.", "The cut was not finished."));
  };
  const render = useCallback(async (jobId: string, recipe: FinishRecipe, notes: GradeResult["notes"]) => {
    setWorking(tr("클린업, 그레이딩, 컴프, 업스케일, 마스터링 순서로 파일을 만드는 중", "Making the file: cleanup, grading, comp, upscale, mastering"));
    masters.put(jobId, { recipe, notes });
    try {
      const made = await finishClip(jobId, recipe);
      masters.put(jobId, { recipe, notes, made });
      setWorking(undefined);
    } catch (reason) {
      masters.take(jobId);
      fail(reason);
    }
    setKnown(new Map(masters.all()));
  }, []);
  // The lab makes a clip and recipe once, so asking again after the room was closed waits for the same file.
  useEffect(() => {
    const left = masters.all().filter(([, master]) => !master.made).pop();
    if (left) void render(left[0], left[1].recipe, left[1].notes);
  }, [render]);
  const start = useCallback((jobId: string) => {
    const open = async () => {
      setError("");
      if (!crew().availability?.available) return render(jobId, PLAIN, []);
      setWorking(tr("컬러와 컴프가 컷을 보는 중", "Colour and Comp are watching the cut"));
      const stills = await clipStills(labFile(h3ClipUri(jobId)));
      if (!(await crew().start({ kind: "grade", shot: { ...brief(), stills }, choices: choices() }, jobId))) throw new Error(tr("컬러와 컴프를 부르지 못했습니다.", "Colour and Comp could not be called."));
    };
    open().catch(fail);
  }, [crew, brief, choices, render]);
  const graded = useCallback((session: SessionOf<"grade">, jobId: string) => {
    if (session.result) void render(jobId, session.result.recipe, session.result.notes);
    else fail(new Error(session.message));
  }, [render]);
  const finished = (jobId: string) => {
    const master = known.get(jobId);
    return master?.made && { ...master.made, notes: master.notes };
  };
  return { working, error, finished, start, graded };
}
