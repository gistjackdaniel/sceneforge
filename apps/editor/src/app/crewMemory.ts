import { z } from "zod";
import { finishReportSchema, type FinishReport } from "../domain/crew/finishReport";
import { finishRecipeSchema, type FinishRecipe } from "../domain/crew/production";
import { gradeResultSchema, type GradeResult } from "../domain/crew/session";

/**
 * What this browser asked of the lab and has not put on the shot yet, so work that ends while the page is closed is
 * recognised when it opens again. A lab is shared: without this, one person's shot would take up another's work.
 */
const LIMIT = 40;

const shelf = <T>(key: string, item: z.ZodType<T>) => {
  const schema = z.array(z.tuple([z.string(), item]));
  const read = (): [string, T][] => {
    try {
      return schema.parse(JSON.parse(globalThis.localStorage?.getItem(key) ?? "[]"));
    } catch {
      return [];
    }
  };
  const write = (kept: [string, T][]) => globalThis.localStorage?.setItem(key, JSON.stringify(kept.slice(-LIMIT)));
  return {
    /** Oldest first. */
    all: read,
    put: (id: string, value: T) => write([...read().filter(([known]) => known !== id), [id, value]]),
    /** Takes one off the shelf. */
    take: (id: string): T | undefined => {
      const kept = read();
      write(kept.filter(([known]) => known !== id));
      return kept.find(([known]) => known === id)?.[1];
    },
  };
};

/** The shot states a cut was asked of. */
const cuts = shelf("sceneforge.askedCuts", z.null());
export const askedCuts = (): string[] => cuts.all().map(([hash]) => hash);
export const rememberAsked = (hash: string): void => cuts.put(hash, null);

/** The crew sessions whose result is still to be used, and the clip a session is about. */
export const openSessions = shelf("sceneforge.openSessions", z.object({ jobId: z.string().optional() }));

/** The master of each clip: the recipe it is made with, and the file once it is there. */
export type Master = { recipe: FinishRecipe; notes: GradeResult["notes"]; made?: { key: string; report: FinishReport } };
export const masters = shelf<Master>("sceneforge.masters", z.object({
  recipe: finishRecipeSchema, notes: gradeResultSchema.shape.notes, made: z.object({ key: z.string(), report: finishReportSchema }).optional(),
}));
