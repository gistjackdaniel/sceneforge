import { z } from "zod";
import { tr } from "../language";
import { MOVE, MOVES, SIDE, SIDES, SIZE, SIZES, HEIGHT, HEIGHTS } from "./framing";
import { ideaKindName, IDEA_KINDS, type ShotProposal } from "./session";

/**
 * What the director kept and turned down, in the words shots are described in. It is a record of choices, not a score:
 * the crew reads it before it proposes, and the director reads it as their own habits.
 */
export const tasteEntrySchema = z.object({
  at: z.string(), mood: z.string(), title: z.string(), kind: z.enum(IDEA_KINDS), kept: z.boolean(),
  size: z.enum(SIZES), side: z.enum(SIDES), height: z.enum(HEIGHTS), move: z.enum(MOVES), lensMm: z.number(),
  /** The director's own words on why, when they gave any. */
  why: z.string().optional(),
});
export type TasteEntry = z.infer<typeof tasteEntrySchema>;

/** Entries kept. The habits below are read from these, so an old habit fades. */
export const TASTE_LIMIT = 120;

export const tasteOf = (proposal: ShotProposal, mood: string, kept: boolean, at: string, why?: string): TasteEntry => {
  const { size, side, height, move, lensMm } = proposal.idea;
  return { at, mood, title: proposal.title, kind: proposal.kind, kept, size, side, height, move, lensMm, ...(why?.trim() ? { why: why.trim() } : {}) };
};

type Trait = "size" | "side" | "height" | "move" | "kind";
const SAID: Readonly<Record<Trait, (entry: TasteEntry) => string>> = {
  size: ({ size }) => tr(SIZE[size].ko, SIZE[size].en), side: ({ side }) => tr(SIDE[side].ko, SIDE[side].en), height: ({ height }) => tr(HEIGHT[height].ko, HEIGHT[height].en),
  move: ({ move }) => tr(MOVE[move].ko, MOVE[move].en), kind: ({ kind }) => ideaKindName(kind),
};
const TRAITS = ["move", "size", "height", "side", "kind"] as const;

/** A trait seen at least this often in what was kept counts as a habit. */
const HABIT = 3;

export type Habit = { trait: Trait; ko: string; kept: number; turnedDown: number };

/** Which traits the director keeps choosing or refusing. Counted, so it says only what happened. */
export const habitsOf = (entries: readonly TasteEntry[]): Habit[] =>
  TRAITS.flatMap((trait) => {
    const counts = new Map<string, { kept: number; turnedDown: number }>();
    for (const entry of entries) {
      const ko = SAID[trait](entry);
      const count = counts.get(ko) ?? { kept: 0, turnedDown: 0 };
      counts.set(ko, entry.kept ? { ...count, kept: count.kept + 1 } : { ...count, turnedDown: count.turnedDown + 1 });
    }
    return [...counts].filter(([, count]) => Math.max(count.kept, count.turnedDown) >= HABIT).map(([ko, count]) => ({ trait, ko, ...count }));
  }).sort((a, b) => Math.max(b.kept, b.turnedDown) - Math.max(a.kept, a.turnedDown));

/** The lines the crew reads before proposing: habits first, then the latest choices with the director's reasons. */
export const tasteLines = (entries: readonly TasteEntry[], limit = 12): string[] => {
  const habits = habitsOf(entries).slice(0, 5).map(({ ko, kept, turnedDown }) => `${ko}: 고름 ${kept}번, 거절 ${turnedDown}번`);
  const recent = [...entries].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit - habits.length)
    .map((entry) => `${entry.kept ? "고름" : "거절"} · “${entry.mood}” · ${entry.title} (${SIZE[entry.size].ko}, ${HEIGHT[entry.height].ko}, ${MOVE[entry.move].ko})${entry.why ? ` · 이유: ${entry.why}` : ""}`);
  return [...habits, ...recent];
};
