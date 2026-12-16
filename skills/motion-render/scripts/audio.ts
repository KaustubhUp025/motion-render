// ナレーション（Gemini TTS）を作り、Gemini の音声生成を呼び（BGM は music.ts）、ffmpeg で 1 本の音声に合成する。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { errorMessage, field, readJson } from "./json.ts";
import { limit } from "./limit.ts";
import { inParallel } from "./inorder.ts";
import type { Script } from "./work.ts";

// Lyria is served on v1beta only.
const API = "https://generativelanguage.googleapis.com/v1beta/models";
export const TIMEOUT_MS = 90_000; // a TTS request once hung for 15 minutes without this
const RETRIES = 3;

// How a Gemini call is waited on. Speech is cheap and quick, so a request that fails is asked again. A
// piece of music is billed per request and takes minutes, so one is given 300 s (what Google suggests
// for a full-length song) and is asked only once: a request that ran out of time, lost its connection,
// failed or came back without audio may still have been taken and billed. Only a rate limit (refused
// before any work) is asked again.
export interface Call {
  ms: number;
  paid: boolean;
}
const SPEECH: Call = { ms: TIMEOUT_MS, paid: false };
export const MUSIC: Call = { ms: 300_000, paid: true };
// An audio job (mixing a few minutes of sound, measuring a level) takes ffmpeg seconds. One still
// running after this is stuck, not slow.
export const FFMPEG_MS = 300_000;

interface Audio {
  mimeType: string;
  data: Buffer;
}

// One sound effect on the film timeline. `gain` multiplies its volume (it already holds the leveling).
export interface SfxTrack {
  file: string;
  start: number;
  duration: number;
  gain: number;
}

// Where each scene's narration and each sound effect go on the film timeline. `score` is the
// rendered score of a beat-synced film and the gain that sets its level against the narration.
export interface MixTiming {
  scenes: { id: string; start: number }[];
  total: number;
  sfx?: SfxTrack[];
  score?: { file: string; gain: number };
}

// ffmpeg-static downloads its binary in a postinstall script, which Claude Code's plugin dependency
// install does not run: fetch it on first use instead.
function bundledFfmpeg(): string | null {
  const require = createRequire(import.meta.url);
  let bin: unknown;
  try {
    bin = require("ffmpeg-static");
  } catch {
    return null; // package not installed
  }
  if (typeof bin !== "string") return null;
  if (existsSync(bin)) return bin;
  const installer = join(dirname(require.resolve("ffmpeg-static")), "install.js");
  if (!existsSync(installer)) return null;
  console.error("motion-render: downloading ffmpeg (first run only)...");
  spawnSync(process.execPath, [installer], {
    stdio: ["ignore", "inherit", "inherit"],
    cwd: dirname(installer),
  });
  return existsSync(bin) ? bin : null;
}

export function findFfmpeg(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  const bundled = bundledFfmpeg();
  if (bundled) return bundled;
  if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0) return "ffmpeg";
  throw new Error("ffmpeg not found: install ffmpeg or set FFMPEG_PATH");
}

interface FfmpegSyncOptions {
  ms?: number;
  maxBuffer?: number;
  /** written to ffmpeg's stdin */
  input?: Buffer;
  /** runs in all; an ffmpeg that runs past ms is run again until they are used up */
  tries?: number;
}

// Runs ffmpeg to the end and returns what it wrote to stdout. `what` names the job in errors
// ("tile the sheet"). An ffmpeg that runs past ms is killed instead of waited on (#51).
export function ffmpegSync(
  args: string[],
  what: string,
  { ms = FFMPEG_MS, maxBuffer = 64 * 1024 * 1024, input, tries = 1 }: FfmpegSyncOptions = {}
): Buffer {
  for (let n = 1; ; n++) {
    const r = spawnSync(findFfmpeg(), args, {
      input,
      maxBuffer,
      timeout: ms,
      killSignal: "SIGKILL",
    });
    if (r.error && "code" in r.error && r.error.code === "ETIMEDOUT") {
      if (n < tries) continue;
      throw new Error(
        `ffmpeg did not ${what} in ${ms / 1000}s${tries > 1 ? ` (${tries} tries)` : ""}`
      );
    }
    if (r.status !== 0)
      throw new Error(`ffmpeg could not ${what}: ${r.error?.message ?? String(r.stderr).trim()}`);
    return r.stdout;
  }
}

