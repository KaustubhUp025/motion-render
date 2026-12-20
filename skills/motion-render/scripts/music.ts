// BGM（Lyria）を作る。通常版は 1 曲、音ハメの動画は候補 4 本。曲は 1 回ごとに課金されるので、同じ依頼で
// 作った曲は作り直さず、失敗した候補だけを次の実行で作る。作り直すのは指示文が変わったときと --new のときだけ。
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { blockIsFree, generateAudio, MUSIC } from "./audio.ts";
import { holdingBgm } from "./bgmlock.ts";
import { inParallel } from "./inorder.ts";
import { errorMessage, isRecord, readJson, type Json } from "./json.ts";
import type { Script, Timing } from "./work.ts";

// The default model. It follows a timed song structure, and its pieces run from about 45 s to 5 min.
const LYRIA_4 = { id: "lyria-4", min: 45, max: 300 };
// USD per piece on the paid tier (ai.google.dev/gemini-api/docs/pricing, December 2026).
const PRICE: Record<string, number> = { "lyria-4": 0.1, "lyria-3.5": 0.08 };
// Takes generated at once for a beat-synced film. Lyria answers the same direction with a different
// piece each time and misses some cues; with four, one usually has every section where it was asked.
const TAKES = 4;
const ALL_TAKES = Array.from({ length: TAKES }, (_, i) => i + 1);
const END_FADE = 3; // s: the mix fades a BGM out over the film's last 3 s (audio.ts)

function cost(model: string, pieces: number): string {
  const price = PRICE[model];
  return price === undefined
    ? `${pieces} paid request${pieces === 1 ? "" : "s"} to ${model}`
    : `$${(price * pieces).toFixed(2)} with ${model}`;
}

// m:ss, or m:ss.s with tenths.
function mmss(t: number, tenths = false): string {
  const s = tenths ? Math.round(t * 10) / 10 : Math.round(t);
  const sec = s - 60 * Math.floor(s / 60);
  return `${Math.floor(s / 60)}:${(tenths ? sec.toFixed(1) : String(sec)).padStart(tenths ? 4 : 2, "0")}`;
}

const clamp = (n: number): number => Math.min(LYRIA_4.max, Math.max(LYRIA_4.min, n));

// The prompt for a plain film's one piece. Lyria 4 gets a timed structure whose final chord lands as
// the film fades out, even when the film is shorter than the 45 s it makes at least; a film longer
// than one piece loops it (audio.ts), so its piece only ends cleanly. Any other model gets the prompt
// it always got.
export function piecePrompt(direction: string, seconds: number, model: string): string {
  if (model !== LYRIA_4.id)
    return `${direction}\n\nInstrumental only, no vocals. About ${Math.ceil(seconds) + 10} seconds long. Keep a steady level so it can sit under a voice-over.`;
  const film = Math.ceil(seconds);
  const len = clamp(film + 2);
  const intro = Math.max(1, Math.round(Math.min(8, film * 0.15)));
  const lines = [`[0:00 - ${mmss(intro)}] Intro: ease in softly.`];
  const body = (end: number) =>
    end > intro &&
    lines.push(
      `[${mmss(intro)} - ${mmss(end)}] Body: the main groove at a steady level under the narration.`
    );
  if (film + 2 > LYRIA_4.max) {
    body(len - 8);
    lines.push(`[${mmss(len - 8)} - ${mmss(len)}] Ending: a short, clean ending.`);
  } else {
    const land = Math.max(intro + 1, film - END_FADE);
    const wind = Math.max(intro, land - Math.round(Math.min(8, film * 0.2)));
    body(wind);
    lines.push(
      `[${mmss(wind)} - ${mmss(land)}] Ending: wind down to a final chord that lands at ${mmss(land)}.`,
      `[${mmss(land)} - ${mmss(len)}] Tail: let that last chord ring out and fade to silence.`
    );
  }
  return `${direction}\n\nInstrumental only, no vocals. A ${len}-second piece (${mmss(len)}) that sits under a voice-over: a steady, moderate level, no sudden swells or drops.\n${lines.join("\n")}`;
}

