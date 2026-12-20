// The commands of a beat-synced film: the timing table Claude writes the music direction from, the
// takes shown bar by bar, scoring the film with the chosen bars, and measuring the MP4.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tempDir } from "./temp.ts";
import { join, resolve } from "node:path";
import { bgmTakes } from "./music.ts";
import { clock, loadScript, loadTiming, type Script, type Timing } from "./work.ts";
import {
  copyChoice,
  filmTable,
  measureTake,
  renderScore,
  sameSource,
  savedTake,
  scoreCut,
  scoreSource,
  takeTable,
  type Take,
} from "./score.ts";
import { draftScores, type Draft } from "./draft.ts";
import { measureSync, measureSyncPictures, type SyncResult } from "./sync.ts";
import type { Film } from "./render.ts";
import { writeKitTiming } from "./kit.ts";
import { withScoreLock } from "./lock.ts";
import { errorMessage, field, isRecord, readJson } from "./json.ts";
import { beatsToMove, checkTakes, downbeatLine, movedLine } from "./downbeat.ts";
import type { Hit } from "./hits.ts";
import { voiceInStops } from "./words.ts";

// Where each scene starts on the bar grid, for writing score.txt.
export function timingTable(t: Timing): string {
  const bpm = t.bpm ?? 120,
    beat = 60 / bpm;
  const where = (s: number): string => {
    const n = Math.round(s / beat);
    return `bar ${Math.floor(n / 4)} beat ${(n % 4) + 1}`;
  };
  const lines = ["scene        start     where             section"];
  for (const s of t.scenes)
    lines.push(
      `${s.id.padEnd(12)} ${clock(s.start).padStart(8)}  ${where(s.start).padEnd(16)}  ${s.section ?? ""}`
    );
  if (t.end !== undefined)
    lines.push(`${"final hit".padEnd(12)} ${clock(t.end).padStart(8)}  ${where(t.end)}`);
  lines.push(
    `the film ends at ${clock(t.total)}: ${Math.ceil(t.total / (4 * beat) - 1e-6)} bars of ${(4 * beat).toFixed(3)} s at ${bpm} BPM`
  );
  return lines.join("\n");
}

// Where the voice before each drop (and the scene with "stop") ends against the bar before it. When
// the music stops in that bar, it must hold no voice (the motion-render-rich skill). Cutting the line does not
// clear it: the section moves a bar earlier with a shorter voice, and a new take speaks at its own
// pace (#111). "stop" lays a whole bar out before the scene instead (gridScenes in work.ts).
export function stopBarLines(t: Timing, script: Pick<Script, "lead">): string[] {
  if (!t.bpm) return [];
  const bar = 240 / t.bpm;
  const lines: string[] = [];
  t.scenes.forEach((s, i) => {
    const prev = t.scenes[i - 1];
    if ((s.section !== "drop" && !s.stop) || !prev) return;
    const from = s.start - bar,
      part = s.section ?? "scene";
    const voiceEnd = prev.start + script.lead + prev.speech;
    const head = `bar before ${part} "${s.id}" (${clock(from)}-${clock(s.start)}): the voice of "${prev.id}"`;
    const over = voiceEnd - from;
    if (over <= 0)
      lines.push(
        `${head} ends ${(-over).toFixed(2)} s before it${s.stop ? "; the music stops there" : ""}`
      );
    else
      lines.push(
        `${head} runs ${over.toFixed(2)} s into it; to stop the music there, give "${s.id}" "stop": true (a shorter line would move the ${part} a bar earlier with it)`
      );
  });
  return lines;
}