// Resolves with ffmpeg's exit code once it has exited.
export function exited(ff: ChildProcess): Promise<number | null> {
  return new Promise((ok, fail) => {
    ff.on("error", fail);
    ff.on("close", ok);
  });
}

// Kills an ffmpeg that ran past its limit. On macOS it first takes a second of samples of where its
// threads wait ("read 884" waits for input, "write" for the output's disk), so the error can say why
// it stopped (#117). Returns that, or null where it cannot be seen.
export function stopStuck(ff: ChildProcess): string | null {
  const waits = ff.pid === undefined ? null : waitsOf(ff.pid);
  ff.kill("SIGKILL");
  return waits;
}

function waitsOf(pid: number): string | null {
  if (process.platform !== "darwin") return null;
  const file = join(tmpdir(), `motion-render-ffmpeg-${pid}.txt`);
  const r = spawnSync("sample", [String(pid), "1", "-mayDie", "-file", file], {
    stdio: "ignore",
    timeout: 30_000,
  });
  if (r.status !== 0 || !existsSync(file)) return null;
  // the report's "Sort by top of stack" lines: "    read  (in libsystem_kernel.dylib)    884"
  const tops = (readFileSync(file, "utf8").split("Sort by top of stack")[1] ?? "")
    .split("\n\n")[0]!
    .split("\n")
    .flatMap((l) => /^\s+(\S+)\s+\(in .+\)\s+(\d+)$/.exec(l)?.slice(1, 3).join(" ") ?? []);
  return tops.length ? `ffmpeg was waiting in ${tops.join(", ")} (report: ${file})` : null;
}

// Waits for ffmpeg to exit, killing it if it runs past ms.
function finish(ff: ChildProcess, what: string, ms: number): Promise<number | null> {
  return limit(exited(ff), ms, what, () => stopStuck(ff));
}

