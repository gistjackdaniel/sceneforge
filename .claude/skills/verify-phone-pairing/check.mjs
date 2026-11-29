#!/usr/bin/env node
// Model-check the phone take delivery protocol and compare each result with what we expect.
// Usage: node .claude/skills/verify-phone-pairing/check.mjs [--only <check>]
// Exit: 0 every result matches, 1 a result changed, 2 the tools failed,
//       3 every result matches but covered code changed since the sync commit.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const skill = dirname(fileURLToPath(import.meta.url));
const repo = resolve(skill, "../../..");
const model = join(skill, "model");
const tools = join(repo, ".local/tla");
const ALL = ["expiry", "tunnel", "restart", "pollError", "phoneNetwork"];

// Each environment fault once broke delivery on its own (F1-F4). A check that changes from its expectation fails the run.
// `phone` is the client: "web" is the phone page, "ios" the installed app on the legacy route.
const checks = [
  { name: "guards", faults: ALL, invariants: ["TypeOK", "NoTakeAfterYouCancel", "ReceivedOnlyAfterAck", "AckOnlyAfterCommit", "TakeLandsOnce"], expect: "pass" },
  { name: "delivery-without-faults", faults: [], invariants: ["TypeOK", "TakeSentReachesEditor"], expect: "pass" },
  { name: "delivery-phone-network", faults: ["phoneNetwork"], invariants: ["TakeSentReachesEditor"], expect: "pass" },
  { name: "delivery-expiry", faults: ["expiry"], invariants: ["TakeSentReachesEditor"], expect: "pass", finding: "F1 fixed" },
  { name: "delivery-tunnel", faults: ["tunnel"], invariants: ["TakeSentReachesEditor"], expect: "pass", finding: "F2 fixed" },
  { name: "delivery-restart", faults: ["restart"], invariants: ["TakeSentReachesEditor"], expect: "pass", finding: "F3 fixed" },
  { name: "delivery-poll-error", faults: ["pollError"], invariants: ["TakeSentReachesEditor"], expect: "pass", finding: "F4 fixed" },
  { name: "delivery-all-faults", faults: ALL, invariants: ["TakeSentReachesEditor"], expect: "pass" },
  { name: "commit-needs-capture-id", faults: ["pollError", "repeatCommit"], invariants: ["TakeLandsOnce"], expect: "TakeLandsOnce", finding: "why COMMIT_CAMERA_TAKE dedupes" },
  { name: "ios-delivery", phone: "ios", faults: ["expiry", "tunnel", "pollError", "phoneNetwork"], invariants: ["TakeSentReachesEditor"], expect: "pass" },
  { name: "ios-delivery-restart", phone: "ios", faults: ["restart"], invariants: ["TakeSentReachesEditor"], expect: "TakeSentReachesEditor", finding: "F3 iOS" },
];

const TLA = { url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar", sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88" };
const JRE = {
  url: "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip",
  sha256: "e15ee1e54a5a3b38027a09cedfa87bc3348d7dd3ce50866dd3d9671d7fffc6c1",
};

async function download({ url, sha256 }, file) {
  mkdirSync(dirname(file), { recursive: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (actual !== sha256) throw new Error(`Checksum mismatch for ${file}: ${actual}`);
}

async function toolchain() {
  const jar = process.env.TLA2TOOLS || join(tools, "tla2tools-1.7.4/tla2tools.jar");
  if (!existsSync(jar)) await download(TLA, jar);
  if (process.env.JAVA) return { jar, java: process.env.JAVA };
  const home = join(tools, "jre-21");
  const find = () => existsSync(home) && readdirSync(home).map((name) => join(home, name, "bin", process.platform === "win32" ? "java.exe" : "java")).find(existsSync);
  if (!find()) {
    if (process.platform !== "win32") return { jar, java: "java" };
    const zip = join(tools, "download-jre/jre.zip");
    if (!existsSync(zip)) await download(JRE, zip);
    mkdirSync(home, { recursive: true });
    execFileSync("tar", ["-xf", zip, "-C", home]);
  }
  return { jar, java: find() };
}

function drift(coverage) {
  const files = coverage.covered.map((entry) => entry.file);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trimEnd();
  const committed = git("diff", "--name-only", `${coverage.syncCommit}..HEAD`, "--", ...files).split("\n").filter(Boolean);
  const working = git("status", "--porcelain", "--", ...files).split("\n").filter(Boolean).map((line) => line.slice(3));
  return [...new Set([...committed, ...working])];
}

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
const coverage = JSON.parse(readFileSync(join(model, "coverage.json"), "utf8"));
const changed = drift(coverage);
const { jar, java } = await toolchain();
const out = join(repo, ".local/verify-phone-pairing", new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, ""));
const rows = [];
for (const check of checks.filter((item) => !only || item.name === only)) {
  const dir = join(out, check.name);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(model, "PhonePairing.tla"), join(dir, "PhonePairing.tla"));
  writeFileSync(join(dir, "PhonePairing.cfg"), [
    "SPECIFICATION Spec",
    `CONSTANT Faults = {${check.faults.map((fault) => `"${fault}"`).join(", ")}}`,
    `CONSTANT Phone = "${check.phone ?? "web"}"`,
    `INVARIANTS ${check.invariants.join(" ")}`,
    "",
  ].join("\n"));
  const run = spawnSync(java, ["-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC", "-workers", "1", "-metadir", join(dir, "states"), "-config", "PhonePairing.cfg", "PhonePairing.tla"], { cwd: dir, encoding: "utf8" });
  const text = `${run.stdout}\n${run.stderr}`;
  writeFileSync(join(dir, "tlc.out"), text);
  const violated = text.match(/Error: Invariant (\w+) is violated/)?.[1];
  const deadlock = /Error: Deadlock reached/.test(text);
  const got = violated ?? (deadlock ? "deadlock" : /Model checking completed\. No error has been found/.test(text) ? "pass" : "tool-error");
  const states = text.match(/(\d+) distinct states found/)?.[1];
  rows.push({ check: check.name, phone: check.phone ?? "web", faults: check.faults.length === ALL.length ? "all" : check.faults.join(",") || "none", expected: check.expect, got, states, finding: check.finding ?? "", verdict: got === check.expect ? "ok" : "CHANGED", output: join(dir, "tlc.out") });
}

console.table(rows.map(({ output, ...row }) => row));
if (changed.length) {
  console.log(`\nCovered code changed since sync commit ${coverage.syncCommit.slice(0, 7)}:\n  ${changed.join("\n  ")}`);
  console.log("Map each change onto the model actions listed in model/coverage.json before trusting these results.");
}
console.log(`\nTLC output: ${out}`);
const toolError = rows.some((row) => row.got === "tool-error");
process.exitCode = toolError ? 2 : rows.some((row) => row.verdict !== "ok") ? 1 : changed.length ? 3 : 0;
