import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { shotIdeaSchema, type ShotIdea } from "../../src/domain/crew/shotIdea";
import { findingSchema, IDEA_KINDS, type CrewShot, type Finding, type ShotsResult } from "../../src/domain/crew/session";
import { askFor, CrewError, type Mind } from "./claude";
import { factLines, memberSystem, shotBlocks, type Floor } from "./room";

/**
 * Shot proposals for a feeling, each with its reason from people who wrote about how such shots work. The web is read
 * once per feeling and kept on disk. A finding stands only if its page came back from the searches, so a source the
 * model made up never reaches the director.
 */
const researchSchema = z.object({ findings: z.array(z.object({ ko: z.string().min(8), quote: z.string().min(8), url: z.string(), title: z.string().min(2), film: z.string() })) });

const pageOf = (url: string) => {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return undefined;
  }
};

export const research = async (mood: string, floor: Floor, cacheDir: string): Promise<Finding[]> => {
  const file = join(cacheDir, `${createHash("sha256").update(mood.trim().toLowerCase()).digest("hex").slice(0, 16)}.json`);
  try {
    return z.object({ mood: z.string(), findings: z.array(findingSchema).min(3) }).parse(JSON.parse(await readFile(file, "utf8"))).findings;
  } catch {
    // Not read before, or not in this shape: read the web.
  }
  floor.stage(`웹에서 “${mood}” 장면을 찍는 방법을 찾는 중`);
  const { text, sources, usage } = await floor.mind.search({
    label: "웹 조사", effort: "low",
    system: "You research how directors and cinematographers shape a feeling with framing, camera height, lens, blocking and movement. Search the web and read articles, interviews and film-studies pages. Prefer sources that explain why a shot works on an audience and name a film where it does.",
    content: [{ type: "text", text: `Feeling: ${mood}\n\nFind 6 to 8 different things that sources say about creating this feeling with a shot: at least two well-known approaches, and at least two that go against the usual advice. For each, give: what the source claims, one sentence quoted word for word from the page, the film it names if any, the page title and the full URL. Do not write anything a page did not say.` }],
  }, floor.signal);
  floor.spent(usage);
  const pages = new Set(sources.map(({ url }) => pageOf(url)).filter(Boolean));
  floor.stage("찾은 글의 출처를 확인하는 중");
  const { findings } = await askFor(floor.mind, {
    label: "조사 정리", effort: "low",
    system: "You turn research notes into records. Copy quotes, titles and URLs exactly as the notes give them. Add nothing.",
    content: [{ type: "text", text: `Notes:\n${text}\n\nOne record per claim. \`ko\` says the claim in one plain Korean sentence a director would use. \`film\` is the film the source names, or an empty string.` }],
  }, researchSchema, { signal: floor.signal, spent: floor.spent });
  const checked = findings.filter(({ url }) => pages.has(pageOf(url))).map(({ film, ...finding }, index): Finding => ({ id: `f${index + 1}`, ...finding, ...(film ? { film } : {}) }));
  if (checked.length < 3) throw new CrewError("출처를 확인할 수 있는 글을 세 편도 찾지 못했습니다. 느낌을 다른 말로 적어 보세요.");
  await mkdir(cacheDir, { recursive: true });
  await writeFile(file, JSON.stringify({ mood, findings: checked }, null, 1));
  return checked;
};

const proposalSchema = z.object({ proposals: z.array(z.object({
  kind: z.enum(IDEA_KINDS), title: z.string().min(2).max(40), idea: shotIdeaSchema, why: z.string().min(8), cost: z.string().min(4), watch: z.string().min(4),
  findings: z.array(z.string()), cites: z.array(z.string()),
})).min(4).max(6) });

const alike = (a: ShotIdea, b: ShotIdea) => a.size === b.size && a.side === b.side && a.height === b.height && a.move === b.move && a.over === b.over;

