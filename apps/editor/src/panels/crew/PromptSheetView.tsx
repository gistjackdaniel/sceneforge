import { ROSTER, type MemberId } from "../../domain/crew/roster";
import { Badge } from "./Member";
import type { LivePrompt } from "./usePromptSheet";

const SECTION_KO: Readonly<Record<string, string>> = {
  subject_definitions: "등장인물", summary: "한 줄 요약", retention_analysis: "지킬 것", detailed_description: "시간 순서", overall_soundscape: "소리", non_diegetic_music: "음악",
};
const isMember = (owner: string): owner is MemberId => owner in ROSTER;

/** The text the video model reads, each sentence beside whose it is. What the last clip did not have is marked. */
export const PromptSheetView = ({ live, compared }: { live: LivePrompt; compared: boolean }) => <div className="crew-sheet" aria-busy={live.writing}>
  {live.error ? <p className="crew-quiet">{live.error}</p> : <p className="crew-quiet" role="status">
    {compared ? live.changed ? `지난 컷의 글에서 ${live.changed}문장이 달라졌습니다.` : "지난 컷과 같은 글입니다." : `${live.prompt.length.toLocaleString()}자. 샷이 바뀌면 바로 다시 씁니다.`}</p>}
  {live.sections.map((section, index) => <section key={`${section.name}-${index}`}>
    <h4>{section.name ? SECTION_KO[section.name] ?? section.name : "지난 컷에서 빠진 문장"}</h4>
    <ul>
      {section.lines.map((line, at) => <li key={at} data-state={line.state}>{isMember(line.owner) ? <Badge member={line.owner} /> : <span className="crew-badge" data-team="house" title="기본 규칙">기본</span>}<p lang="en">{line.text}</p></li>)}
      {section.gone.map((line) => <li key={line} data-state="gone"><s lang="en">{line}</s></li>)}
    </ul>
  </section>)}
</div>;
