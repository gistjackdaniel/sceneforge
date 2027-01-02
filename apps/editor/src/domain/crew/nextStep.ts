import type { Production } from "./production";
import { many, tr } from "../language";

export const DESKS = ["direction", "writing", "editing"] as const;
/** The director's three desks. Nothing outside them is asked of the director. */
export type Desk = (typeof DESKS)[number];
export const deskName = (desk: Desk): string => ({ direction: tr("디렉션", "Direction"), writing: tr("글 연출", "Writing"), editing: tr("편집", "Editing") })[desk];

export type NextStep = { desk: Desk; ko: string };

/** The one thing the room is waiting on from the director now. */
export const nextStep = ({ production, camera, stale, clip }: {
  production: Production; camera: boolean; stale: number;
  /** The latest clip: whether it is of the shot as it is, what comparing it said, and how many of its notes are in the prompt. */
  clip?: { current: boolean; verdict?: "PASS" | "REWORK"; open: number };
}): NextStep => {
  if (!production.direction?.trim()) return { desk: "direction", ko: tr("이 샷에서 관객이 느껴야 할 것을 한 문장으로 써 주세요.", "Write in one sentence what the audience should feel in this shot.") };
  if (!camera) return { desk: "direction", ko: tr("아직 카메라가 없습니다. 샷 제안을 받아 하나를 고르세요.", "There is no camera yet. Ask for shot proposals and pick one.") };
  if (stale > 0) return { desk: "writing", ko: tr(`프록시가 바뀌어 결정 ${stale}개가 프롬프트에서 빠졌습니다. 다시 맞출지 정해 주세요.`, `The proxy changed, so ${many(stale, "decision")} left the prompt. Decide whether to fit them again.`) };
  if (!production.writing?.trim()) return { desk: "writing", ko: tr("샷에서 일어나는 일을 평소 쓰던 말로 써 주세요.", "Write what happens in the shot, in your own everyday words.") };
  if (!production.beats.length && !production.lines.length) return { desk: "writing", ko: tr("쓰신 글을 팀에 넘기세요. 스토리보드와 보이스가 비트와 대사로 나눕니다.", "Hand your writing to the crew. Storyboard and Voice split it into beats and lines.") };
  if (!production.choices.some((choice) => choice.kept)) return { desk: "direction", ko: tr("룩 회의를 열어 두 팀이 주고받은 안에서 고르세요.", "Open the look meeting and choose from what the two teams worked out.") };
  if (!clip) return { desk: "editing", ko: tr("컷을 만들 차례입니다.", "Time to make the cut.") };
  if (clip.open > 0) return { desk: "editing", ko: tr(`클린업이 고칠 곳 ${clip.open}개를 적어 두었습니다. 반영해서 다시 만드세요.`, `Cleanup wrote down ${many(clip.open, "fix", "fixes")}. Make the cut again with them.`) };
  if (!clip.current) return { desk: "editing", ko: tr("샷이 마지막 컷과 달라졌습니다. 바뀐 곳을 다시 만드세요.", "The shot has changed since the last cut. Make the changed parts again.") };
  if (!clip.verdict) return { desk: "editing", ko: tr("마지막 컷이 프록시와 글에 맞는지 확인하세요.", "Check whether the last cut follows the proxy and your writing.") };
  if (clip.verdict === "REWORK") return { desk: "editing", ko: tr("클린업이 이 컷에서 다른 곳을 보았습니다. 메모를 켜서 다시 만들거나, 이대로 좋으면 마무리를 맡기세요.", "Cleanup saw differences in this cut. Switch the notes on and make it again, or hand it over to finish if you like it as it is.") };
  return { desk: "editing", ko: tr("컷이 프록시와 글에 맞습니다. 마무리를 맡기세요.", "The cut follows the proxy and your writing. Hand it over to finish.") };
};
