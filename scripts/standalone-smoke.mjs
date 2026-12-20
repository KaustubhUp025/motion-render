#!/usr/bin/env node
// Checks a motion-render skill installed on its own, the way an agent without the Claude Code plugin
// installs it (README "Install"): the command answers its version and the folder of its guides, and
// builds a short HTML film to an MP4 with a picture and a sound track. It runs no paid API: the
// narration and the BGM are silent WAVs written here, and the API keys are taken out of the
// commands' environment.
//
//   node scripts/standalone-smoke.mjs <skill dir> <motion-render command> [<rich skill dir>]
//
// With the motion-render-rich skill's folder, it also checks that every <base>/… file that skill names
// is in the folder `motion-render docs` printed, and that the skill reaches nothing outside itself.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const [skill, bin, rich] = process.argv.slice(2);
if (!skill || !bin) {
  console.error(
    "usage: node scripts/standalone-smoke.mjs <skill dir> <motion-render command> [<rich skill dir>]"
  );
  process.exit(2);
}

const env = { ...process.env, MOTION_RENDER_PAGES: "1" };
delete env.GEMINI_API_KEY;
delete env.ELEVENLABS_API_KEY;

function fail(msg) {
  console.error(`standalone-smoke: ${msg}`);
  process.exit(1);
}

function run(args) {
  const r = spawnSync(bin, args, { encoding: "utf8", env });
  if (r.status !== 0) fail(`motion-render ${args.join(" ")} exited ${r.status}\n${r.stderr}`);
  return r;
}

// One channel of silence at 24 kHz, as the narration's WAVs are.
function silence(seconds, rate = 24000) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}

const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<link rel="stylesheet" href="kit/fonts.css"><link rel="stylesheet" href="kit/base.css">
<script src="kit/gsap.min.js"></script><script src="kit/timing.js"></script><script src="kit/player.js"></script>
<style>body { background: #0b1622; color: #e9f0f7; } h1 { position: absolute; left: 200px; top: 200px; font-size: 60px; }</style>
</head><body><div id="root">
  <section class="scene" id="intro"><h1>はじめに</h1></section>
  <section class="scene" id="flow"><h1>流れ</h1></section>
</div><script>film.build(function () {});</script></body></html>`;

const version = JSON.parse(readFileSync(join(skill, "package.json"), "utf8")).version;
const shown = run(["--version"]).stdout.trim();
if (shown !== version) fail(`--version printed ${shown}, the skill is ${version}`);

const docs = run(["docs"]).stdout;
if (docs !== `${realpathSync(skill)}\n`) fail(`docs printed ${JSON.stringify(docs)}`);
for (const file of ["SKILL.md", "references/html-film.md", "references/pipeline.md"])
  if (!existsSync(join(docs.trim(), file))) fail(`docs' folder has no ${file}`);

if (rich) {
  const md = readFileSync(join(rich, "SKILL.md"), "utf8");
  if (/\.\.\/|Base directory/.test(md)) fail(`${rich}/SKILL.md reaches outside its folder`);
  const named = [...md.matchAll(/<base>\/([\w./-]+[\w])/g)].map((m) => m[1]);
  if (!named.length) fail(`${rich}/SKILL.md names no <base>/… file`);
  for (const file of named)
    if (!existsSync(join(docs.trim(), file))) fail(`docs' folder has no ${file}`);
}

const work = join(mkdtempSync(join(tmpdir(), "mr-smoke-")), "film-test");
mkdirSync(join(work, "audio"), { recursive: true });
writeFileSync(
  join(work, "script.json"),
  JSON.stringify({
    title: "smoke",
    bgm: "silence",
    scenes: [
      { id: "intro", name: "Intro", narration: "はじめに" },
      { id: "flow", name: "Flow", narration: "流れ" },
    ],
  })
);
for (const id of ["intro", "flow"]) writeFileSync(join(work, "audio", `${id}.wav`), silence(1));
// The scene times from the narration's length, as narrate writes them.
const { loadScript, writeTiming } = await import(pathToFileURL(join(skill, "scripts", "work.ts")));
const timing = writeTiming(work, loadScript(work));
writeFileSync(join(work, "audio", "bgm.json"), JSON.stringify({ file: "bgm.wav" }));
writeFileSync(join(work, "audio", "bgm.wav"), silence(timing.total));

run(["kit", work]);
writeFileSync(join(work, "film", "index.html"), PAGE);
const mp4 = join(work, "out.mp4");
run(["build", work, mp4, "--fps", "10"]);

// The streams as ffmpeg reads them, with the ffmpeg the skill uses.
function ffmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const bundled = createRequire(join(skill, "package.json"))("ffmpeg-static");
    if (typeof bundled === "string" && existsSync(bundled)) return bundled;
  } catch {
    // not installed: ffmpeg on PATH
  }
  return "ffmpeg";
}
const probe = spawnSync(ffmpeg(), ["-hide_banner", "-i", mp4], { encoding: "utf8" }).stderr;
for (const kind of ["Video", "Audio"])
  if (!new RegExp(`Stream #0:\\d+.*: ${kind}:`).test(probe)) fail(`${mp4} has no ${kind} stream`);

console.log(
  `standalone-smoke: ok (motion-render ${version}, ${docs.trim()}${rich ? `, ${rich}` : ""}, ${mp4})`
);