// The prompt for a beat-synced film's takes: Claude's direction (score.txt) and the tempo. Lyria 4
// also gets the film's fixed times from timing.json, on its bar lines: each drop, each stop (the
// silent bar before its scene) and the final hit, and a length that covers the film, so the takes
// need fewer joins. A film longer than one piece gets the cues that fit and its final hit on the
// last bar line that leaves a bar to ring out.
export function takesPrompt(direction: string, bpm: number, timing: Timing, model: string): string {
  const base = `${direction}\n\nInstrumental only, no vocals. Keep exactly ${bpm} BPM in 4/4 from the first beat to the last.`;
  if (model !== LYRIA_4.id) return base;
  const bar = 240 / bpm;
  const len = clamp(Math.ceil(timing.total + bar));
  const hit = Math.min(timing.end ?? timing.total, Math.floor((len - bar) / bar + 1e-6) * bar);
  const t = (s: number) => mmss(s, true);
  const cues = timing.scenes.flatMap((s) =>
    [
      s.stop &&
        `[${t(s.start - bar)} - ${t(s.start)}] Stop: the music stops dead for this one bar and comes back in on the first beat at ${t(s.start)}.`,
      s.section === "drop" &&
        `[${t(s.start)}] Drop: the full groove and every element land together on the first beat.`,
    ].filter((c): c is string => !!c && s.start < hit)
  );
  return [
    base,
    "",
    `Fixed times in the film (m:ss.s; one bar is ${bar.toFixed(2)} s), each on a bar line:`,
    ...cues,
    `[${t(hit)}] Final hit: one accented hit on the first beat, then the music falls quiet.`,
    `[${t(hit)} - ${mmss(len)}] Ring-out: only the decay of that hit, nothing new.`,
    `Length: ${len} seconds (${mmss(len)}).`,
  ].join("\n");
}

const musicBody = (model: string, prompt: string): object => ({
  contents: [{ parts: [{ text: prompt }] }],
  // Lyria 4 answers with its song plan as text beside the audio, as Google's own request asks for.
  generationConfig: { responseModalities: model === LYRIA_4.id ? ["AUDIO", "TEXT"] : ["AUDIO"] },
});

const extOf = (mimeType: string): string => (/wav/.test(mimeType) ? "wav" : "mp3");

// What audio/bgm.json says about the music it lists. `direction` is what Claude wrote (script.json's
// "bgm", or score.txt), and `prompt` what was sent for it. A bgm.json from before Lyria 4 has none of
// these: its music is always kept.
interface Saved {
  direction?: string;
  bpm?: number;
  model?: string;
  prompt?: string;
}

const metaFile = (work: string): string => join(work, "audio", "bgm.json");

// Writes audio/bgm.json through a file beside it, so a stop or a full disk part way leaves the last one
// whole: a bgm.json that cannot be read would leave the music it listed without a record.
function writeMeta(work: string, meta: object): void {
  const file = metaFile(work);
  writeFileSync(`${file}.tmp`, JSON.stringify(meta, null, 2));
  renameSync(`${file}.tmp`, file);
}

// Saves music that bgm.json is about to list at `file` (relative to <work>), written beside it first so a
// full disk leaves what was there. `replacing` drops the bgm.json that describes other music before the
// file changes: a stop before the new bgm.json is written then leaves music that no record lists, which
// the next run keeps and asks about, rather than music recorded as another piece.
function saveMusic(work: string, file: string, data: Buffer, replacing: boolean): void {
  const path = join(work, file);
  writeFileSync(`${path}.tmp`, data);
  if (replacing) rmSync(metaFile(work), { force: true });
  renameSync(`${path}.tmp`, path);
}

// Music files in `dir` (relative to <work>) that `name` picks and `listed` (what bgm.json lists) leaves
// out: an earlier run left them, or a run stopped before recording them.
function strays(work: string, dir: string, name: RegExp, listed: string[]): string[] {
  const abs = join(work, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => name.test(f))
    .map((f) => `${dir}/${f}`)
    .filter((f) => !listed.includes(f))
    .sort();
}

