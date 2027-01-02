import { H3_PROMPT_ENDPOINT } from "../domain/render/h3LabJob";
import { tr } from "../domain/language";
import { CREW_DEMO_FILES } from "./crewDemo";

/** Python for the browser. It runs the prompt writer the editor's server and the generator run. */
const PYODIDE = "https://cdn.jsdelivr.net/npm/pyodide@314.0.8/";
type Python = { FS: { writeFile(path: string, text: string): void }; runPython(code: string): (asked: string) => string };

const promptWriter = async (fetchFile: typeof fetch): Promise<(asked: object) => string> => {
  const [{ loadPyodide }, { default: source }, sent] = await Promise.all([
    import(/* @vite-ignore */ `${PYODIDE}pyodide.mjs`) as Promise<{ loadPyodide(options: { indexURL: string }): Promise<Python> }>,
    import("../../scripts/h3_prompt.py?raw"),
    fetchFile(`${CREW_DEMO_FILES}/cast.json`).then((answer) => answer.json() as Promise<object>),
  ]);
  const python = await loadPyodide({ indexURL: PYODIDE });
  python.FS.writeFile("/tmp/h3_prompt.py", source);
  const write = python.runPython("import json, sys\nsys.path.insert(0, '/tmp')\nimport h3_prompt\nlambda asked: json.dumps(h3_prompt.sheet(json.loads(asked)))");
  return (asked) => write(JSON.stringify({ ...sent, ...asked }));
};

const reply = (status: number, body: string) => new Response(body, { status, headers: { "content-type": "application/json" } });

/**
 * What the editor's server would answer, on a host that only serves files. Files the shot names from the root are read
 * from the folder the site is in, the prompt is written in the page, and everything else says that it needs the editor.
 */
export const withoutServer = (real: typeof fetch): typeof fetch => {
  const home = new URL(import.meta.env.BASE_URL, window.location.href);
  let writer: ReturnType<typeof promptWriter> | undefined;
  return async (input, init) => {
    const asked = new URL(input instanceof Request ? input.url : input, window.location.href);
    // A blob has the page's origin and no place in it.
    if (asked.origin !== home.origin || asked.protocol === "blob:") return real(input, init);
    if (asked.pathname === H3_PROMPT_ENDPOINT && typeof init?.body === "string") {
      try {
        const write = await (writer ??= promptWriter(real));
        init.signal?.throwIfAborted();
        return reply(200, write(JSON.parse(init.body) as object));
      } catch (error) {
        if (init.signal?.aborted) throw error;
        writer = undefined;
        return reply(503, JSON.stringify({ error: tr("프롬프트를 쓰는 파이썬을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 여세요.", "Python, which writes the prompt, did not load. Check the connection and open the demo again.") }));
      }
    }
    if (asked.pathname.startsWith("/api/")) return reply(503, JSON.stringify({ error: tr("이 데모 사이트에서는 쓸 수 없습니다. 에디터를 직접 켜면 됩니다.", "This demo site cannot do that. The editor can, when you run it yourself.") }));
    if (asked.pathname.startsWith(home.pathname)) return real(input, init);
    const here = new URL(asked.pathname.slice(1), home);
    return input instanceof Request ? real(new Request(here, input)) : real(here, init);
  };
};
