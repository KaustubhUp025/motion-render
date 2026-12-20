#!/usr/bin/env node
// motion-render: テーマから作った動画（Claude Motion か html）に、ナレーションと BGM を付けて MP4 にする CLI。
import { writeFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { removeTempDirs, tempDir } from "./temp.ts";
import { join, resolve, basename, dirname } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { passedUnchanged, recordPass } from "./layoutcache.ts";
import { openFilm, checkFilmDir, isHtmlFilm, capturePages, type Film } from "./render.ts";
import { inOrder } from "./inorder.ts";
import { makeOutput } from "./output.ts";
import { checkLayout, formatIssue } from "./layout.ts";
import { repeatIssues } from "./repeat.ts";
import { writeKit, writeKitTiming } from "./kit.ts";
import { releaseScoreLocks, withScoreLock } from "./lock.ts";
import {
  narrate,
  bgmFile,
  mix,
  findFfmpeg,
  encodeArgs,
  pictureTime,
  exited,
  stopStuck,
  ffmpegSync,
  FFMPEG_MS,
  type Finish,
} from "./audio.ts";
import { bgm } from "./music.ts";
import { lookGraph, lookImage } from "./look.ts";
import { MOTION_SIZE } from "./sync.ts";
import { limit } from "./limit.ts";
import {
  loadScript,
  writeTiming,
  loadTiming,
  placeOnFilm,
  placeSfx,
  type Script,
  type Timing,
} from "./work.ts";
import {
  checkHits,
  runBeatBgm,
  runScore,
  runSync,
  scoreInput,
  syncPreview,
  syncReport,
  stopBarLines,
  timingTable,
} from "./beatcli.ts";
import { checkSfx, makeSfx, narrationLevel, previewSfx, sfxTrack } from "./sfx.ts";
import { prepare } from "./store.ts";
import { errorMessage, field, readJson } from "./json.ts";
import { stepsTable, timed, workOf } from "./steps.ts";
import { ranOnLines, resolveSfxTimes, writeWords } from "./words.ts";
import { mp4Picture, writeSheet } from "./sheet.ts";

const USAGE = `usage (one work dir per video; see SKILL.md for its layout):
  motion-render narrate <work>            Narrate every scene of <work>/script.json (Gemini TTS)
                                          and write the scene lengths to <work>/timing.json.
  motion-render bgm <work> [--again | --new]
                                          Make the BGM from script.json's "bgm" prompt (Lyria). With "bpm":
                                          four takes from <work>/score.txt, each shown bar by bar, and a
                                          draft of the bars to play for each, best first. Music made for
                                          the same direction is kept, and only takes that failed are made
                                          again (each piece is billed). --again measures the last takes
                                          again at script.json's "bpm" (no new takes). --new makes new
                                          music even for the same direction.
  motion-render score <work>              Beat-synced films: play script.json's "score" (a take and its
                                          bars) onto the film's bars (audio/score.wav) and write its drum
                                          hits for the film (audio/hits.json, kit/timing.js).
  motion-render sync <work> <mp4>         Beat-synced films: measure on the MP4 whether the narration runs
                                          on, the drops and the final hit change the picture on their
                                          frame, and the picture moves on the kicks in the drops.
  motion-render sheet <work> <mp4> [out.png]
                                          One contact sheet of the MP4's key moments for a review (the
                                          middle of each scene, around each drop, the final hit), with
                                          a .txt naming each tile. Default: <work>/sheet.png.
  motion-render sfx <work>                Make the scenes' sound effects (ElevenLabs) and write
                                          <work>/audio/sfx/preview.m4a to listen to them all in order.
  motion-render prepare <storeDir> <work>/film
                                          Expand a Motion film's store (ArtifactData out_dir) into a film dir.
  motion-render kit <work>                Set up <work>/film for an html film: player, fonts, GSAP and
                                          the scene times from timing.json (write film/index.html after).
  motion-render check <filmDir> [<scene file>...]
                                          Check a film's layout every 0.1s: overlaps, things
                                          sticking out of their box or the frame, things hidden under others,
                                          and text too small or too faint to read. With scene files (html
                                          films; names in <filmDir>/scenes), only those are put in and checked.
  motion-render stills <filmDir> <outDir> <t1,t2,...>
                                          Write PNG stills at the given seconds (and run check).
  motion-render preview <work> [out.png]  Before building: run check, draw the contact sheet and, for a
                                          beat-synced film, the sync report, from only the frames they
                                          read (no MP4). Default sheet: <work>/sheet.png.
  motion-render build <work> [out.mp4]    Mix narration + BGM + sound effects and render <work>/film to MP4.
                                          Stops if check finds a layout issue.
                                          Without out.mp4: $MOTION_RENDER_OUT_DIR or the current dir, <work name>.mp4.
  motion-render times <work>              Show how long each step of this video took, as a table
                                          (commands from <work>/steps.jsonl, and the agent's work between them).
  motion-render docs                      Print the folder of the guides (SKILL.md, references/), one line.

env:
  GEMINI_API_KEY         required by narrate and bgm
  ELEVENLABS_API_KEY     required by sfx
  MOTION_RENDER_OUT_DIR  default output directory for build
  CHROMIUM_PATH          use this Chrome/Chromium instead of the bundled one
  FFMPEG_PATH            use this ffmpeg instead of the bundled one
  MOTION_RENDER_PAGES    browsers that draw frames at once (default: half the cores, at most 8)`;

function die(msg: string, code = 1): never {
  console.error(`motion-render: ${msg}`);
  process.exit(code);
}

function runPrepare(storeDir: string, filmDir: string): void {
  const { modules, blobs } = prepare(storeDir, filmDir);
  if (blobs.length)
    console.error(
      `warning: put these uploaded assets into ${join(filmDir, "assets")}: ${blobs.join(", ")}`
    );
  console.log(`modules: ${modules.join(", ")}`);
}

// Prints the layout issues and returns how many there are. After the layout check of an html film,
// frames are compared with a new page to catch frames that change after seeking back (repeat.ts):
// a GSAP mistake of the html kit, which the Motion player does not use.
async function reportLayout(film: Film, dir: string, scenes: string[] = []): Promise<number> {
  const layout = await checkLayout(film);
  const repeat = isHtmlFilm(dir) ? await repeatIssues(film, dir, scenes) : [];
  const issues = [...layout, ...repeat];
  for (const i of issues) console.error(`layout: ${formatIssue(i)}`);
  console.error(issues.length ? `layout: ${issues.length} issues` : "layout: ok");
  return issues.length;
}

// A still as the MP4 will show it: with the work's look on, when script.json next to the film asks
// for one (a still of a film without a work, or without a look, is the page as drawn).
function stillFinish(filmDir: string): ((png: Buffer, t: number) => Buffer) | null {
  const work = dirname(resolve(filmDir));
  if (!existsSync(join(work, "script.json")) || !existsSync(join(work, "timing.json"))) return null;
  const look = loadScript(work).look;
  if (!look) return null;
  const timing = loadTiming(work),
    leak = lookImage(look),
    dir = tempDir("mr-still-");
  return (png, t) => {
    const raw = join(dir, "raw.png");
    writeFileSync(raw, png);
    const graph = lookGraph({ name: look, timing, fps: 30, leak, offset: t }, "0:v", "v");
    return ffmpegSync(
      ["-v", "error", "-i", raw, "-filter_complex", graph, "-map", "[v]", "-frames:v", "1"].concat([
        "-f",
        "image2pipe",
        "-c:v",
        "png",
        "-",
      ]),
      `put the look on the still at ${t}s`
    );
  };
}

async function stills(filmDir: string, outDir: string, list: string): Promise<void> {
  const times = list.split(",").map(Number);
  if (times.some((t) => !Number.isFinite(t))) throw new Error(`times must be numbers: ${list}`);
  mkdirSync(outDir, { recursive: true });
  const finish = stillFinish(filmDir);
  const film = await openFilm(filmDir, { pages: capturePages() });
  try {
    for (const t of times) {
      const png = await film.frame(t);
      writeFileSync(join(outDir, `t_${t.toFixed(2)}.png`), finish ? finish(png, t) : png);
    }
    await reportLayout(film, filmDir);
    for (const w of await film.warnings()) console.error("runner", w);
  } finally {
    await film.close();
  }
  console.log(`done: ${times.length} stills in ${outDir}`);
}

async function check(filmDir: string, scenes: string[]): Promise<void> {
  // A whole film that passed and has not changed since is not checked again; scene files are.
  const since = scenes.length ? null : passedUnchanged(filmDir);
  if (since) {
    console.log(`layout ok: ${filmDir} (unchanged since ${since})`);
    return;
  }
  const film = await openFilm(filmDir, { pages: capturePages(), scenes });
  let n: number;
  try {
    n = await reportLayout(film, filmDir, scenes);
    // Errors from the page's own code (a path built from NaN, a failed selector) draw nothing and
    // break no layout rule, so the layout check alone would pass them.
    for (const w of await film.warnings()) console.error("runner", w);
  } finally {
    await film.close();
  }
  const what = scenes.length ? `${filmDir} (${scenes.join(", ")})` : filmDir;
  if (n) throw new Error(`${n} layout issues in ${what}`);
  if (!scenes.length) recordPass(filmDir);
  console.log(`layout ok: ${what}`);
}

function runKit(work: string): void {
  loadTiming(work);
  console.log(`kit: ${join(writeKit(work), "kit")} (write ${join(work, "film", "index.html")})`);
}

async function runNarrate(work: string): Promise<void> {
  const script = loadScript(work);
  await narrate(work, script);
  const timing = writeTiming(work, script);
  const timed = writeWords(work, script);
  console.log(
    `words: times for ${timed} of ${script.scenes.length} scenes -> ${join(work, "words.json")}`
  );
  for (const line of ranOnLines(work, script)) console.log(line);
  if (timing.bpm) {
    console.log(timingTable(timing));
    for (const line of stopBarLines(timing, script)) console.log(line);
  } else for (const s of timing.scenes) console.log(`${s.id}\tstart ${s.start}s\tdur ${s.dur}s`);
  console.log(`total: ${timing.total}s -> ${join(work, "timing.json")}`);
}

async function runBgm(work: string, again: boolean, fresh: boolean): Promise<void> {
  if (again && fresh)
    throw new Error("bgm takes --again (measure the kept takes) or --new, not both");
  const script = loadScript(work);
  if (script.bpm) return runBeatBgm(work, script, script.bpm, again, fresh);
  if (again) throw new Error('bgm --again measures the takes of a beat-synced film (with "bpm")');
  const { made, lines } = await bgm(work, script, loadTiming(work).total, fresh);
  for (const line of lines) console.log(line);
  console.log(`bgm: ${made}`);
}

async function runSfx(work: string): Promise<void> {
  const script = loadScript(work);
  const made = await makeSfx(work, script);
  // Effects timed by a word show their second once the narration is there; before it, as written.
  let timed = script;
  try {
    timed = resolveSfxTimes(work, script, loadTiming(work));
  } catch {
    // no narration or timing yet: the list shows the times as written, and build resolves them
  }
  const preview = await previewSfx(work, timed);
  if (!preview) {
    console.log("no sound effects in script.json");
    return;
  }
  for (const e of preview.list) console.log(`${e.offset}s\t${e.scene} +${e.at}s\t${e.prompt}`);
  console.log(`made ${made} new, listen to all of them: ${preview.file}`);
}

// ffmpeg takes a frame in milliseconds. One that has not taken it after this is stuck.
const FRAME_MS = 60_000;

// Pipes rendered frames straight into ffmpeg (no temp files) and muxes the mixed audio. The whole
// encode runs as long as capture does, so the limits are per frame and for the final mux. `blur` is
// the pictures averaged into a frame, `finish` the look put on after (look.ts).
async function encode(
  film: Film,
  fps: number,
  audio: string,
  out: string,
  { blur, finish }: { blur: number; finish?: Finish | undefined }
): Promise<number> {
  const count = Math.round(film.meta.duration * fps);
  const args = encodeArgs(fps, audio, out, blur, finish);
  const ff = spawn(findFfmpeg(), args, { stdio: ["pipe", "inherit", "inherit"] });
  const stuck = () => stopStuck(ff);
  const exit = exited(ff);
  ff.stdin.on("error", () => {}); // EPIPE when ffmpeg dies early; its exit code reports the cause.
  const pictures = count * blur;
  const at = (i: number) => pictureTime(Math.floor(i / blur), i % blur, fps, blur);
  try {
    let i = 0;
    for await (const png of inOrder(pictures, film.pages, (p) =>
      film.frame(at(p), Math.floor(p / blur) / fps)
    )) {
      if (!ff.stdin.write(png))
        await limit(once(ff.stdin, "drain"), FRAME_MS, `ffmpeg taking picture ${i}`, stuck);
      if (i % Math.max(1, Math.round(pictures / 10)) === 0)
        console.error(`frames: ${Math.floor(i / blur)}/${count}`);
      i++;
    }
  } finally {
    ff.stdin.end();
  }
  const code = await limit(exit, FFMPEG_MS, "ffmpeg finishing the MP4", stuck);
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
  return count;
}

// The layout check (and the repeat check) of a film, on pages of its own: they seek back and forth,
// and frames are captured on new pages that only go forward, as a viewer's player does.
async function checkBeforeCapture(filmDir: string): Promise<void> {
  const since = passedUnchanged(filmDir);
  if (since) {
    console.error(`layout: ok (unchanged since ${since})`);
    return;
  }
  const film = await openFilm(filmDir, { pages: capturePages() });
  try {
    if (await reportLayout(film, filmDir)) {
      const where = isHtmlFilm(filmDir) ? join(filmDir, "index.html") : "the Motion film's scenes";
      throw new Error(`fix the layout issues above in ${where}, then build again`);
    }
  } finally {
    await film.close();
  }
  recordPass(filmDir);
}

function checkInputs(work: string, script: Script): void {
  const missing = loadTiming(work)
    .scenes.filter((s) => !existsSync(join(work, "audio", `${s.id}.wav`)))
    .map((s) => s.id);
  if (missing.length)
    throw new Error(
      `narration missing for: ${missing.join(", ")} (run "motion-render narrate ${work}")`
    );
  if (!script.bpm) bgmFile(work);
  checkHits(work, script);
  checkSfx(work, script);
}

// Beat-synced films are drawn at 60 fps: at 30, a hit can land up to 33 ms off its frame.
async function build(work: string, out: string, fpsArg: number): Promise<void> {
  const script = loadScript(work);
  const timing = loadTiming(work);
  const fps = Number.isNaN(fpsArg) ? (script.bpm ? 60 : 30) : fpsArg;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error("--fps must be a positive number");
  checkInputs(work, script);
  const filmDir = join(work, "film");
  checkFilmDir(filmDir);
  if (isHtmlFilm(filmDir)) writeKitTiming(work);
  await checkBeforeCapture(filmDir);
  await makeOutput(out);

  const finish = buildFinish(script, timing, fps);
  const film = await openFilm(filmDir, { pages: capturePages() });
  console.error(`capture: ${film.pages} pages`);
  try {
    const warn = (w: string) => console.error(`warning: ${w}`);
    const scenes = placeOnFilm(timing, film.meta, script, warn);
    const narration = await narrationLevel(work, script);
    const timedSfx = resolveSfxTimes(work, script, timing);
    const sfx = placeSfx(timedSfx, film.meta.parts, warn).map((c) => sfxTrack(work, c, narration));
    const audio = join(work, "audio", "mix.m4a");
    const score = script.bpm ? scoreInput(work, script, narration) : undefined;
    await mix(
      work,
      script,
      { scenes, total: film.meta.duration, sfx, ...(score ? { score } : {}) },
      audio
    );
    const count = await encode(film, fps, audio, out, { blur: script.motionBlur, finish });
    for (const w of await film.warnings()) console.error("runner", w);
    const extra = sfx.length ? ` + ${sfx.length} sound effects` : "";
    const look = script.look ? `, look "${script.look}"` : "";
    console.log(
      `done: ${out} (${film.meta.duration}s, ${count} frames, narration + BGM${extra}${look})`
    );
  } finally {
    await film.close();
  }
  if (timing.bpm) await syncReport(work, script, timing, out, finish?.plain?.file);
}

// The finishing layer of a build, when script.json asks for a look. A beat-synced film also gets the
// grey copy of its picture before the finish, for sync to measure.
function buildFinish(script: Script, timing: Timing, fps: number): Finish | undefined {
  const look = script.look;
  if (!look) return undefined;
  const leak = lookImage(look);
  const graph = (i: string, o: string) => lookGraph({ name: look, timing, fps, leak }, i, o);
  if (!timing.bpm) return { graph };
  const file = join(tempDir("mr-plain-"), "plain.mkv");
  return { graph, plain: { file, ...MOTION_SIZE } };
}

interface Options {
  fps: number; // build: --fps
  again: boolean; // bgm: --again
  fresh: boolean; // bgm: --new
}

interface Command {
  args: [number, number]; // fewest and most arguments
  run(args: string[], options: Options): Promise<void> | void;
}

// A beat-synced film's preview and build read its score from start to end (the hits, the mix, the
// sync after the MP4): not while "score" writes it (lock.ts).
function readingScore(work: string, cmd: string, run: () => Promise<void>): Promise<void> {
  return loadScript(work).bpm || loadTiming(work).bpm ? withScoreLock(work, cmd, run) : run();
}

function runBuild([a, b]: string[], { fps }: Options): Promise<void> {
  const work = resolve(a!);
  const out = resolve(
    b ?? join(process.env.MOTION_RENDER_OUT_DIR || process.cwd(), `${basename(work)}.mp4`)
  );
  return readingScore(work, "build", () => build(work, out, fps));
}

function printSheet(file: string, names: string[]): void {
  for (const n of names) console.log(n);
  console.log(
    `sheet: ${file} (${names.length} frames; names in ${file.replace(/\.png$/, "")}.txt)`
  );
}

async function runSheet(work: string, mp4: string, out?: string): Promise<void> {
  const file = out ? resolve(out) : join(work, "sheet.png");
  printSheet(file, await writeSheet(mp4Picture(mp4), loadTiming(work), file));
}

// How long the build will spend drawing, from pictures spread over the film: a heavy page (a large
// shadow blur or pattern fill on every frame) shows here, before a build of many minutes.
const ENCODE_SHARE = 1.5;

async function buildEstimate(film: Film, fps: number, blur: number): Promise<string> {
  const n = 4 * film.pages,
    total = film.meta.duration;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: n }, (_, i) => film.frame(((i + 0.5) / n) * total)));
  const each = (performance.now() - t0) / n;
  const pictures = Math.round(total * fps) * blur;
  // During a build the encoder shares the CPU: capture took 1.4 to 1.75 times the pictures drawn
  // here alone (a 73 s flat film and an 84 s textured one, 2026-11-13).
  const min = (ENCODE_SHARE * each * pictures) / 60_000;
  return `build estimate: about ${min.toFixed(1)} min for ${pictures} pictures (${each.toFixed(0)} ms each drawn alone, ${film.pages} pages at once)`;
}