// Nothing says what such files were made for, so they are neither paid for again by making music over
// them nor taken as music for this direction: the run stops, and only --new replaces them.
const strayError = (files: string[], make: string, fresh: string): Error =>
  new Error(
    `Not in audio/bgm.json: ${files.join(", ")}. An earlier run left these files, or stopped before recording them, so they are kept and not taken as music for this direction; nothing was generated. Move them away to make ${make}, or ${fresh}.`
  );

// What a run left of the music it was saving when it stopped (saveMusic): <name>.<ext>.tmp beside the
// place of each piece or take in `names` (in `dir`, relative to <work>). It was paid for, may be whole or
// cut off, and no record lists it: it is not taken, moved or written over, so no music is made in its place.
function cutShort(work: string, dir: string, names: string[]): string[] {
  return names
    .flatMap((n) => [`${dir}/${n}.mp3.tmp`, `${dir}/${n}.wav.tmp`])
    .filter((f) => existsSync(join(work, f)));
}

const cutShortError = (files: string[], rerun: string): Error => {
  const [it, is] = files.length === 1 ? ["it", "is"] : ["them", "are"];
  return new Error(
    `Left by a run that stopped while saving music: ${files.join(", ")}. ${files.length === 1 ? "It" : "They"} may be whole or cut off, and no record lists ${it}, so ${it} ${is} kept as ${it} ${is} and nothing was generated. Listen to ${it} and move ${it} out of audio/ (under a name that no file has yet, to keep ${it}), then ${rerun}.`
  );
};

// Stops the run before anything is asked when a stopped run's .tmp (`left`) or music bgm.json does not
// list (`stray`) is in the way, naming both at once: moving what is named lets the next run go on.
// `rerun` is what runs then, `make` what the strays stand in the way of, `fresh` what --new does.
function stopBefore(
  left: string[],
  stray: string[],
  rerun: string,
  make: string,
  fresh: string
): void {
  if (!stray.length) {
    if (left.length) throw cutShortError(left, rerun);
    return;
  }
  if (!left.length) throw strayError(stray, make, fresh);
  throw new Error(
    `${cutShortError(left, `move the files below as well, and ${rerun}`).message}\n${strayError(stray, make, `with the .tmp moved, ${fresh}`).message}`
  );
}

function readMeta(work: string): Json | null {
  const file = join(work, "audio", "bgm.json");
  if (!existsSync(file)) return null;
  try {
    const v = readJson(file);
    return isRecord(v) ? v : null;
  } catch {
    return null; // not JSON: nothing in it can be kept
  }
}

function saved(m: Json): Saved {
  const { direction, bpm, model, prompt } = m;
  return {
    ...(typeof direction === "string" ? { direction } : {}),
    ...(typeof bpm === "number" ? { bpm } : {}),
    ...(typeof model === "string" ? { model } : {}),
    ...(typeof prompt === "string" ? { prompt } : {}),
  };
}

function savedPiece(work: string): (Saved & { file: string; seconds?: number }) | null {
  const m = readMeta(work);
  const file = m?.file;
  if (!m || typeof file !== "string" || !existsSync(join(work, "audio", file))) return null;
  return { file, ...saved(m), ...(typeof m.seconds === "number" ? { seconds: m.seconds } : {}) };
}

function savedTakes(work: string): (Saved & { takes: string[] }) | null {
  const m = readMeta(work);
  if (!m || !Array.isArray(m.takes)) return null;
  const takes = m.takes.filter(
    (f: unknown): f is string => typeof f === "string" && existsSync(join(work, f))
  );
  return { takes, ...saved(m) };
}

const takeNumber = (file: string): number => Number(/take(\d+)\./.exec(file)?.[1] ?? 0);
const numbers = (ns: number[]): string => ns.join(", ");

// A piece or the takes, and the lines to show about them: what was kept, what failed, what to run.
export interface Made<T> {
  made: T;
  lines: string[];
}

