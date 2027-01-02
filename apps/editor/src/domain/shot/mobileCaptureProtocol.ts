import { z } from "zod";
import { mobileCameraSessionSchema } from "./mobileSession";

export const MOBILE_CAMERA_API = "/api/mobile-camera";
export const MOBILE_CAMERA_PAGE = "/mobile-camera.html";
export const MOBILE_TAKE_MAX_BYTES = 8 * 1024 * 1024;
export const MOBILE_AUDIO_MAX_BYTES = 16 * 1024 * 1024;

export const mobilePairCodeSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const mobilePairSettingsSchema = z.object({
  fps: z.number().int().positive(),
  durationFrames: z.number().int().positive(),
});
export const mobilePairRequestSchema = mobilePairSettingsSchema.extend({
  transport: z.enum(["qr", "usb"]).default("usb"),
});
const mobilePairBaseSchema = z.object({
  code: mobilePairCodeSchema,
  editorKey: mobilePairCodeSchema,
  settings: mobilePairSettingsSchema,
});
export const mobilePairSchema = z.discriminatedUnion("transport", [
  mobilePairBaseSchema.extend({ transport: z.literal("qr"), phoneOrigin: z.url({ protocol: /^https$/ }) }),
  mobilePairBaseSchema.extend({ transport: z.literal("usb") }),
]);

/** One NDJSON line of `POST /pair`. Progress lines come first, then the pair or the error. */
export const mobileLinkStages = ["tunnel", "register", "publish"] as const;
export const mobilePairProgressSchema = z.union([
  z.object({ stage: z.enum(mobileLinkStages) }),
  z.object({ pair: mobilePairSchema }),
  z.object({ error: z.string() }),
]);

/** A take id the phone mints. URL-safe so it can sit in a route. */
export const mobileTakeIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

/** What the editor tells the phone it is shooting. `takeNumber` is the name the take will get. */
export const slateSchema = z.object({
  shotId: z.string().min(1),
  shotName: z.string(),
  takeNumber: z.number().int().positive(),
  focalLengthMm: z.number().positive(),
});

/** An editor cue. The server numbers them; the phone acts on a `seq` it has not seen. */
export const cueSchema = z.object({
  seq: z.number().int().positive(),
  kind: z.enum(["roll", "cut"]),
});

/** The phone operator's state kinds. `standby` is connected with the camera not running yet. */
export const operatorKinds = ["standby", "ready", "countdown", "rolling", "sending", "received", "unconfirmed"] as const;

const vec3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const quat = z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]);

/**
 * Phone → server, about 10 Hz. Only the latest value matters.
 * The pose is the device pose on the scene axes (`devicePoseToScenePose`), before world calibration.
 */
export const phoneStatusSchema = z.object({
  state: z.enum(operatorKinds),
  tracking: z.enum(["normal", "limited", "not_available"]),
  pose: z.object({ position: vec3, quaternion: quat }).optional(),
  sentAt: z.number().finite(),
});

export const takeAudioUploadSchema = z.object({
  mime: z.string().regex(/^audio\/[\w.+-]+(;[^\r\n]*)?$/),
  /** Recording time before action. Action is frame 0 of the take. */
  preRollMs: z.number().finite().nonnegative(),
  durationMs: z.number().finite().positive(),
});

/**
 * One take from the web phone. Sample timestamps count from action, which is frame 0.
 * Audio bytes travel in a separate PUT; the take is complete when both have arrived.
 */
export const takeUploadSchema = z.object({
  takeId: mobileTakeIdSchema,
  slate: slateSchema,
  session: mobileCameraSessionSchema,
  audio: takeAudioUploadSchema.optional(),
});

/** A take the server holds for the editor. A legacy upload (the iOS app) has no slate. */
export const heldTakeSchema = takeUploadSchema.extend({ slate: slateSchema.optional() });

export const takeReceiptSchema = z.object({
  takeId: mobileTakeIdSchema,
  state: z.enum(["held", "received"]),
});

/** `GET /session` and the answer to `POST /status`. */
export const phoneSessionViewSchema = z.object({
  settings: mobilePairSettingsSchema,
  slate: slateSchema.optional(),
  cue: cueSchema.optional(),
});

/** `GET /pair`. `pending` lists complete takes in arrival order. */
export const editorSessionViewSchema = z.object({
  phone: phoneStatusSchema.extend({ ageMs: z.number().nonnegative() }).optional(),
  relay: z.enum(["up", "lost"]),
  pending: z.array(mobileTakeIdSchema),
  received: z.array(mobileTakeIdSchema),
});

/** `PUT /pair`: what the phone should shoot next. */
export const sessionPlanSchema = z.object({
  settings: mobilePairSettingsSchema,
  slate: slateSchema,
});

export type MobilePair = z.infer<typeof mobilePairSchema>;
export type MobilePairSettings = z.infer<typeof mobilePairSettingsSchema>;
export type MobilePairTransport = MobilePair["transport"];
export type MobileLinkStage = (typeof mobileLinkStages)[number];
export type Slate = z.infer<typeof slateSchema>;
export type Cue = z.infer<typeof cueSchema>;
export type OperatorKind = (typeof operatorKinds)[number];
export type PhoneStatus = z.infer<typeof phoneStatusSchema>;
export type TakeAudioUpload = z.infer<typeof takeAudioUploadSchema>;
export type TakeUpload = z.infer<typeof takeUploadSchema>;
export type HeldTake = z.infer<typeof heldTakeSchema>;
export type TakeReceipt = z.infer<typeof takeReceiptSchema>;
export type PhoneSessionView = z.infer<typeof phoneSessionViewSchema>;
export type EditorSessionView = z.infer<typeof editorSessionViewSchema>;
export type SessionPlan = z.infer<typeof sessionPlanSchema>;
