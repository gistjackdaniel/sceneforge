import type { CrewSession, RoomMessage } from "../domain/crew/session";
import { tr } from "../domain/language";
import { CREW_SESSIONS_ENDPOINT, sessionRequestSchema } from "../domain/crew/session";
import { finishRecipeSchema } from "../domain/crew/production";
import { H3_JOBS_ENDPOINT, labBackendSchema } from "../domain/render/h3LabJob";
import { stableJson } from "../domain/shot/queries";
import type { CrewDemo, CrewDemoPack } from "./crewDemo";

/** What the crew's server says it is doing at each step of a meeting (`server/crew/room.ts`). */
const roomStage = (step: RoomMessage["step"]): string => ({
  obvious: tr("스토리보드가 뻔한 버전부터 적는 중", "Storyboard is writing down the obvious versions first"), pitch: tr("샷팀이 룩을 제안하는 중", "The shot team is pitching looks"),
  reply: tr("레퍼런스팀이 프록시를 보고 답하는 중", "The reference team is answering from the proxy"), rework: tr("샷팀이 답을 받아 고치는 중", "The shot team is reworking its looks"),
  test: tr("클린업과 업스케일이 걸러 내는 중", "Cleanup and Upscale are testing them"), blind: tr("회의를 듣지 않은 사람이 다시 읽는 중", "Someone who did not hear the meeting is reading them again"), director: tr("감독의 말을 듣는 중", "Listening to the director"),
})[step];
/** The other sessions say nothing while they work, so their wait is shown shorter than it was. */
const SHORT = { shots: 9, writing: 4, grade: 4 } as const;
const stagesOf = (kind: keyof typeof SHORT): readonly string[] => ({
  shots: [
    tr("웹에서 이 분위기를 찍는 방법을 찾는 중", "Searching the web for how this mood has been shot"), tr("찾은 글의 출처를 확인하는 중", "Checking the sources it found"),
    tr("프리비즈와 스토리보드가 이 월드에 맞는 샷을 짜는 중", "Previs and Storyboard are planning shots for this world"),
  ],
  writing: [tr("스토리보드가 글을 비트로 나누는 중", "Storyboard is splitting the writing into beats")],
  grade: [tr("컬러와 컴프가 클립을 보고 마무리 값을 정하는 중", "Colour and Comp are watching the clip and setting the finish")],
})[kind];
/** Short lines need a moment too: as if each had this many more letters. */
const SETTLE = 20;

export const spokenTime = (seconds: number): string => {
  const whole = Math.round(seconds);
  const [minutes, left] = [Math.floor(whole / 60), whole % 60];
  const [minute, second] = [tr("분", " min"), tr("초", " s")];
  return whole < 60 ? `${whole}${second}` : `${minutes}${minute}${left ? ` ${left}${second}` : ""}`;
};
export const lasted = ({ createdAt, startedAt, finishedAt }: { createdAt: string; startedAt?: string; finishedAt?: string }): number =>
  finishedAt ? (Date.parse(finishedAt) - Date.parse(startedAt ?? createdAt)) / 1000 : 0;

/** When each line of a meeting is said, over the time the meeting took. The record keeps the order, not each line's second. */
export const saidAt = (said: readonly RoomMessage[], seconds: number): number[] => {
  const weight = said.map((message) => message.ko.length + SETTLE);
  const all = weight.reduce((sum, value) => sum + value, 0);
  let past = 0;
  return weight.map((value) => {
    const at = (past / all) * seconds;
    past += value;
    return at;
  });
};

/** A recorded session as it stood `seconds` after it was opened. */
export const sessionAfter = (record: CrewSession, seconds: number): CrewSession => {
  const took = lasted(record);
  const length = record.kind === "room" ? took : SHORT[record.kind];
  if (seconds >= length) return record;
  const { finishedAt: _finishedAt, result: _result, ...open } = record;
  if (record.kind === "room") {
    const times = saidAt(record.said, length);
    const said = record.said.filter((_, index) => times[index] <= seconds);
    const next = record.said[Math.min(said.length, record.said.length - 1)];
    return { ...open, status: "running", said, message: roomStage(next.step) } as CrewSession;
  }
  const stages = stagesOf(record.kind);
  const stage = stages[Math.min(stages.length - 1, Math.floor((seconds / length) * stages.length))];
  return { ...open, status: "running", message: `${stage} ${tr(`(실제 ${spokenTime(took)}를 줄여 보여 줍니다)`, `(shortened from ${spokenTime(took)})`)}` } as CrewSession;
};

