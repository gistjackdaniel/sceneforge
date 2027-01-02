import { z } from "zod";
import { namesIn } from "../../src/domain/crew/brief";
import { MOTION_WORDS, motionWrong } from "../../src/domain/crew/orders";
import { CRAFTS, type Choice, type Craft, type FactRef } from "../../src/domain/crew/production";
import { PITCHERS, REFERENCE_MEMBERS, ROSTER, TEAM_LABEL, TESTERS, teamOf, type MemberId, type Pitcher, type ReferenceMember } from "../../src/domain/crew/roster";
import { STANCES, type CrewShot, type Order, type RoomMessage, type RoomResult, type Stance } from "../../src/domain/crew/session";
import { askFor, dataUrlBlock, type Ask, type Block, type Effort, type Mind, type Usage } from "./claude";

/**
 * The look meeting. The two teams talk in turns, each member in a call of its own that sees only what was said so far:
 *
 * 1. Storyboard writes the obvious versions: what anyone would make from this direction.
 * 2. The shot team pitches. A pitch must hang on something that happens in this shot and break one obvious version.
 * 3. The reference team answers each pitch from the proxy: builds on it, trades, or blocks it.
 * 4. The pitchers rework or withdraw what was answered.
 * 5. Clean-up and upscale test what is left against what the video model gets wrong and what this frame can resolve.
 * 6. Someone who heard none of it reads only the lines, and names those that are an obvious version after all.
 *
 * The code holds the rules a member could forget: a claim cites facts of this shot, a pitch is answered by the other team,
 * and a line never moves the camera or the clock, which are the proxy's.
 */
export type Floor = {
  mind: Mind; signal?: AbortSignal; spent(usage: Usage): void;
  /** What is happening, for the director. */
  stage(message: string): void;
  say(message: Omit<RoomMessage, "id">): void;
};

export const MAX_CHOICES = 4;
const CRAFT_OF: Readonly<Record<Pitcher, readonly Craft[]>> = { effects: ["air", "behaviour"], comp: ["depth"], grade: ["light", "colour"], master: ["sound"] };

const CAMERA_WORDS = /\b(camera|lens|zooms?|doll(?:y|ies)|pans?|panning|tilts?|crane|close-?up|wide shot|cuts? to|slow[- ]motion|framing)\b/i;

const HOUSE = `You work on one shot with a film crew of two teams. The GEN Reference Team built the shot's 3D proxy: camera, blocking, motion, performance and lines. The AI Shot Generation Team decides how the finished picture looks and sounds. A video model then makes the shot from the proxy and your written lines. The director only directs, writes and edits, so never hand craft work back to them.

The proxy already fixes the camera, where people stand, what they do and when. Its facts are numbered below, and they are the only things you may argue from: cite their ids exactly.

Say \`ko\` the way you would across the table to a colleague: plain spoken Korean, one or two short sentences, about this shot. No greetings, praise, headings or English terms that a Korean crew would not say.

Write \`en\` for the video model: one sentence, at most 45 words, of what is visible or audible, in the present tense, with seconds when it happens at a moment. A person's name goes in braces, {A}. Say what is there, never what to avoid. Leave out the camera, lens, framing and timing changes, and never quote speech: the director's lines go in on their own.`;

export const factLines = (shot: CrewShot) => shot.facts.map((fact) => `[${fact.id}] ${fact.en}`).join("\n");

/** What every member sees: the direction, the facts and the proxy's stills. The same for all, so the API can cache it. */
export const shotBlocks = (shot: CrewShot): Block[] => [
  { type: "text", text: `Direction: ${shot.direction || "(none given)"}\n\nThe director's writing:\n${shot.writing || "(none)"}\n\nFacts of the shot, ${shot.seconds.toFixed(1)} s long:\n${factLines(shot)}\n\nPeople: ${shot.people.map(({ name }) => `{${name}}`).join(", ") || "none"}${shot.taste.length ? `\n\nWhat this director kept and turned down before:\n${shot.taste.map((line) => `- ${line}`).join("\n")}` : ""}` },
  ...shot.stills.flatMap((still): Block[] => [{ type: "text", text: `The proxy at ${still.seconds.toFixed(1)} s (plain grey stand-ins, not the finished look):` }, dataUrlBlock(still.image)]),
];

