import { projectPoint } from "../render/poseKeypoints";
import { resolveCameraTakeFrames, selectedTake, type ResolvedCameraFrame } from "../shot/queries";
import type { ActorStage } from "../performance/compose";
import { actorsOf, personAt, type PersonAt } from "./people";

/**
 * How a camera sees a person, in the words a set uses. Shot proposals are written in these words (`shotIdea.ts`) and the
 * director's own shot is read in the same ones, so the two can be compared.
 */
export const FRAME_SIZE = [1344, 768] as const;

export const SIZES = ["ecu", "cu", "mcu", "ms", "mls", "ls", "els"] as const;
export type Size = (typeof SIZES)[number];
/** `view` is how many metres of height the frame shows at the person. `drop` is how far under the head joint its centre is. */
export const SIZE: Readonly<Record<Size, { ko: string; en: string; view: number; drop: number }>> = {
  ecu: { ko: "익스트림 클로즈업", en: "extreme close-up", view: 0.26, drop: -0.07 },
  cu: { ko: "클로즈업", en: "close-up", view: 0.42, drop: -0.03 },
  mcu: { ko: "미디엄 클로즈업", en: "medium close-up", view: 0.7, drop: 0.1 },
  ms: { ko: "미디엄 샷", en: "medium shot", view: 1.1, drop: 0.28 },
  mls: { ko: "니 샷", en: "medium long shot", view: 1.6, drop: 0.5 },
  ls: { ko: "풀 샷", en: "full shot", view: 2.3, drop: 0.72 },
  els: { ko: "롱 샷", en: "wide shot", view: 4.4, drop: 0.6 },
};

export const HEIGHTS = ["ground", "low", "eye", "high", "top"] as const;
export type Height = (typeof HEIGHTS)[number];
export const HEIGHT: Readonly<Record<Height, { ko: string; en: string }>> = {
  ground: { ko: "바닥 높이", en: "from floor level" },
  low: { ko: "로 앵글", en: "from a low angle" },
  eye: { ko: "눈높이", en: "at eye level" },
  high: { ko: "하이 앵글", en: "from a high angle" },
  top: { ko: "부감", en: "from overhead" },
};

export const SIDES = ["front", "three_quarter", "profile", "rear_three_quarter", "back"] as const;
export type Side = (typeof SIDES)[number];
export const SIDE: Readonly<Record<Side, { ko: string; en: string; degrees: number }>> = {
  front: { ko: "정면", en: "from the front", degrees: 0 },
  three_quarter: { ko: "비스듬한 정면", en: "from a front three-quarter angle", degrees: 45 },
  profile: { ko: "옆모습", en: "in profile", degrees: 90 },
  rear_three_quarter: { ko: "비스듬한 뒤", en: "from a rear three-quarter angle", degrees: 135 },
  back: { ko: "뒷모습", en: "from behind", degrees: 180 },
};

export type Framing = {
  /** The head's place in the frame, 0 to 1 from the left and the top. Undefined behind the camera. */
  at?: [number, number];
  inFrame: boolean;
  view: number;
  size: Size;
  height: Height;
  side: Side;
  /** Signed angle from the way the person faces to the camera, degrees. Positive is their left. */
  angle: number;
  distance: number;
};

const sizeOf = (view: number): Size => {
  const near = [...SIZES].sort((a, b) => Math.abs(Math.log(view / SIZE[a].view)) - Math.abs(Math.log(view / SIZE[b].view)));
  return near[0];
};

/** A face from hairline to chin, in metres. */
const FACE = 0.19;
/** The face height, in pixels of the finished frame, that the video model needs. In three H3 clips of `eval-k1-high` (seed 0, by eye) A's face is smeared up to about 45 pixels and holds from about 50. */
export const SMEARED_FACE = 48;
export const facePixels = ({ view }: Pick<Framing, "view">) => (FACE / view) * FRAME_SIZE[1];

const heightOf = (camera: number, person: PersonAt): Height => {
  const over = camera - (person.head[1] + 0.07);
  if (camera - person.root[1] < 0.5) return "ground";
  if (over < -0.3) return "low";
  if (over <= 0.3) return "eye";
  return over <= 1.3 ? "high" : "top";
};

const sideOf = (angle: number): Side => {
  const turn = Math.abs(angle);
  return turn <= 25 ? "front" : turn <= 67 ? "three_quarter" : turn <= 113 ? "profile" : turn <= 155 ? "rear_three_quarter" : "back";
};

