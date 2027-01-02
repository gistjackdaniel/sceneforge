import { describe, expect, it } from "vitest";
import { editAnchor, editScope } from "./editScope";
import { generateHash } from "./queries";
import { phase0Shot } from "./phase0Sample";
import type { Shot, Transform } from "./types";

type Subject = Shot["subjects"][number];

const withSubjects = (shot: Shot, subjects: (list: readonly Subject[]) => Subject[]): Shot => ({ ...shot, subjects: subjects(shot.subjects) });
const moved = (placement: Transform): Transform => ({ ...placement, position: [placement.position[0] + 0.5, placement.position[1], placement.position[2]] });

/** generateHash of the phase 0 shot from before hidden subjects and faces entered the record (2026-12-20). */
const PHASE0_HASH = "67fda3cf";

describe("editScope", () => {
  it("finds nothing to regenerate when only names changed", () => {
    const anchor = phase0Shot();
    const renamed = withSubjects(anchor, (list) => list.map((subject) => ({ ...subject, name: `${subject.name} renamed` })));
    expect(editScope(anchor, renamed)).toEqual({ kind: "none" });
  });

  it("regenerates only the moved actor, the masked way", () => {
    const anchor = phase0Shot();
    const edited = withSubjects(anchor, (list) => list.map((subject) => (subject.id === "actor-b" ? { ...subject, placement: moved(subject.placement) } : subject)));
    expect(editScope(anchor, edited)).toEqual({ kind: "local", path: "masked", edited: [{ subjectId: "actor-b", name: "B", change: "changed" }] });
  });

  it("takes a hidden subject as removed and a shown one as added, which goes the paste way", () => {
    const anchor = phase0Shot();
    const hidden = withSubjects(anchor, (list) => list.map((subject) => (subject.id === "object-cup" ? { ...subject, visible: false } : subject)));
    expect(editScope(anchor, hidden)).toEqual({ kind: "local", path: "masked", edited: [{ subjectId: "object-cup", name: "컵", change: "removed" }] });
    expect(editScope(hidden, anchor)).toEqual({ kind: "local", path: "paste", edited: [{ subjectId: "object-cup", name: "컵", change: "added" }] });
  });

  it("counts a face track change as the actor's, though the bundle renders faces neutral", () => {
    const anchor = phase0Shot();
    const smiling = withSubjects(anchor, (list) => list.map((subject) => (subject.id === "actor-a" && subject.kind !== "light"
      ? { ...subject, face: { fps: 16, startFrame: 16, channels: ["mouthSmileLeft"], samples: [[0], [1], [0]] } }
      : subject)));
    expect(editScope(anchor, smiling)).toEqual({ kind: "local", path: "masked", edited: [{ subjectId: "actor-a", name: "A", change: "changed" }] });
  });

  it("refuses a local edit when the camera, the world or the clock changed", () => {
    const anchor = phase0Shot();
    const lens = { ...anchor, camera: { ...anchor.camera, lens: { ...anchor.camera.lens, focalLengthMm: anchor.camera.lens.focalLengthMm + 15 } } } as Shot;
    const longer = { ...anchor, time: { ...anchor.time, durationFrames: anchor.time.durationFrames + 16 } };
    const world = { ...anchor, environment: { worldId: "another-world" } } as Shot;
    expect(editScope(anchor, lens)).toMatchObject({ kind: "whole", reason: expect.stringContaining("카메라") });
    expect(editScope(anchor, longer)).toMatchObject({ kind: "whole", reason: expect.stringContaining("길이") });
    expect(editScope(anchor, world)).toMatchObject({ kind: "whole", reason: expect.stringContaining("월드") });
  });

  it("refuses an anchor of another shot", () => {
    const anchor = phase0Shot();
    expect(editScope(anchor, { ...anchor, id: "another-shot" as Shot["id"] })).toMatchObject({ kind: "whole" });
  });
});

describe("editAnchor", () => {
  const render = (shot: Shot, jobId: string, generateHash: string, status: Shot["renders"][number]["status"] = "succeeded") => ({
    id: `render-${jobId}`, jobId, connectorId: "h3-lab", modelVersion: "minimax-h3-ref2va/R2g5pf", generateHash, status,
    artifactUri: status === "succeeded" ? `/api/h3/jobs/${jobId}/clip.mp4` : undefined, recordedAt: "2026-12-20T00:00:00.000Z", message: "",
  });

  it("offers the latest succeeded lab clip once the shot changed since it", () => {
    const shot = phase0Shot();
    const now = generateHash(shot);
    expect(editAnchor({ ...shot, renders: [render(shot, "h3-old", "before"), render(shot, "h3-failed", "x", "failed")] })?.jobId).toBe("h3-old");
    expect(editAnchor({ ...shot, renders: [render(shot, "h3-old", "before"), render(shot, "h3-new", now)] })).toBeUndefined();
    expect(editAnchor(shot)).toBeUndefined();
  });
});

describe("generateHash and what the prompt and bundle read", () => {
  it("changes when a subject is hidden or an actor's face track changes, and offers the edit then", () => {
    const shot = phase0Shot();
    const before = generateHash(shot);
    const hidden = withSubjects(shot, (list) => list.map((subject) => (subject.id === "object-cup" ? { ...subject, visible: false } : subject)));
    const smiling = withSubjects(shot, (list) => list.map((subject) => (subject.id === "actor-a" && subject.kind !== "light"
      ? { ...subject, face: { fps: 16, startFrame: 16, channels: ["mouthSmileLeft"], samples: [[0], [1], [0]] } }
      : subject)));
    expect(generateHash(hidden)).not.toBe(before);
    expect(generateHash(smiling)).not.toBe(before);
    const approved = { id: "render-h3-a", jobId: "h3-a", connectorId: "h3-lab", modelVersion: "m", generateHash: before, status: "succeeded" as const,
      artifactUri: "/api/h3/jobs/h3-a/clip.mp4", recordedAt: "2026-12-20T00:00:00.000Z", message: "" };
    expect(editAnchor({ ...hidden, renders: [approved] })?.jobId).toBe("h3-a");
  });

  it("keeps the hash of a shot whose subjects all show and have no face", () => {
    // The phase 0 hash before faces and hiding entered the record. Old receipts of such shots stay current.
    expect(generateHash(phase0Shot())).toBe(PHASE0_HASH);
  });
});