export type LabAnswer = { status: number; body: unknown; /** Seconds of the record's clock before it is given. */ after?: number };
export type LabRequest = { method: string; path: string; body?: unknown };

/** Answers the crew's and the lab's endpoints from the record. Undefined means the request is not one of them. */
export const recordedLab = (pack: CrewDemoPack, demo: CrewDemo, now: () => number = Date.now) => {
  const open = new Map<string, { record: CrewSession; at: number; stopped?: CrewSession }>();
  const old = demo.from === "finished" ? pack.sessions : [];
  const read = (id: string): CrewSession | undefined => {
    const here = open.get(id);
    return here ? here.stopped ?? sessionAfter(here.record, ((now() - here.at) / 1000) * demo.pace) : old.find((session) => session.id === id);
  };
  const missing = (error: string, status = 404): LabAnswer => ({ status, body: { error } });
  const unheard = () => missing(tr("데모에 이 회의의 기록이 없습니다.", "The demo has no record of this meeting."));

  const crew = ({ method, body }: LabRequest, id: string): LabAnswer => {
    if (!id && method === "GET") return { status: 200, body: { available: true, sessions: [...open.keys()].map(read).concat(old) } };
    if (!id) {
      const asked = sessionRequestSchema.safeParse(body);
      const record = asked.success ? pack.sessions.find((session) => session.kind === asked.data.kind) : undefined;
      if (!record) return unheard();
      // The record keeps its own ids inside, so a choice adopted from the replay is the choice the cut was made with.
      const again = { ...record, id: `${record.id}-again-${open.size + 1}`, createdAt: new Date(now()).toISOString(), finishedAt: new Date(now() + lasted(record) * 1000).toISOString() } as CrewSession;
      open.set(again.id, { record: again, at: now() });
      return { status: 200, body: read(again.id) };
    }
    const session = read(id);
    if (!session) return unheard();
    const here = open.get(id);
    if (method === "DELETE" && here && session.status === "running") here.stopped = { ...session, status: "cancelled", message: tr("감독이 회의를 멈췄습니다.", "The director stopped the meeting.") };
    return { status: 200, body: read(id) };
  };

  const lab = ({ method, body }: LabRequest, path: string): LabAnswer | undefined => {
    const { job } = pack;
    if (path === "" && method === "GET") {
      const others = labBackendSchema.options.filter((id) => id !== job.backend).map((id) => ({ id, available: false, reason: tr("데모에는 H3로 만든 컷만 있습니다.", "The demo only has the cut made with H3.") }));
      return { status: 200, body: {
        available: true, recipe: job.recipe, backends: [{ id: job.backend, available: true }, ...others],
        review: { available: false, reason: tr("데모에는 이미 견주어 본 기록만 있습니다.", "The demo only has the comparison that was made then."), attempts: 1 }, jobs: demo.from === "finished" ? [job] : [],
      } };
    }
    if (path === `/${job.id}` && method === "GET") return { status: 200, body: job };
    if (path === `/${job.id}/finish` && method === "POST") {
      const asked = finishRecipeSchema.safeParse(body);
      const grade = pack.sessions.find((session) => session.kind === "grade");
      if (!asked.success || !grade?.result || stableJson(asked.data) !== stableJson(grade.result.recipe)) return missing(tr("데모에는 그때 정한 값으로 만든 마스터만 있습니다.", "The demo only has the master made with the values set then."), 409);
      return { status: 200, body: pack.master, after: 3 };
    }
    // The prompt is written live by the editor's server, from the shot as it is now.
    if (path === "/prompt") return undefined;
    return missing(tr("데모에는 다섯 번째 컷만 있습니다.", "The demo only has the fifth cut."));
  };

  return (request: LabRequest): LabAnswer | undefined => {
    const within = (root: string) => (request.path === root ? "" : request.path.startsWith(`${root}/`) ? request.path.slice(root.length) : undefined);
    const session = within(CREW_SESSIONS_ENDPOINT);
    if (session !== undefined) return crew(request, session.slice(1));
    const job = within(H3_JOBS_ENDPOINT);
    return job === undefined ? undefined : lab(request, job);
  };
};