export const wrapDegrees = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

export const framingOf = (camera: ResolvedCameraFrame, person: PersonAt, [width, height]: readonly [number, number] = FRAME_SIZE): Framing => {
  const { K } = camera.intrinsics;
  const seen = projectPoint(person.head, K, camera.c2w);
  const dx = camera.position[0] - person.head[0];
  const dz = camera.position[2] - person.head[2];
  const distance = Math.hypot(dx, camera.position[1] - person.head[1], dz);
  const view = (height / K[1][1]) * (seen?.[2] ?? distance);
  const angle = wrapDegrees((Math.atan2(dx, dz) - person.heading) * (180 / Math.PI));
  const at: [number, number] | undefined = seen && [seen[0] / width, seen[1] / height];
  return {
    ...(at ? { at } : {}), inFrame: Boolean(at && at[0] > 0 && at[0] < 1 && at[1] > 0 && at[1] < 1), view, size: sizeOf(view),
    height: heightOf(camera.position[1], person), side: sideOf(angle), angle, distance,
  };
};

/** The selected take's intent at the first, middle and last frame, with everyone's framing in each. */
export type ShotStills = { frame: number; seconds: number; camera: ResolvedCameraFrame; people: { person: PersonAt; framing: Framing }[] }[];

export const stillFrames = (stage: ActorStage, count = 3): number[] => {
  const last = stage.shot.time.durationFrames - 1;
  return Array.from({ length: count }, (_, index) => Math.round((last * index) / Math.max(1, count - 1)));
};

export const shotStills = (stage: ActorStage, frames: readonly number[] = stillFrames(stage)): ShotStills => {
  const take = selectedTake(stage.shot);
  if (!take) return [];
  const cameras = resolveCameraTakeFrames(take, stage.shot, { frames, imageSize: FRAME_SIZE, layers: "intent" });
  return cameras.map((camera) => ({
    frame: camera.frame, seconds: camera.frame / stage.shot.time.fps, camera,
    people: actorsOf(stage).map((actor) => {
      const person = personAt(stage, actor, camera.frame);
      return { person, framing: framingOf(camera, person) };
    }),
  }));
};

export const MOVES = ["hold", "pan", "push", "pull", "track", "arc", "rise", "drop", "slide", "dolly_zoom"] as const;
export type Move = (typeof MOVES)[number];
export const MOVE: Readonly<Record<Move, { ko: string; en: string }>> = {
  hold: { ko: "고정", en: "holds still" },
  pan: { ko: "제자리 팬", en: "stays in place and turns" },
  push: { ko: "푸시 인", en: "pushes in" },
  pull: { ko: "풀 아웃", en: "pulls back" },
  track: { ko: "따라가기", en: "travels with them" },
  arc: { ko: "아크", en: "arcs around them" },
  rise: { ko: "위로", en: "rises" },
  drop: { ko: "아래로", en: "sinks" },
  slide: { ko: "옆으로 밀기", en: "slides sideways" },
  dolly_zoom: { ko: "돌리 줌", en: "moves and zooms against itself, so the background stretches" },
};

export type ShotReading = {
  /** The person the shot is on: seen largest over the stills. Undefined when nobody is in frame. */
  on?: PersonAt;
  first?: Framing;
  last?: Framing;
  move: Move;
  /** Metres for a travel, degrees for a turn. */
  amount: number;
  lensMm: [number, number];
};

const round = (value: number, step: number) => Math.round(value / step) * step;

