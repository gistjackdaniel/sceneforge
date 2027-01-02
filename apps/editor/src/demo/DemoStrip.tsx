import { activeCrewDemo, crewDemoUrl } from "./crewDemo";
import { tr } from "../domain/language";

/** Says what the demo is and what it is not, above the room. */
export const DemoStrip = () => {
  const demo = activeCrewDemo();
  if (!demo) return null;
  return <div className="crew-demo" role="note">
    <p><strong>{tr("데모.", "Demo.")}</strong> {demo.from === "start"
      ? tr("2026년 12월 25일에 실제로 한 회의와 컷을 그때 기록으로 다시 보여 줍니다. AI를 부르지 않으니, 글을 고쳐도 팀의 말은 그대로입니다.",
        "A meeting and a cut really made on 25 December 2026, played back from their record. No AI is called, so the crew says the same things even if you change the writing.")
      : tr("2026년 12월 25일에 만든 다섯 번째 컷입니다. 회의, 프롬프트, 컷, 마스터가 그때 기록 그대로입니다.",
        "The fifth cut, made on 25 December 2026. The meeting, the prompt, the cut and the master are the ones recorded then.")}
      {demo.lang === "en" && " The crew spoke Korean; this is a translation. The line “늦었네” (“You're late”) stays Korean, as in the cut."}</p>
    {/* Plain links: the demo keeps nothing, so opening it again starts it over. */}
    <span>
      <a href={crewDemoUrl({ ...demo, from: demo.from === "start" ? "finished" : "start" })}>{demo.from === "start" ? tr("결과부터 보기", "See the result first") : tr("처음부터 해 보기", "Try it from the start")}</a>
      <a href={crewDemoUrl({ ...demo, lang: demo.lang === "en" ? "ko" : "en" })} lang={demo.lang === "en" ? "ko" : "en"}>{demo.lang === "en" ? "한국어" : "English"}</a>
      {import.meta.env.VITE_DEMO_SITE && <a href={tr("../ko.html", "../")}>{tr("수정 데모 보기", "See the edit demo")}</a>}
    </span>
  </div>;
};