// Each take's draft played as "score" would play it (in a temp dir, so the work's own score is left
// as it was), ranked by what score would say: its check lines first, then the moments a listener
// notices (each needs an event in the story).
function rankDrafts(
  work: string,
  script: Script,
  drafts: Draft[]
): (Draft & { checks: number; moments: number })[] {
  const timing = loadTiming(work);
  const tmp = tempDir("mr-draft-");
  return drafts
    .map((d) => {
      const tried = { ...script, score: { take: d.take, bars: d.bars } };
      const s = renderScore(work, tried, timing, savedTake(work, d.take), { out: tmp });
      return { ...d, checks: s.notes.length, moments: s.moments.length };
    })
    .sort((a, b) => a.checks - b.checks || a.moments - b.moments || a.joins - b.joins);
}

// The takes the last "bgm" made (audio/bgm.json), to measure again at another tempo.
function keptTakes(work: string): string[] {
  const file = join(work, "audio", "bgm.json");
  if (!existsSync(file)) throw new Error(`no takes yet (${file}): run bgm without --again first`);
  const v = readJson(file);
  const takes = isRecord(v) ? v.takes : undefined;
  if (!Array.isArray(takes) || !takes.every((t) => typeof t === "string"))
    throw new Error(`${file}: "takes" must be a list of files`);
  return takes;
}

const MAX_SHIFT = 0.05; // locking a take to the film's tempo moves its pitch by as much

// When every take came back more than 5% off the asked tempo, locking one to it would move its pitch
// by over a semitone and change its sound. Lyria often holds a tempo of its own for a style, and the
// film's tempo can follow it instead: the scenes move to the new beat grid, the speech stays.
function tempoAdvice(takes: Take[], bpm: number, work: string): string | null {
  const off = takes.map((t) => t.measured);
  if (!off.length || off.some((m) => Math.abs(bpm / m - 1) <= MAX_SHIFT)) return null;
  const near = Math.round([...off].sort((a, b) => a - b)[off.length >> 1]!);
  return `tempo: every take is more than 5% off ${bpm} BPM (${Math.min(...off)}-${Math.max(...off)} BPM), and locking one to ${bpm} would shift its pitch and sound. Set "bpm" to ${near} in script.json, run "motion-render narrate ${work}" (it keeps the speech) and "motion-render bgm ${work} --again" to measure these takes at ${near} BPM without making new ones`;
}

// The takes with their bar starts checked by Beat This! (downbeat.ts), and the line to print under
// each it had something to say about. With `bpm`, a take whose downbeats it hears clearly on
// another beat is measured again from there; else such a take only gets a warning. Without
// onnxruntime-node nothing changes, and a check that fails is reported and left out.
async function checkDownbeats(
  work: string,
  takes: Take[],
  bpm?: number
): Promise<{ takes: Take[]; notes: Map<number, string> }> {
  const notes = new Map<number, string>();
  try {
    const audio = takes.map((t) => ({
      take: t.take,
      file: resolve(work, t.file),
      filter: t.filter,
      t0: t.bars[0]?.t ?? 0,
      beat: t.beat,
    }));
    const verdicts = await checkTakes(audio);
    if (!verdicts) return { takes, notes };
    const checked = takes.map((t) => {
      const v = verdicts.get(t.take);
      if (!v) return t;
      const move = bpm ? beatsToMove(v) : 0;
      const line = move ? movedLine(t.take, v) : downbeatLine(t.take, v);
      if (line) notes.set(t.take, line);
      return move ? measureTake(work, t.file, t.take, bpm!, move) : t;
    });
    return { takes: checked, notes };
  } catch (e) {
    console.error(`downbeat: not checked (${errorMessage(e)})`);
    return { takes, notes };
  }
}

