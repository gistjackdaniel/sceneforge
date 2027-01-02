import { generateHash, prepareModelInput, type EnvironmentView, type Shot, type ShotCommand, type ShotRender } from "../../domain/shot";
import { tr } from "../../domain/language";
import type { ConditionBundleSource, LabBackend } from "../../domain/render/h3LabJob";
import { createVideoConnector, VideoJobError, type VideoConnector, type VideoJob } from "../../infrastructure/connectors/video/createVideoConnector";

export type ShotRenderJobView = {
  status: "queued" | "running" | "succeeded" | "failed" | "stubbed" | "cancelled";
  message: string;
  /** The clip, once a job succeeded. */
  artifactUri?: string;
};

export type ShotRenderListener = {
  onJob: (job: ShotRenderJobView) => void;
  onReceipt: (command: ShotCommand) => void;
};

const receipt = (shot: Shot, connector: VideoConnector, job: VideoJob, now: string): ShotRender => ({
  id: `render-${job.jobId}`,
  jobId: job.jobId,
  connectorId: connector.id,
  modelVersion: job.modelVersion || connector.modelVersion,
  generateHash: generateHash(shot),
  status: job.status,
  artifactUri: job.artifactUri,
  recordedAt: now,
  message: job.message,
  ...(job.edit ? { edit: job.edit } : {}),
  ...(job.review ? { review: job.review } : {}),
});

const failed = (message: string): ShotRenderJobView => ({ status: "failed", message });

/**
 * Builds one model payload, submits it, and records the receipt.
 * A blocker or connector failure does not change the shot subjects or camera.
 */
export const runShotRender = async (args: {
  shot: Shot | undefined;
  environment?: EnvironmentView;
  outputAspect: string;
  connector: VideoConnector;
  /** Renders the condition bundle from the live viewport, for a connector that sends one. */
  conditions?: ConditionBundleSource;
  /** Regenerate only what changed since this succeeded job of the shot (`editAnchor`). */
  anchorJobId?: string;
  /** The lab's renderer. Absent means H3. */
  backend?: LabBackend;
  /** Review the clip against its proxy on the lab and regenerate it with corrections. */
  review?: boolean;
  signal: AbortSignal;
  now?: string;
  listener: ShotRenderListener;
}): Promise<void> => {
  const shot = args.shot;
  if (!shot) {
    args.listener.onJob(failed(tr("샷을 찾지 못했습니다.", "The shot was not found.")));
    return;
  }
  const prepared = prepareModelInput(shot, args.environment, args.outputAspect);
  if (!prepared.ok) {
    args.listener.onJob(failed(prepared.blocker.message));
    return;
  }
  args.listener.onJob({ status: "queued", message: tr("샷을 영상 모델에 보내는 중…", "Sending the shot to the video model…") });
  const stamped = args.now ?? new Date().toISOString();
  try {
    const job = await args.connector.submit(prepared.input, args.signal, {
      conditions: args.conditions,
      anchorJobId: args.anchorJobId,
      backend: args.backend,
      review: args.review,
      progress: (message) => args.listener.onJob({ status: "running", message }),
    });
    args.listener.onJob({ status: job.status, message: job.message, artifactUri: job.artifactUri });
    args.listener.onReceipt({ type: "RECORD_SHOT_RENDER", shotId: shot.id, receipt: receipt(shot, args.connector, job, stamped) });
  } catch (error) {
    const aborted = args.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
    if (aborted) {
      const job: VideoJob = { jobId: `cancelled-${prepared.input.recipe.generateHash}`, status: "cancelled", modelVersion: args.connector.modelVersion, message: "영상 생성을 취소했습니다." };
      args.listener.onJob({ status: "cancelled", message: job.message });
      args.listener.onReceipt({ type: "RECORD_SHOT_RENDER", shotId: shot.id, receipt: receipt(shot, args.connector, job, stamped) });
      return;
    }
    const message = error instanceof VideoJobError ? error.message : tr("영상 생성에 실패했습니다.", "The video was not made.");
    args.listener.onJob(failed(message));
    args.listener.onReceipt({
      type: "RECORD_SHOT_RENDER",
      shotId: shot.id,
      receipt: receipt(shot, args.connector, {
        jobId: `failed-${prepared.input.recipe.generateHash}-${stamped}`,
        status: "failed",
        modelVersion: args.connector.modelVersion,
        message,
      }, stamped),
    });
  }
};

/** Who renders a shot. The demo answers with its recorded cut. */
let connectorFor: (shot: Shot | undefined) => VideoConnector = createVideoConnector;
export const renderShotsWith = (next: (shot: Shot | undefined) => VideoConnector): void => { connectorFor = next; };

export const startShotRender = (args: Omit<Parameters<typeof runShotRender>[0], "connector">) =>
  runShotRender({ ...args, connector: connectorFor(args.shot) });
