import { z } from "zod";

/**
 * The edit-locality numbers of an edited clip against its anchor (evaluation protocol section 6, `edit_locality.py
 * measure`). The receipt that only the edited region changed: outside the mask the clip is the anchor's pixels, and
 * what is left is the mp4 encoding loss (about 1.4 of 255 mean, leak near 0.02%).
 */
export const editLocalitySchema = z.object({
  /** Share of the frame that was regenerated. */
  maskShare: z.number().min(0).max(1),
  /** Share of pixels outside the mask whose largest channel difference to the anchor is over 8 of 255. */
  leakOut: z.number().min(0).max(1).nullable(),
  /** Mean absolute 8-bit RGB difference to the anchor outside the mask. */
  madOut: z.number().min(0).nullable(),
  /** The same inside the mask. Near the outside number means the edit did not show. */
  madIn: z.number().min(0).nullable(),
  /** AlexNet LPIPS outside the mask, null where the lab has no LPIPS. */
  lpipsOut: z.number().min(0).nullable(),
});
export type EditLocality = z.infer<typeof editLocalitySchema>;

/** A render that regenerated only what changed since an approved clip of the shot, the anchor. */
export const editReceiptSchema = z.object({
  /** The job of the anchor clip. */
  anchorJobId: z.string().min(1),
  edited: z.array(z.object({ subjectId: z.string().min(1), change: z.enum(["changed", "added", "removed"]) })).min(1),
  path: z.enum(["masked", "paste"]),
  /** Present once the job succeeded. */
  locality: editLocalitySchema.optional(),
});
export type EditReceipt = z.infer<typeof editReceiptSchema>;
