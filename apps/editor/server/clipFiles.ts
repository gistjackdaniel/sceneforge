import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stableJson } from "../src/domain/shot/queries";
import type { FinishRecipe } from "../src/domain/crew/production";

/** Files the lab makes from a finished job when the editor asks: the proxy as a video, and finished masters of the clip. */
export type PythonRun = (python: string, args: string[], cwd: string, env?: Record<string, string>) => Promise<string>;

export const runPython: PythonRun = (python, args, cwd, env) => new Promise((settle, fail) => {
  const child = spawn(python, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, ...env, PYTHONIOENCODING: "utf-8" } });
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  child.once("error", fail);
  child.once("close", (code) => (code === 0 ? settle(Buffer.concat(out).toString("utf8")) : fail(new Error(Buffer.concat(err).toString("utf8").trim().slice(-600) || `종료 코드 ${code}`))));
});

export class ClipFiles {
  /** One run per file: a second request waits for the first. */
  private readonly making = new Map<string, Promise<string>>();

  constructor(private readonly scripts: string, private readonly python: string, private readonly run: PythonRun = runPython) {}

  private once(file: string, make: (part: string) => Promise<unknown>): Promise<string> {
    if (existsSync(file)) return Promise.resolve(file);
    const known = this.making.get(file);
    if (known) return known;
    const part = file.replace(/(\.\w+)$/, ".part$1");
    const made = make(part).then(async () => { await rename(part, file); return file; }).finally(() => { this.making.delete(file); void rm(part, { force: true }); });
    this.making.set(file, made);
    return made;
  }

  proxy(folder: string, bundle: string): Promise<string> {
    return this.once(join(folder, "proxy.mp4"), (part) => this.run(this.python, [join(this.scripts, "bundle_clip.py"), "--bundle", bundle, "--out", part], folder));
  }

  /** The clip finished with a recipe. The same clip and recipe is the same key, so it is made once. */
  async finish(folder: string, clip: string, recipe: FinishRecipe): Promise<{ key: string; report: unknown }> {
    const key = createHash("sha256").update(stableJson(recipe)).digest("hex").slice(0, 12);
    const out = join(folder, "finish", key);
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "recipe.json"), JSON.stringify(recipe, null, 1));
    const report = join(out, "report.json");
    await this.once(join(out, "master.mp4"), (part) => this.run(this.python, [join(this.scripts, "finish.py"), "--clip", clip, "--recipe", join(out, "recipe.json"), "--out", part, "--report", report], folder));
    return { key, report: JSON.parse(await readFile(report, "utf8")) as unknown };
  }

  /** `h3_prompt.py` on a shot that has no bundle yet. */
  async prompt(dir: string, request: object): Promise<unknown> {
    await mkdir(dir, { recursive: true });
    const file = join(dir, `prompt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.json`);
    await writeFile(file, JSON.stringify(request));
    try {
      return JSON.parse(await this.run(this.python, [join(this.scripts, "h3_prompt.py"), file], dir)) as unknown;
    } finally {
      await rm(file, { force: true });
    }
  }
}