/** What a sentence stands on: the facts its writer cited, and where in the frame the people it shows are. Nobody thinks to cite the second, and a line about someone's shoes is lost when the camera closes in. */
export const basisOf = (shot: CrewShot, cites: readonly string[], shown: readonly string[]): FactRef[] => {
  const frames = shot.people.filter(({ name }) => shown.includes(name)).map(({ id }) => `${id}.frame`);
  const wanted = new Set([...cites, ...frames]);
  return shot.facts.filter(({ id }) => wanted.has(id)).map(({ id, en, ko }) => ({ id, en, ko }));
};

export const memberSystem = (member: MemberId, job: string) => `${HOUSE}\n\nYou are ${ROSTER[member].label} (${member}) of the ${TEAM_LABEL[teamOf(member)]}. You own ${ROSTER[member].owns}, and speak only for that.\n\n${job}`;

const known = (shot: CrewShot) => {
  const facts = new Set(shot.facts.map((fact) => fact.id));
  const names = new Set(shot.people.map(({ name }) => name));
  return {
    cites: (ids: readonly string[]) => {
      const wrong = ids.filter((id) => !facts.has(id));
      return wrong.length ? `There is no fact ${wrong.join(", ")}. Cite ids from the list exactly.` : ids.length ? undefined : "Cite at least one fact.";
    },
    line: (en: string) => {
      if (shot.missedLooks.includes(en)) return `The last cut did not show "${en}". Have something larger in the frame carry it.`;
      const strangers = namesIn(en).filter((name) => !names.has(name));
      if (strangers.length) return `{${strangers[0]}} is not in the shot.`;
      if (/["“”<>]/.test(en)) return `"${en}" quotes speech or a tag. Spoken words are the voice member's lines and reach the model on their own.`;
      const camera = CAMERA_WORDS.exec(en);
      return camera ? `"${camera[0]}" in "${en}" belongs to the proxy. Describe only what is in front of the camera.` : undefined;
    },
  };
};
const firstWrong = (checks: Iterable<string | undefined>) => [...checks].find(Boolean);

type Pitch = { id: string; by: Pitcher; craft: Craft; ko: string; en: string; breaks: number; cites: string[]; asks: ReferenceMember[] };
type Reply = { pitch: string; by: ReferenceMember; stance: Stance; ko: string; cites: string[]; change: string };

export const holdRoom = async (shot: CrewShot, floor: Floor, options: { said?: string; keep: readonly Choice[] }): Promise<RoomResult> => {
  const check = known(shot);
  const shared = shotBlocks(shot);
  const keep = options.keep.filter(({ en }) => !shot.missedLooks.includes(en));
  const table = [
    options.said ? `The director just said to the room: "${options.said}". This comes first.` : "",
    keep.length ? `Already agreed, stays as it is, and must not be repeated or contradicted:\n${keep.map((choice) => `- ${choice.en}`).join("\n")}` : "",
    shot.missedLooks.length ? `Agreed before, and the last cut did not show it:\n${shot.missedLooks.map((line) => `- ${line}`).join("\n")}\nThe same words give the same cut. If the idea is still the best one here, have something larger in this frame carry it, such as the light on a face or on cloth, a shadow on a body, or a sound. Else leave it.` : "",
  ].filter(Boolean).join("\n\n");
  const ask = <T>(member: MemberId, job: string, text: string, schema: z.ZodType<T>, verify: (value: T) => string | undefined, effort: Effort = "medium") => {
    const request: Ask = { label: ROSTER[member].label, system: memberSystem(member, job), content: [...shared, { type: "text", text: [table, text].filter(Boolean).join("\n\n") }], effort };
    return askFor(floor.mind, request, schema, { signal: floor.signal, spent: floor.spent, check: verify });
  };
  if (options.said) floor.say({ step: "director", from: "director", to: [], ko: options.said, cites: [] });

  floor.stage("스토리보드가 뻔한 버전부터 적는 중");
  const { obvious, ko: opening } = await ask("storyboard",
    "List the obvious versions of this shot's look and sound: the first ideas any crew or video model would reach for from this direction. The room uses the list to stay away from them.",
    "Write 5 obvious versions, each a concrete picture in Korean of at most 20 words. `ko` hands the list to the shot team in one sentence and says what would make this shot itself instead.",
    z.object({ obvious: z.array(z.string().min(4)).min(4).max(6), ko: z.string().min(4) }), () => undefined, "low");
  floor.say({ step: "obvious", from: "storyboard", to: [...PITCHERS], ko: opening, cites: [] });
  const obviousText = `Obvious versions:\n${obvious.map((text, index) => `${index}. ${text}`).join("\n")}`;

  floor.stage("샷팀이 룩을 제안하는 중");
  const pitches: Pitch[] = (await Promise.all(PITCHERS.map(async (member) => {
    const count = member === "master" ? 1 : 2;
    const schema = z.object({ pitches: z.array(z.object({
      craft: z.enum(CRAFTS), ko: z.string().min(4), en: z.string().min(10), breaks: z.int(), cites: z.array(z.string()), asks: z.array(z.enum(REFERENCE_MEMBERS)),
    })).min(1).max(count) });
    const answer = await ask(member,
      `Pitch ${count === 1 ? "one idea" : "two different ideas"} within your craft (${CRAFT_OF[member].join(" or ")}). An idea earns its place when it hangs on something that happens in this shot, at its second and place, so it could not be pasted onto another shot. It must be something the audience can notice at this size, and it must carry the direction. Small and exact beats big.`,
      `${obviousText}\n\n\`breaks\` is the number of the obvious version your idea replaces. \`cites\` are the facts it hangs on. \`asks\` names the one or two reference members (${REFERENCE_MEMBERS.join(", ")}) whose work it depends on, and \`ko\` asks them.`,
      schema, ({ pitches: made }) => firstWrong(made.flatMap((pitch) => [
        check.cites(pitch.cites), check.line(pitch.en), obvious[pitch.breaks] ? undefined : `There is no obvious version ${pitch.breaks}.`,
        CRAFT_OF[member].includes(pitch.craft) ? undefined : `${pitch.craft} is not your craft.`, pitch.asks.length ? undefined : "Ask at least one reference member.",
      ])));
    return answer.pitches.map((pitch, index): Pitch => {
      const id = `${member}-${index + 1}`;
      floor.say({ step: "pitch", from: member, to: pitch.asks, ko: pitch.ko, pitch: id, cites: pitch.cites });
      return { id, by: member, ...pitch };
    });
  }))).flat();
  const pitchText = pitches.map((pitch) => `(${pitch.id}) ${pitch.by} asks ${pitch.asks.join(", ")}: ${pitch.en}\n   ${pitch.ko} [${pitch.cites.join(", ")}] instead of ${pitch.breaks}`).join("\n");

  floor.stage("레퍼런스팀이 프록시를 보고 답하는 중");
  const lightIds = shot.lights.map(({ id }) => id);
  const movable = shot.people.filter((person) => person.movable).map(({ id }) => id);
  const orders: Order[] = [];
  const replies: Reply[] = (await Promise.all(REFERENCE_MEMBERS.map(async (member) => {
    const mine = pitches.filter((pitch) => pitch.asks.includes(member)).map(({ id }) => id);
    const animates = member === "animation" && movable.length > 0;
    const schema = z.object({
      replies: z.array(z.object({ pitch: z.string(), stance: z.enum(STANCES), ko: z.string().min(4), cites: z.array(z.string()), change: z.string() })).max(pitches.length),
      order: z.object({
        ko: z.string().min(4), kind: z.enum(["hands", "light", "alive", ...(animates ? ["motion" as const] : [])]), profile: z.enum(["off", "steady", "active", "walk"]).nullable(),
        subjectId: z.string().nullable(), color: z.string().nullable(), intensity: z.number().nullable(),
        segments: z.array(z.object({ prompt: z.string(), seconds: z.number() })).max(5).nullable(),
        walk: z.object({ toward: z.string(), metres: z.number(), from: z.number(), to: z.number() }).nullable(),
      }).nullable(),
    });
    const people = shot.people.map(({ id }) => id);
    const orderWrong = (order: z.infer<typeof schema>["order"]) => {
      if (!order) return undefined;
      if (order.kind === "hands") return order.profile ? undefined : "A hands order needs a profile.";
      if (order.kind === "motion" && order.walk && (order.walk.toward === order.subjectId || !people.includes(order.walk.toward))) return `A walk goes toward another person's id: ${people.join(", ")}.`;
      if (order.kind === "motion") return movable.includes(order.subjectId ?? "") ? motionWrong({ segments: order.segments ?? [], walk: order.walk ?? undefined }, shot.seconds) : `A motion order needs one of these people's ids: ${movable.join(", ")}.`;
      if (order.kind === "alive") return people.includes(order.subjectId ?? "") ? undefined : `An alive order needs a person's id: ${people.join(", ")}.`;
      return lightIds.includes(order.subjectId ?? "") && /^#[0-9a-fA-F]{6}$/.test(order.color ?? "") && order.intensity !== null && order.intensity >= 0 && order.intensity <= 20
        ? undefined : `A light order needs one of these lights: ${lightIds.join(", ") || "there are none, so do not order a light"}, a #rrggbb colour and an intensity from 0 to 20.`;
    };
    const { replies: said, order } = await ask(member,
      "Answer the shot team's pitches from what you know of the proxy. `build` when your part makes it stronger: say what in the proxy it can lock onto. `trade` when it works only with a change: say the change. `block` when the proxy contradicts it: say which fact. Agreeing without adding something is not an answer. `change` is the exact change in English, or an empty string.",
      `${obviousText}\n\nPitches:\n${pitchText}\n\nAnswer ${mine.length ? `${mine.join(", ")}, which asked you, and ` : ""}up to ${mine.length ? "one other" : "two"} that your part changes. If the look needs a small change to the proxy itself, put one in \`order\` for the director to allow: kind hands (camera shake profile: off, steady, active, walk), light (subjectId, color, intensity of one of: ${lightIds.join(", ") || "none"}), or alive (subjectId of a person without direction, who then breathes and looks around)${animates ? `, or motion (subjectId of one of: ${movable.join(", ")}, segments and walk, people by id) when a body does something the direction contradicts. ${MOTION_WORDS}` : ""}. Otherwise \`order\` is null.`,
      schema, ({ replies: made, order: asked }) => firstWrong([
        ...made.flatMap((reply) => [pitches.some(({ id }) => id === reply.pitch) ? undefined : `There is no pitch ${reply.pitch}.`, check.cites(reply.cites)]),
        ...mine.map((id) => (made.some((reply) => reply.pitch === id) ? undefined : `Answer ${id}: it asked you.`)), orderWrong(asked),
      ]));
    if (order) {
      const change: Order["change"] = order.kind === "hands" ? { kind: "hands", profile: order.profile! } : order.kind === "motion" ? { kind: "motion", subjectId: order.subjectId!, segments: order.segments!, ...(order.walk ? { walk: order.walk } : {}) } : order.kind === "alive" ? { kind: "alive", subjectId: order.subjectId! }
        : { kind: "light", subjectId: order.subjectId!, color: order.color!, intensity: order.intensity! };
      orders.push({ id: `order-${member}`, by: member, ko: order.ko, change });
    }
    return said.map((reply): Reply => {
      const pitch = pitches.find(({ id }) => id === reply.pitch)!;
      floor.say({ step: "reply", from: member, to: [pitch.by], ko: reply.ko, stance: reply.stance, pitch: pitch.id, cites: reply.cites });
      return { ...reply, by: member };
    });
  }))).flat();

  floor.stage("샷팀이 답을 받아 고치는 중");
  type Reworked = { pitch: Pitch; en: string; line: string; why: string; cites: string[] };
  const dropped: RoomResult["dropped"] = [];
  const reworked: Reworked[] = (await Promise.all(PITCHERS.map(async (member) => {
    const mine = pitches.filter((pitch) => pitch.by === member);
    if (!mine.length) return [];
    const heard = mine.map((pitch) => `(${pitch.id}) ${pitch.en}\n${replies.filter((reply) => reply.pitch === pitch.id).map((reply) => `   ${reply.by} ${reply.stance}: ${reply.ko}${reply.change ? ` Change: ${reply.change}` : ""} [${reply.cites.join(", ")}]`).join("\n")}`).join("\n");
    const others = pitches.filter((pitch) => pitch.by !== member).map((pitch) => `(${pitch.id}) ${pitch.en}`).join("\n");
    const schema = z.object({ pitches: z.array(z.object({
      pitch: z.string(), outcome: z.enum(["kept", "withdrawn"]), ko: z.string().min(4), line: z.string().min(4), en: z.string(), why: z.string(), cites: z.array(z.string()),
    })) });
    const answer = await ask(member,
      "The reference team answered you. Take what they gave and rework each of your pitches, or withdraw it. A blocked pitch comes back only changed so that the block no longer holds. Do not defend a pitch that the proxy contradicts.",
      `${obviousText}\n\nYour pitches and the answers:\n${heard}\n\nWhat the others are pitching, so you do not double up:\n${others}\n\nAnswer for each of your pitches. \`ko\` answers the people who spoke to you. \`line\` is the finished idea for the director in one plain Korean sentence. \`en\` is the finished line for the video model. \`why\` says in one Korean sentence what the audience feels from it. \`cites\` are only the facts the finished line depends on.`,
      schema, ({ pitches: made }) => firstWrong([
        ...mine.map(({ id }) => (made.filter((item) => item.pitch === id).length === 1 ? undefined : `Answer ${id} exactly once.`)),
        ...made.flatMap((item) => (item.outcome === "kept" ? [check.cites(item.cites), item.en.length < 10 ? `${item.pitch} has no finished line.` : check.line(item.en)] : [])),
      ]));
    return answer.pitches.flatMap((item): Reworked[] => {
      const pitch = mine.find(({ id }) => id === item.pitch);
      if (!pitch) return [];
      const to = [...new Set(replies.filter((reply) => reply.pitch === pitch.id).map((reply) => reply.by))];
      floor.say({ step: "rework", from: member, to, ko: item.ko, pitch: pitch.id, cites: item.cites.filter((id) => !check.cites([id])), outcome: item.outcome });
      if (item.outcome === "withdrawn" || !to.length) {
        dropped.push({ ko: item.line, why: item.outcome === "withdrawn" ? item.ko : "레퍼런스팀의 답을 받지 못했습니다." });
        return [];
      }
      return [{ pitch, en: item.en, line: item.line, why: item.why, cites: item.cites }];
    });
  }))).flat();

  floor.stage("클린업과 업스케일이 걸러 내는 중");
  const lines = () => reworked.map((item) => `(${item.pitch.id}) ${item.en}\n   ${item.line}`).join("\n");
  const cut = new Map<string, string>();
  if (reworked.length) {
    await Promise.all(TESTERS.map(async (member) => {
      const schema = z.object({ tests: z.array(z.object({ pitch: z.string(), verdict: z.enum(["pass", "fix", "cut"]), ko: z.string().min(2), en: z.string(), line: z.string() })) });
      const mayFix = member === "cleanup";
      const answer = await ask(member, mayFix
        ? "Test the finished lines against what video models get wrong: flicker, morphing hands and faces, invented objects, light that jumps, effects that fight the proxy. `fix` rewrites a line so it survives, keeping its idea. `cut` only when no wording would."
        : "Test whether each finished line can be seen at the size its subject has in this frame and survive enlarging to 4K. `cut` a line that hangs on detail nobody could see here. Do not rewrite.",
      `Finished lines, each with the sentence the director reads:\n${lines()}\n\nAnswer each line once. For a fix, \`en\` is the rewritten line and \`line\` the director's Korean sentence rewritten to say the same as it. Else both are empty strings.`,
      schema, ({ tests }) => firstWrong(tests.flatMap((test) => [
        reworked.some((item) => item.pitch.id === test.pitch) ? undefined : `There is no line ${test.pitch}.`, test.verdict === "fix" ? (mayFix ? check.line(test.en) : "You may only pass or cut.") : undefined,
        test.verdict === "fix" && (test.en.length < 10 || test.line.length < 4) ? "A fix needs the rewritten line and the director's sentence for it." : undefined,
      ])));
      for (const test of answer.tests) {
        const item = reworked.find(({ pitch }) => pitch.id === test.pitch)!;
        if (test.verdict !== "pass") floor.say({ step: "test", from: member, to: [item.pitch.by], ko: test.ko, pitch: test.pitch, cites: [], ...(test.verdict === "cut" ? { outcome: "cut" as const } : {}) });
        if (test.verdict === "cut") cut.set(test.pitch, test.ko);
        if (test.verdict === "fix") Object.assign(item, { en: test.en, line: test.line });
      }
    }));
  }
  const tested = reworked.filter((item) => !cut.has(item.pitch.id));
  dropped.push(...reworked.filter((item) => cut.has(item.pitch.id)).map((item) => ({ ko: item.line, why: cut.get(item.pitch.id)! })));

  floor.stage("회의를 듣지 않은 사람이 다시 읽는 중");
  const same = new Map<string, number>();
  if (tested.length) {
    const { read } = await askFor(floor.mind, {
      label: "블라인드 확인", effort: "low",
      system: "You compare lines written for a film shot with a list of obvious versions of the same shot. You did not hear why the lines were written. A line is the same as an obvious version when an audience would come away with the same picture or sound, whatever the wording. Be strict but literal.",
      content: [{ type: "text", text: `Direction: ${shot.direction || "(none)"}\n\nObvious versions:\n${obvious.map((text, index) => `${index}. ${text}`).join("\n")}\n\nLines:\n${tested.map((item) => `(${item.pitch.id}) ${item.en}`).join("\n")}\n\nFor each line give the number of the obvious version it is the same as, or -1.` }],
    }, z.object({ read: z.array(z.object({ line: z.string(), same: z.int() })) }), {
      signal: floor.signal, spent: floor.spent,
      check: ({ read: made }) => firstWrong(tested.map((item) => (made.filter(({ line }) => line === item.pitch.id).length === 1 ? undefined : `Answer ${item.pitch.id} once.`))),
    });
    for (const { line, same: index } of read) if (obvious[index]) same.set(line, index);
  }
  dropped.push(...tested.filter((item) => same.has(item.pitch.id)).map((item) => ({ ko: item.line, why: `회의를 듣지 않은 사람이 “${obvious[same.get(item.pitch.id)!]}”와 같다고 읽었습니다.` })));

  const support = (id: string) => replies.filter((reply) => reply.pitch === id && reply.stance !== "block").length;
  const passing = tested.filter((item) => !same.has(item.pitch.id)).sort((a, b) => support(b.pitch.id) - support(a.pitch.id));
  dropped.push(...passing.slice(MAX_CHOICES).map((item) => ({ ko: item.line, why: `한 샷에는 ${MAX_CHOICES}개까지만 남깁니다.` })));
  const choices = passing.slice(0, MAX_CHOICES).map((item): Choice => ({
    id: item.pitch.id, craft: item.pitch.craft, by: [item.pitch.by, ...new Set(replies.filter((reply) => reply.pitch === item.pitch.id).map((reply) => reply.by))],
    ko: item.line, en: item.en, why: item.why, breaks: obvious[item.pitch.breaks], kept: false,
    basis: basisOf(shot, item.cites, item.pitch.craft === "sound" ? [] : namesIn(item.en)),
  }));
  return { obvious, choices, orders, dropped };
};
