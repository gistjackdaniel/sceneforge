import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { arucoModule } from "./server/arucoModule";
import { castFor } from "./server/h3Jobs";

const editorRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/** The public files the demo reads, and who the prompt writer is told the actors are. The rest of `public` stays home. */
const demoFiles = (): Plugin => {
  let out = "";
  return {
    name: "sceneforge-crew-demo-files",
    configResolved: (config) => { out = resolve(config.root, config.build.outDir); },
    writeBundle: () => {
      const pack = readFileSync(join(editorRoot, "public/demo/crew-room/pack.json"), "utf8");
      const named = new Set(pack.match(/\/(meshes|motions)\/[\w./-]+/g));
      for (const file of ["demo/crew-room", "worlds/phase1-classroom", "motions/eval-wave.json", "motions/eval-bow.json", ...named]) {
        cpSync(join(editorRoot, "public", file), join(out, file), { recursive: true });
      }
      const cast = castFor(JSON.parse(pack).made, json(join(repoRoot, "artifacts/h3-lab/cast-registry.json")), repoRoot);
      writeFileSync(join(out, "demo/crew-room/cast.json"), JSON.stringify({
        cast: cast.map((picture) => ({ ...picture, file: basename(picture.file) })), recipe: json(join(repoRoot, "artifacts/h3-lab/editor-recipe.json")).args,
      }));
    },
  };
};

/** The crew room's demo as a site of its own. Every address is relative, so it can sit in any folder. */
export default defineConfig({
  root: editorRoot,
  base: "./",
  publicDir: false,
  define: { "import.meta.env.VITE_DEMO_SITE": JSON.stringify("crew-room") },
  plugins: [react(), arucoModule(), demoFiles()],
  optimizeDeps: { exclude: ["js-aruco2"] },
  build: { outDir: "dist-demo", emptyOutDir: true },
});