const GRAMMAR = `Write each shot in these words. The editor turns them into a camera path against the real people and walls of the scene, so choose them for this blocking.
- on: ids of the people it is on, the lead first. More than one shares the frame.
- size: ecu, cu, mcu, ms, mls (knees), ls (full body), els (wide). A push ends on this size; other moves start on it.
- height: ground, low, eye, high, top (overhead). side: which side of the lead the camera sees, front to back. hand: whether it stands to the lead's left or right.
- over: the id of a person whose shoulder it shoots past, or null.
- place: where in the frame the lead sits, left_edge to right_edge. tilt: roll in degrees, 0 for level.
- aim: with turns to keep the lead in place; still never turns, so the lead can walk out of the frame.
- move: hold, pan, push, pull, track, arc, rise, drop, slide, dolly_zoom. amount and timing (even, early, late, sudden) shape it.
- lensMm and hands (off, steady, active, walk).`;

export const proposeShots = async (shot: CrewShot, mood: string, floor: Floor, cacheDir: string): Promise<ShotsResult> => {
  const findings = await research(mood, floor, cacheDir);
  floor.stage("프리비즈와 스토리보드가 이 월드에 맞는 샷을 짜는 중");
  const people = new Set(shot.people.map(({ id }) => id));
  const facts = new Set(shot.facts.map(({ id }) => id));
  const sources = new Set(findings.map(({ id }) => id));
  const verify = ({ proposals }: z.infer<typeof proposalSchema>): string | undefined => {
    for (const kind of IDEA_KINDS) if (!proposals.some((item) => item.kind === kind)) return `There is no ${kind} proposal.`;
    for (const [index, { idea, cites, findings: based, title }] of proposals.entries()) {
      const stranger = [...idea.on, ...(idea.over ? [idea.over] : [])].find((id) => !people.has(id));
      if (stranger) return `${title}: "${stranger}" is not a person's id. The ids are ${[...people].join(", ")}.`;
      if (idea.over && idea.on.includes(idea.over)) return `${title}: it cannot be over the shoulder of the person it is on.`;
      const fact = cites.find((id) => !facts.has(id));
      if (fact || !cites.length) return `${title}: ${fact ? `there is no fact ${fact}` : "cite at least one fact of this shot"}.`;
      const source = based.find((id) => !sources.has(id));
      if (source || !based.length) return `${title}: ${source ? `there is no finding ${source}` : "base it on at least one finding"}.`;
      const twin = proposals.findIndex((other, at) => at < index && alike(other.idea, idea));
      if (twin >= 0) return `${title} is the same shot as ${proposals[twin].title}. Make them differ in what the audience sees.`;
    }
    return undefined;
  };
  const { proposals } = await askFor(floor.mind, {
    label: "샷 제안", effort: "medium",
    system: memberSystem("previs", `Propose five shots of the same moment for the director to look at from inside the 3D world, so they can compare and grow their own eye. ${GRAMMAR}

\`textbook\` is what the sources agree on, done well for this blocking. \`variation\` takes the textbook idea and changes one thing because of a fact of this shot. \`break\` does what the usual advice says not to, and works here because of a fact of this shot. Give one or two textbook, two variation and at least one break. When a fact says that someone's face is too small in the finished frame, at least two proposals bring that face to ms or closer at the second it matters.

This time \`why\`, \`cost\`, \`watch\` and \`title\` are for the director, in plain spoken Korean. \`why\` says how this shot makes the feeling in this scene, at which second. \`cost\` says what the shot gives up. \`watch\` tells the director one thing to look at in the preview to judge it.`),
    content: [...shotBlocks(shot), { type: "text", text: `Feeling: ${mood}\n\nPeople's ids: ${shot.people.map(({ id, name }) => `${name} = ${id}`).join(", ")}\n\nWhat the sources say:\n${findings.map((item) => `[${item.id}] ${item.ko}${item.film ? ` (${item.film})` : ""} "${item.quote}"`).join("\n")}\n\nThe camera of the shot now is fact [camera]. Do not propose it again.` }],
  }, proposalSchema, { signal: floor.signal, spent: floor.spent, check: verify });
  return { mood, findings, proposals: proposals.map((proposal, index) => ({ id: `s${index + 1}`, ...proposal })) };
};

export { factLines, type Mind };
