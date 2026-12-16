// Scoring a beat-synced film from a music file the user put in audio/choices instead of a take:
// "score" measures the file itself, the takes and the narration stay as they were, a result made
// from other music is not mixed, and naming the take again brings the first score back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { decodeMono } from "../skills/motion-render/scripts/signal.ts";
import { measureTempo } from "../skills/motion-render/scripts/tempo.ts";
import {
  measureTake,
  renderScore,
  savedTake,
  writeWav,
} from "../skills/motion-render/scripts/score.ts";
import { runScore, runSync, scoreInput } from "../skills/motion-render/scripts/beatcli.ts";
import { drumTrack, tempDir, workDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");

// Set by a test: runs around the next read of the music "score" plays (decodeStereo).
const played = vi.hoisted(() => ({
  around: undefined as ((read: () => void) => void) | undefined,
}));
vi.mock("../skills/motion-render/scripts/signal.ts", async (load) => {
  const real = await load<typeof import("../skills/motion-render/scripts/signal.ts")>();
  return {
    ...real,
    decodeStereo: (file: string, filter?: string): Float32Array => {
      const around = played.around;
      played.around = undefined;
      let x = new Float32Array();
      const read = (): void => void (x = real.decodeStereo(file, filter));
      if (around) around(read);
      else read();
      return x;
    },
  };
});

const BPM = 120,
  BAR = 240 / BPM;
const SCRIPT = {
  bgm: "-",
  bpm: BPM,
  scenes: [
    { id: "intro", narration: "a", section: "intro" },
    { id: "drop", narration: "b", section: "drop" },
  ],
};
const LOUD = new Array<"loud">(12).fill("loud");

// A work with take 1 measured, and the film's bar count.
function work(): { dir: string; bars: number } {
  const dir = workDir(SCRIPT, { intro: 1.3, drop: 1.0 });
  for (const d of ["audio/bgm", "audio/choices", "film/kit"])
    mkdirSync(join(dir, d), { recursive: true });
  const take1 = ["pad", "pad", "drums", "drums", ...LOUD] as ("pad" | "drums" | "loud")[];
  writeWav(drumTrack(BPM, 0.3, take1), join(dir, "audio", "bgm", "take1.wav"));
  const take = measureTake(dir, "audio/bgm/take1.wav", 1, BPM);
  writeFileSync(join(dir, "audio", "bgm", "takes.json"), JSON.stringify([take]));
  const timing = writeTiming(dir, loadScript(dir));
  return { dir, bars: Math.ceil(timing.total / BAR - 1e-6) };
}

const score = (dir: string, cut: object, bpm = BPM): void =>
  writeFileSync(join(dir, "script.json"), JSON.stringify({ ...SCRIPT, bpm, score: cut }));

const stale =
  (dir: string): (() => unknown) =>
  () =>
    scoreInput(dir, loadScript(dir), -20);

const hash = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

// Every file "score" must leave as it was: the takes and their measurements, the narration and the
// timing.
function kept(dir: string): Record<string, string> {
  const files = [
    ...readdirSync(join(dir, "audio", "bgm")).map((f) => join("audio", "bgm", f)),
    "audio/intro.wav",
    "audio/drop.wav",
    "timing.json",
  ];
  return Object.fromEntries(files.map((f) => [f, hash(join(dir, f))]));
}

// What the film is built from after "score".
const made = (dir: string): string[] =>
  ["audio/score.wav", "audio/hits.json", "audio/score.json", "film/kit/timing.js"].map((f) =>
    hash(join(dir, f))
  );

// How far a rendered score's downbeats sit from the film's bar lines, in s.
function offBars(wav: string): number {
  const { first } = measureTempo(decodeMono(wav), BPM);
  const off = ((first % BAR) + BAR) % BAR;
  return Math.min(off, BAR - off);
}

let log: string[];
beforeEach(() => {
  log = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("score makes no request");
    })
  );
  vi.spyOn(console, "log").mockImplementation((s: string) => void log.push(s));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  played.around = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a score from a file in audio/choices", () => {
  it("measures the file itself, keeps the takes, and comes back to the take's score", async () => {
    const { dir, bars } = work();
    const take = { take: 1, bars: `4-${3 + bars}` };
    score(dir, take);
    await runScore(dir);
    const first = made(dir);
    const before = kept(dir);

    // the same tempo, its downbeats 47 ms after the take's, 12 bars long
    const alt = { file: "audio/choices/alt.wav", bars: `0-${bars - 1}` };
    writeWav(drumTrack(BPM, 0.347, LOUD), join(dir, alt.file));
    score(dir, alt);
    expect(stale(dir)).toThrow(/changed since the score was made/);
    await runScore(dir);
    expect(log.join("\n")).toMatch(/^take 0: audio\/choices\/alt\.wav {2}120 BPM, .*, 12 bars$/m);
    expect(offBars(join(dir, "audio", "score.wav"))).toBeLessThan(0.008);
    expect(scoreInput(dir, loadScript(dir), -20).gain).toBeGreaterThan(0);
    // the take's bar starts played on this file, as a measurement of other music would: 47 ms late
    const out = tempDir();
    const wrong = { ...savedTake(dir, 1), file: alt.file, sha256: hash(join(dir, alt.file)) };
    renderScore(dir, loadScript(dir), loadTiming(dir), wrong, { out });
    expect(offBars(join(out, "score.wav"))).toBeGreaterThan(0.03);

    // its bars are counted on the file, and its table comes before the refusal
    log = [];
    score(dir, { ...alt, bars: "0-13" });
    await expect(runScore(dir)).rejects.toThrow(/bar 13 is past the take's 12 bars/);
    expect(log.join("\n")).toMatch(/^take 0: audio\/choices\/alt\.wav/);

    // other music under the same name, other bars, another tempo: "score" again first
    score(dir, alt);
    await runScore(dir);
    writeWav(drumTrack(BPM, 0.3, LOUD), join(dir, alt.file));
    expect(stale(dir)).toThrow(/changed since the score was made/);
    await runScore(dir);
    expect(stale(dir)).not.toThrow();
    score(dir, { ...alt, bars: `1-${bars}` });
    expect(stale(dir)).toThrow(/changed since the score was made/);
    score(dir, alt, BPM + 1);
    expect(stale(dir)).toThrow(/changed since the score was made/);

    // naming the take again: refused until "score", then the same score, hits and kit as before
    score(dir, take);
    expect(stale(dir)).toThrow(/changed since the score was made/);
    await runScore(dir);
    expect(made(dir)).toEqual(first);
    expect(kept(dir)).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves no score for build when the file changes while it is scored", async () => {
    const { dir, bars } = work();
    const alt = { file: "audio/choices/alt.wav", bars: `0-${bars - 1}` };
    writeWav(drumTrack(BPM, 0.347, LOUD), join(dir, alt.file));
    score(dir, alt);
    await runScore(dir);
    expect(stale(dir)).not.toThrow();
    // measured as "score" measures it, then other music put under the same name before the end
    const measured = { ...measureTake(dir, alt.file, 0, BPM), sha256: hash(join(dir, alt.file)) };
    writeWav(drumTrack(BPM, 0.3, LOUD), join(dir, alt.file));
    expect(() => renderScore(dir, loadScript(dir), loadTiming(dir), measured)).toThrow(
      /audio\/choices\/alt\.wav changed while it was scored: run "motion-render score" again/
    );
    expect(stale(dir)).toThrow(/no score yet/);
    await runScore(dir);
    expect(stale(dir)).not.toThrow();
  });
});

