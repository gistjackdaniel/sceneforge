import { motionConditionGraph } from "../shot/motionConditions";
import { many, tr } from "../language";
import { handheldChoice } from "../shot/handheld";
import { selectedTake } from "../shot/queries";
import type { ActorStage } from "../performance/compose";
import { distance } from "../sceneAuthoring/math";
import { facePixels, readShot, shotSentence, shotStills, SIDE, SIZE, SMEARED_FACE } from "./framing";
import { actorsOf, personAt } from "./people";
import { REFERENCE_MEMBERS, type ReferenceMember } from "./roster";
import { looksOf } from "./looks";
import type { FactRef } from "./production";

/**
 * What the proxy says about a shot, one sentence per fact. The crew may argue only from these, and a decision keeps the
 * sentences it was made on (`FactRef`). Numbers are rounded to what a viewer would notice, so a nudge under that does not
 * change a sentence and a real change does.
 */
export type Fact = { id: string; owner: ReferenceMember; ko: string; en: string; subjectId?: string; from?: number; to?: number };

const seconds = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} s`;
const initial = (text: string) => text.trim().replace(/[.\s]+$/, "");

const cameraFacts = (stage: ActorStage): Fact[] => {
  const reading = readShot(stage);
  const take = selectedTake(stage.shot);
  if (!reading || !take) return [];
  const facts: Fact[] = [{ id: "camera", owner: "previs", ...shotSentence(reading) }];
  const hands = handheldChoice(take);
  if (hands !== "off") facts.push({ id: "camera.hands", owner: "previs", ko: `손떨림 ${hands}`, en: `The camera is handheld (${hands})` });
  return facts;
};

/** Where each person sits in the frame at the start and the end, and which side of them it sees. */
const frameFacts = (stage: ActorStage): Fact[] => {
  const stills = shotStills(stage);
  if (stills.length === 0) return [];
  const place = (x: number) => (x < 0.36 ? ["왼쪽", "left"] : x > 0.64 ? ["오른쪽", "right"] : ["가운데", "centre"]);
  return actorsOf(stage).map((actor, index): Fact => {
    const say = (still: (typeof stills)[number]) => {
      const { framing } = still.people[index];
      if (!framing.inFrame || !framing.at) return ["화면 밖", "out of frame"];
      const [ko, en] = place(framing.at[0]);
      return [`화면 ${ko}, ${SIDE[framing.side].ko}, ${SIZE[framing.size].ko}`, `on the ${en} of frame, seen ${SIDE[framing.side].en}, ${SIZE[framing.size].en}`];
    };
    const [a, b] = [say(stills[0]), say(stills[stills.length - 1])];
    return {
      id: `${actor.id}.frame`, owner: "storyboard", subjectId: actor.id,
      ko: a[0] === b[0] ? `${actor.name}: ${a[0]}` : `${actor.name}: ${a[0]} → ${b[0]}`,
      en: a[1] === b[1] ? `${actor.name} is ${a[1]}` : `${actor.name} is ${a[1]} at the start and ${b[1]} at the end`,
    };
  });
};

/** Each motion clip segment with its seconds, as the prompt builder splits it. */
const actionFacts = (stage: ActorStage): Fact[] => {
  const { shot } = stage;
  const graph = motionConditionGraph(shot);
  const fps = shot.time.fps;
  return actorsOf(stage).flatMap((actor) => {
    const facts: Fact[] = [];
    // A later span plays over an earlier one, so a span that a later one covers whole is never seen.
    const spans = (graph?.spans ?? []).filter((span) => span.subjectId === actor.id)
      .filter((span, index, all) => !all.slice(index + 1).some((over) => over.startFrame <= span.startFrame && over.endFrame >= span.endFrame))
      .sort((a, b) => a.startFrame - b.startFrame);
    let count = 0;
    for (const span of spans) {
      const source = graph!.sources[span.sourceId];
      const segments = source.segments ?? [{ prompt: source.prompt, frames: source.frameCount }];
      let at = span.startFrame;
      for (const segment of segments) {
        const end = Math.min(span.endFrame, at + (segment.frames / source.fps) * fps);
        if (end - at < fps * 0.2) break;
        const [from, to] = [at / fps, end / fps];
        const text = initial(segment.prompt);
        facts.push({
          id: `${actor.id}.action.${(count += 1)}`, owner: "animation", subjectId: actor.id, from, to,
          ko: `${actor.name} ${seconds(from)}–${seconds(to)}: ${text}`, en: `${actor.name}, ${seconds(from)} to ${seconds(to)}: ${text}`,
        });
        at = end;
      }
    }
    // A performed body plays in its take's seconds, and the acting facts say when.
    const performed = (actor.performanceTakes ?? []).some((take) => take.applied && take.body);
    if (facts.length === 0 && actor.ambient) {
      facts.push({ id: `${actor.id}.ambient`, owner: "animation", subjectId: actor.id, ko: `${actor.name}: ${performed ? "직접 연기한 테이크 밖에서는 " : ""}지시 없이 서서 숨 쉬고 둘러봄`, en: `${actor.name} is not directed${performed ? " outside the performed take" : ""}: breathes, shifts weight and looks around` });
    } else if (facts.length === 0) {
      facts.push({ id: `${actor.id}.still`, owner: "animation", subjectId: actor.id, ko: `${actor.name}: ${performed ? "직접 연기한 테이크 밖에서는 " : ""}움직임 없음`, en: `${actor.name} stands still ${performed ? "outside the performed take" : "for the whole shot"}` });
    }
    looksOf(actor.gazeCues, shot.time).forEach(({ at, from, to }, index) => {
      const who = at === "floor" ? undefined : shot.subjects.find((subject) => subject.id === at.subjectId && subject.visible !== false)?.name;
      if (at !== "floor" && !who) return;
      facts.push({
        id: `${actor.id}.look.${index + 1}`, owner: "animation", subjectId: actor.id, from, to,
        ko: `${actor.name} ${seconds(from)}–${seconds(to)}: ${who ? `${who} 쪽을 봄` : "바닥을 봄"}`,
        en: `${actor.name}, ${seconds(from)} to ${seconds(to)}: ${who ? `the head is turned to ${who}` : "the head is lowered to the floor"}`,
      });
    });
    const last = shot.time.durationFrames - 1;
    const [a, b] = [personAt(stage, actor, 0), personAt(stage, actor, last)];
    const walked = Math.round(distance(a.root, b.root) * 2) / 2;
    if (walked >= 0.5) facts.push({ id: `${actor.id}.travel`, owner: "animation", subjectId: actor.id, ko: `${actor.name}: ${walked.toFixed(1)} m 이동`, en: `${actor.name} travels ${walked.toFixed(1)} m` });
    return facts;
  });
};

const actingFacts = (stage: ActorStage): Fact[] =>
  actorsOf(stage).flatMap((actor): Fact[] => {
    const takes = (actor.performanceTakes ?? []).filter((take) => take.applied);
    const faces = Boolean(actor.face) || takes.some((take) => take.face);
    const facts: Fact[] = [];
    if (faces) facts.push({ id: `${actor.id}.face`, owner: "acting", subjectId: actor.id, ko: `${actor.name}: 표정 연기 있음`, en: `${actor.name} has a recorded facial performance` });
    for (const take of takes) {
      const [from, to] = [take.span.startFrame / stage.shot.time.fps, take.span.endFrame / stage.shot.time.fps];
      facts.push({ id: `${actor.id}.take.${take.id}`, owner: "acting", subjectId: actor.id, from, to, ko: `${actor.name}: ${seconds(from)}–${seconds(to)} 직접 연기한 테이크`, en: `${actor.name} plays a performed take from ${seconds(from)} to ${seconds(to)}` });
    }
    return facts;
  });

/** Whose face the finished frame has too few pixels for. Someone seen from behind has none to lose. */
const smallFaceFacts = (stage: ActorStage): Fact[] => {
  const stills = shotStills(stage);
  return actorsOf(stage).flatMap((actor, index): Fact[] => {
    const seen = stills.map((still) => still.people[index].framing).filter(({ inFrame, side }) => inFrame && side !== "back").map(facePixels);
    if (seen.length === 0 || Math.min(...seen) >= SMEARED_FACE) return [];
    const [least, most] = [Math.min(...seen), Math.max(...seen)].map((pixels) => Math.floor(pixels / 5) * 5);
    return [{
      id: `${actor.id}.small-face`, owner: "acting", subjectId: actor.id,
      ko: `${actor.name}: 얼굴이 완성 화면에서 ${least === most ? least : `${least}–${most}`}픽셀. 이 크기에서는 영상 모델이 얼굴을 뭉갬`,
      en: `${actor.name}'s face is only ${least === most ? least : `${least} to ${most}`} pixels tall in the finished frame, and the video model smears a face under ${SMEARED_FACE}`,
    }];
  });
};

