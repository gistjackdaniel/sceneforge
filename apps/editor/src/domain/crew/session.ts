import { z } from "zod";
import { tr } from "../language";
import { MAX_GAZE_CUES } from "../performance/gazeCue";
import { lookSchema } from "./looks";
import { MEMBERS } from "./roster";
import { beatSchema, choiceSchema, finishRecipeSchema, spokenLineSchema } from "./production";
import { shotIdeaSchema } from "./shotIdea";

/**
 * What the editor sends the crew and what comes back. A session runs on the editor's server; the browser polls it, so a
 * member's words appear as they are said.
 */
export const CREW_ENDPOINT = "/api/crew";
export const CREW_SESSIONS_ENDPOINT = `${CREW_ENDPOINT}/sessions`;

const factSchema = z.object({ id: z.string().min(1), owner: z.enum(MEMBERS), ko: z.string(), en: z.string(), subjectId: z.string().optional(), from: z.number().optional(), to: z.number().optional() });
/** A frame of the proxy or of a clip, as a JPEG data URL. */
const stillSchema = z.object({ seconds: z.number(), image: z.string().regex(/^data:image\/(jpeg|png);base64,/).max(1_500_000) });
export type Still = z.infer<typeof stillSchema>;

/** The shot as the crew sees it. The facts are all they may argue from. */
export const crewShotSchema = z.object({
  shotId: z.string().min(1), name: z.string(), seconds: z.number().positive(),
  direction: z.string().max(4000), writing: z.string().max(12_000),
  facts: z.array(factSchema).min(1).max(120),
  /** `movable` people are bodies the animation member can give a new motion. `looks` are where the scene turns their heads. */
  people: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), movable: z.boolean().default(false), looks: z.array(lookSchema).default([]) })).max(8),
  /** Lights a member may ask to change, and who has no direction of their own. */
  lights: z.array(z.object({ id: z.string(), name: z.string(), color: z.string(), intensity: z.number() })).max(12),
  stills: z.array(stillSchema).max(6),
  /** What the director kept and turned down before (`taste.ts`). */
  taste: z.array(z.string()).max(12),
  /** Beats that the last cut did not show, in the words the video model read. */
  missed: z.array(z.string()).max(10).default([]),
  /** Looks the room agreed on that the last cut did not show, in the same words. */
  missedLooks: z.array(z.string()).max(10).default([]),
});
export type CrewShot = z.output<typeof crewShotSchema>;

const memberSchema = z.enum(MEMBERS);

export const roomStepSchema = z.enum(["obvious", "pitch", "reply", "rework", "test", "blind", "director"]);
export const STANCES = ["build", "trade", "block"] as const;
export type Stance = (typeof STANCES)[number];

/** Something a member said in the room, in the order it was said. */
export const roomMessageSchema = z.object({
  id: z.string(), step: roomStepSchema, from: z.union([memberSchema, z.literal("director")]), to: z.array(memberSchema), ko: z.string(),
  /** Set on an answer to someone's pitch. */
  stance: z.enum(STANCES).optional(), pitch: z.string().optional(), cites: z.array(z.string()),
  /** What happened to the pitch with this message. */
  outcome: z.enum(["kept", "withdrawn", "cut"]).optional(),
});
export type RoomMessage = z.infer<typeof roomMessageSchema>;

/** The farthest a walk goes, in metres, and the longest a movement's words get. */
export const FARTHEST = 10;
export const LONGEST_PROMPT = 300;
/** Where a new motion goes: toward someone, so many metres, between two seconds. The ground points come from the scene. */
const walkSchema = z.object({ toward: z.string(), metres: z.number().positive().max(FARTHEST), from: z.number().min(0), to: z.number().positive() });

/** A change to the proxy that a member asks the director to allow. The editor applies it as an ordinary, undoable edit. */
export const orderSchema = z.object({
  id: z.string(), by: memberSchema, ko: z.string(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("hands"), profile: z.enum(["off", "steady", "active", "walk"]) }),
    z.object({ kind: z.literal("light"), subjectId: z.string(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/), intensity: z.number().min(0).max(20) }),
    z.object({ kind: z.literal("alive"), subjectId: z.string() }),
    /** All of the person's looks. They take the place of the ones the scene has. */
    z.object({ kind: z.literal("look"), subjectId: z.string(), looks: z.array(lookSchema).min(1).max(MAX_GAZE_CUES) }),
    /** The person's whole motion made again, part by part. Everything decided on the old one is then looked at again. */
    z.object({ kind: z.literal("motion"), subjectId: z.string(), segments: z.array(z.object({ prompt: z.string().min(8).max(LONGEST_PROMPT), seconds: z.number().positive() })).min(1).max(5), walk: walkSchema.optional() }),
  ]),
});
export type Order = z.infer<typeof orderSchema>;

