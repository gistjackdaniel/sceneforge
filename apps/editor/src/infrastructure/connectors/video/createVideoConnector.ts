import { parseShotModelInput } from "../../../domain/shot";
import type { EditReceipt } from "../../../domain/shot/editReceipt";
import type { ProxyReview } from "../../../domain/shot/proxyReview";
import type { ShotModelInput } from "../../../domain/shot";
import {
  DEFAULT_LAB_BACKEND, H3_JOBS_ENDPOINT, H3_JOB_SPEC, LAB_BACKENDS, h3AvailabilitySchema, h3ErrorSchema, h3JobSchema, h3JobUri,
  type ConditionBundle, type ConditionBundleSource, type H3Availability, type H3Job, type LabBackend,
} from "../../../domain/render/h3LabJob";

export type VideoJobStatus = "succeeded" | "failed" | "stubbed" | "cancelled";

export type VideoJob = {
  jobId: string;
  status: VideoJobStatus;
  modelVersion: string;
  message: string;
  artifactUri?: string;
  /** Set when the job regenerated only what changed since the anchor, with the preservation receipt. */
  edit?: EditReceipt;
  /** Set when the lab reviewed the clip against its proxy. */
  review?: ProxyReview;
};

export type VideoSubmitContext = {
  /** Renders the condition bundle from the live viewport. A connector that needs it fails without it. */
  conditions?: ConditionBundleSource;
  /** A line for the person at the editor while the job runs. */
  progress?: (message: string) => void;
  /** A succeeded job of the same shot. The job then regenerates only what changed since that clip. */
  anchorJobId?: string;
  /** The lab's renderer. Absent means H3. */
  backend?: LabBackend;
  /** Review the clip against its proxy and regenerate it with the reviewer's corrections, within the lab's attempts. */
  review?: boolean;
};

export type VideoConnector = {
  id: string;
  modelVersion: string;
  submit(input: ShotModelInput, signal: AbortSignal, context?: VideoSubmitContext): Promise<VideoJob>;
};

/** A failure whose message is meant for the person at the editor. Any other error reads as a generic failure. */
export class VideoJobError extends Error {}

const unreachable = "랩 모델 서버에 연결할 수 없습니다. SSH 터널과 에디터 서버를 확인하세요.";

const readJson = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
};

/** The server's `{error}` when it sent one, else `fallback`. */
const failure = async (response: Response, fallback: string) => {
  const body = h3ErrorSchema.safeParse(await readJson(response));
  return new VideoJobError(body.success ? body.data.error : fallback);
};

const readJob = async (response: Response): Promise<H3Job> => {
  if (!response.ok) throw await failure(response, "랩 작업을 읽지 못했습니다.");
  const job = h3JobSchema.safeParse(await readJson(response));
  if (!job.success) throw new VideoJobError("랩 서버가 알 수 없는 작업 상태를 보냈습니다.");
  return job.data;
};

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(new DOMException("Aborted", "AbortError"));
  }, { once: true });
});

/** Why `backend` cannot run on the lab, or undefined when it can. A lab older than backends knows only H3. */
const backendUnavailable = (availability: H3Availability, backend: LabBackend): string | undefined => {
  const entry = availability.backends?.find((item) => item.id === backend);
  if (entry) return entry.available ? undefined : entry.reason ?? `랩에서 ${LAB_BACKENDS[backend].label}를 쓸 수 없습니다.`;
  if (backend !== DEFAULT_LAB_BACKEND) return `이 랩 서버는 ${LAB_BACKENDS[backend].label}를 모릅니다. 랩의 에디터를 업데이트하세요.`;
  return availability.available ? undefined : availability.reason ?? "랩에 H3 실행 환경이 없어 파일을 만들지 않았습니다.";
};

const waiting = (job: H3Job) => job.status === "queued"
  ? job.ahead ? `랩 대기열에서 앞의 작업 ${job.ahead}개를 기다리는 중…` : "랩 대기열에서 차례를 기다리는 중…"
  : job.message;

/**
 * The lab's renderers, MiniMax H3 Ref2VA by default and the video API backends on request (`context.backend`). The bundle comes from the live viewport, so the clip is conditioned on the frames the
 * world view showed, and it must be the shot state the receipt names: a bundle whose hash differs from the model
 * input's is not sent. A job takes tens of minutes; the connector polls until it ends or `signal` aborts, and an abort
 * cancels the lab job too.
 */
