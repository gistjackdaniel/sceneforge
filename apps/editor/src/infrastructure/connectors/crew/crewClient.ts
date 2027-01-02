import { z } from "zod";
import { finishReportSchema } from "../../../domain/crew/finishReport";
import type { FinishRecipe } from "../../../domain/crew/production";
import type { PromptManifest } from "../../../domain/crew/promptManifest";
import {
  crewAvailabilitySchema, CREW_SESSIONS_ENDPOINT, promptSheetSchema, sessionSchema,
  type CrewAvailability, type CrewSession, type PromptSheet, type SessionRequest,
} from "../../../domain/crew/session";
import { h3ErrorSchema, h3FinishUri, h3JobSchema, h3JobUri, h3ReviewUri, H3_JOBS_ENDPOINT, H3_PROMPT_ENDPOINT, type H3Job } from "../../../domain/render/h3LabJob";
import type { Shot } from "../../../domain/shot/types";

/** The editor server's crew and lab endpoints. Errors carry the server's own words for the director. */
const ask = async <T>(schema: z.ZodType<T>, uri: string, init: { method?: string; body?: object; signal?: AbortSignal } = {}): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(uri, {
      method: init.method ?? (init.body ? "POST" : "GET"), signal: init.signal,
      ...(init.body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) } : {}),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new Error("에디터 서버에 닿지 않습니다.");
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const said = h3ErrorSchema.safeParse(body);
    throw new Error(said.success ? said.data.error : `에디터 서버가 ${response.status}로 답했습니다.`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error("에디터 서버의 답을 읽지 못했습니다. 서버와 화면의 버전이 다를 수 있습니다.");
  return parsed.data;
};

const crewStateSchema = crewAvailabilitySchema.extend({ sessions: z.array(sessionSchema) });
export const readCrew = (shotId: string, signal?: AbortSignal): Promise<CrewAvailability & { sessions: CrewSession[] }> =>
  ask(crewStateSchema, `${CREW_SESSIONS_ENDPOINT}?shot=${encodeURIComponent(shotId)}`, { signal });
export const startSession = (request: SessionRequest): Promise<CrewSession> => ask(sessionSchema, CREW_SESSIONS_ENDPOINT, { body: request });
export const readSession = (id: string, signal?: AbortSignal): Promise<CrewSession> => ask(sessionSchema, `${CREW_SESSIONS_ENDPOINT}/${id}`, { signal });
export const cancelSession = (id: string): Promise<CrewSession> => ask(sessionSchema, `${CREW_SESSIONS_ENDPOINT}/${id}`, { method: "DELETE" });

export const readPromptSheet = (scene: Shot, manifest: PromptManifest, signal?: AbortSignal): Promise<PromptSheet> =>
  ask(promptSheetSchema, H3_PROMPT_ENDPOINT, { body: { scene, manifest }, signal });
export const readLabJob = (id: string, signal?: AbortSignal): Promise<H3Job> => ask(h3JobSchema, h3JobUri(id), { signal });
/** Every job the lab keeps, whoever asked for it. */
export const readLabJobs = async (signal?: AbortSignal): Promise<H3Job[]> => (await ask(z.object({ jobs: z.array(h3JobSchema) }), H3_JOBS_ENDPOINT, { signal })).jobs;
export const reviewClip = (id: string): Promise<H3Job> => ask(h3JobSchema, h3ReviewUri(id), { method: "POST" });

const finishedSchema = z.object({ key: z.string().regex(/^[a-f0-9]+$/), report: finishReportSchema });
export type FinishedClip = z.infer<typeof finishedSchema>;
export const finishClip = (id: string, recipe: FinishRecipe): Promise<FinishedClip> => ask(finishedSchema, h3FinishUri(id), { body: recipe });