export async function runFfmpeg(args: string[], ms = FFMPEG_MS): Promise<void> {
  const ff = spawn(findFfmpeg(), ["-y", "-loglevel", "error", ...args], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  const code = await finish(ff, `ffmpeg writing ${basename(args.at(-1) ?? "")}`, ms);
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
}

// Length of an audio file in seconds, from the Duration line ffmpeg prints for its input (no decoding).
export async function mediaSeconds(file: string, ms = FFMPEG_MS): Promise<number> {
  const ff = spawn(findFfmpeg(), ["-hide_banner", "-i", file], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  ff.stderr?.on("data", (d: Buffer) => (log += d.toString()));
  // ffmpeg exits with an error here because no output is given; only the Duration line matters.
  await finish(ff, `ffmpeg reading the length of ${basename(file)}`, ms);
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  if (!m) throw new Error(`could not read the length of ${file}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

// Average and peak level of an audio file in dBFS (ffmpeg's volumedetect). Silence reads as -91 dB or lower.
export async function volumeStats(
  file: string,
  ms = FFMPEG_MS
): Promise<{ mean: number; max: number }> {
  const args = ["-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-f", "null", "-"];
  const ff = spawn(findFfmpeg(), args, { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  ff.stderr?.on("data", (d: Buffer) => (log += d.toString()));
  const code = await finish(ff, `ffmpeg measuring ${basename(file)}`, ms);
  const level = (name: string): number => {
    const v = new RegExp(`${name}: (-?[\\d.]+|-inf) dB`).exec(log)?.[1];
    return v === "-inf" ? -120 : Number(v ?? NaN);
  };
  const mean = level("mean_volume"),
    max = level("max_volume");
  if (code !== 0 || !Number.isFinite(mean) || !Number.isFinite(max))
    throw new Error(`could not measure the level of ${file} (ffmpeg exited with ${code})`);
  return { mean, max };
}

// A provider's "too many requests" (HTTP 429). Calls run several at once, so a rate limit is a normal
// answer: the call waits `wait` ms and tries again without using up one of its attempts.
export class Busy extends Error {
  wait: number;
  constructor(message: string, wait: number) {
    super(message);
    this.wait = wait;
  }
}
// Most a call waits on rate limits, in time and in tries, before a 429 counts as a failed attempt.
const BUSY_TOTAL_MS = 180_000;
const BUSY_TRIES = 10;

// Gemini's RetryInfo in a 429's body ("retryDelay": "23s").
function retryDelay(body: unknown): unknown {
  const details = field(field(body, "error"), "details");
  return Array.isArray(details)
    ? details.map((d: unknown) => field(d, "retryDelay")).find((d) => typeof d === "string")
    : undefined;
}

// The wait a speech or sound-effect 429 asks for: Gemini's RetryInfo or a Retry-After header in
// seconds, else `fallback` ms. Never more than a minute at a time: these calls are free to ask again.
export function busyWait(body: unknown, retryAfter: string | null, fallback: number): number {
  const delay = retryDelay(body);
  const s = typeof delay === "string" ? parseFloat(delay) : Number(retryAfter ?? NaN);
  return Math.min(60_000, Number.isFinite(s) && s >= 0 ? s * 1000 : fallback);
}

// The least a paid call's 429 asks it to wait, in ms: the later of Gemini's RetryInfo and a
// Retry-After header (seconds or an HTTP date), each only when valid; null when neither is. Never cut
// short, so a paid request is not sent before the provider said it would take it.
function paidWait(body: unknown, retryAfter: string | null): number | null {
  const delay = retryDelay(body);
  const after = retryAfter?.trim() ?? "";
  const waits = [
    typeof delay === "string" && /^\d+(\.\d+)?s$/.test(delay) ? parseFloat(delay) * 1000 : NaN,
    /^\d+$/.test(after)
      ? Number(after) * 1000
      : /^[A-Za-z]{3}\b/.test(after) // an HTTP date starts with its day's name
        ? Date.parse(after) - Date.now()
        : NaN,
  ].filter(Number.isFinite);
  return waits.length ? Math.max(0, ...waits) : null;
}

// Runs `attempt` up to `tries` times, logging each failure under `label`, and rethrows the last error.
export async function withRetries<T>(
  label: string,
  attempt: () => Promise<T>,
  tries = RETRIES
): Promise<T> {
  let last: unknown;
  let waited = 0,
    waits = 0;
  for (let i = 1; i <= tries;) {
    try {
      return await attempt();
    } catch (e) {
      last = e;
      if (e instanceof Busy && waits < BUSY_TRIES && waited + e.wait <= BUSY_TOTAL_MS) {
        console.error(`motion-render: ${label} is rate-limited, trying again in ${e.wait / 1000}s`);
        waited += e.wait;
        waits++;
        await new Promise((ok) => setTimeout(ok, e.wait));
        continue;
      }
      console.error(`motion-render: ${label} attempt ${i}/${tries} failed: ${errorMessage(e)}`);
      i++;
    }
  }
  throw last;
}

// The first inline part of a generateContent response that is audio and holds sound, and its text
// parts joined: Lyria answers with its song plan as text before, between or after the audio. Any other
// inline part (an image, an empty audio part) is passed over.
function audioParts(json: unknown): { audio: Audio | null; text: string } {
  const candidates = field(json, "candidates");
  const first: unknown = Array.isArray(candidates) ? candidates[0] : undefined;
  const list = field(field(first, "content"), "parts");
  let audio: Audio | null = null;
  const text: string[] = [];
  for (const p of Array.isArray(list) ? list : []) {
    const t = field(p, "text");
    if (typeof t === "string" && t.trim()) text.push(t.trim());
    const inline = field(p, "inlineData");
    const mimeType = field(inline, "mimeType");
    const data = field(inline, "data");
    const sound = typeof mimeType === "string" && /^audio\//i.test(mimeType);
    if (audio || !sound || typeof data !== "string") continue;
    const bytes = Buffer.from(data, "base64");
    if (bytes.length) audio = { mimeType, data: bytes };
  }
  return { audio, text: text.join("\n\n") };
}

// Why a response without audio was blocked: a blocked prompt sets promptFeedback.blockReason, a blocked
// answer the candidate's finishReason. Null when nothing says it was blocked.
function blockReason(json: unknown): string | null {
  const feedback = field(json, "promptFeedback");
  const candidates = field(json, "candidates");
  const first: unknown = Array.isArray(candidates) ? candidates[0] : undefined;
  const [reason, message] = [
    [field(feedback, "blockReason"), field(feedback, "blockReasonMessage")],
    [field(first, "finishReason"), field(first, "finishMessage")],
  ].find(([r]) => typeof r === "string" && r !== "STOP") ?? [null, null];
  if (typeof reason !== "string") return null;
  return typeof message === "string" && message ? `${reason}: ${message}` : reason;
}

const timedOut = (e: unknown): boolean => field(e, "name") === "TimeoutError";

// Why a paid request that failed is not asked again.
const ONCE = "Not asked again: the request may already have been billed";

async function post(model: string, key: string, body: object, call: Call): Promise<unknown> {
  try {
    const res = await fetch(`${API}/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(call.ms),
    });
    const json: unknown = await res.json();
    if (!res.ok) {
      const detail = field(field(json, "error"), "message");
      const msg = `HTTP ${res.status} ${typeof detail === "string" ? detail : ""}`.trim();
      if (res.status === 429) {
        const after = res.headers.get("retry-after");
        const wait = call.paid ? (paidWait(json, after) ?? 5_000) : busyWait(json, after, 5_000);
        throw new Busy(`${model}: ${msg}`, wait);
      }
      throw new Error(msg);
    }
    return json;
  } catch (e) {
    if (e instanceof Busy) throw e;
    const why = call.paid && timedOut(e) ? `no answer in ${call.ms / 1000}s` : errorMessage(e);
    throw new Error(`${model}: ${why}${call.paid ? `. ${ONCE}` : ""}`, { cause: e });
  }
}