function keptPieceLines(
  work: string,
  kept: Saved & { file: string; seconds?: number },
  script: Script,
  seconds: number
): string[] {
  const model = script.bgmModel;
  const notes = [
    kept.direction === undefined &&
      `it was made before bgm.json recorded its direction, so it is kept whatever "bgm" says now`,
    kept.model !== undefined && kept.model !== model && `script.json now asks for ${model}`,
    kept.model === LYRIA_4.id &&
      kept.seconds !== undefined &&
      Math.abs(kept.seconds - seconds) >= 1 &&
      `it was planned to end at ${mmss(kept.seconds)}, and the film now runs ${mmss(seconds)}`,
  ].filter((n): n is string => !!n);
  return [
    `bgm: kept audio/${kept.file} from the last run${kept.model ? ` (${kept.model})` : ""}; nothing was generated${notes.length ? `: ${notes.join("; ")}` : ""}.`,
    `"motion-render bgm ${work} --new" replaces it with a new piece (${cost(model, 1)}).`,
  ];
}

// Writes audio/bgm.<ext> from script.json's "bgm", unless the piece there was made for the same
// direction (or before bgm.json recorded one). `fresh` (--new) makes a new one anyway. A request
// that fails saves nothing and leaves the kept piece as it was. Another bgm run on the film stops it.
export function bgm(
  work: string,
  script: Script,
  seconds: number,
  fresh = false
): Promise<Made<string>> {
  return holdingBgm(work, () => makePiece(work, script, seconds, fresh));
}

async function makePiece(
  work: string,
  script: Script,
  seconds: number,
  fresh: boolean
): Promise<Made<string>> {
  const dir = join(work, "audio");
  const kept = savedPiece(work);
  const model = script.bgmModel;
  if (kept && !fresh && (kept.direction === undefined || kept.direction === script.bgm))
    return { made: join(dir, kept.file), lines: keptPieceLines(work, kept, script, seconds) };
  if (kept && !fresh)
    console.error(`bgm: "bgm" in script.json changed since the last piece: making a new one`);
  const listed = kept ? [`audio/${kept.file}`] : [];
  stopBefore(
    cutShort(work, "audio", ["bgm"]),
    fresh ? [] : strays(work, "audio", /^bgm\.(mp3|wav)$/, listed),
    `"motion-render bgm ${work}${fresh ? " --new" : ""}" makes a new piece (${cost(model, 1)})`,
    "a new piece",
    `"motion-render bgm ${work} --new" replaces them with a new piece (${cost(model, 1)})`
  );
  mkdirSync(dir, { recursive: true });
  const prompt = piecePrompt(script.bgm, seconds, model);
  console.error(`bgm: asking ${model} for one piece (${cost(model, 1)})`);
  let audio;
  try {
    audio = await generateAudio(model, musicBody(model, prompt), MUSIC);
  } catch (e) {
    throw new Error(
      `${errorMessage(e)}\nNothing was saved${kept ? `; audio/${kept.file} is as it was` : ""}. To try again: motion-render bgm ${work}${fresh ? " --new" : ""} (${cost(model, 1)})`
    );
  }
  const file = `bgm.${extOf(audio.mimeType)}`;
  saveMusic(work, join("audio", file), audio.data, true);
  if (audio.text) writeFileSync(join(dir, "bgm.plan.txt"), `${audio.text}\n`);
  const meta = {
    file,
    prompt,
    direction: script.bgm,
    model,
    seconds: Math.round(seconds * 10) / 10,
  };
  writeMeta(work, meta);
  return { made: join(dir, file), lines: [] };
}

type Plan = { takes: string[]; todo: number[]; lines: string[] };

