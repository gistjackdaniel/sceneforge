import { ROSTER, type MemberId } from "../../domain/crew/roster";
import { many, tr } from "../../domain/language";
import { Badge } from "./Member";
import type { LivePrompt } from "./usePromptSheet";

const sectionName = (section: string): string => ({
  subject_definitions: tr("등장인물", "Who is in it"), summary: tr("한 줄 요약", "In one line"), retention_analysis: tr("지킬 것", "What to keep"), detailed_description: tr("시간 순서", "Second by second"),
  overall_soundscape: tr("소리", "Sound"), non_diegetic_music: tr("음악", "Music"),
} as Readonly<Record<string, string>>)[section] ?? section;
const isMember = (owner: string): owner is MemberId => owner in ROSTER;

/** The text the video model reads, each sentence beside whose it is. What the last clip did not have is marked. */
export const PromptSheetView = ({ live, compared }: { live: LivePrompt; compared: boolean }) => <div className="crew-sheet" aria-busy={live.writing}>
  {live.error ? <p className="crew-quiet">{live.error}</p> : <p className="crew-quiet" role="status">
    {compared ? live.changed ? tr(`지난 컷의 글에서 ${live.changed}문장이 달라졌습니다.`, `${many(live.changed, "sentence")} changed from the last cut's text.`) : tr("지난 컷과 같은 글입니다.", "The same text as the last cut's.") : tr(`${live.prompt.length.toLocaleString()}자. 샷이 바뀌면 바로 다시 씁니다.`, `${live.prompt.length.toLocaleString()} characters. Written again as soon as the shot changes.`)}</p>}
  {live.sections.map((section, index) => <section key={`${section.name}-${index}`}>
    <h4>{section.name ? sectionName(section.name) : tr("지난 컷에서 빠진 문장", "Sentences gone since the last cut")}</h4>
    <ul>
      {section.lines.map((line, at) => <li key={at} data-state={line.state}>{isMember(line.owner) ? <Badge member={line.owner} /> : <span className="crew-badge" data-team="house" title={tr("기본 규칙", "House rules")}>{tr("기본", "House")}</span>}<p lang="en">{line.text}</p></li>)}
      {section.gone.map((line) => <li key={line} data-state="gone"><s lang="en">{line}</s></li>)}
    </ul>
  </section>)}
</div>;