describe("music that changes after it was measured", () => {
  it("plays the music it measured while other music is put under its name", async () => {
    const { dir, bars } = work();
    const alt = { file: "audio/choices/alt.wav", bars: `0-${bars - 1}` };
    const path = join(dir, alt.file);
    writeWav(drumTrack(BPM, 0.347, LOUD), path);
    const measured = readFileSync(path);
    score(dir, alt);
    await runScore(dir);
    const first = made(dir);
    const other = join(tempDir(), "other.wav");
    writeWav(drumTrack(BPM, 0.3, LOUD), other);
    // other music under the name only while the score is played, the measured file back after it
    played.around = (read) => {
      writeFileSync(path, readFileSync(other));
      read();
      writeFileSync(path, measured);
    };
    await runScore(dir);
    expect(made(dir)).toEqual(first);
    // left there: no score for build, and no copy of the music left behind
    played.around = (read) => {
      writeFileSync(path, readFileSync(other));
      read();
    };
    await expect(runScore(dir)).rejects.toThrow(/alt\.wav changed while it was scored/);
    expect(stale(dir)).toThrow(/no score yet/);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith("mr-choice-"))).toEqual([]);
  });

  it("gives preview and sync no hits of a score made from other music or another take", async () => {
    const { dir, bars } = work();
    const take = { take: 1, bars: `4-${3 + bars}` };
    const alt = { file: "audio/choices/alt.wav", bars: `0-${bars - 1}` };
    writeWav(drumTrack(BPM, 0.347, LOUD), join(dir, alt.file));
    score(dir, alt);
    await runScore(dir);
    const refused = async (): Promise<void> => {
      const old = /changed since the score was made: run "motion-render score/;
      const preview = spawnSync(process.execPath, [CLI, "preview", dir], { encoding: "utf8" });
      expect(preview.stderr).toMatch(old);
      await expect(runSync(dir, join(dir, "film.mp4"))).rejects.toThrow(old);
    };
    // other music under the same name
    writeWav(drumTrack(BPM, 0.3, LOUD), join(dir, alt.file));
    await refused();
    // back to the take, then to the file again, each before "score"
    score(dir, take);
    await refused();
    await runScore(dir);
    score(dir, alt);
    await refused();
  });
});