const placeFacts = (stage: ActorStage): Fact[] => {
  const { shot } = stage;
  const facts: Fact[] = [{ id: "time", owner: "storyboard", ko: `길이 ${seconds(shot.time.durationFrames / shot.time.fps)}`, en: `The shot lasts ${seconds(shot.time.durationFrames / shot.time.fps)}` }];
  if (shot.environment) facts.push({ id: "world", owner: "previs", ko: `장소 ${shot.environment.worldId}`, en: `The place is the 3D world "${shot.environment.worldId}"` });
  const people = actorsOf(stage);
  const last = shot.time.durationFrames - 1;
  for (let i = 0; i < people.length; i += 1) for (let j = i + 1; j < people.length; j += 1) {
    const apart = (frame: number) => (Math.round(distance(personAt(stage, people[i], frame).root, personAt(stage, people[j], frame).root) * 2) / 2).toFixed(1);
    const [a, b] = [apart(0), apart(last)];
    const names = `${people[i].name}`, other = `${people[j].name}`;
    facts.push({
      id: `${people[i].id}~${people[j].id}`, owner: "previs",
      ko: a === b ? `${names}와 ${other} 사이 ${a} m` : `${names}와 ${other} 사이 ${a} m → ${b} m`,
      en: a === b ? `${names} and ${other} are ${a} m apart` : `${names} and ${other} are ${a} m apart at the start and ${b} m at the end`,
    });
  }
  for (const subject of shot.subjects) {
    if (subject.visible === false) continue;
    if (subject.kind === "light") facts.push({ id: subject.id, owner: "previs", subjectId: subject.id, ko: `조명 ${subject.name}: ${subject.color}, 세기 ${subject.intensity}`, en: `A light "${subject.name}": ${subject.color}, intensity ${subject.intensity}` });
    if (subject.kind === "object") facts.push({ id: subject.id, owner: "previs", subjectId: subject.id, ko: `물건 ${subject.name}`, en: `An object "${subject.name}" stands in the place` });
  }
  return facts;
};

