import { useEffect, useMemo, useState } from "react";
import { capital, tr } from "../../domain/language";
import { readShot, shotSentence, stillFrames } from "../../domain/crew/framing";
import type { ShotProposal } from "../../domain/crew/session";
import { solveIdea } from "../../domain/crew/shotIdea";
import type { ActorStage } from "../../domain/performance/compose";
import { applyShotCommand, resolveCameraTakeFrames, selectedTake, type ShotCommand } from "../../domain/shot";
import { handheldSeed } from "../../domain/shot/handheld";
import { stableJson } from "../../domain/shot/queries";
import type { WorldLook } from "./useWorldLook";

export type TakeCommand = Extract<ShotCommand, { type: "COMMIT_CAMERA_TAKE" }>;
/** A camera the shot does not have yet. The viewport shows it without writing it. */
export type StagedTake = { id: string; command: TakeCommand };
export type ProposalView = { staged: StagedTake; /** The camera as it came out in this world, read back from it. */ sentence: string; changed: string[]; stills: string[] };

export const THUMB = [420, 240] as const;

/** The thumbnails of a camera at the start, middle and end of the shot. */
export const viewsOf = (stage: ActorStage, size: readonly [number, number]) => {
  const take = selectedTake(stage.shot);
  return take ? resolveCameraTakeFrames(take, stage.shot, { frames: stillFrames(stage), imageSize: [size[0], size[1]], layers: "intent" }) : [];
};

/** What a proposal is made from. Text on the shot does not move a camera, so it does not redo the stills. */
const sceneKey = ({ shot }: ActorStage) => stableJson([shot.time, shot.environment, shot.headRevisionId, shot.subjects]);

/**
 * Sets each proposal in the open world and photographs it there. When the proxy changes, the same words are set again
 * around where people are now.
 */
export function useProposalViews({ stage, proposals, world, ready }: { stage: ActorStage; proposals: readonly ShotProposal[] | undefined; world: WorldLook; ready: boolean }) {
  const [views, setViews] = useState<ReadonlyMap<string, ProposalView | { failed: string }>>(() => new Map());
  const scene = useMemo(() => sceneKey(stage), [stage]);
  const { look, clear } = world;
  useEffect(() => {
    if (!proposals || !ready) return;
    let live = true;
    setViews(new Map());
    const set = async () => {
      for (const proposal of proposals) {
        let view: ProposalView | { failed: string };
        try {
          const { keys, changed } = solveIdea(stage, proposal.idea, clear);
          const { hands } = proposal.idea;
          const command: TakeCommand = {
            type: "COMMIT_CAMERA_TAKE", shotId: stage.shot.id, source: "manual", name: proposal.title, keys,
            ...(hands === "off" ? {} : { handheld: { kind: "procedural" as const, profile: hands, seed: handheldSeed(proposal.title), gain: 1 } }),
          };
          const edit = applyShotCommand(stage.shot, command);
          if (!edit.ok) throw new Error(edit.reason);
          const there = { ...stage, shot: edit.shot };
          const reading = readShot(there);
          const seen = reading && shotSentence(reading);
          view = { staged: { id: proposal.id, command }, changed, sentence: seen ? tr(seen.ko, capital(seen.en)) : "", stills: await look(viewsOf(there, THUMB), THUMB) };
        } catch (error) {
          view = { failed: error instanceof Error ? error.message : tr("월드에 세우지 못했습니다.", "It could not be set in the world.") };
        }
        if (!live) return;
        setViews((known) => new Map(known).set(proposal.id, view));
      }
    };
    void set();
    return () => { live = false; };
    // The stage object changes with every edit of the shot; the scene key says when a camera has to move.
  }, [proposals, scene, ready, look, clear]);
  return views;
}
