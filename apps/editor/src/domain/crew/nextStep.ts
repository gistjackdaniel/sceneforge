import type { Production } from "./production";

export const DESKS = ["direction", "writing", "editing"] as const;
/** The director's three desks. Nothing outside them is asked of the director. */
export type Desk = (typeof DESKS)[number];
export const DESK_KO: Readonly<Record<Desk, string>> = { direction: "디렉션", writing: "글 연출", editing: "편집" };

export type NextStep = { desk: Desk; ko: string };

/** The one thing the room is waiting on from the director now. */
export const nextStep = ({ production, camera, stale, clip }: {
  production: Production; camera: boolean; stale: number;
  /** The latest clip: whether it is of the shot as it is, what comparing it said, and how many of its notes are in the prompt. */
  clip?: { current: boolean; verdict?: "PASS" | "REWORK"; open: number };
}): NextStep => {
  if (!production.direction?.trim()) return { desk: "direction", ko: "이 샷에서 관객이 느껴야 할 것을 한 문장으로 써 주세요." };
  if (!camera) return { desk: "direction", ko: "아직 카메라가 없습니다. 샷 제안을 받아 하나를 고르세요." };
  if (stale > 0) return { desk: "writing", ko: `프록시가 바뀌어 결정 ${stale}개가 프롬프트에서 빠졌습니다. 다시 맞출지 정해 주세요.` };
  if (!production.writing?.trim()) return { desk: "writing", ko: "샷에서 일어나는 일을 평소 쓰던 말로 써 주세요." };
  if (!production.choices.some((choice) => choice.kept)) return { desk: "direction", ko: "룩 회의를 열어 두 팀이 주고받은 안에서 고르세요." };
  if (!clip) return { desk: "editing", ko: "컷을 만들 차례입니다." };
  if (clip.open > 0) return { desk: "editing", ko: `클린업이 고칠 곳 ${clip.open}개를 적어 두었습니다. 반영해서 다시 만드세요.` };
  if (!clip.current) return { desk: "editing", ko: "샷이 마지막 컷과 달라졌습니다. 바뀐 곳을 다시 만드세요." };
  if (!clip.verdict) return { desk: "editing", ko: "마지막 컷이 프록시와 글에 맞는지 확인하세요." };
  if (clip.verdict === "REWORK") return { desk: "editing", ko: "클린업이 이 컷에서 다른 곳을 보았습니다. 메모를 켜서 다시 만들거나, 이대로 좋으면 마무리를 맡기세요." };
  return { desk: "editing", ko: "컷이 프록시와 글에 맞습니다. 마무리를 맡기세요." };
};