// What a review needs, before any build: the layout check, the contact sheet and, for a beat-synced
// film, the sync report, from only the frames they read (drawn by the film's pages). The film is then
// built once, after the review.
async function preview(work: string, out?: string): Promise<void> {
  const script = loadScript(work);
  const timing = loadTiming(work);
  checkHits(work, script);
  const filmDir = join(work, "film");
  checkFilmDir(filmDir);
  if (isHtmlFilm(filmDir)) writeKitTiming(work);
  await checkBeforeCapture(filmDir);
  const film = await openFilm(filmDir, { pages: capturePages() });
  let problems: string[] = [];
  try {
    const file = out ? resolve(out) : join(work, "sheet.png");
    printSheet(file, await writeSheet((t) => film.frame(t), timing, file));
    console.log(await buildEstimate(film, script.bpm ? 60 : 30, script.motionBlur));
    if (timing.bpm) problems = await syncPreview(work, script, timing, film);
    for (const w of await film.warnings()) console.error("runner", w);
  } finally {
    await film.close();
  }
  if (problems.length)
    throw new Error(`${problems.length} sync problems: fix them, then preview again`);
}

const COMMANDS = new Map<string, Command>([
  ["narrate", { args: [1, 1], run: ([w]) => runNarrate(resolve(w!)) }],
  ["bgm", { args: [1, 1], run: ([w], { again, fresh }) => runBgm(resolve(w!), again, fresh) }],
  ["score", { args: [1, 1], run: ([w]) => runScore(resolve(w!)) }],
  ["sync", { args: [2, 2], run: ([w, m]) => runSync(resolve(w!), resolve(m!)) }],
  ["sfx", { args: [1, 1], run: ([w]) => runSfx(resolve(w!)) }],
  ["sheet", { args: [2, 3], run: ([w, m, o]) => runSheet(resolve(w!), resolve(m!), o) }],
  [
    "preview",
    {
      args: [1, 2],
      run: ([w, o]) => readingScore(resolve(w!), "preview", () => preview(resolve(w!), o)),
    },
  ],
  ["kit", { args: [1, 1], run: ([w]) => runKit(resolve(w!)) }],
  ["prepare", { args: [2, 2], run: ([s, f]) => runPrepare(s!, f!) }],
  ["stills", { args: [3, 3], run: ([f, o, t]) => stills(f!, o!, t!) }],
  ["check", { args: [1, Infinity], run: ([f, ...s]) => check(f!, s) }],
  ["build", { args: [1, 2], run: runBuild }],
  ["times", { args: [1, 1], run: ([w]) => console.log(stepsTable(resolve(w!))) }],
  ["docs", { args: [0, 0], run: () => console.log(docsDir()) }],
]);
// Commands whose time is logged in the work dir of their first argument (steps.ts). prepare writes
// to its second.
const LOGGED = new Set([
  "narrate",
  "bgm",
  "score",
  "sfx",
  "kit",
  "prepare",
  "stills",
  "check",
  "build",
  "preview",
]);

