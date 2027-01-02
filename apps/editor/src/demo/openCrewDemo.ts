import { serveLabFilesFrom } from "../app/labFiles";
import { masters } from "../app/crewMemory";
import { renderShotsWith } from "../application/services/runShotRender";
import { receiptOf } from "../domain/crew/lostCuts";
import { readIn, tr } from "../domain/language";
import { h3ClipUri, h3MasterUri, h3ProxyUri } from "../domain/render/h3LabJob";
import type { Shot } from "../domain/shot";
import { CREW_KEY, EDITOR_STATE_KEY } from "../app/storageKeys";
import { CREW_DEMO_FILES, crewDemoPackSchema, setActiveCrewDemo, type CrewDemo, type CrewDemoPack } from "./crewDemo";
import { inEnglish, translationSchema } from "./inEnglish";
import { recordedCut } from "./recordedCut";
import { recordedLab } from "./recordedLab";
import { withoutServer } from "./withoutServer";

/** The saved project with the demo's shot in it, as the editor reads it from storage. */
export const savedProject = (pack: CrewDemoPack, shot: Shot): string => {
  const saved = JSON.parse(pack.project) as { project: string; ui: object };
  const { version, project } = JSON.parse(saved.project) as { version: number; project: { shots: Record<string, unknown> } };
  return JSON.stringify({ ui: saved.ui, project: JSON.stringify({ version, project: { ...project, shots: { ...project.shots, [shot.id]: shot } } }) });
};

/** The demo shares an origin with the person's own project. Nothing it stores or broadcasts may reach that project, or come from it. */
const keepApart = () => {
  const kept = new Map<string, string>();
  const storage: Storage = {
    get length() { return kept.size; },
    key: (index) => [...kept.keys()][index] ?? null,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => { kept.set(key, String(value)); },
    removeItem: (key) => { kept.delete(key); },
    clear: () => kept.clear(),
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  window.addEventListener("storage", (event) => event.stopImmediatePropagation(), true);
  const Shared = window.BroadcastChannel;
  const page = crypto.randomUUID();
  window.BroadcastChannel = class extends Shared {
    constructor(name: string) { super(`crew-demo:${page}:${name}`); }
  };
};

/** Puts the record in the lab's and the crew's place. Runs before the editor is drawn. */
export const openCrewDemo = async (demo: CrewDemo): Promise<void> => {
  const real = window.fetch.bind(window);
  const load = async (name: string): Promise<unknown> => (await real(`${CREW_DEMO_FILES}/${name}`)).json();
  readIn(demo.lang);
  const recorded = crewDemoPackSchema.parse(await load("pack.json"));
  const pack = demo.lang === "en" ? inEnglish(recorded, translationSchema.parse(await load("en.json"))) : recorded;
  const { job, master } = pack;
  keepApart();
  const shot = demo.from === "start" ? pack.start : { ...pack.made, renders: [receiptOf(job)] };
  window.localStorage.setItem(EDITOR_STATE_KEY, savedProject(pack, shot));
  window.localStorage.setItem(CREW_KEY, "open");
  const grade = pack.sessions.find((session) => session.kind === "grade");
  if (demo.from === "finished" && grade?.result) masters.put(job.id, { recipe: grade.result.recipe, notes: grade.result.notes, made: master });

  const files = new Map([[h3ClipUri(job.id), "clip.mp4"], [h3ProxyUri(job.id), "proxy.mp4"], [h3MasterUri(job.id, master.key), "master.mp4"]]);
  serveLabFilesFrom((uri) => (files.has(uri) ? `${CREW_DEMO_FILES}/${files.get(uri)}` : uri));
  renderShotsWith(recordedCut(pack, demo.pace));
  const answer = recordedLab(pack, demo);
  const beyond = import.meta.env.VITE_DEMO_SITE ? withoutServer(real) : real;
  window.fetch = async (input, init) => {
    const { pathname, origin } = new URL(input instanceof Request ? input.url : input, window.location.href);
    if (origin !== window.location.origin || input instanceof Request) return beyond(input, init);
    const motion = pack.motions[pathname];
    if (motion) return real(`${CREW_DEMO_FILES}/${motion}`, init);
    const said = answer({ method: init?.method ?? "GET", path: pathname, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) as unknown } : {}) });
    if (!said) return beyond(input, init);
    if (said.after) await new Promise((resolve) => setTimeout(resolve, (said.after! * 1000) / demo.pace));
    return new Response(JSON.stringify(said.body), { status: said.status, headers: { "content-type": "application/json" } });
  };
  setActiveCrewDemo(demo);
  document.documentElement.lang = demo.lang;
  document.title = `${tr("제작실 데모", "Crew room demo")} · SceneForge Editor`;
};