/** What is said, as long as the second it was put at still fits the scene. */
const voiceFacts = (stage: ActorStage, scene: readonly Fact[]): Fact[] =>
  (stage.shot.production?.lines ?? []).filter(({ basis }) => movedFacts(basis, scene).length === 0).map((line, index) => {
    const name = stage.shot.subjects.find((subject) => subject.id === line.subjectId)?.name ?? line.subjectId;
    return { id: `line.${index + 1}`, owner: "voice", subjectId: line.subjectId, from: line.at, ko: `${name} ${seconds(line.at)}: “${line.text}”`, en: `${name} says at ${seconds(line.at)}: "${line.text}"` };
  });

export const shotFacts = (stage: ActorStage): Fact[] => {
  const scene = [...placeFacts(stage), ...cameraFacts(stage), ...frameFacts(stage), ...actionFacts(stage), ...actingFacts(stage), ...smallFaceFacts(stage)];
  // `ko` is the sentence the director reads, so it is the English one for a director who reads English.
  return [...scene, ...voiceFacts(stage, scene)].map((fact) => ({ ...fact, ko: tr(fact.ko, fact.en) }));
};

export const refOf = (fact: Fact): FactRef => ({ id: fact.id, en: fact.en, ko: fact.ko });

/** What a fact is about: numbered facts of one kind move up and down as others come and go. */
const kindOf = (id: string) => id.replace(/\.\d+$/, "");

/** A fact a decision was made on that no longer reads the same. `now` is undefined when the fact is gone. */
export type Moved = { id: string; was: FactRef; now?: Fact };