export const readShot = (stage: ActorStage): ShotReading | undefined => {
  const stills = shotStills(stage);
  if (stills.length === 0) return undefined;
  const [start, end] = [stills[0], stills[stills.length - 1]];
  const actors = start.people.map((_, index) => {
    const seen = stills.map((still) => still.people[index]).filter(({ framing }) => framing.inFrame);
    return { index, weight: seen.reduce((sum, { framing }) => sum + 1 / framing.view, 0) };
  }).filter(({ weight }) => weight > 0).sort((a, b) => b.weight - a.weight);
  const lead = actors[0]?.index;
  const a = start.camera;
  const b = end.camera;
  const lensMm: [number, number] = [a.focalLengthMm, b.focalLengthMm];
  const travel = Math.hypot(b.position[0] - a.position[0], b.position[1] - a.position[1], b.position[2] - a.position[2]);
  const axis = (camera: ResolvedCameraFrame) => [camera.c2w[0][2], camera.c2w[1][2], camera.c2w[2][2]];
  const [za, zb] = [axis(a), axis(b)];
  const turn = Math.acos(Math.min(1, za[0] * zb[0] + za[1] * zb[1] + za[2] * zb[2])) * (180 / Math.PI);
  const base = { lensMm, ...(lead === undefined ? {} : { on: start.people[lead].person, first: start.people[lead].framing, last: end.people[lead].framing }) };
  if (travel < 0.12) return turn < 4 ? { ...base, move: "hold", amount: 0 } : { ...base, move: "pan", amount: round(turn, 5) };
  const metres = round(travel, 0.1);
  const lift = b.position[1] - a.position[1];
  if (lead === undefined) return Math.abs(lift) > travel * 0.7 ? { ...base, move: lift > 0 ? "rise" : "drop", amount: metres } : { ...base, move: "slide", amount: metres };
  const [pa, pb] = [start.people[lead], end.people[lead]];
  const walked = Math.hypot(pb.person.root[0] - pa.person.root[0], pb.person.root[2] - pa.person.root[2]);
  const offset = Math.hypot(
    b.position[0] - pb.person.root[0] - (a.position[0] - pa.person.root[0]), b.position[2] - pb.person.root[2] - (a.position[2] - pa.person.root[2]),
  );
  const closer = pb.framing.distance / pa.framing.distance;
  const zoomed = lensMm[1] / lensMm[0];
  const around = (person: PersonAt, camera: ResolvedCameraFrame) => Math.atan2(camera.position[0] - person.head[0], camera.position[2] - person.head[2]) * (180 / Math.PI);
  const swept = Math.abs(wrapDegrees(around(pb.person, b) - around(pa.person, a)));
  if (walked > 0.5 && offset < walked * 0.4) return { ...base, move: "track", amount: metres };
  if (Math.abs(Math.log(closer)) > 0.12 && Math.abs(Math.log(closer) - Math.log(zoomed)) < 0.12) return { ...base, move: "dolly_zoom", amount: metres };
  if (Math.abs(lift) > travel * 0.7) return { ...base, move: lift > 0 ? "rise" : "drop", amount: metres };
  // An arc turns to keep the person; a slide keeps its aim and lets them pass.
  if (swept > 14 && turn > swept * 0.4 && closer > 0.7 && closer < 1.4) return { ...base, move: "arc", amount: round(swept, 5) };
  if (closer < 0.94) return { ...base, move: "push", amount: metres };
  if (closer > 1.06) return { ...base, move: "pull", amount: metres };
  return { ...base, move: "slide", amount: metres };
};

const measured = (move: Move, amount: number) => (move === "hold" ? "" : move === "pan" || move === "arc" ? `${amount.toFixed(0)}°` : `${amount.toFixed(1)} m`);

/** The camera in one sentence per language. The director's shot and a proposal are written by the same function. */
export const shotSentence = (reading: ShotReading): { ko: string; en: string } => {
  const { on, first, last, move, amount, lensMm } = reading;
  const [a, b] = [round(lensMm[0], 1), round(lensMm[1], 1)];
  const lens = a === b ? `${a} mm` : `${a}→${b} mm`;
  const by = measured(move, amount);
  const movedKo = by ? `${MOVE[move].ko} ${by}` : MOVE[move].ko;
  const movedEn = by ? `${MOVE[move].en} ${by}` : MOVE[move].en;
  if (!on || !first || !last) return { ko: `사람이 화면에 없음 · ${movedKo} · ${lens}`, en: `No person in frame; the camera ${movedEn}, ${lens}` };
  const sizesKo = first.size === last.size ? SIZE[first.size].ko : `${SIZE[first.size].ko}→${SIZE[last.size].ko}`;
  const sizesEn = first.size === last.size ? SIZE[first.size].en : `${SIZE[first.size].en} to ${SIZE[last.size].en}`;
  return {
    ko: `${on.name} ${sizesKo} · ${SIDE[first.side].ko} · ${HEIGHT[first.height].ko} · ${movedKo} · ${lens}`,
    en: `${sizesEn} of ${on.name} ${SIDE[first.side].en}, ${HEIGHT[first.height].en}; the camera ${movedEn}, ${lens}`,
  };
};
