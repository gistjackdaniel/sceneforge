import { z } from "zod";
import { editReceiptSchema } from "../shot/editReceipt";

/**
 * Generate video on the lab: the browser renders the shot's h3-ref2va condition bundle from the live viewport, the
 * same frames the world view previews, and the lab's editor server makes one clip from it with `h3_queue.py`.
 * The model server proxy forwards every path under this one.
 */
export const H3_JOBS_ENDPOINT = "/api/h3/jobs";
/** The condition spec of a lab job. The runner refuses any other. */
export const H3_JOB_SPEC = "h3-ref2va" as const;
/** A bundle is about 1 GB at 192 frames. */
export const H3_MAX_BUNDLE_BYTES = 8 * 1024 ** 3;

export const h3JobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type H3JobStatus = z.infer<typeof h3JobStatusSchema>;


export const h3JobSchema = z.object({
  id: z.string().regex(/^h3-[a-z0-9-]+$/),
  shotId: z.string().min(1),
  /** The manifest's `generateHash`: the shot state the bundle was rendered from, and so the receipt's. */
  generateHash: z.string().min(1),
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
});
export type H3Job = z.infer<typeof h3JobSchema>;

export const h3AvailabilitySchema = z.object({
  available: z.boolean(),
  /** Why the lab cannot take a job, for the person at the editor. */
  reason: z.string().optional(),
  recipe: z.string().optional(),
});
export type H3Availability = z.infer<typeof h3AvailabilitySchema>;

export const h3ErrorSchema = z.object({ error: z.string() });

export const h3JobUri = (id: string) => `${H3_JOBS_ENDPOINT}/${encodeURIComponent(id)}`;
export const h3ClipUri = (id: string) => `${h3JobUri(id)}/clip.mp4`;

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
