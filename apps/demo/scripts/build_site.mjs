// Puts the two demos into one folder, as GitHub Pages serves it: the edit demo at the root, the crew room in crew-room/.
// node apps/demo/scripts/build_site.mjs [OUT_DIR]   (after `npm ci` in apps/editor; OUT_DIR is emptied first)
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const out = resolve(process.argv[2] ?? join(repo, "apps/demo/dist"));
rmSync(out, { recursive: true, force: true });
cpSync(join(repo, "apps/demo/public"), out, { recursive: true });
for (const [film, name] of [["crew-room-demo-en.mp4", "crew-room-en.mp4"], ["crew-room-demo.mp4", "crew-room-ko.mp4"], ["first-shot-en.mp4", "first-shot-en.mp4"], ["first-shot.mp4", "first-shot-ko.mp4"]]) cpSync(join(repo, "artifacts/crew-room", film), join(out, "media", name));
execFileSync(process.execPath, [join(repo, "apps/editor/node_modules/vite/bin/vite.js"), "build", "--config", "vite.demo.config.ts", "--outDir", join(out, "crew-room")], { cwd: join(repo, "apps/editor"), stdio: "inherit" });
