import type { Production } from "../domain/crew/production";
import { many, tr } from "../domain/language";
import { LAB_BACKENDS } from "../domain/render/h3LabJob";
import type { Shot } from "../domain/shot";
import { sceneHash, selectedTake } from "../domain/shot/queries";
import type { VideoConnector } from "../infrastructure/connectors/video/createVideoConnector";
import { spokenTime, lasted } from "./recordedLab";
import type { CrewDemoPack } from "./crewDemo";

/** How long the page shows the lab at work. The cut itself took as long as its record says. */
const SHOWN_S = 6;

/** Everything in the scene but the camera. */
const sceneOf = (shot: Shot): string => sceneHash({ ...shot, camera: { status: "empty", lens: shot.camera.lens, interpolation: shot.camera.interpolation, retiredTakeIds: [] } });
/**
 * Whether two shots are seen by the same camera. A proposal is set around where people stand, and A's motion was made
 * again between the day's proposal and this cut, so choosing it here puts the camera 1.9 cm from the recorded one.
 */
const sameCamera = (shot: Shot, made: Shot): boolean => {
  const [now, then] = [selectedTake(shot)?.keys, selectedTake(made)?.keys];
  return Boolean(now && then && now.length === then.length && now.every((key, index) => {
    const other = then[index];
    const apart = Math.hypot(...key.position.map((value, axis) => value - other.position[axis]));
    const turned = Math.abs(key.rotation.reduce((sum, value, axis) => sum + value * other.rotation[axis], 0));
    return key.frame === other.frame && key.focalLengthMm === other.focalLengthMm && apart < 0.03 && turned > 0.99999;
  }));
};
const asked = (production: Production | undefined) => new Map([
  ...(production?.beats ?? []).map((beat) => [beat.en, "writing"] as const),
  ...(production?.lines ?? []).map((line) => [`${line.at} ${line.text}`, "writing"] as const),
  ...(production?.choices ?? []).filter((choice) => choice.kept).map((choice) => [choice.en, "look"] as const),
]);

/** What keeps a shot from being the one the recorded cut was made from, in the director's words. Empty when nothing does. */
export const apartFrom = (shot: Shot, made: Shot): string[] => {
  const [now, then] = [asked(shot.production), asked(made.production)];
  const count = (from: typeof now, other: typeof now, what: "writing" | "look") => [...from].filter(([text, kind]) => kind === what && !other.has(text)).length;
  const looks = count(then, now, "look");
  return [
    ...(sameCamera(shot, made) ? [] : [tr("카메라가 다릅니다", "The camera differs")]),
    ...(sceneOf(shot) === sceneOf(made) ? [] : [tr("배우의 시선이나 움직임이 다릅니다", "Someone looks or moves differently")]),
    ...(count(then, now, "writing") + count(now, then, "writing") ? [tr("글의 비트나 대사가 다릅니다", "The beats or lines differ")] : []),
    ...(looks ? [tr(`채택하지 않은 룩이 ${looks}개 있습니다`, `${many(looks, "look")} not adopted`)] : []),
    ...(count(now, then, "look") ? [tr("그때 없던 룩이 들어 있습니다", "It has a look the cut did not have")] : []),
  ];
};

/** Answers `컷 만들기` with the recorded cut, and only for the shot it was made from. */
export const recordedCut = (pack: CrewDemoPack, pace: number) => (shot: Shot | undefined): VideoConnector => {
  const { job } = pack;
  const modelVersion = `${LAB_BACKENDS[job.backend].modelVersion}/${job.recipe}`;
  return {
    id: "h3-lab", modelVersion,
    submit: async (input, signal, context) => {
      const apart = shot ? apartFrom(shot, pack.made) : [tr("샷이 없습니다", "There is no shot")];
      if (apart.length) return {
        jobId: `stub-${input.recipe.generateHash}-${Date.now()}`, status: "stubbed", modelVersion: "none",
        message: `${tr("데모에는 그때 만든 컷 하나만 있고, 지금 샷은 그 컷의 샷과 다릅니다.", "The demo has one cut, made then, and this shot is not the one it was made from.")} ${apart.join(". ")}. ${tr("맞추면 그 컷이 나옵니다.", "Match it and that cut appears.")}`,
      };
      context?.progress?.(tr(`그때 만든 컷을 가져오는 중입니다. 실제로는 RTX 5080에서 ${spokenTime(lasted(job))} 걸렸습니다.`, `Fetching the cut made then. It really took ${spokenTime(lasted(job))} on an RTX 5080.`));
      await new Promise((resolve) => setTimeout(resolve, (SHOWN_S * 1000) / pace));
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      return { jobId: job.id, status: "succeeded", modelVersion, message: job.message, artifactUri: job.clipUri, ...(job.review ? { review: job.review } : {}) };
    },
  };
};