export async function runBeatBgm(
  work: string,
  script: Script,
  bpm: number,
  again = false,
  fresh = false
): Promise<void> {
  const timing = loadTiming(work);
  const { made: files, lines } = again
    ? { made: keptTakes(work), lines: [] }
    : await bgmTakes(work, script, bpm, timing, fresh);
  const measured = files.map((f) =>
    measureTake(work, f, Number(/take(\d+)/.exec(f)?.[1] ?? 0), bpm)
  );
  // Before the drafts: a take whose bars Beat This! moved is drafted on its new bars.
  const { takes, notes } = await checkDownbeats(work, measured, bpm);
  writeFileSync(join(work, "audio", "bgm", "takes.json"), JSON.stringify(takes));
  const drafts = rankDrafts(work, script, draftScores(takes, timing, bpm)).map(
    (d) =>
      `draft: { "take": ${d.take}, "bars": "${d.bars}" }  (${d.checks} check lines, ${d.moments} moments, ${d.joins} joins)`
  );
  const advice = tempoAdvice(takes, bpm, work);
  const text = [
    ...takes.map((t) => [takeTable(t, bpm), notes.get(t.take)].filter(Boolean).join("\n")),
    drafts.join("\n"),
    ...(advice ? [advice] : []),
    ...lines,
  ].join("\n\n");
  writeFileSync(join(work, "audio", "bgm", "takes.txt"), `${text}\n`);
  console.log(text);
  console.log(
    `\nstart from a draft (the first fits best), change it to fit the story, write it to "score" in script.json, then run "motion-render score ${work}" (the tables: ${join(work, "audio", "bgm", "takes.txt")})`
  );
}

// A music file in audio/choices, copied into `dir` and measured there as "bgm" measures a take (its
// bars moved to where Beat This! hears the downbeats), with the hash of the copy. Its bar table
// comes first, so "bars" can be written from it.
async function measureChoice(work: string, file: string, bpm: number, dir: string): Promise<Take> {
  const sha256 = copyChoice(work, file, dir);
  const { takes, notes } = await checkDownbeats(dir, [measureTake(dir, file, 0, bpm)], bpm);
  const take = { ...takes[0]!, sha256 };
  console.log(`${[takeTable(take, bpm), ...notes.values()].join("\n")}\n`);
  return take;
}

// What scores the film at script.json's tempo once the scenes are laid out at it. A take plays as
// "bgm" measured it, so "bgm --again" measures the takes at that tempo first (no new takes); a file
// is measured by "score" itself.
function rescore(work: string, script: Script): string {
  const score = `"motion-render score ${work}"`;
  return script.score && "take" in script.score
    ? `"motion-render bgm ${work} --again" to measure the takes at script.json's tempo (no new ones), then ${score}`
    : score;
}

// A take measured at another tempo is locked to that tempo, its bars that tempo's bar apart: played
// on the film's bars it would keep the old tempo.
function checkTakeTempo(work: string, script: Script, take: Take, bpm: number): void {
  const at = measuredAt(take, bpm);
  if (at !== undefined)
    throw new Error(
      `take ${take.take} was measured at ${at} BPM, the film is at ${bpm}: run ${rescore(work, script)}`
    );
}

// The tempo a take was measured at when it is not `bpm`. A take records it. An older one is told by
// its first and last bar starts, stored to the ms: it passes while their span is within 1 ms (the
// rounding of the two ends) of (bars - 1) * 240 / bpm. Rounding can move a span toward the film's
// tempo, so a take of few bars or at a near tempo can pass unseen.
// With no or one bar it tells no tempo and is scored as before.
function measuredAt(take: Take, bpm: number): number | undefined {
  if (take.targetBpm !== undefined) return take.targetBpm === bpm ? undefined : take.targetBpm;
  const n = take.bars.length - 1;
  if (n < 1) return undefined;
  const span = take.bars[n]!.t - take.bars[0]!.t;
  if (Math.abs(span - (240 * n) / bpm) <= 0.001 + 1e-9) return undefined;
  const at = (240 * n) / span;
  // shown to a tenth, or as far as tells it from the film's
  for (let d = 1; ; d++) {
    const shown = Math.round(at * 10 ** d) / 10 ** d;
    if (shown !== bpm || d >= 6) return shown;
  }
}

// "score" writes the score files one after another: one run at a time (lock.ts).
export const runScore = (work: string): Promise<void> =>
  withScoreLock(work, "score", () => score(work));

