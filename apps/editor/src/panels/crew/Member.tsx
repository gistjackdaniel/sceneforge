import { ROSTER, teamOf, type MemberId } from "../../domain/crew/roster";

/** A member's badge. The two teams differ by colour, so a glance at a thread shows who is talking to whom. */
export const Badge = ({ member }: { member: MemberId | "director" }) => member === "director"
  ? <span className="crew-badge" data-team="director" aria-hidden="true">감독</span>
  : <span className="crew-badge" data-team={teamOf(member)} title={ROSTER[member].label} aria-hidden="true">{ROSTER[member].short}</span>;

export const Badges = ({ members }: { members: readonly MemberId[] }) => <span className="crew-badges" title={members.map((member) => ROSTER[member].label).join(", ")}>
  {members.map((member) => <Badge key={member} member={member} />)}
</span>;
