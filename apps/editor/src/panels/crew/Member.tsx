import { ROSTER, teamOf, type MemberId } from "../../domain/crew/roster";
import { tr } from "../../domain/language";

export const memberName = (member: MemberId | "director"): string => (member === "director" ? tr("감독", "Director") : tr(ROSTER[member].label, ROSTER[member].en));

/** A member's badge. The two teams differ by colour, so a glance at a thread shows who is talking to whom. */
export const Badge = ({ member }: { member: MemberId | "director" }) => member === "director"
  ? <span className="crew-badge" data-team="director" aria-hidden="true">{tr("감독", "You")}</span>
  : <span className="crew-badge" data-team={teamOf(member)} title={memberName(member)} aria-hidden="true">{ROSTER[member].short}</span>;

export const Badges = ({ members }: { members: readonly MemberId[] }) => <span className="crew-badges" title={members.map(memberName).join(", ")}>
  {members.map((member) => <Badge key={member} member={member} />)}
</span>;