async function score(work: string): Promise<void> {
  const script = loadScript(work),
    timing = loadTiming(work);
  if (!script.bpm || !timing.bpm)
    throw new Error(
      'score is for beat-synced films: set "bpm" in script.json and run narrate again'
    );
  // A score at another tempo than the scenes were laid out at would pass for theirs once narrate
  // lays them out again: refused before anything is measured or written.
  if (script.bpm !== timing.bpm)
    throw new Error(
      `the film's tempo differs: script.json ${script.bpm}, timing.json ${timing.bpm ?? "none"}: run "motion-render narrate ${work}" to lay the scenes out at script.json's tempo, then ${rescore(work, script)}`
    );
  const { bpm, cut } = scoreCut(script);
  // A file is read from a copy of this run, from its measuring to its last downbeat check.
  const music = "take" in cut ? work : tempDir("mr-choice-");
  try {
    const take =
      "take" in cut ? savedTake(work, cut.take) : await measureChoice(work, cut.file, bpm, music);
    if ("take" in cut) checkTakeTempo(work, script, take, bpm);
    const s = renderScore(work, script, timing, take, { music });
    if (existsSync(join(work, "film", "kit"))) writeKitTiming(work);
    console.log(filmTable(timing, s, script.bpm));
    for (const m of s.moments) console.log(`moment: ${m}`);
    for (const n of s.notes) console.log(`check: ${n}`);
    for (const line of (await checkDownbeats(music, [take])).notes.values()) console.log(line);
    const n = (k: Hit["k"]): number => s.hits.filter((h) => h.k === k).length;
    console.log(
      `score: ${s.wav} (${n("kick")} kicks, ${n("snare")} snares, ${n("hat")} hats) -> audio/hits.json`
    );
  } finally {
    if (music !== work) rmSync(music, { recursive: true, force: true });
  }
}

// The level of the rendered score's loud bars, as audio/score.json records it, while the score is of
// what script.json's "score" names now (the take, or the music file's contents and the tempo, and the
// bars). The mix, the hits the film moves to and sync use a score only after this check.
function scoredLoud(work: string, script: Script): number {
  const meta = join(work, "audio", "score.json");
  if (!existsSync(meta)) throw new Error(`no score yet: run "motion-render score ${work}"`);
  const raw = readJson(meta);
  checkTempo(work, script, field(raw, "bpm"));
  const { bpm, cut } = scoreCut(script);
  if (
    !isRecord(raw) ||
    typeof raw.loud !== "number" ||
    !sameSource(raw, scoreSource(work, cut, bpm))
  )
    throw new Error(
      `script.json's "score" changed since the score was made: run "motion-render score ${work}"`
    );
  return raw.loud;
}

// The hits are of the film's tempo: script.json's "bpm", the one timing.json laid the scenes out at,
// the hits' own and audio/score.json's, when it records one (a take's does not). A script.json
// without "bpm" next to the timing and hits of its old tempo would otherwise pass.
function checkTempo(work: string, script: Script, recorded: unknown): void {
  const timing = loadTiming(work).bpm,
    hits = field(readJson(join(work, "audio", "hits.json")), "bpm");
  const all = [script.bpm, timing, hits, ...(recorded === undefined ? [] : [recorded])];
  if (script.bpm && all.every((b) => b === script.bpm)) return;
  const show = (b: unknown): string => (typeof b === "number" ? String(b) : "none");
  // A film without "bpm" plays no score: once the scenes are laid out without a beat, the hits are
  // left out and the command goes on.
  const fix = !script.bpm
    ? `run "motion-render narrate ${work}" to lay the scenes out without a beat, then run this command again`
    : script.bpm === timing
      ? `run ${rescore(work, script)}`
      : `run "motion-render narrate ${work}" to lay the scenes out at script.json's tempo, then ${rescore(work, script)}`;
  const record = recorded === undefined ? "" : `, audio/score.json ${show(recorded)}`;
  throw new Error(
    `the film's tempo differs: script.json ${show(script.bpm)}, timing.json ${show(timing)}, audio/hits.json ${show(hits)}${record}: ${fix}`
  );
}

