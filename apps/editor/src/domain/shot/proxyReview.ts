import { z } from "zod";
import { tr } from "../language";

/**
 * The independent review of a lab clip against its proxy, the condition bundle's preview render (`clip_review.py`,
 * after AuraWorld, arXiv 2612.26709). A vision model that did not make the clip compares prescribed frames with fixed
 * checks; a REWORK becomes a correction at the end of the next attempt's prompt, up to `attempts` generations. The
 * edit receipt proves what did not change; this says whether what was made follows the shot.
 */
export const proxyDefectSchema = z.object({
  /** A person's name in the shot, or null for the camera or the scene. */
  subject: z.string().nullable(),
  check: z.string().min(1),
  errorType: z.string().min(1),
  /** Where in the clip the defect is clearest. */
  seconds: z.number().min(0),
  reason: z.string().min(1),
  /** The director's line the clip missed, for the check `direction`. */
  about: z.string().optional(),
  /** What to draw instead, for the next generation's prompt (`en`, people as `{A}`) and for the director (`ko`). */
  note: z.object({
    en: z.string().min(1), ko: z.string(),
    /** Where the person should look, when that is the fix: someone's name or `floor`, between two seconds. */
    look: z.object({ at: z.string(), from: z.number(), to: z.number() }).optional(),
  }).optional(),
});
export type ProxyDefect = z.infer<typeof proxyDefectSchema>;

export const proxyReviewSchema = z.object({
  /** Generations allowed, the first included. */
  attempts: z.number().int().min(1),
  /** Present once the job ran: PASS, REWORK, or null when no review gave a verdict. */
  verdict: z.enum(["PASS", "REWORK"]).nullable().optional(),
  /** The attempt whose clip was kept, from 1. */
  kept: z.number().int().min(1).optional(),
  /** Generations made. */
  tried: z.number().int().min(0).optional(),
  /** The kept attempt's failed checks. */
  failing: z.array(z.string()).optional(),
  defects: z.array(proxyDefectSchema).optional(),
  /** Why no verdict came back, for the person at the editor. */
  error: z.string().optional(),
  model: z.string().optional(),
});
export type ProxyReview = z.infer<typeof proxyReviewSchema>;

const MAX_REASON = 90;
const short = (text: string) => (text.length > MAX_REASON ? `${text.slice(0, MAX_REASON - 1)}…` : text);

/** One line for the person at the editor, or undefined before the job ran its review. */
export const proxyReviewLine = (review: ProxyReview): string | undefined => {
  if (review.verdict === undefined) return undefined;
  const tries = review.tried && review.tried > 1 ? tr(` (${review.tried}번 만들어 ${review.kept}번째를 남김)`, ` (made ${review.tried} times, kept number ${review.kept})`) : "";
  if (review.verdict === "PASS") return `${tr("프록시 검토 · 통과", "Proxy review · passed")}${tries}`;
  if (review.verdict === null) return `${tr("프록시 검토 · 판정 없음", "Proxy review · no verdict")}: ${short(review.error ?? tr("검토가 답하지 않았습니다.", "The review did not answer."))}${tries}`;
  const first = review.defects?.[0];
  const what = first ? ` · ${first.subject ? `${first.subject}, ` : ""}${first.seconds.toFixed(1)}${tr("초", " s")}: ${short(first.reason)}` : "";
  const more = (review.defects?.length ?? 0) > 1 ? tr(` 외 ${review.defects!.length - 1}건`, ` and ${review.defects!.length - 1} more`) : "";
  return `${tr("프록시 검토 · 고칠 곳 남음", "Proxy review · fixes left")}${what}${more}${tries}`;
};