describe("the music file a score may name", () => {
  it("reads only a plain audio file in the work's audio/choices", async () => {
    const { dir } = work();
    const refused = async (file: string, why: RegExp): Promise<void> => {
      score(dir, { file, bars: "0" });
      await expect(runScore(dir)).rejects.toThrow(why);
    };
    await refused("audio/choices/missing.wav", /not found: put the music file there first/);
    // a link to a take
    symlinkSync(join(dir, "audio", "bgm", "take1.wav"), join(dir, "audio", "choices", "take.wav"));
    await refused("audio/choices/take.wav", /plain file in the work's audio\/choices, not a link/);
    // a list of other files named like a song (ffmpeg's concat format): refused, and ffmpeg does
    // not play the file it lists
    writeWav(drumTrack(BPM, 0.3, LOUD), join(dir, "audio", "choices", "other.wav"));
    const list = join(dir, "audio", "choices", "list.mp3");
    writeFileSync(list, "ffconcat version 1.0\nfile other.wav\n");
    await refused("audio/choices/list.mp3", /audio\/choices\/list\.mp3 is not an MP3 file/);
    expect(() => decodeMono(list)).toThrow(/ffmpeg could not decode/);
    // a choices folder that is a link out of the work
    const outside = tempDir();
    writeWav(drumTrack(BPM, 0.3, LOUD), join(outside, "x.wav"));
    rmSync(join(dir, "audio", "choices"), { recursive: true });
    symlinkSync(outside, join(dir, "audio", "choices"));
    await refused("audio/choices/x.wav", /not a link/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes a file or a take, and only a file of audio/choices", () => {
    const bad = (cut: unknown) => () => loadScript(workDir({ ...SCRIPT, score: cut }));
    expect(bad({ take: 1, file: "audio/choices/a.mp3", bars: "0" })).toThrow(/not both/);
    for (const file of [
      "audio/choices/../bgm/take1.wav",
      "audio/score.wav",
      "audio/bgm/take1.mp3",
      "audio/choices/sub/a.mp3",
      "audio/choices/.a.mp3",
      "audio/choices/a.ogg",
      "/tmp/a.mp3",
      "https://example.com/a.mp3",
      "audio/choices/a.m3u8",
      7,
    ])
      expect(bad({ file, bars: "0" })).toThrow(/"score.file" must be an .mp3 or .wav in audio/);
    expect(bad({ file: "audio/choices/a.mp3", bars: "x" })).toThrow(/score.bars/);
    const ok = loadScript(
      workDir({ ...SCRIPT, score: { file: "audio/choices/Alt_2.mp3", bars: "0-3" } })
    );
    expect(ok.score).toEqual({ file: "audio/choices/Alt_2.mp3", bars: "0-3" });
  });
});