// Calls Gemini generateContent and returns the first inline audio part, with the text parts beside it.
// Speech is asked up to 3 times; music once, and again only after a rate limit's wait.
export async function generateAudio(
  model: string,
  body: object,
  call: Call = SPEECH
): Promise<Audio & { text: string }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set (needed for narration and BGM)");
  const attempt = async (): Promise<Audio & { text: string }> => {
    const json = await post(model, key, body, call);
    const { audio, text } = audioParts(json);
    if (audio) return { ...audio, text };
    const blocked = call.paid ? blockReason(json) : null;
    if (blocked)
      throw new Error(
        `${model}: the request was blocked (${blocked}). Blocked requests are not billed; asking the same again would be blocked again, so rewrite the direction`
      );
    throw new Error(`${model}: no audio in the response${call.paid ? `. ${ONCE}` : ""}`);
  };
  return withRetries(model, attempt, call.paid ? 1 : RETRIES);
}

// Gemini TTS returns WAV, or raw 16-bit PCM ("audio/L16;rate=24000") on some models: always store WAV.
function toWav({ mimeType, data }: Audio): Buffer {
  if (data.subarray(0, 4).toString() === "RIFF") return data;
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 24000);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export function wavSeconds(file: string): number {
  const b = readFileSync(file);
  let rate = 0,
    align = 0,
    size = 0;
  for (let o = 12; o + 8 <= b.length; o += 8 + b.readUInt32LE(o + 4)) {
    const id = b.toString("ascii", o, o + 4);
    if (id === "fmt ") {
      rate = b.readUInt32LE(o + 12);
      align = b.readUInt16LE(o + 20);
    }
    if (id === "data") {
      size = Math.min(b.readUInt32LE(o + 4), b.length - o - 8);
      break;
    }
  }
  if (!rate || !align) throw new Error(`${file}: not a PCM WAV file`);
  return size / (rate * align);
}

// Scenes narrated at once. One by one, 14 scenes took 74 s; a rate limit makes a call wait (Busy).
const TTS_AT_ONCE = 4;

// Writes audio/<scene id>.wav for each scene. A scene is regenerated only when its narration text changed.
export async function narrate(work: string, script: Script): Promise<void> {
  const dir = join(work, "audio");
  mkdirSync(dir, { recursive: true });
  const todo = script.scenes.filter((s) => {
    const wav = join(dir, `${s.id}.wav`),
      txt = join(dir, `${s.id}.txt`);
    return !(existsSync(wav) && existsSync(txt) && readFileSync(txt, "utf8") === s.narration);
  });
  await inParallel(todo, TTS_AT_ONCE, async (s) => {
    const wav = join(dir, `${s.id}.wav`),
      txt = join(dir, `${s.id}.txt`);
    console.error(`narration: ${s.id}`);
    const audio = await generateAudio(script.ttsModel, {
      contents: [{ parts: [{ text: s.narration }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: script.voice } } },
      },
    });
    writeFileSync(wav, toWav(audio));
    writeFileSync(txt, s.narration);
  });
}

