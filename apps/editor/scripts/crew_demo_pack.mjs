// Builds the production room's demo (`/?demo=crew-room`) from the records of one cut in `.local`.
//
//   node scripts/crew_demo_pack.mjs --job h3-20261224214626-nyyyae --project state.json --python <python with av>
//     [--sessions crew-shots-…,crew-writing-…,crew-room-…,crew-grade-…]
//
// `--project` is the editor's saved state (localStorage `sceneforge-editor-state-v3`) with the shot open. The pack holds
// no path of this machine, and the master is made smaller: the 2160p file is too big for a repository.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";

const editor = join(dirname(fileURLToPath(import.meta.url)), "..");
const local = join(editor, "../../.local");
const out = join(editor, "public/demo/crew-room");
const { values: args } = parseArgs({ options: {
  job: { type: "string" }, project: { type: "string" }, python: { type: "string" }, sessions: { type: "string" },
} });
if (!args.job || !args.project || !args.python || !args.sessions) throw new Error("--job, --project, --python and --sessions are needed.");

const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const SCALE = `
import sys, av
source, target, height = av.open(sys.argv[1]), av.open(sys.argv[2], "w", options={"movflags": "+faststart"}), int(sys.argv[3])
video, sound = source.streams.video[0], source.streams.audio[0]
width = round(video.width * height / video.height / 2) * 2
made = target.add_stream("libx264", rate=video.average_rate)
made.width, made.height, made.pix_fmt, made.options = width, height, "yuv420p", {"crf": "19", "preset": "slow"}
for side in ("color_primaries", "color_trc", "colorspace", "color_range"):
    setattr(made.codec_context, side, getattr(video.codec_context, side))
heard = target.add_stream_from_template(sound)
for packet in source.demux(video, sound):
    if packet.dts is None and packet.stream is sound: continue
    if packet.stream is sound:
        packet.stream = heard; target.mux(packet); continue
    for frame in packet.decode():
        frame = frame.reformat(width=width, height=height, interpolation="LANCZOS"); frame.pict_type = 0
        target.mux(made.encode(frame))
target.mux(made.encode()); target.close()
`;

const vite = await createServer({ root: editor, configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try {
  const { shotSchema } = await vite.ssrLoadModule("/src/domain/shot/schema.ts");
  const { generateHash } = await vite.ssrLoadModule("/src/domain/shot/queries.ts");
  const { motionConditionGraph } = await vite.ssrLoadModule("/src/domain/shot/motionConditions.ts");
  const { crewDemoPackSchema } = await vite.ssrLoadModule("/src/demo/crewDemo.ts");

  const folder = join(local, "h3-jobs", args.job);
  const job = json(join(folder, "job.json"));
  const tar = readdirSync(folder).find((name) => name.endsWith("conditions.tar"));
  const entry = execFileSync("tar", ["-tf", tar], { cwd: folder, encoding: "utf8" }).split(/\r?\n/).find((name) => /(^|\/)scene\.json$/.test(name));
  const scene = shotSchema.parse(JSON.parse(execFileSync("tar", ["-xOf", tar, entry], { cwd: folder, encoding: "utf8", maxBuffer: 2 ** 28 })));
  if (generateHash(scene) !== job.generateHash) throw new Error("The bundle's scene is not the one the job names.");
  const sessions = args.sessions.split(",").map((id) => json(join(local, "crew", `${id}.json`)));

  // Only what the cut was made from: the head revision with its motions, and the camera it was shot with.
  const { selectedTakeId, takes, lens, interpolation } = scene.camera;
  const made = shotSchema.parse({
    ...scene, renders: [], revisions: scene.revisions.filter((revision) => revision.id === scene.headRevisionId), motionSources: motionConditionGraph(scene).sources,
    camera: { status: "ready", lens, interpolation, selectedTakeId, takes: takes.filter((take) => take.id === selectedTakeId) },
    production: { ...scene.production, choices: scene.production.choices.filter((choice) => choice.kept) },
  });
  if (generateHash(made) !== job.generateHash) throw new Error("Something the cut was made from was left out.");
  const { direction, writing } = made.production;
  const start = shotSchema.parse({
    ...made, camera: { status: "empty", lens, interpolation }, subjects: made.subjects.map(({ gazeCues: _gazeCues, ...subject }) => subject),
    production: { direction, writing },
  });
  // A look kept from an earlier meeting lay on the director's desk beside the new ones, so the replay offers it there.
  const room = sessions.find((session) => session.kind === "room");
  const earlier = made.production.choices.filter((choice) => !room.result.choices.some((item) => item.id === choice.id)).map((choice) => ({ ...choice, kept: false }));
  room.result.choices.push(...earlier);

  const [key] = readdirSync(join(folder, "finish"));
  const report = json(join(folder, "finish", key, "report.json"));
  for (const side of ["input", "output"]) report[side].path = report[side].path.split(/[\\/]/).pop();

  mkdirSync(join(out, "motions"), { recursive: true });
  const motions = {};
  for (const { uri } of Object.values(made.motionSources)) {
    if (!uri.startsWith("/api/kimodo/clips/")) continue;
    const name = uri.split("/").pop();
    copyFileSync(join(local, "poses/clips", name), join(out, "motions", name));
    motions[uri] = `motions/${name}`;
  }
  copyFileSync(join(folder, readdirSync(folder).find((name) => name.endsWith(`-s${job.seed}.mp4`))), join(out, "clip.mp4"));
  copyFileSync(join(folder, "proxy.mp4"), join(out, "proxy.mp4"));
  execFileSync(args.python, ["-I", "-c", SCALE, join(folder, "finish", key, "master.mp4"), join(out, "master.mp4"), "1080"], { stdio: "inherit" });
  const pack = { schema: "sceneforge-crew-demo-v1", project: readFileSync(args.project, "utf8"), made, start, sessions, job, master: { key, report }, motions };
  crewDemoPackSchema.parse(pack);
  const text = `${JSON.stringify(pack)}\n`;
  if (/[A-Za-z]:\\\\/.test(text)) throw new Error("The pack names a path of this machine.");
  writeFileSync(join(out, "pack.json"), text);
  for (const name of readdirSync(out, { recursive: true })) console.log(name, statSync(join(out, name)).size);
  console.log("motions", motions, "earlier looks", earlier.length);
} finally {
  await vite.close();
}
