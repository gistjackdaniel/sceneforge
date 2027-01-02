/**
 * The people of the production room. The user is the director: direction, directional writing and editing are theirs, and
 * nothing else is asked of them. The reference team builds what the video model must follow and speaks for it, the shot
 * team makes the picture. A member speaks only for what it owns.
 */
export const REFERENCE_MEMBERS = ["previs", "storyboard", "voice", "acting", "animation"] as const;
export const SHOT_MEMBERS = ["effects", "comp", "grade", "cleanup", "upscale", "master"] as const;
export const MEMBERS = [...REFERENCE_MEMBERS, ...SHOT_MEMBERS] as const;
export type ReferenceMember = (typeof REFERENCE_MEMBERS)[number];
export type ShotMember = (typeof SHOT_MEMBERS)[number];
export type MemberId = (typeof MEMBERS)[number];
export type TeamId = "reference" | "shot";

export const TEAM_LABEL: Readonly<Record<TeamId, string>> = { reference: "GEN Reference Team", shot: "AI Shot Generation Team" };

/** `owns` goes into the member's own instructions, so it is written for the model. */
export const ROSTER: Readonly<Record<MemberId, { team: TeamId; label: string; en: string; short: string; owns: string }>> = {
  previs: { team: "reference", label: "프리비즈", en: "Previs", short: "PV", owns: "the camera path, lens, framing and blocking of the 3D proxy" },
  storyboard: { team: "reference", label: "스토리보드", en: "Storyboard", short: "SB", owns: "what the shot tells, its beats in order, and what the audience knows at each second" },
  voice: { team: "reference", label: "보이스 레코딩", en: "Voice recording", short: "VO", owns: "spoken lines, breath, silence and when each is heard" },
  acting: { team: "reference", label: "레퍼런스 액팅", en: "Reference acting", short: "AC", owns: "faces, gaze, gesture and what each person hides" },
  animation: { team: "reference", label: "애니메이션", en: "Animation", short: "AN", owns: "how each body moves, when each action starts and ends, weight and contact" },
  effects: { team: "shot", label: "이펙트", en: "Effects", short: "FX", owns: "air, particles, weather, water, cloth and practical light events inside the scene" },
  comp: { team: "shot", label: "컴프", en: "Comp", short: "CP", owns: "depth layers, foreground, reflections, focus and how people sit in the place" },
  grade: { team: "shot", label: "컬러 그레이딩", en: "Colour grading", short: "CG", owns: "light colour, contrast, palette and which part of the frame stays dark" },
  cleanup: { team: "shot", label: "클린업", en: "Cleanup", short: "CU", owns: "what will flicker, morph or fight the proxy, and what the last review found" },
  upscale: { team: "shot", label: "업스케일", en: "Upscale", short: "UP", owns: "which detail survives at the size a face or object has in this frame" },
  master: { team: "shot", label: "마스터링", en: "Mastering", short: "MA", owns: "the sound bed, loudness and delivery" },
};

/** The shot team's members who bring ideas, and what kind. The others test them. */
export const PITCHERS = ["effects", "comp", "grade", "master"] as const satisfies readonly ShotMember[];
export type Pitcher = (typeof PITCHERS)[number];
export const TESTERS = ["cleanup", "upscale"] as const satisfies readonly ShotMember[];

export const teamOf = (member: MemberId): TeamId => ROSTER[member].team;