export const h3LabConnector = ({ base = "", pollMs = 5_000 }: { base?: string; pollMs?: number } = {}): VideoConnector => {
  const connector: VideoConnector = {
    id: "h3-lab",
    modelVersion: "minimax-h3-ref2va",
    async submit(input, signal, context = {}) {
      parseShotModelInput(input);
      const say = context.progress ?? (() => undefined);
      const endpoint = `${base}${H3_JOBS_ENDPOINT}`;
      let probe: Response;
      try {
        probe = await fetch(endpoint, { signal });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new VideoJobError(unreachable);
      }
      if (!probe.ok) throw await failure(probe, unreachable);
      const availability = h3AvailabilitySchema.safeParse(await readJson(probe));
      if (!availability.success) throw new VideoJobError(unreachable);
      const backend = context.backend ?? DEFAULT_LAB_BACKEND;
      const unavailable = backendUnavailable(availability.data, backend)
        ?? (context.review && !availability.data.review?.available
          ? availability.data.review?.reason ?? "이 랩 서버는 프록시 검토를 모릅니다. 랩의 에디터를 업데이트하세요."
          : undefined);
      if (unavailable) {
        return {
          jobId: `stub-${input.recipe.generateHash}-${Date.now()}`,
          status: "stubbed",
          modelVersion: "none",
          message: unavailable,
        };
      }
      if (!context.conditions) throw new VideoJobError("뷰포트가 열려 있지 않아 조건 번들을 렌더하지 못했습니다.");
      say("월드뷰 미리보기에서 H3 조건 번들을 렌더하는 중…");
      let bundle: ConditionBundle;
      try {
        bundle = await context.conditions(H3_JOB_SPEC, say);
      } catch (error) {
        throw new VideoJobError(error instanceof Error ? error.message : "조건 번들을 렌더하지 못했습니다.");
      }
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (bundle.shotId !== input.shotId || bundle.generateHash !== input.recipe.generateHash) {
        throw new VideoJobError("조건을 렌더하는 동안 샷이 바뀌었습니다. 다시 생성하세요.");
      }
      say(`조건 번들 ${Math.ceil(bundle.blob.size / 1024 ** 2)} MB를 랩 서버로 보내는 중…`);
      const query = new URLSearchParams({
        hash: bundle.generateHash, seed: "0",
        ...(context.anchorJobId ? { anchor: context.anchorJobId } : {}),
        ...(backend !== DEFAULT_LAB_BACKEND ? { backend } : {}),
        ...(context.review ? { review: "1" } : {}),
      });
      let created: H3Job;
      try {
        created = await readJob(await fetch(`${endpoint}?${query}`, {
          method: "POST",
          headers: { "content-type": "application/x-tar" },
          body: bundle.blob,
          signal,
        }));
      } catch (error) {
        if (signal.aborted || error instanceof VideoJobError) throw error;
        throw new VideoJobError(unreachable);
      }
      let job = created;
      const cancel = () => { void fetch(`${base}${h3JobUri(job.id)}`, { method: "DELETE" }).catch(() => undefined); };
      signal.addEventListener("abort", cancel, { once: true });
      say(waiting(job));
      try {
        while (job.status === "queued" || job.status === "running") {
          await wait(pollMs, signal);
          let response: Response | undefined;
          try {
            response = await fetch(`${base}${h3JobUri(job.id)}`, { signal });
          } catch (error) {
            if (signal.aborted) throw error;
          }
          // A dropped tunnel (no answer, or the proxy's 502–504) does not end a job on the lab. Keep polling until it
          // answers or the person cancels.
          if (!response || response.status >= 502) {
            say(`${unreachable} 다시 확인하는 중…`);
            continue;
          }
          job = await readJob(response);
          say(waiting(job));
        }
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      return {
        jobId: job.id,
        status: job.status,
        modelVersion: `${LAB_BACKENDS[job.backend].modelVersion}/${job.recipe}`,
        message: job.message,
        artifactUri: job.clipUri,
        ...(job.edit ? { edit: job.edit } : {}),
        ...(job.review ? { review: job.review } : {}),
      };
    },
  };
  return connector;
};

/** Generate video goes to the lab's H3. When the lab has no H3 runtime the receipt is the honest stub. */
export const createVideoConnector = (): VideoConnector => h3LabConnector();

/**
 * What the lab offers, for the backend picker and the review switch: each backend and proxy review, with why one cannot
 * run. Undefined when the lab is unreachable; a field is absent when the lab is older than it. The picker then offers
 * everything and a job says what is missing.
 */
export const fetchLabOptions = async (base = ""): Promise<Pick<H3Availability, "backends" | "review"> | undefined> => {
  try {
    const response = await fetch(`${base}${H3_JOBS_ENDPOINT}`);
    if (!response.ok) return undefined;
    const availability = h3AvailabilitySchema.safeParse(await readJson(response));
    return availability.success ? { backends: availability.data.backends, review: availability.data.review } : undefined;
  } catch {
    return undefined;
  }
};