export const movedFacts = (basis: readonly FactRef[], facts: readonly Fact[]): Moved[] => {
  const now = new Map(facts.map((fact) => [fact.id, fact]));
  const read = new Set(facts.map((fact) => `${kindOf(fact.id)} ${fact.en}`));
  return basis.flatMap((was) => (read.has(`${kindOf(was.id)} ${was.en}`) ? [] : [{ id: was.id, was, ...(now.has(was.id) ? { now: now.get(was.id) } : {}) }]));
};

/** The facts that say what someone's body does. */
const BODY = /\.(action\.\d+|still|ambient|take\..+)$/;

/**
 * The basis of a decision the director keeps over a changed scene. A fact that reads the same stays, and one that reads
 * otherwise is taken as it reads now. In place of one that is gone the decision stands on what that person's body does,
 * so it still leaves the prompt when that changes.
 */
export const rebased = (basis: readonly FactRef[], facts: readonly Fact[]): FactRef[] => {
  const next = basis.flatMap((was): Fact[] => {
    const same = facts.find((fact) => kindOf(fact.id) === kindOf(was.id) && fact.en === was.en) ?? facts.find((fact) => fact.id === was.id);
    return same ? [same] : facts.filter((fact) => fact.subjectId !== undefined && was.id.startsWith(`${fact.subjectId}.`) && BODY.test(fact.id));
  });
  return [...new Set(next)].map(refOf);
};

/** How far each reference member's part of the proxy is, and what it would ask the director for. */
export type Readiness = { member: ReferenceMember; state: "ready" | "partial" | "missing"; ko: string };

export const referenceReadiness = (stage: ActorStage): Readiness[] => {
  const facts = shotFacts(stage);
  const people = actorsOf(stage);
  const directed = people.filter((actor) => facts.some((fact) => fact.id.startsWith(`${actor.id}.action.`)));
  const faces = people.filter((actor) => facts.some((fact) => fact.id === `${actor.id}.face`));
  const looks = facts.filter((fact) => fact.id.includes(".look.")).length;
  const small = people.filter((actor) => facts.some((fact) => fact.id === `${actor.id}.small-face`)).map(({ name }) => name);
  const beats = stage.shot.production?.beats.length ?? 0;
  const lines = stage.shot.production?.lines.length ?? 0;
  const nobody = tr("사람이 없습니다", "Nobody in the shot");
  const of: Record<ReferenceMember, Omit<Readiness, "member">> = {
    previs: selectedTake(stage.shot) ? { state: "ready", ko: tr("카메라와 배치 있음", "Camera and blocking set") } : { state: "missing", ko: tr("카메라가 없습니다. 샷 제안에서 고르세요", "No camera. Pick one from the proposals") },
    storyboard: beats ? { state: "ready", ko: tr(`비트 ${beats}개`, many(beats, "beat")) } : { state: "missing", ko: tr("글 연출이 없습니다", "Nothing written yet") },
    voice: lines ? { state: "ready", ko: tr(`대사 ${lines}줄`, many(lines, "line")) } : { state: "partial", ko: tr("대사 없음, 현장음만", "No lines, room sound only") },
    acting: people.length === 0 ? { state: "missing", ko: nobody } : faces.length === people.length && !small.length ? { state: "ready", ko: tr("표정 연기 있음", "Faces performed") } : { state: "partial", ko: [...(small.length ? [tr(`${small.join(", ")} 얼굴이 작음`, `${small.join(", ")}: small face`)] : []), faces.length ? tr(`${faces.length}/${people.length}명 표정 있음`, `${faces.length}/${people.length} faces performed`) : tr("표정은 글로만 전달", "Faces in words"), ...(looks ? [tr(`시선 ${looks}개`, many(looks, "look"))] : [])].join(", ") },
    animation: people.length === 0 ? { state: "missing", ko: nobody } : directed.length === people.length ? { state: "ready", ko: tr(`${directed.length}명 동작 있음`, `Motion for ${directed.length}`) } : { state: directed.length ? "partial" : "missing", ko: directed.length ? tr(`${directed.length}/${people.length}명 동작 있음`, `Motion for ${directed.length}/${people.length}`) : tr("동작이 없습니다", "No motion") },
  };
  return REFERENCE_MEMBERS.map((member) => ({ member, ...of[member] }));
};
