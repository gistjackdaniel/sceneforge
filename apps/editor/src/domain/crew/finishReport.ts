import { z } from "zod";
import { tr } from "../language";
import type { ShotMember } from "./roster";

/** `finish.py`'s report: what each department did to the clip, measured on the clip and on the finished file. */
const work = { did: z.boolean(), why: z.string() };
const places = z.looseObject({ before: z.number(), after: z.number() });
/** `departmentOut` is the picture as that department handed it on. `after` also holds what the later ones did. */
const handed = <T extends z.ZodType>(value: T) => ({ before: value, departmentOut: value });
const picture = z.looseObject({ meanLuma: z.number(), contrast: z.number(), saturation: z.number() });
const loudness = z.looseObject({ lufs: z.number().nullable(), truePeakDb: z.number().nullable() });
export const finishReportSchema = z.looseObject({
  schema: z.literal("sceneforge-finish-v1"),
  departments: z.object({
    clean: z.looseObject({ ...work, flickerPercent: z.looseObject(handed(z.number())) }),
    comp: z.looseObject({
      ...work, cornerStops: places.optional(), halation: z.looseObject({ redness: places.optional() }).optional(),
      grain: z.looseObject({ added: z.number(), keptByEncoder: z.number() }).optional(),
    }),
    grade: z.looseObject({ ...work, ...handed(picture) }),
    upscale: z.looseObject({ ...work, from: z.tuple([z.number(), z.number()]), to: z.tuple([z.number(), z.number()]) }),
    master: z.looseObject({ ...work, loudness: z.looseObject({ ...work, before: loudness.optional(), after: loudness.optional() }) }),
  }),
});
export type FinishReport = z.infer<typeof finishReportSchema>;

const n = (value: number, places = 1) => value.toFixed(places);
const level = (value: number | null | undefined) => (value === null || value === undefined ? tr("무음", "silence") : n(value));

/** One line per department for the director, from the measured numbers. `did` false means the clip was left alone there. */
export const finishLines = ({ departments: { clean, comp, grade, upscale, master } }: FinishReport): { member: ShotMember; did: boolean; ko: string }[] => {
  const added = [
    comp.grain && tr(`그레인 ${n(comp.grain.added)} (인코딩 뒤 ${n(comp.grain.keptByEncoder)})`, `grain ${n(comp.grain.added)} (${n(comp.grain.keptByEncoder)} after encoding)`),
    comp.cornerStops && tr(`모서리 ${n(comp.cornerStops.after - comp.cornerStops.before, 2)}스톱`, `corners ${n(comp.cornerStops.after - comp.cornerStops.before, 2)} stops`),
    comp.halation && (comp.halation.redness ? tr("밝은 곳 번짐", "halation on the highlights") : tr("번질 만큼 밝은 곳이 없음", "nothing bright enough to bloom")),
  ].filter(Boolean);
  const { before, after, did: levelled } = master.loudness;
  return [
    { member: "cleanup", did: clean.did, ko: clean.did ? `${tr("깜빡임", "Flicker")} ${n(clean.flickerPercent.before, 2)}% → ${n(clean.flickerPercent.departmentOut, 2)}%` : tr(`깜빡임 ${n(clean.flickerPercent.before, 2)}%라 손대지 않음`, `Flicker is ${n(clean.flickerPercent.before, 2)}%, so left alone`) },
    { member: "grade", did: grade.did, ko: grade.did ? `${tr("밝기", "Brightness")} ${n(grade.before.meanLuma)} → ${n(grade.departmentOut.meanLuma)}, ${tr("대비", "contrast")} ${n(grade.before.contrast)} → ${n(grade.departmentOut.contrast)}, ${tr("채도", "saturation")} ${n(grade.before.saturation)} → ${n(grade.departmentOut.saturation)}` : tr("색은 그대로", "Colour unchanged") },
    { member: "comp", did: comp.did, ko: comp.did ? added.join(", ") : tr("더한 것 없음", "Nothing added") },
    { member: "upscale", did: upscale.did, ko: upscale.did ? `${upscale.from.join("×")} → ${upscale.to.join("×")}. ${tr("크기만 키우고 새 디테일은 만들지 않음", "Only larger; no new detail is made")}` : tr(`${upscale.from.join("×")} 그대로`, `Kept at ${upscale.from.join("×")}`) },
    { member: "master", did: levelled, ko: before ? `${tr("소리", "Sound")} ${level(before.lufs)} → ${level(after?.lufs)} LUFS, ${tr("최고", "peak")} ${level(after?.truePeakDb)} dBTP` : tr("소리 없는 컷", "A cut without sound") },
  ];
};
