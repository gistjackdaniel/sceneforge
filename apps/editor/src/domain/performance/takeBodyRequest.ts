import { z } from "zod";
import { bodyTrackSchema } from "./take";

/** The editor server reads a performer's body from a video here (server/takeBody.ts). The video is the request body. */
export const TAKE_BODY_ENDPOINT = "/api/takes/body";

/**
 * The stretch of the video to read, in seconds of the video, whether its body covers the legs, and whether the take
 * decides every part it covers or only the parts that move (a seated performer's resting arm stays the shot's).
 */
export const takeBodyQuerySchema = z.strictObject({
  covers: z.enum(["upper", "full"]),
  start: z.coerce.number().min(0).max(3_600),
  duration: z.coerce.number().min(0.5).max(60),
  parts: z.enum(["all", "moving"]).default("all"),
});

export const takeBodyResponseSchema = z.object({ body: bodyTrackSchema, videoSha256: z.string().regex(/^[a-f0-9]{64}$/) });

export type TakeBodyQuery = z.infer<typeof takeBodyQuerySchema>;
export type TakeBodyResponse = z.infer<typeof takeBodyResponseSchema>;
