import { useEffect, useMemo, useState } from "react";
import { tr } from "../../domain/language";
import { sheetDiff, type SheetSection } from "../../domain/crew/promptDiff";
import { promptManifest } from "../../domain/crew/promptManifest";
import type { PromptSheet } from "../../domain/crew/session";
import type { ActorStage } from "../../domain/performance/compose";
import { generateHash } from "../../domain/shot";
import { readPromptSheet } from "../../infrastructure/connectors/crew/crewClient";

/** How long the shot must rest before its prompt is written again. */
const REST_MS = 350;

export type LivePrompt = { sections: SheetSection[]; changed: number; prompt: string; writing: boolean; error: string };

/**
 * The prompt the shot would send now, written by the code the generator uses, against the text the last clip was made
 * with. It is written again whenever the shot changes, whoever changed it.
 */
export function usePromptSheet(stage: ActorStage, before: string | undefined): LivePrompt {
  const [sheet, setSheet] = useState<PromptSheet>();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState("");
  const { shot } = stage;
  const state = useMemo(() => generateHash(shot), [shot]);
  // Clips load after the shot, and the people's positions come from them.
  const loaded = stage.clips.size;
  useEffect(() => {
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      const manifest = promptManifest(stage);
      if (!manifest) {
        setSheet(undefined);
        setError(tr("카메라를 정하면 영상 모델이 읽을 글이 여기에 나옵니다.", "Once there is a camera, what the video model will read appears here."));
        return;
      }
      setWriting(true);
      readPromptSheet(shot, manifest, stop.signal).then((written) => {
        setSheet(written);
        setError("");
      }, (reason: unknown) => {
        if (stop.signal.aborted) return;
        setSheet(undefined);
        setError(reason instanceof Error ? reason.message : tr("프롬프트를 쓰지 못했습니다.", "The prompt could not be written."));
      }).finally(() => { if (!stop.signal.aborted) setWriting(false); });
    }, REST_MS);
    return () => { window.clearTimeout(timer); stop.abort(); };
    // `state` stands for everything of the shot that reaches a render.
  }, [state, loaded]);
  return useMemo(() => {
    const diff = sheet ? sheetDiff(sheet, before) : { sections: [], changed: 0 };
    return { ...diff, prompt: sheet?.prompt ?? "", writing, error };
  }, [sheet, before, writing, error]);
}
