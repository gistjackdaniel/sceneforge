import { LAB_BACKENDS, type H3Job } from "../render/h3LabJob";
import type { Shot, ShotRender } from "../shot/types";

/**
 * Cuts of this shot that the lab has and the shot does not: the page was closed or reloaded while the lab worked. A lab
 * is shared, so a job counts only when it was made from a state of the shot that this browser asked a cut of.
 */
export const lostCuts = (shot: Pick<Shot, "id" | "renders">, jobs: readonly H3Job[], asked: readonly string[]): { done: H3Job[]; working?: H3Job } => {
  const known = new Set(shot.renders.map((render) => render.jobId));
  const mine = jobs.filter((job) => job.shotId === shot.id && asked.includes(job.generateHash) && !known.has(job.id));
  return {
    done: mine.filter((job) => job.status === "succeeded").sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    working: mine.find((job) => job.status === "running") ?? mine.find((job) => job.status === "queued"),
  };
};

/** The receipt the page would have written had it stayed open. */
export const receiptOf = (job: H3Job): ShotRender => ({
  id: `render-${job.id}`, jobId: job.id, connectorId: "h3-lab", modelVersion: `${LAB_BACKENDS[job.backend].modelVersion}/${job.recipe}`,
  generateHash: job.generateHash, status: "succeeded", artifactUri: job.clipUri, recordedAt: job.finishedAt ?? job.createdAt, message: job.message,
  ...(job.edit ? { edit: job.edit } : {}), ...(job.review ? { review: job.review } : {}),
});
