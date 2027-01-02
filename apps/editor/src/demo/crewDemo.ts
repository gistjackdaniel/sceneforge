import { z } from "zod";
import { finishReportSchema } from "../domain/crew/finishReport";
import { sessionSchema } from "../domain/crew/session";
import type { Language } from "../domain/language";
import { h3JobSchema } from "../domain/render/h3LabJob";
import { parseShot, shotSchema } from "../domain/shot/schema";

/**
 * The production room's demo, at `/?demo=crew-room`: one shot whose crew sessions, cut and master were recorded while
 * they were made. Nothing in it asks Claude or a video model. `from=start` opens the shot before the crew has said
 * anything, and every step the director takes plays the record of that step. `lang=en` shows the room and the record in
 * English (`inEnglish.ts`); the cut, its prompt and the line spoken in it are the same ones.
 *
 * `vite.demo.config.ts` builds it as a site of its own, for a host that only serves files. There it opens without `demo=`.
 */
export type CrewDemo = {
  from: "start" | "finished";
  /** How many times faster than its own clock the record plays. */
  pace: number;
  lang: Language;
};

export const CREW_DEMO_FILES = `${import.meta.env.BASE_URL}demo/crew-room`;

export const crewDemoOf = (search: string): CrewDemo | undefined => {
  const query = new URLSearchParams(search);
  if ((query.get("demo") ?? import.meta.env.VITE_DEMO_SITE) !== "crew-room") return undefined;
  const pace = Number(query.get("pace"));
  return { from: query.get("from") === "start" ? "start" : "finished", pace: pace > 0 ? Math.min(pace, 100) : 1, lang: query.get("lang") === "en" ? "en" : "ko" };
};

export const crewDemoUrl = ({ from, lang }: Pick<CrewDemo, "from" | "lang">): string => `${import.meta.env.BASE_URL}?demo=crew-room${from === "start" ? "&from=start" : ""}${lang === "en" ? "&lang=en" : ""}`;

export const crewDemoPackSchema = z.object({
  schema: z.literal("sceneforge-crew-demo-v1"),
  /** The saved project that holds the shot, as the editor persists it. */
  project: z.string(),
  /** The shot as the recorded cut was made from it, and the same shot before the crew's first word. */
  made: shotSchema.transform(parseShot), start: shotSchema.transform(parseShot),
  sessions: z.array(sessionSchema),
  job: h3JobSchema,
  master: z.object({ key: z.string().regex(/^[a-f0-9]+$/), report: finishReportSchema }),
  /** Motion clips the repository does not hold, by the uri the shot names them with. */
  motions: z.record(z.string(), z.string()),
});
export type CrewDemoPack = z.output<typeof crewDemoPackSchema>;

let active: CrewDemo | undefined;
/** The demo this page is, if it is one. */
export const activeCrewDemo = (): CrewDemo | undefined => active;
export const setActiveCrewDemo = (demo: CrewDemo | undefined): void => { active = demo; };
