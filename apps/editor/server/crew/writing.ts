import { z } from "zod";
import { namesIn } from "../../src/domain/crew/brief";
import { MOTION_WORDS, motionWrong } from "../../src/domain/crew/orders";
import { lookWords, sameLook, SHORTEST_LOOK, type Look } from "../../src/domain/crew/looks";
import { finishRecipeSchema } from "../../src/domain/crew/production";
import { MAX_GAZE_CUES } from "../../src/domain/performance/gazeCue";
import type { CrewShot, GradeResult, WritingResult } from "../../src/domain/crew/session";
import { askFor } from "./claude";
import { basisOf, memberSystem, shotBlocks, type Floor } from "./room";

/** The director's writing as beats and lines on the shot clock, and where it and the proxy disagree. */
export const readWriting = async (given: CrewShot, floor: Floor): Promise<WritingResult> => {
  // The lines on the shot came from an earlier reading and are about to be replaced, so no beat may stand on one.
  const shot = { ...given, facts: given.facts.filter((fact) => fact.owner !== "voice") };
  floor.stage("스토리보드가 글을 비트로 나누는 중");
  const ids = new Map(shot.people.map(({ id, name }) => [name, id]));
  const facts = new Set(shot.facts.map(({ id }) => id));
  const movable = new Set(shot.people.filter((person) => person.movable).map(({ name }) => name));
  const schema = z.object({
    beats: z.array(z.object({ from: z.number(), to: z.number(), subject: z.string().nullable(), ko: z.string().min(2), en: z.string().min(8), cites: z.array(z.string()) })).max(10),
    lines: z.array(z.object({ subject: z.string(), at: z.number(), text: z.string().min(1), delivery: z.string(), cites: z.array(z.string()) })).max(8),
    looks: z.array(z.object({ subject: z.string(), at: z.string(), from: z.number(), to: z.number() })).max(MAX_GAZE_CUES),
    conflicts: z.array(z.object({
      ko: z.string().min(4), cites: z.array(z.string()),
      motion: z.object({ subject: z.string(), ko: z.string().min(4), segments: z.array(z.object({ prompt: z.string(), seconds: z.number() })).min(1).max(5),
        walk: z.object({ toward: z.string(), metres: z.number(), from: z.number(), to: z.number() }).nullable() }).nullable(),
    })).max(6),
  });
  const answer = await askFor(floor.mind, {
    label: "글 연출 읽기", effort: "medium",
    system: memberSystem("storyboard", `The director wrote the shot in their own words. Put it on the shot's clock.

A beat is one thing the audience should read in a person or the place that the proxy does not already carry: a hesitation, a look, a change of breath, a thought crossing a face. Do not restate the movements in the facts. Place each beat inside the action it belongs to and cite that action. \`subject\` is the person's name, or null for the place. Keep the director's intent and add no story of your own. The video model follows bodies, heads and hands closely and faces hardly at all, so carry each beat in what a hand, the shoulders, the head, a breath or the distance does, and let a face only finish it. Name the expression to be seen and never the one that leaves: the model draws every expression a sentence names, so a smile that fades comes out as a smile, and lips closed and level come out as that. Write only what this camera sees: while the facts have a person seen from behind, a beat on their face is lost, so put it in their head, shoulders, breath or hands. When a beat has a person look at someone in the shot, or lower their eyes or head, keep the beat and also put it in \`looks\` for that person, \`at\` that name or "floor": the scene then turns the head itself, which the video model follows better than words. A look lasts ${SHORTEST_LOOK} s or more and one person's looks do not overlap. Leave out a look the person's body already does, such as a head that hangs through a whole action. The beat's seconds are put before \`en\` for you, so \`en\` starts with what happens.

A line is speech the director wrote, word for word, with its second and \`delivery\`, a short English phrase such as "in a low, tired voice". Leave room to say it: about 5 Korean syllables a second. Cite the action it is said in or waits for, because its second depends on it.

A conflict is where the writing says one thing and the proxy another, such as running where the clip walks. Do not write a beat for it. Tell the director in \`ko\` what differs. If nothing conflicts, the list is empty. When what differs is how a person's body moves, \`motion\` is the animation member's new motion for that person, with \`ko\` saying in one sentence what will change. Settle one person's motion in one conflict. Otherwise \`motion\` is null. ${movable.size ? `These people can be given one: ${[...movable].join(", ")}. ${MOTION_WORDS}` : "Nobody here can be given a new motion."}`),
    content: [...shotBlocks(shot), ...(shot.missed.length ? [{ type: "text" as const, text: `The last cut did not show these beats:\n${shot.missed.map((line) => `- ${line}`).join("\n")}\nAsking again in the same words gives the same cut. Keep what each one means, and have the body, a look or a new motion say it.` }] : [])],
  }, schema, {
    signal: floor.signal, spent: floor.spent,
    check: ({ beats, lines, looks, conflicts }) => {
      for (const beat of beats) {
        if (!(beat.from >= 0 && beat.to > beat.from && beat.to <= shot.seconds + 0.05)) return `The beat "${beat.ko}" is not inside the ${shot.seconds} s shot.`;
        if (beat.subject !== null && !ids.has(beat.subject)) return `"${beat.subject}" is not in the shot.`;
        const stranger = namesIn(beat.en).find((name) => !ids.has(name));
        if (stranger) return `{${stranger}} is not in the shot.`;
        if (/^(from|at|between) \d/i.test(beat.en)) return `Leave the seconds out of "${beat.en}": they are added for you.`;
        if (shot.missed.includes(beat.en)) return `The last cut did not show "${beat.en}". Put it in the body.`;
        if (!beat.cites.length) return `The beat "${beat.ko}" cites no fact.`;
      }
      for (const line of lines) {
        if (!ids.has(line.subject)) return `"${line.subject}" is not in the shot.`;
        if (!(line.at >= 0 && line.at < shot.seconds)) return `The line "${line.text}" is not inside the shot.`;
        if (/[<>]/.test(line.text)) return "A line is plain text without tags.";
        if (!line.cites.length) return `The line "${line.text}" cites no fact.`;
      }
      for (const look of looks) {
        if (!ids.has(look.subject)) return `"${look.subject}" is not in the shot.`;
        if (look.at === look.subject || (look.at !== "floor" && !ids.has(look.at))) return `A look goes to another person of the shot or to "floor", not "${look.at}".`;
        if (!(look.from >= 0 && look.to - look.from >= SHORTEST_LOOK - 0.01 && look.to <= shot.seconds + 0.05)) return `${look.subject}'s look from ${look.from} s to ${look.to} s must last ${SHORTEST_LOOK} s or more inside the ${shot.seconds} s shot.`;
        if (looks.some((other) => other !== look && other.subject === look.subject && other.from < look.to && look.from < other.to)) return `${look.subject} looks at two things at once.`;
      }
      for (const { motion } of conflicts) {
        if (!motion) continue;
        if (!movable.has(motion.subject)) return `"${motion.subject}" cannot be given a motion.`;
        if (motion.walk && (motion.walk.toward === motion.subject || !ids.has(motion.walk.toward))) return `A walk goes toward another person of the shot, not "${motion.walk.toward}".`;
        const wrong = motionWrong({ segments: motion.segments, walk: motion.walk ?? undefined }, shot.seconds);
        if (wrong) return wrong;
      }
      const missing = [...beats, ...lines, ...conflicts].flatMap(({ cites }) => cites).find((id) => !facts.has(id));
      return missing ? `There is no fact ${missing}.` : undefined;
    },
  });
  // A look the scene does not have yet is a change to the proxy, so the director is asked, once for each person.
  const missing = [...ids].flatMap(([name, id]) => {
    const looks = answer.looks.filter(({ subject }) => subject === name).map(({ at, from, to }): Look => ({ at: at === "floor" ? "floor" : { subjectId: ids.get(at)! }, from, to: Math.min(to, shot.seconds) })).sort((a, b) => a.from - b.from);
    const known = shot.people.find((person) => person.id === id)?.looks ?? [];
    return looks.some((look) => !known.some((other) => sameLook(look, other))) ? [{ name, id, looks }] : [];
  });
  // Nor may a decision stand on a look this reading asks to change: allowing it would take the decision out.
  const settled = (cites: readonly string[]) => cites.filter((id) => !missing.some((person) => id.startsWith(`${person.id}.look.`)));
  const nameOf = (id: string) => shot.people.find((person) => person.id === id)?.name ?? id;
  return {
    beats: answer.beats.map(({ subject, cites, to, ...beat }, index) => ({
      id: `beat-${index + 1}`, ...beat, to: Math.min(to, shot.seconds), subjectId: subject === null ? null : ids.get(subject)!,
      basis: basisOf(shot, settled(cites), namesIn(beat.en)),
    })),
    lines: answer.lines.map(({ subject, cites, ...line }, index) => ({ id: `line-${index + 1}`, subjectId: ids.get(subject)!, ...line, basis: basisOf(shot, settled(cites), []), language: /[\u3131-\uD79D]/.test(line.text) ? "Korean" : "English" })),
    conflicts: [...missing.map(({ name, id, looks }, index) => ({
      ko: `글에서 ${name}: ${looks.map((look) => lookWords(look, nameOf)).join(", ")} 봅니다. 프록시의 고개는 아직 그렇게 움직이지 않습니다.`, cites: [],
      order: { id: `look-${index + 1}`, by: "acting" as const, ko: `${name}의 고개를 글에 적힌 쪽으로 돌립니다. 상대가 움직이면 따라갑니다.`, change: { kind: "look" as const, subjectId: id, looks } },
    })), ...answer.conflicts.map(({ motion, ...conflict }, index) => ({
      ...conflict,
      ...(motion ? { order: { id: `fix-${index + 1}`, by: "animation" as const, ko: motion.ko, change: { kind: "motion" as const, subjectId: ids.get(motion.subject)!, segments: motion.segments, ...(motion.walk ? { walk: { ...motion.walk, toward: ids.get(motion.walk.toward)! } } : {}) } } } : {}),
    }))],
  };
};

