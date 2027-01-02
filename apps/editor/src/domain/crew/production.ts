import { z } from "zod";
import { lookSchema } from "./looks";
import { MEMBERS } from "./roster";

/**
 * What the director and the crew decided about a shot beyond its 3D scene. Everything that reaches the prompt carries
 * the scene facts it was decided on (`basis`). A fact is a sentence read from the proxy (`facts.ts`), so when the proxy
 * changes the sentence changes, and the decision leaves the prompt until someone looks at it again (`brief.ts`).
 *
 * `en` is what the video model reads. People are named `{A}` in it, by the subject's name. `ko` is what the director reads.
 */
export const factRefSchema = z.object({ id: z.string().min(1), en: z.string().min(1), ko: z.string().optional() });
export type FactRef = z.infer<typeof factRefSchema>;

const decided = { id: z.string().min(1), ko: z.string(), en: z.string().min(1), basis: z.array(factRefSchema) };

/** A moment of the director's writing, placed on the shot clock. */
export const beatSchema = z.object({ ...decided, from: z.number().min(0), to: z.number().min(0), subjectId: z.string().nullable() });

export const spokenLineSchema = z.object({
  id: z.string().min(1), subjectId: z.string().min(1), at: z.number().min(0), text: z.string().min(1),
  /** How it is said, in English: "in a low, tired voice". */
  delivery: z.string().default(""), language: z.string().default("Korean"),
  /** The words are the director's. The second is the voice member's, chosen on what the bodies do then. */
  basis: z.array(factRefSchema).default([]),
});

export const CRAFTS = ["light", "colour", "air", "depth", "behaviour", "sound"] as const;
export type Craft = (typeof CRAFTS)[number];

/** A look the room agreed on. `breaks` is the predictable version it replaces. */
export const choiceSchema = z.object({
  ...decided, craft: z.enum(CRAFTS), by: z.array(z.enum(MEMBERS)).min(1), breaks: z.string(), why: z.string(),
  kept: z.boolean(),
});
export type Choice = z.infer<typeof choiceSchema>;

/** A correction that came out of comparing a clip with its proxy. `subjectId` null means the whole frame. */
export const noteSchema = z.object({
  ...decided, subjectId: z.string().nullable(), check: z.string(), jobId: z.string().optional(), seconds: z.number().min(0).optional(),
  /** Off keeps the note in the list and out of the prompt. */
  on: z.boolean(),
  /** The line of the brief the clip missed, in its own words. The note leaves with the line. */
  about: z.string().optional(),
  /** Set when the fix is where that person looks, so the director can put it in the scene instead of only in words. */
  look: lookSchema.optional(),
});
export type Note = z.infer<typeof noteSchema>;

/** Red, green and blue. An array, because structured outputs take no tuples. */
const channel3 = z.array(z.number().min(-0.1).max(0.1)).length(3);
/** The recipe of `finish.py`. */
export const finishRecipeSchema = z.object({
  clean: z.object({ deflicker: z.enum(["auto", "on", "off"]) }).optional(),
  comp: z.object({ grain: z.number().min(0).max(1), vignette: z.number().min(0).max(1), halation: z.number().min(0).max(1) }).optional(),
  grade: z.object({
    exposure: z.number().min(-1).max(1), contrast: z.number().min(0.7).max(1.4), saturation: z.number().min(0).max(1.5),
    temperature: z.number().min(-1).max(1), tint: z.number().min(-1).max(1), shadows: channel3, highlights: channel3,
  }).optional(),
  upscale: z.object({ height: z.union([z.literal(1080), z.literal(1440), z.literal(2160)]), method: z.literal("lanczos") }).optional(),
  master: z.object({ lufs: z.number().min(-24).max(-12), truePeakDb: z.number().min(-3).max(0), crf: z.number().int().min(8).max(23) }).optional(),
});
export type FinishRecipe = z.infer<typeof finishRecipeSchema>;

export const productionSchema = z.object({
  /** What the audience should feel, in the director's words. The crew reads it; the video model does not. */
  direction: z.string().optional(),
  /** The director's writing for the shot. `beats` and `lines` are read from it. */
  writing: z.string().optional(),
  beats: z.array(beatSchema).default([]),
  lines: z.array(spokenLineSchema).default([]),
  choices: z.array(choiceSchema).default([]),
  notes: z.array(noteSchema).default([]),
  /** Lab jobs whose review is already in `notes`, so a note the director deleted does not come back. */
  reviewed: z.array(z.string()).optional(),
});
export type Production = z.infer<typeof productionSchema>;

export const EMPTY_PRODUCTION: Production = { beats: [], lines: [], choices: [], notes: [] };

/**
 * The part of a production the prompt can carry, for the shot's hash. Undefined when there is none, so a shot without a
 * production keeps the hash it had. Whether a basis still holds is not here: the scene it depends on is
 * hashed beside it.
 */
export const promptRecord = (production: Production | undefined) => {
  if (!production) return undefined;
  const pick = ({ en, basis }: { en: string; basis: readonly FactRef[] }) => ({ en, basis: basis.map((fact) => fact.en) });
  const beats = production.beats.map((beat) => ({ ...pick(beat), from: beat.from, to: beat.to, subjectId: beat.subjectId }));
  const lines = production.lines.map(({ id: _id, basis, ...line }) => ({ ...line, ...(basis.length ? { basis: basis.map((fact) => fact.en) } : {}) }));
  const choices = production.choices.filter((choice) => choice.kept).map((choice) => ({ ...pick(choice), craft: choice.craft }));
  const notes = production.notes.filter((note) => note.on).map((note) => ({ ...pick(note), subjectId: note.subjectId }));
  return beats.length || lines.length || choices.length || notes.length ? { beats, lines, choices, notes } : undefined;
};
