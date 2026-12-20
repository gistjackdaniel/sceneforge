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
  /**
   * The composite's own edge at the mask's boundary: mean luminance gradient beyond the larger of the two sources', in
   * 8-bit units, on the pixels next to the edge. Near 0 means no seam. Absent in receipts from before 2026-12-20.
   */
  seamExcess: z.number().min(0).nullable().optional(),
  /** Share of those edge pixels whose excess is over 8 of 255. */
  seamShare: z.number().min(0).max(1).nullable().optional(),
});
export type EditLocality = z.infer<typeof editLocalitySchema>;

/** A render that regenerated only what changed since an approved clip of the shot, the anchor. */
export const editReceiptSchema = z.object({
  /** The job of the anchor clip. */
  anchorJobId: z.string().min(1),
  edited: z.array(z.object({
    subjectId: z.string().min(1),
    /** The subject's name in the editor. Absent in receipts from before 2026-12-20. */
    name: z.string().optional(),
    change: z.enum(["changed", "added", "removed"]),
  })).min(1),
  path: z.enum(["masked", "paste"]),
  /** Present once the job succeeded. */
  locality: editLocalitySchema.optional(),
});
export type EditReceipt = z.infer<typeof editReceiptSchema>;

const percent = (value: number | null | undefined) => (value === null || value === undefined ? "잴 수 없음" : `${(value * 100).toFixed(2)}%`);

/**
 * One line of the receipt for the person at the editor: how much was regenerated, how much else changed, and the seam.
 * The mp4 encoding loss alone leaves about 0.02% outside the mask.
 */
export const editReceiptLine = (edit: EditReceipt): string | undefined => {
  const locality = edit.locality;
  if (!locality) return undefined;
  const subjects = edit.edited.map((item) => item.name || item.subjectId).join(", ");
  const parts = [
    `다시 만든 영역 ${percent(locality.maskShare)} (${subjects})`,
    `그 밖의 픽셀 변화 ${percent(locality.leakOut)}`,
  ];
  if (locality.seamShare !== undefined) parts.push(`경계 이음매 ${percent(locality.seamShare)}`);
  return `보존 영수증 · ${parts.join(" · ")}`;
};