/** The finishing recipe for a clip, read from its own frames. Every value is bounded by the schema the finisher takes. */
export const readGrade = async (shot: CrewShot, choices: readonly string[], floor: Floor): Promise<GradeResult> => {
  floor.stage("컬러와 컴프가 클립을 보고 마무리 값을 정하는 중");
  const schema = z.object({ recipe: finishRecipeSchema.required(), notes: z.array(z.object({ by: z.enum(["comp", "grade", "cleanup", "upscale", "master"]), ko: z.string().min(4) })).min(2).max(5) });
  return askFor(floor.mind, {
    label: "마무리 값", effort: "medium",
    system: memberSystem("grade", `You and comp finish a generated clip. The attached frames are the clip itself. Set the recipe so the picture carries the direction without looking processed.

- grade: exposure in stops (-1 to 1), contrast and saturation as factors (1 keeps), temperature and tint (-1 to 1, warm and magenta are positive), shadows and highlights as RGB offsets (-0.1 to 0.1). Faces stay natural. Most good grades here use less than a third of the range.
- comp: grain, vignette and halation from 0 to 1. Halation only where the frame has bright sources.
- clean: deflicker auto unless the frames show a brightness jump. upscale: 2160. master: -16 LUFS for the web, true peak -1, crf 14, unless the direction calls for something else.

If the frame already does what the direction asks, keep the value neutral and say so. \`notes\` tells the director in \`ko\` what each member did and why, one plain Korean sentence each.`),
    content: [
      { type: "text", text: `Direction: ${shot.direction || "(none given)"}\n\nThe look the room agreed on:\n${choices.map((line) => `- ${line}`).join("\n") || "(none)"}` },
      ...shotBlocks({ ...shot, writing: "" }).slice(1).map((block) => (block.type === "text" ? { ...block, text: block.text.replace(/^The proxy at (.*?) \(.*\):$/, "The clip at $1:") } : block)),
    ],
  }, schema, { signal: floor.signal, spent: floor.spent });
};