// Before the film is drawn from audio/hits.json: there are none before the first "score", a film
// without a beat does not use them (kit.ts leaves them out), and the rest only while scoredLoud passes.
export function checkHits(work: string, script: Script): void {
  if (!existsSync(join(work, "audio", "hits.json"))) return;
  if (script.bpm || loadTiming(work).bpm) scoredLoud(work, script);
}

// The rendered score for the mix, at the level script.scoreLevel asks for against the narration.
export function scoreInput(
  work: string,
  script: Script,
  narration: number
): { file: string; gain: number } {
  const loud = scoredLoud(work, script);
  return {
    file: join(work, "audio", "score.wav"),
    gain: 10 ** ((narration + script.scoreLevel - loud) / 20),
  };
}

function isHit(v: unknown): v is Hit {
  return (
    isRecord(v) &&
    typeof v.t === "number" &&
    typeof v.slot === "number" &&
    typeof v.k === "string" &&
    typeof v.v === "number"
  );
}

function loadHits(work: string, script: Script): Hit[] {
  const file = join(work, "audio", "hits.json");
  if (!existsSync(file)) throw new Error(`no score yet: run "motion-render score ${work}"`);
  checkHits(work, script);
  const raw = readJson(file);
  const hits = isRecord(raw) ? raw.hits : undefined;
  if (!Array.isArray(hits) || !hits.every(isHit))
    throw new Error(`${file} is malformed: run "motion-render score ${work}"`);
  return hits;
}

// Prints the measurements, with the check of the narration against the stops (it needs no picture),
// and returns the problems found.
function printSync(m: SyncResult, work: string, script: Script, timing: Timing): string[] {
  const s = voiceInStops(work, script, timing);
  const r = { lines: [...m.lines, ...s.lines], problems: [...m.problems, ...s.problems] };
  for (const l of r.lines) console.log(`sync: ${l}`);
  for (const p of r.problems) console.log(`sync problem: ${p}`);
  console.log(r.problems.length ? `sync: ${r.problems.length} problems` : "sync: ok");
  return r.problems;
}

// Prints the measurements of the MP4, its sound included, and returns the problems found. `picture`
// is the film before its finish, when the build put one on (look.ts).
export async function syncReport(
  work: string,
  script: Script,
  timing: Timing,
  mp4: string,
  picture?: string
): Promise<string[]> {
  const score = join(work, "audio", "score.wav");
  const audio = {
    ...(existsSync(score) ? { score } : {}),
    narration: timing.scenes.map((s) => ({
      id: s.id,
      file: join(work, "audio", `${s.id}.wav`),
      at: s.start + script.lead,
    })),
    speed: script.speed,
  };
  return printSync(
    await measureSync(mp4, timing, script, loadHits(work, script), {
      audio,
      ...(picture ? { picture } : {}),
    }),
    work,
    script,
    timing
  );
}

// The same measurements from the film's pages, at the 60 fps a beat-synced film is built at, before
// any build.
export async function syncPreview(
  work: string,
  script: Script,
  timing: Timing,
  film: Film
): Promise<string[]> {
  const fps = 60;
  const draw = (f: number) => film.frame(f / fps);
  return printSync(
    await measureSyncPictures(
      { draw, fps, ahead: film.pages },
      timing,
      script,
      loadHits(work, script)
    ),
    work,
    script,
    timing
  );
}

export function runSync(work: string, mp4: string): Promise<void> {
  return withScoreLock(work, "sync", async () => {
    const problems = await syncReport(work, loadScript(work), loadTiming(work), mp4);
    if (problems.length) throw new Error(`${problems.length} sync problems in ${mp4}`);
  });
}