export const roomResultSchema = z.object({
  /** The versions everyone would make. The room's choices are measured against them. */
  obvious: z.array(z.string()), choices: z.array(choiceSchema), orders: z.array(orderSchema),
  /** Pitches that did not make it and why, for the director. */
  dropped: z.array(z.object({ ko: z.string(), why: z.string() })),
});
export type RoomResult = z.infer<typeof roomResultSchema>;

/** Something a source on the web says about how a shot works. `quote` is in the source's own words. */
export const findingSchema = z.object({ id: z.string(), ko: z.string(), quote: z.string(), url: z.url(), title: z.string(), film: z.string().optional() });
export type Finding = z.infer<typeof findingSchema>;

export const IDEA_KINDS = ["textbook", "variation", "break"] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];
export const ideaKindName = (kind: IdeaKind): string => ({ textbook: tr("정석", "By the book"), variation: tr("변주", "Variation"), break: tr("반칙", "Rule-breaker") })[kind];

export const shotProposalSchema = z.object({
  id: z.string(), kind: z.enum(IDEA_KINDS), title: z.string(), idea: shotIdeaSchema,
  /** Why it makes the feeling, on this shot's own facts. */
  why: z.string(),
  /** What it costs, and what to watch while looking at the preview. */
  cost: z.string(), watch: z.string(),
  findings: z.array(z.string()), cites: z.array(z.string()),
});
export type ShotProposal = z.infer<typeof shotProposalSchema>;

export const shotsResultSchema = z.object({ mood: z.string(), findings: z.array(findingSchema), proposals: z.array(shotProposalSchema) });
export type ShotsResult = z.infer<typeof shotsResultSchema>;

export const writingResultSchema = z.object({
  beats: z.array(beatSchema), lines: z.array(spokenLineSchema),
  /** Where the writing and the proxy say different things, and the change to the proxy that would settle it. */
  conflicts: z.array(z.object({ ko: z.string(), cites: z.array(z.string()), order: orderSchema.optional() })),
});
export type WritingResult = z.infer<typeof writingResultSchema>;

export const gradeResultSchema = z.object({ recipe: finishRecipeSchema, notes: z.array(z.object({ by: memberSchema, ko: z.string() })) });
export type GradeResult = z.infer<typeof gradeResultSchema>;

export const sessionRequestSchema = z.discriminatedUnion("kind", [
  /** `keep` are the choices that stay on the table. `said` is the director's word to the room. */
  z.object({ kind: z.literal("room"), shot: crewShotSchema, said: z.string().max(2000).optional(), keep: z.array(choiceSchema).max(8) }),
  z.object({ kind: z.literal("shots"), shot: crewShotSchema, mood: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("writing"), shot: crewShotSchema }),
  z.object({ kind: z.literal("grade"), shot: crewShotSchema, choices: z.array(z.string()).max(8) }),
]);
export type SessionRequest = z.infer<typeof sessionRequestSchema>;

const sessionBase = {
  id: z.string().regex(/^crew-[a-z0-9-]+$/), shotId: z.string(), status: z.enum(["running", "succeeded", "failed", "cancelled"]),
  /** What is happening now, or why it stopped, for the director. */
  message: z.string(), said: z.array(roomMessageSchema), createdAt: z.string(), finishedAt: z.string().optional(),
  usage: z.object({ calls: z.number(), inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number().optional() }),
};
export const sessionSchema = z.discriminatedUnion("kind", [
  z.object({ ...sessionBase, kind: z.literal("room"), result: roomResultSchema.optional() }),
  z.object({ ...sessionBase, kind: z.literal("shots"), result: shotsResultSchema.optional() }),
  z.object({ ...sessionBase, kind: z.literal("writing"), result: writingResultSchema.optional() }),
  z.object({ ...sessionBase, kind: z.literal("grade"), result: gradeResultSchema.optional() }),
]);
export type CrewSession = z.infer<typeof sessionSchema>;
export type SessionOf<K extends CrewSession["kind"]> = Extract<CrewSession, { kind: K }>;

export const crewAvailabilitySchema = z.object({ available: z.boolean(), reason: z.string().optional(), model: z.string().optional(), via: z.enum(["api", "code"]).optional() });
export type CrewAvailability = z.infer<typeof crewAvailabilitySchema>;

/** The prompt a shot would send, by section, each sentence with who it speaks for (`h3_prompt.py` OWNERS). */
export const promptSheetSchema = z.object({
  prompt: z.string(),
  sections: z.array(z.object({ name: z.string(), said: z.array(z.object({ owner: z.string(), text: z.string() })) })),
});
export type PromptSheet = z.infer<typeof promptSheetSchema>;
