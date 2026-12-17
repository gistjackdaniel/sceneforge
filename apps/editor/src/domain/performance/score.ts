import { z } from "zod";
import type { PosedSubject } from "../shot/types";
import { breathSchema } from "./breath";
import { bodyTrackSchema, performanceTakesSchema, takeFromBodyTrack, type PerformanceTake } from "./take";

/**
 * The actor identity plan's score and pack, the body half (docs/research/2026-12-15-actor-identity-agent.md).
 * An actor agent reads the pack and the scene and writes a score: what it means in each beat, which of the actor's
 * own idioms it plays and when, and how it breathes. Compiling the score puts those choices on the actor as applied
 * takes and a breath, which the preview and the condition bundle then show. The agent chooses; it never writes frames.
 */

/** One of the actor's own gestures, read from a recording of the person: a take's body track and when it fits. */
export const bodyIdiomSchema = z.object({
  label: z.string().min(1),
  /** Situations the idiom fits, in the agent's words: "embarrassed", "thinking before answering". */
  when: z.array(z.string().min(1)),
  body: bodyTrackSchema,
});

export const identityPackSchema = z.object({
  id: z.string().min(1),
  persona: z.object({ summary: z.string().min(1), traits: z.array(z.string().min(1)) }),
  idioms: z.array(bodyIdiomSchema).min(1),
  /** How the actor breathes at rest. */
  breath: breathSchema,
});

export const performanceScoreSchema = z.object({
  /** The take in one line, as the agent pitches it to the director. */
  pitch: z.string().min(1),
  /** What the actor means in each stretch of the shot. */
  beats: z.array(z.object({ startFrame: z.number().int().nonnegative(), endFrame: z.number().int().positive(), subtext: z.string().min(1) })),
  /** The pack's idioms the actor plays, each from a shot frame, for as long as its recording lasts. */
  idioms: z.array(z.object({ label: z.string().min(1), startFrame: z.number().int().nonnegative() })),
  /** Changes to the pack's resting breath for this take, such as a faster breath when nervous. */
  breath: breathSchema.partial().optional(),
});

export type BodyIdiom = z.infer<typeof bodyIdiomSchema>;
export type IdentityPack = z.infer<typeof identityPackSchema>;
export type PerformanceScore = z.infer<typeof performanceScoreSchema>;

/** Shot frames an idiom plays: its recording's length on the shot clock. */
export const idiomFrames = (idiom: BodyIdiom, shotFps: number): number =>
  Math.max(1, Math.round(((idiom.body.frames.length - 1) / idiom.body.fps) * shotFps));

/**
 * The actor with the score on it: one applied take per placed idiom and the pack's breath with the score's changes.
 * The takes of an earlier score go; the actor's recorded takes stay, unapplied where a placed idiom overlaps them.
 * Throws on an idiom the pack does not have, on idioms that overlap each other, and on one that runs past the shot.
 */
export const compileScore = (
  actor: PosedSubject,
  pack: IdentityPack,
  score: PerformanceScore,
  shot: { fps: number; durationFrames: number },
  createdAt: string,
): PosedSubject => {
  const placed = score.idioms.map((placement, index): PerformanceTake => {
    const idiom = pack.idioms.find((candidate) => candidate.label === placement.label);
    if (!idiom) throw new Error(`The score plays "${placement.label}", which ${pack.id} does not have.`);
    const span = { startFrame: placement.startFrame, endFrame: placement.startFrame + idiomFrames(idiom, shot.fps) };
    if (span.endFrame > shot.durationFrames) throw new Error(`"${placement.label}" at frame ${placement.startFrame} runs past the shot's end.`);
    return { ...takeFromBodyTrack({ span, body: idiom.body, createdAt }), id: `score-${index + 1}`, name: placement.label, source: "score", applied: true };
  });
  const overlaps = (a: PerformanceTake, b: PerformanceTake) => a.span.startFrame < b.span.endFrame && b.span.startFrame < a.span.endFrame;
  const kept = (actor.performanceTakes ?? []).filter((take) => take.source !== "score")
    .map((take) => (placed.some((other) => overlaps(take, other)) ? { ...take, applied: false } : take));
  const performanceTakes = performanceTakesSchema.parse([...kept, ...placed]);
  return { ...actor, performanceTakes, breath: { ...pack.breath, ...score.breath } };
};
