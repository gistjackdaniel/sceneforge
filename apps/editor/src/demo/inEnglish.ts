import { z } from "zod";
import type { CrewDemoPack } from "./crewDemo";

/** `public/demo/crew-room/en.json`: every Korean sentence of the record that the director reads, and its English. */
export const translationSchema = z.object({ schema: z.literal("sceneforge-crew-demo-en-v1"), said: z.record(z.string(), z.string().min(1)) });
export type Translation = z.infer<typeof translationSchema>;

/**
 * The record as a director who reads English sees it. Only whole sentences are replaced, so what the video model read
 * (`en`, the prompt) and the line spoken in the cut stay as they were, and the shot keeps the hash its cut was made with.
 */
export const inEnglish = (pack: CrewDemoPack, { said }: Translation): CrewDemoPack => {
  const read = (value: unknown, key = ""): unknown => {
    if (typeof value === "string") return said[value] ?? value;
    // A fact a decision stands on already has its English sentence beside it.
    if (key === "basis") return (value as { en: string }[]).map((fact) => ({ ...fact, ko: fact.en }));
    if (Array.isArray(value)) return value.map((item) => read(item));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, read(item, name)]));
    return value;
  };
  return read(pack) as CrewDemoPack;
};