function version(): string {
  const v = field(readJson(fileURLToPath(new URL("../package.json", import.meta.url))), "version");
  return typeof v === "string" ? v : "unknown";
}

// The folder of the guides (SKILL.md, references/) next to this CLI: the motion-render-rich skill reads
// them from here, wherever each skill was installed. Through a global npm link this is the real folder.
function docsDir(): string {
  return realpathSync(fileURLToPath(new URL("..", import.meta.url)));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      fps: { type: "string" }, // build: 30, or 60 for a beat-synced film
      again: { type: "boolean" }, // bgm: measure the last takes again, without new ones
      new: { type: "boolean" }, // bgm: new music even for the same direction (billed again)
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.version) return console.log(version());
  if (values.help || !cmd) return console.log(USAGE);
  const command = COMMANDS.get(cmd);
  const [fewest, most] = command?.args ?? [0, 0];
  if (!command || rest.length < fewest || rest.length > most || rest.some((a) => !a))
    die(`unknown command or wrong arguments\n\n${USAGE}`, 2);
  const target = cmd === "prepare" ? rest[1] : rest[0];
  const work = LOGGED.has(cmd) && target ? workOf(target) : null;
  return timed(work, cmd, () =>
    command.run(rest, {
      fps: Number(values.fps),
      again: values.again === true,
      fresh: values.new === true,
    })
  );
}

// Exits once the output is written. A Chromium that would not close (#51) holds its pipe open and
// would keep Node running; exiting lets Playwright kill it. A signal that came during a synchronous
// ffmpeg is still queued then: one more turn of the event loop runs its handler (exit 143) first.
function exitWhenWritten(): void {
  process.stdout.write("", () =>
    process.stderr.write("", () => setImmediate(() => process.exit()))
  );
}

// Every way out, a failed command's too, ends in process.exit, so the work files go here.
process.on("exit", removeTempDirs);
process.on("exit", releaseScoreLocks);
// A stop by signal exits too, with the shell's code for it. Without this the process dies before
// "exit", or, once Chromium is up, Playwright's own handler only closes the browser. Ctrl-C still
// reaches ffmpeg itself (same process group).
const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
for (const [signal, code] of Object.entries(SIGNAL_CODES))
  process.on(signal, () => process.exit(code));
main().then(exitWhenWritten, (e: unknown) => die(errorMessage(e)));