export function bgmFile(work: string): string {
  const meta = join(work, "audio", "bgm.json");
  if (!existsSync(meta)) throw new Error(`no BGM yet: run "motion-render bgm ${work}"`);
  const file = field(readJson(meta), "file");
  if (typeof file !== "string")
    throw new Error(`${meta} is malformed: run "motion-render bgm ${work}" again`);
  return join(work, "audio", file);
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

// One sound effect as a filter chain from input `input` to [label]: cut to its length (generated audio can
// run long), leveled by `gain`, faded at both ends so it cannot click, and delayed to its start.
export function sfxChain(input: number, t: SfxTrack, label: string): string {
  const fade = Math.min(0.25, t.duration / 3);
  return [
    `[${input}:a]atrim=0:${t.duration},asetpts=PTS-STARTPTS,aresample=44100`,
    "aformat=channel_layouts=stereo",
    `volume=${t.gain.toFixed(4)}`,
    "afade=t=in:d=0.01",
    `afade=t=out:st=${round(t.duration - fade)}:d=${round(fade)}`,
    `adelay=${Math.round(t.start * 1000)}:all=1[${label}]`,
  ].join(",");
}

// Narration at each scene's start + lead, BGM at a constant level underneath (ducking made it pump),
// and the sound effects at their times.
const LOOP_FROM = 30; // s into the BGM where a return lands, past its intro
const LOOP_FADE = 3; // s of crossfade at each return
// s at the end of the BGM left out when it loops: its closing bars fade out, and crossfading a fade
// into the next pass leaves the music thin for a few seconds. The film fades out on its own.
const LOOP_TAIL = 6;

export interface BgmLoop {
  inputs: string[]; // ffmpeg input arguments for the BGM, in order from input number `first`
  chains: string[]; // filters that make the long-enough BGM
  label: string; // the stream to take the BGM from
}

// A BGM shorter than the film carries on as the same piece: after its first pass it goes back to a
// point past its intro (never to its start, which sounds like a new piece beginning) and crossfades
// there, as many times as the film needs. Every pass stops before the closing bars. Each return reads
// the file again as its own input, seeked past the intro: splitting one input with asplit stops the
// music at the first crossfade with the bundled ffmpeg 6.0.
export function bgmLoop(
  file: string,
  first: number,
  len: number,
  total: number,
  out: string
): BgmLoop {
  if (len >= total) return { inputs: ["-i", file], chains: [], label: `${first}:a` };
  if (len < 4 * LOOP_FADE + LOOP_TAIL)
    return { inputs: ["-stream_loop", "-1", "-i", file], chains: [], label: `${first}:a` };
  const body = round(len - LOOP_TAIL);
  const from = round(Math.min(LOOP_FROM, len / 4));
  const returns = Math.ceil((total - body) / (body - from - LOOP_FADE));
  const inputs = ["-t", String(body), "-i", file];
  const chains: string[] = [];
  let last = `${first}:a`;
  for (let i = 1; i <= returns; i++) {
    inputs.push("-ss", String(from), "-t", String(round(body - from)), "-i", file);
    const next = i === returns ? out : `${out}${i}`;
    chains.push(`[${last}][${first + i}:a]acrossfade=d=${LOOP_FADE}:c1=tri:c2=tri[${next}]`);
    last = next;
  }
  return { inputs, chains, label: out };
}

// The BGM input and how to shape it. A rendered score already has the film's length and its own
// ending, so it plays as it is, leveled against the narration, with only a short fade at the very end.
// Any other BGM loops to the film's length, fades in, and fades out over the last 3 s.
async function bgmInput(
  work: string,
  script: Script,
  timing: MixTiming,
  first: number
): Promise<BgmLoop & { shape: string }> {
  const total = timing.total;
  if (timing.score) {
    const fade = Math.max(0, total - 0.5);
    return {
      inputs: ["-i", timing.score.file],
      chains: [],
      label: `${first}:a`,
      shape: `volume=${timing.score.gain.toFixed(4)},afade=t=out:st=${fade}:d=0.5`,
    };
  }
  const file = bgmFile(work);
  const loop = bgmLoop(file, first, await mediaSeconds(file), total, "bgmx");
  const shape = `volume=${script.bgmVolume},afade=t=in:d=0.8,afade=t=out:st=${Math.max(0, total - 3)}:d=3`;
  return { ...loop, shape };
}

export async function mix(
  work: string,
  script: Script,
  timing: MixTiming,
  out: string
): Promise<void> {
  const inputs: string[] = [],
    chains: string[] = [],
    labels: string[] = [];
  timing.scenes.forEach((s, i) => {
    inputs.push("-i", join(work, "audio", `${s.id}.wav`));
    const ms = Math.round((s.start + script.lead) * 1000);
    chains.push(`[${i}:a]atempo=${script.speed},adelay=${ms}:all=1[n${i}]`);
    labels.push(`[n${i}]`);
  });
  const b = timing.scenes.length,
    total = timing.total;
  const loop = await bgmInput(work, script, timing, b);
  inputs.push(...loop.inputs);
  const fxFirst = b + loop.inputs.filter((a) => a === "-i").length;
  const sfx = timing.sfx ?? [];
  const fx = sfx.map((t, i) => {
    inputs.push("-i", t.file);
    return { chain: sfxChain(fxFirst + i, t, `s${i}`), label: `[s${i}]` };
  });
  const graph = [
    ...chains,
    `${labels.join("")}amix=inputs=${labels.length}:normalize=0,aresample=44100,pan=stereo|c0=c0|c1=c0,apad=whole_dur=${total}[nar]`, // full level on both sides (an automatic upmix drops mono speech by 3 dB)
    ...loop.chains,
    `[${loop.label}]atrim=0:${total},asetpts=PTS-STARTPTS,aresample=44100,aformat=channel_layouts=stereo,${loop.shape}[bgm]`,
    ...fx.map((f) => f.chain),
    // latency=1: the limiter looks ahead by its attack (5 ms) and delays the sound by as much unless
    // told to make up for it; the MP4's own sound showed every part 5.0 ms late (#58)
    `[nar][bgm]${fx.map((f) => f.label).join("")}amix=inputs=${2 + fx.length}:normalize=0,alimiter=limit=0.95:latency=1[out]`,
  ].join(";");
  await runFfmpeg([
    ...inputs,
    "-filter_complex",
    graph,
    "-map",
    "[out]",
    "-t",
    String(total),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    out,
  ]);
}

// The time of picture j of the `blur` pictures averaged into frame k: spread over half a frame (a
// 180° shutter) around the frame's own time, so a hit stays on its frame.
export function pictureTime(k: number, j: number, fps: number, blur: number): number {
  return Math.max(0, k / fps + ((j + 0.5) / blur - 0.5) * (0.5 / fps));
}

// A finishing layer for encodeArgs: `graph(input, output)` is the filtergraph from the blurred
// picture to the finished one (look.ts). With `plain`, the picture before the finish is also written
// there, small and grey, for sync to measure the film's own motion: light the finish adds is not the
// film reacting to the music.
export interface Finish {
  graph: (input: string, output: string) => string;
  plain?: { file: string; w: number; h: number };
}

// ffmpeg arguments that read PNG frames from stdin and mux them with the mixed audio into an MP4.
// With blur > 1, stdin carries `blur` pictures per frame, which are averaged into one: the motion
// blur of a camera shutter. Without a finish, the arguments are what they were before looks.
export function encodeArgs(
  fps: number,
  audio: string,
  out: string,
  blur = 1,
  finish?: Finish
): string[] {
  const n = blur;
  const tmix = `tmix=frames=${n},select='eq(mod(n\\,${n})\\,${n - 1})',setpts=N/(${fps}*TB)`;
  const rate = n > 1 ? ["-fps_mode", "cfr", "-r", String(fps)] : [];
  const x264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "medium"];
  const aac = ["-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out];
  const input = ["-f", "image2pipe", "-framerate", String(fps * n), "-i", "-", "-i", audio];
  if (!finish)
    return [
      ["-y", "-loglevel", "error"],
      input,
      ["-map", "0:v", "-map", "1:a"],
      n > 1 ? ["-vf", tmix, ...rate] : [],
      x264,
      aac,
    ].flat();
  const p = finish.plain;
  // YUV from the start: the finish works on it, and the grey copy is its Y plane, scaled down.
  const head = `[0:v]${n > 1 ? `${tmix},` : ""}format=yuv420p`;
  const graph = p
    ? `${head},split[mr_l][mr_p];${finish.graph("mr_l", "mr_v")};[mr_p]extractplanes=y,scale=${p.w}:${p.h}:flags=area[mr_g]`
    : `${head}[mr_l];${finish.graph("mr_l", "mr_v")}`;
  return [
    ["-y", "-loglevel", "error"],
    input,
    ["-filter_complex", graph],
    ["-map", "[mr_v]", "-map", "1:a", ...rate],
    x264,
    aac,
    p ? ["-map", "[mr_g]", ...rate, "-c:v", "ffv1", "-an", p.file] : [],
  ].flat();
}
