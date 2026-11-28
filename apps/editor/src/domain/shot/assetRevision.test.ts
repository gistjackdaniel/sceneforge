import { describe, expect, it } from "vitest";
import { mergeShotSubjects } from "../project/sceneLink";
import { createPhase1DemoShot, PHASE1_WORLD_ID } from "../sceneAuthoring/phase1Demo";
import { PHASE1_CLASSROOM_WORLD, registerShotWorld } from "../worlds/importedShotWorld";
import { migrateWorldToSceneState } from "../worlds/migrateInstances";
import { importedActorUri } from "../worlds/photoActor";
import { applyShotCommand, reviseSubjectAsset } from ".";
import type { PosedSubject, Shot } from "./types";

const at = "2026-11-28T00:00:00.000Z";
const photo = importedActorUri("a".repeat(64));
const smplx = importedActorUri("b".repeat(64));

const withPhotoActor = (): { shot: Shot; actor: PosedSubject } => {
  const base = createPhase1DemoShot(at);
  const added = applyShotCommand(base, { type: "ADD_SUBJECT", shotId: base.id, draft: { kind: "human", name: "photo", fileUri: photo } }, at);
  if (!added.ok) throw new Error(added.reason);
  const actor = added.shot.subjects.find((subject) => subject.uri === photo);
  if (!actor || actor.kind === "light") throw new Error("The photo actor was not added.");
  return { shot: added.shot, actor };
};

describe("a revised subject asset", () => {
  it("swaps the actor's model under the same instance, and undo brings the photo model back", () => {
    const { shot, actor } = withPhotoActor();
    const revised = reviseSubjectAsset(actor, smplx);
    const swapped = applyShotCommand(shot, { type: "REPLACE_SUBJECT", shotId: shot.id, subject: revised }, at);
    if (!swapped.ok || !swapped.inverse) throw new Error("The swap was not undoable.");

    const after = swapped.shot.subjects.find((subject) => subject.id === actor.id) as PosedSubject;
    expect([after.uri, after.instanceId, after.assetId]).toEqual([smplx, actor.instanceId, actor.assetId]);
    expect(after.assetRef?.assetId).toBe(actor.assetRef?.assetId);
    expect(after.assetRef?.revisionId).not.toBe(actor.assetRef?.revisionId);

    const undone = applyShotCommand(swapped.shot, swapped.inverse, at);
    if (!undone.ok) throw new Error(undone.reason);
    expect(undone.shot.subjects.find((subject) => subject.id === actor.id)).toEqual(actor);
  });

  it("is recorded as a second revision of the same world asset", () => {
    const { shot, actor } = withPhotoActor();
    const swapped = applyShotCommand(shot, { type: "REPLACE_SUBJECT", shotId: shot.id, subject: reviseSubjectAsset(actor, smplx) }, at);
    if (!swapped.ok) throw new Error(swapped.reason);
    const world = migrateWorldToSceneState(registerShotWorld(PHASE1_WORLD_ID, PHASE1_CLASSROOM_WORLD, at));
    const scene = mergeShotSubjects(mergeShotSubjects(world, [shot], at), [swapped.shot], at);
    const asset = scene.assets[actor.assetRef!.assetId];
    expect(asset.revisionIds.map((id) => scene.revisions[id].uri)).toEqual([photo, smplx]);
  });
});