// Which takes to keep and which to make. Takes made for the same direction and tempo are kept (all of
// them when bgm.json is from before Lyria 4), and only the missing ones are made, with the model and
// the prompt (the film's times) the kept ones were asked for.
function keepOrMake(work: string, last: ReturnType<typeof savedTakes>, ask: Required<Saved>): Plan {
  const { direction, bpm, model, prompt } = ask;
  if (!last || !last.takes.length) return { takes: [], todo: ALL_TAKES, lines: [] };
  if (last.direction !== undefined && (last.direction !== direction || last.bpm !== bpm)) {
    console.error(`bgm: score.txt or "bpm" changed since the last takes: making ${TAKES} new ones`);
    return { takes: [], todo: ALL_TAKES, lines: [] };
  }
  const takes = [...last.takes];
  const missing = ALL_TAKES.filter((n) => !takes.some((f) => takeNumber(f) === n));
  const sameModel = last.model === model;
  if (missing.length && sameModel && last.prompt === prompt)
    return { takes, todo: missing, lines: [] };
  const why = sameModel
    ? "the film's times changed since the kept takes were asked for"
    : `the kept takes were made with ${last.model ?? "an earlier version"} while script.json asks for ${model}`;
  const lines = missing.length
    ? [`bgm: takes ${numbers(missing)} are missing, and ${why}: not filled in.`]
    : [];
  lines.push(
    `bgm: kept takes ${numbers(takes.map(takeNumber))} from the last run; nothing was generated. "motion-render bgm ${work} --new" makes ${TAKES} new takes (${cost(model, TAKES)}).`
  );
  return { takes, todo: [], lines };
}

// What stops a run from making takes `ns` before it asks for anything: the .tmp a run left while saving
// one of them, and, unless --new (`listed` null), a file of one of them, in either format, that bgm.json
// (`listed`) does not list. Both the check before asking and the hint after takes fail use it, so the
// hint names all the next run stops on.
function takeBlockers(
  work: string,
  ns: number[],
  listed: string[] | null
): { left: string[]; stray: string[] } {
  const left = cutShort(
    work,
    "audio/bgm",
    ns.map((n) => `take${n}`)
  );
  const stray =
    listed === null
      ? []
      : strays(work, "audio/bgm", /^take\d+\.(mp3|wav)$/, listed).filter((f) =>
          ns.includes(takeNumber(f))
        );
  return { left, stray };
}

// The plan for this run. `fresh` (--new) keeps none. A take to be made that a stopped run left as a
// .tmp stops the run before anything is asked, and so does one whose file is there but not in bgm.json,
// in either format, unless --new asks to replace it.
function takePlan(work: string, ask: Required<Saved>, fresh: boolean): Plan {
  const last = fresh ? null : savedTakes(work);
  const plan = keepOrMake(work, last, ask);
  const { left, stray } = takeBlockers(work, plan.todo, fresh ? null : (last?.takes ?? []));
  stopBefore(
    left,
    stray,
    `"motion-render bgm ${work}${fresh ? " --new" : ""}" makes takes ${numbers(plan.todo)} (${cost(ask.model, plan.todo.length)})`,
    `takes ${numbers(plan.todo)}`,
    `"motion-render bgm ${work} --new" makes ${TAKES} new takes (${cost(ask.model, TAKES)})`
  );
  return plan;
}

// After takes `ns` failed, the files that stop the run that makes them again (with --new when `fresh`)
// before it asks for anything, each with what it is, and what to do: none when nothing stops it. The
// files are found as that run will find them (takeBlockers, bgm.json as it is now). No path to move them
// to is given: a file the user keeps there would be written over.
function blockedLines(work: string, ns: number[], fresh: boolean, model: string): string[] {
  const { left, stray } = takeBlockers(work, ns, fresh ? null : (savedTakes(work)?.takes ?? []));
  const files = [...left, ...stray].sort();
  if (!files.length) return [];
  const again = `"motion-render bgm ${work}${fresh ? " --new" : ""}"`;
  const one = files.length === 1;
  return [
    ...files.map((f) =>
      left.includes(f)
        ? `bgm: take ${takeNumber(f)}: ${f} is what this run was saving when it failed: paid for, whole or cut off.`
        : `bgm: take ${takeNumber(f)}: ${f} is not one of these takes (an earlier run made it, or this run saved it and could not record it).`
    ),
    `bgm: ${again} stops on ${one ? "it" : "them"} and makes nothing. To keep ${one ? "it" : "them"}, move ${one ? "it" : "each"} out of audio/ under a name that no file has yet (a file already under that name would be lost); then ${again} makes takes ${numbers(ns)} (${cost(model, ns.length)}).`,
  ];
}

