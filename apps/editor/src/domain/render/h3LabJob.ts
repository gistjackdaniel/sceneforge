import { z } from "zod";
import { editReceiptSchema } from "../shot/editReceipt";
import { proxyReviewSchema } from "../shot/proxyReview";

/**
 * Generate video on the lab: the browser renders the shot's h3-ref2va condition bundle from the live viewport, the
 * same frames the world view previews, and the lab's editor server makes one clip from it with the chosen backend.
 * The model server proxy forwards every path under this one.
 */
export const H3_JOBS_ENDPOINT = "/api/h3/jobs";
/** The condition spec of a lab job. The runner refuses any other. */
export const H3_JOB_SPEC = "h3-ref2va" as const;
/** A bundle is about 1 GB at 192 frames. */
export const H3_MAX_BUNDLE_BYTES = 8 * 1024 ** 3;

/**
 * The renderers a lab job can run on. The bundle is the same for all: the scene state is the source, the backend is a
 * swappable renderer (edit preservation direction, P2).
 *
 * - `h3`: MiniMax H3 Ref2VA on the lab's GPU through ComfyUI (`h3_queue.py`). It reads the depth and pose channels and
 *   takes a mask, so an edit can regenerate the region with the anchor around it.
 * - `muse-video-2`: Meta Muse Video 2 on Meta's Model API (`api_render.py`). It restyles the bundle's preview render.
 * - `kling-o1-edit`: Kling O1 Edit on fal (`api_render.py`). It restyles the bundle's preview render.
 *
 * An API backend takes no mask, so its edits go the paste way: the whole shot is regenerated and only the edited
 * region is pasted on the anchor. Preservation comes from the composite, not the model, so the receipt is the same.
 */
export const labBackendSchema = z.enum(["h3", "muse-video-2", "kling-o1-edit"]);
export type LabBackend = z.infer<typeof labBackendSchema>;
export const DEFAULT_LAB_BACKEND: LabBackend = "h3";

export const LAB_BACKENDS: Readonly<Record<LabBackend, { label: string; masks: boolean; modelVersion: string }>> = {
  h3: { label: "MiniMax H3 (lab GPU)", masks: true, modelVersion: "minimax-h3-ref2va" },
  "muse-video-2": { label: "Meta Muse Video 2 (API)", masks: false, modelVersion: "meta-muse-video-2.0" },
  "kling-o1-edit": { label: "Kling O1 Edit (fal API)", masks: false, modelVersion: "fal-kling-video-o1-edit" },
};

export const h3JobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type H3JobStatus = z.infer<typeof h3JobStatusSchema>;


export const h3JobSchema = z.object({
  id: z.string().regex(/^h3-[a-z0-9-]+$/),
  shotId: z.string().min(1),
  /** The manifest's `generateHash`: the shot state the bundle was rendered from, and so the receipt's. */
  generateHash: z.string().min(1),
  /** `sceneHash` of that shot, so a clip's review can tell whether the scene is still the one it was made from. */
  sceneHash: z.string().optional(),
  /** The renderer. Jobs stored before backends existed ran on H3. */
  backend: labBackendSchema.default(DEFAULT_LAB_BACKEND),
  recipe: z.string().min(1),
  seed: z.number().int().min(0),
  status: h3JobStatusSchema,
  message: z.string(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  /** Jobs ahead of this one while it is queued. */
  ahead: z.number().int().min(0).optional(),
  /** Where the clip is served once the job succeeded. */
  clipUri: z.string().optional(),
  /** Set when the job regenerates only what changed since its anchor. */
  edit: editReceiptSchema.optional(),
  /** Set when the clip is reviewed against its proxy and regenerated with corrections (`clip_review.py`). */
  review: proxyReviewSchema.optional(),
  /** The text the kept clip was made with, from the runner's record. */
  prompt: z.string().optional(),
});
export type H3Job = z.output<typeof h3JobSchema>;

export const labBackendAvailabilitySchema = z.object({
  id: labBackendSchema,
  available: z.boolean(),
  /** Why this backend cannot take a job, for the person at the editor. */
  reason: z.string().optional(),
});
export type LabBackendAvailability = z.infer<typeof labBackendAvailabilitySchema>;

/** Whether the lab can review clips against their proxy, and how many generations a reviewed job may make. */
export const labReviewAvailabilitySchema = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  attempts: z.number().int().min(1),
});
export type LabReviewAvailability = z.infer<typeof labReviewAvailabilitySchema>;

/** `available`, `reason` and `recipe` are the H3 backend's, as before backends existed. */
export const h3AvailabilitySchema = z.object({
  available: z.boolean(),
  /** Why the lab cannot take a job, for the person at the editor. */
  reason: z.string().optional(),
  recipe: z.string().optional(),
  /** Every backend the lab knows. Absent from a lab server older than backends. */
  backends: z.array(labBackendAvailabilitySchema).optional(),
  /** Absent from a lab server older than proxy review. */
  review: labReviewAvailabilitySchema.optional(),
});
export type H3Availability = z.infer<typeof h3AvailabilitySchema>;

export const h3ErrorSchema = z.object({ error: z.string() });

export const h3JobUri = (id: string) => `${H3_JOBS_ENDPOINT}/${encodeURIComponent(id)}`;
export const h3ClipUri = (id: string) => `${h3JobUri(id)}/clip.mp4`;
/** The proxy the clip was made from, as a video on the same clock. */
export const h3ProxyUri = (id: string) => `${h3JobUri(id)}/proxy.mp4`;
/** POST reviews a finished clip against its proxy and answers with the job. */
export const h3ReviewUri = (id: string) => `${h3JobUri(id)}/review`;
/** POST a `FinishRecipe`: answers with the master's key and `finish.py`'s report. */
export const h3FinishUri = (id: string) => `${h3JobUri(id)}/finish`;
export const h3MasterUri = (id: string, key: string) => `${h3FinishUri(id)}/${key}/master.mp4`;
/** POST {scene, manifest}: the prompt the shot would send now, by sentence (`promptSheetSchema`). */
export const H3_PROMPT_ENDPOINT = `${H3_JOBS_ENDPOINT}/prompt`;

/** What the browser rendered and sends: the bundle and the shot state it was rendered from. */
export type ConditionBundle = {
  blob: Blob;
  shotId: string;
  generateHash: string;
  frames: number;
  width: number;
  height: number;
};

/**
 * Renders the shot's condition bundle for a spec from the live viewport. Absent while no viewport is open.
 * Its errors are written for the person at the editor.
 */
export type ConditionBundleSource = (spec: typeof H3_JOB_SPEC, progress?: (message: string) => void) => Promise<ConditionBundle>;
