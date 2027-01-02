import type { Fact } from "../../domain/crew/facts";
import type { Stale } from "../../domain/crew/brief";
import type { Desk } from "../../domain/crew/nextStep";
import type { Production } from "../../domain/crew/production";
import type { CrewShot } from "../../domain/crew/session";
import type { TasteEntry } from "../../domain/crew/taste";
import type { ActorStage } from "../../domain/performance/compose";
import type { ShotCommand } from "../../domain/shot";
import type { CrewSessions } from "./useCrewSessions";
import type { Orders } from "./useOrders";
import type { StagedTake } from "./useProposalViews";
import type { WorldLook } from "./useWorldLook";

/** What every desk of the room works on: the shot, the crew's sessions, and the open world. */
export type Room = {
  stage: ActorStage;
  production: Production;
  facts: readonly Fact[];
  stale: readonly Stale[];
  crew: CrewSessions;
  orders: Orders;
  world: WorldLook;
  /** The world and the people are loaded, so a picture of it shows the shot. */
  ready: boolean;
  /** An edit of the shot, undoable like any other. */
  send(command: ShotCommand): void;
  /** Changes the production from what it is when the edit is applied. */
  decide(change: (production: Production) => Production): void;
  /** The shot as the crew is shown it, with stills of the proxy taken now. */
  brief(): Promise<CrewShot>;
  say(notice: string): void;
  taste: readonly TasteEntry[];
  remember(entry: TasteEntry): void;
  /** The camera the viewport shows without it being the shot's. */
  stagedId?: string;
  onStage(take?: StagedTake): void;
  onSeek(frame: number): void;
  go(desk: Desk): void;
};