// What to run after some takes failed.
function failedLines(
  work: string,
  takes: string[],
  failed: string[],
  ns: number[],
  model: string
): string[] {
  const head = `bgm: ${failed.length} of ${TAKES} takes failed (${failed.join("; ")}). Takes ${numbers(takes.map(takeNumber))} are kept`;
  const billed = blockIsFree(model)
    ? "a take not stopped by the safety filters may already have been billed."
    : `on ${model} any failed take, one the safety filters blocked too, may already have been billed.`;
  const blocked = blockedLines(work, ns, false, model);
  if (!blocked.length)
    return [
      `${head}. "motion-render bgm ${work}" makes only the missing ones (${cost(model, ns.length)}); ${billed}`,
    ];
  return [`${head}; ${billed}`, ...blocked];
}

// Writes audio/bgm/take<n>.<ext> from <work>/score.txt, the music direction Claude writes after the
// narration has fixed the times, and returns the takes, relative to <work> (takePlan says which are
// kept). A take that fails is left out and named, and bgm.json is written after each take that comes
// back, so a stop part way keeps them. Another bgm run on the film stops it.
export function bgmTakes(
  work: string,
  script: Script,
  bpm: number,
  timing: Timing,
  fresh = false
): Promise<Made<string[]>> {
  return holdingBgm(work, () => makeTakes(work, script, bpm, timing, fresh));
}

async function makeTakes(
  work: string,
  script: Script,
  bpm: number,
  timing: Timing,
  fresh: boolean
): Promise<Made<string[]>> {
  const score = join(work, "score.txt");
  if (!existsSync(score))
    throw new Error(
      `write ${score} first: the music direction with the film's times (the motion-render-rich skill)`
    );
  const direction = readFileSync(score, "utf8").trim();
  const model = script.bgmModel;
  const prompt = takesPrompt(direction, bpm, timing, model);
  const { takes, todo, lines } = takePlan(work, { direction, bpm, model, prompt }, fresh);
  const failed: string[] = [];
  const failedNs: number[] = [];
  if (todo.length) {
    console.error(`bgm: asking ${model} for takes ${numbers(todo)} (${cost(model, todo.length)})`);
    mkdirSync(join(work, "audio", "bgm"), { recursive: true });
  }
  await inParallel(todo, TAKES, async (n) => {
    let saved = "";
    try {
      const audio = await generateAudio(model, musicBody(model, prompt), MUSIC);
      const file = join("audio", "bgm", `take${n}.${extOf(audio.mimeType)}`);
      saveMusic(work, file, audio.data, !takes.length);
      saved = file;
      if (audio.text)
        writeFileSync(join(work, "audio", "bgm", `take${n}.plan.txt`), `${audio.text}\n`);
      const listed = [...takes, file].sort();
      writeMeta(work, { takes: listed, prompt, direction, bpm, model });
      takes.splice(0, takes.length, ...listed);
    } catch (e) {
      const why = saved ? `saved as ${saved} but not recorded in audio/bgm.json: ` : "";
      failed.push(`take ${n}: ${why}${errorMessage(e)}`);
      failedNs.push(n);
      console.error(`motion-render: take ${n} failed: ${errorMessage(e)}`);
    }
  });
  failed.sort(); // "take <n>: ...", in the order of the takes
  failedNs.sort((a, b) => a - b);
  if (!takes.length) {
    const blocked = blockedLines(work, failedNs, fresh, model);
    throw new Error(
      `Lyria returned no take (${failed.join("; ")}).${blocked.length ? `\n${blocked.join("\n")}` : ` To try again: motion-render bgm ${work}${fresh ? " --new" : ""} (${cost(model, TAKES)})`}`
    );
  }
  if (failed.length) lines.push(...failedLines(work, takes, failed, failedNs, model));
  return { made: takes, lines };
}
