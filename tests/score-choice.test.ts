// Scoring a beat-synced film from a music file the user put in audio/choices instead of a take:
// "score" measures the file itself, the takes and the narration stay as they were, a result made
// from other music is not mixed, and naming the take again brings the first score back.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { writeKitTiming } from "../skills/motion-render/scripts/kit.ts";
import { decodeMono, SR } from "../skills/motion-render/scripts/signal.ts";
import { measureTempo } from "../skills/motion-render/scripts/tempo.ts";
import {
  measureTake,
  renderScore,
  savedTake,
  writeWav,
  type Take,
} from "../skills/motion-render/scripts/score.ts";
import {
  checkHits,
  runBeatBgm,
  runScore,
  runSync,
  scoreInput,
} from "../skills/motion-render/scripts/beatcli.ts";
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
const ALT_FILE = "audio/choices/alt.wav";

const score = (dir: string, cut: object, bpm = BPM): void =>
  writeFileSync(join(dir, "script.json"), JSON.stringify({ ...SCRIPT, bpm, score: cut }));

// Measuring and rendering music is what takes the time here, so each is done once for the file and
// every test that only starts from its result gets a copy: a work with take 1 measured, the same
// work with alt.wav scored (and alt.wav as "score" measures it), and the two pieces of music: alt.wav
// (the take's tempo, its downbeats 47 ms after the take's, 12 bars) and other music in its place.
// No work file names the folder it is in, so a copy is that work.
const ready = {} as {
  base: string;
  scored: string;
  bars: number;
  measured: Take;
  alt: Buffer;
  other: Buffer;
};
const copy = (from: string): string => {
  const dir = tempDir("mr-work-");
  cpSync(from, dir, { recursive: true });
  return dir;
};
// A test's synchronous measuring keeps Node from its own messages to the runner: let them through
// between tests.
const yieldToNode = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const wav = (x: Float32Array): Buffer => {
    const f = join(tempDir(), "x.wav");
    writeWav(x, f);
    return readFileSync(f);
  };
  ready.alt = wav(drumTrack(BPM, 0.347, LOUD));
  ready.other = wav(drumTrack(BPM, 0.3, LOUD));

  const dir = workDir(SCRIPT, { intro: 1.3, drop: 1.0 });
  for (const d of ["audio/bgm", "audio/choices", "film/kit"])
    mkdirSync(join(dir, d), { recursive: true });
  const take1 = ["pad", "pad", "drums", "drums", ...LOUD] as ("pad" | "drums" | "loud")[];
  writeWav(drumTrack(BPM, 0.3, take1), join(dir, "audio", "bgm", "take1.wav"));
  const take = measureTake(dir, "audio/bgm/take1.wav", 1, BPM);
  writeFileSync(join(dir, "audio", "bgm", "takes.json"), JSON.stringify([take]));
  const timing = writeTiming(dir, loadScript(dir));
  ready.base = dir;
  ready.bars = Math.ceil(timing.total / BAR - 1e-6);
  await yieldToNode();

  ready.scored = copy(dir);
  writeFileSync(join(ready.scored, ALT_FILE), ready.alt);
  score(ready.scored, { file: ALT_FILE, bars: `0-${ready.bars - 1}` });
  await runScore(ready.scored);
  ready.measured = measureTake(ready.scored, ALT_FILE, 0, BPM);
  vi.restoreAllMocks();
  await yieldToNode();
});

// A work with take 1 measured, and the film's bar count.
const work = (): { dir: string; bars: number } => ({ dir: copy(ready.base), bars: ready.bars });

// That work with alt.wav scored for all the film's bars.
const scored = (): { dir: string; bars: number; alt: { file: string; bars: string } } => ({
  dir: copy(ready.scored),
  bars: ready.bars,
  alt: { file: ALT_FILE, bars: `0-${ready.bars - 1}` },
});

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
beforeEach(async () => {
  await yieldToNode();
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
afterEach(async () => {
  played.around = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await yieldToNode();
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
    const alt = { file: ALT_FILE, bars: `0-${bars - 1}` };
    writeFileSync(join(dir, alt.file), ready.alt);
    score(dir, alt);
    expect(stale(dir)).toThrow(/changed since the score was made/);

    // its bars are counted on the file, and its table comes before the refusal
    log = [];
    score(dir, { ...alt, bars: "0-13" });
    await expect(runScore(dir)).rejects.toThrow(/bar 13 is past the take's 12 bars/);
    expect(log.join("\n")).toMatch(/^take 0: audio\/choices\/alt\.wav/);

    log = [];
    score(dir, alt);
    await runScore(dir);
    expect(log.join("\n")).toMatch(/^take 0: audio\/choices\/alt\.wav {2}120 BPM, .*, 12 bars$/m);
    expect(offBars(join(dir, "audio", "score.wav"))).toBeLessThan(0.008);
    expect(scoreInput(dir, loadScript(dir), -20).gain).toBeGreaterThan(0);
    // the take's bar starts played on this file, as a measurement of other music would: 47 ms late
    const out = tempDir();
    const wrong = { ...savedTake(dir, 1), file: alt.file, sha256: hash(join(dir, alt.file)) };
    renderScore(dir, loadScript(dir), loadTiming(dir), wrong, { out });
    expect(offBars(join(out, "score.wav"))).toBeGreaterThan(0.03);

    // other music under the same name, other bars, another tempo: "score" again first
    writeFileSync(join(dir, alt.file), ready.other);
    expect(stale(dir)).toThrow(/changed since the score was made/);
    await runScore(dir);
    expect(stale(dir)).not.toThrow();
    score(dir, { ...alt, bars: `1-${bars}` });
    expect(stale(dir)).toThrow(/changed since the score was made/);
    score(dir, alt, BPM + 1);
    expect(stale(dir)).toThrow(/tempo differs: script\.json 121, timing\.json 120/);

    // naming the take again: refused until "score", then the same score, hits and kit as before
    score(dir, take);
    expect(stale(dir)).toThrow(/changed since the score was made/);
    await runScore(dir);
    expect(made(dir)).toEqual(first);
    expect(kept(dir)).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("leaves no score for build when the file changes while it is scored", async () => {
    const { dir, alt } = scored();
    expect(stale(dir)).not.toThrow();
    // measured as "score" measures it, then other music put under the same name before the end
    const measured = { ...ready.measured, sha256: hash(join(dir, alt.file)) };
    writeFileSync(join(dir, alt.file), ready.other);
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
    const { dir, alt } = scored();
    const path = join(dir, alt.file);
    const first = made(dir);
    // other music under the name only while the score is played, the measured file back after it
    played.around = (read) => {
      writeFileSync(path, ready.other);
      read();
      writeFileSync(path, ready.alt);
    };
    await runScore(dir);
    expect(made(dir)).toEqual(first);
    // left there: no score for build, and no copy of the music left behind
    played.around = (read) => {
      writeFileSync(path, ready.other);
      read();
    };
    await expect(runScore(dir)).rejects.toThrow(/alt\.wav changed while it was scored/);
    expect(stale(dir)).toThrow(/no score yet/);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith("mr-choice-"))).toEqual([]);
  });

  it("gives preview and sync no hits of a score made from other music or another take", async () => {
    const { dir, bars, alt } = scored();
    const take = { take: 1, bars: `4-${3 + bars}` };
    const refused = async (): Promise<void> => {
      const old = /changed since the score was made: run "motion-render score/;
      const preview = spawnSync(process.execPath, [CLI, "preview", dir], { encoding: "utf8" });
      expect(preview.stderr).toMatch(old);
      await expect(runSync(dir, join(dir, "film.mp4"))).rejects.toThrow(old);
    };
    // other music under the same name
    writeFileSync(join(dir, alt.file), ready.other);
    await refused();
    // back to the take, then to the file again, each before "score"
    score(dir, take);
    await refused();
    await runScore(dir);
    score(dir, alt);
    await refused();
  });
});

describe("one command at a time on a work's score", () => {
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

  it("refuses a second score, preview and sync while one is scored, through any path to the work", async () => {
    const { dir, bars } = work();
    const alt = { file: ALT_FILE, bars: `0-${bars - 1}` };
    const path = join(dir, alt.file);
    writeFileSync(path, ready.alt);
    score(dir, alt);
    const alias = join(tempDir(), "alias");
    symlinkSync(dir, alias);
    // while this score plays its copy: other music under the name, then a score of it through
    // another path to the work, a preview and a sync
    let runs: ReturnType<typeof cli>[] = [];
    played.around = (read) => {
      writeFileSync(path, ready.other);
      runs = [cli("score", alias), cli("preview", dir), cli("sync", dir, join(dir, "film.mp4"))];
      read();
    };
    await expect(runScore(dir)).rejects.toThrow(/alt\.wav changed while it was scored/);
    for (const r of runs) {
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/"motion-render score" \(pid \d+\) is using the score of /);
    }
    // nothing of the other music's score: build has no score, and the lock is gone
    expect(stale(dir)).toThrow(/no score yet/);
    expect(existsSync(join(dir, "audio", "score.lock"))).toBe(false);
    await runScore(dir);
    expect(stale(dir)).not.toThrow();
  });

  it("names a lock a stopped command left, and leaves it", async () => {
    const { dir, bars } = work();
    score(dir, { take: 1, bars: `4-${3 + bars}` });
    const lock = join(dir, "audio", "score.lock");
    writeFileSync(lock, JSON.stringify({ pid: 999999, cmd: "build", since: "2026-12-16T00:00Z" }));
    await expect(runScore(dir)).rejects.toThrow(
      /"motion-render build" \(pid 999999\) is using the score of .*If it is not running any more, delete .*audio\/score\.lock/
    );
    expect(existsSync(lock)).toBe(true);
    rmSync(lock);
    await runScore(dir);
    expect(existsSync(lock)).toBe(false);
  });
});

// What a film without a beat is told to run: narrate, then the same command again (no bgm or score).
const beatless =
  /: run "motion-render narrate [^"]*" to lay the scenes out without a beat, then run this command again\s*$/;

describe("the tempo of the hits a film is drawn from", () => {
  const tempo = (s: string, t: string, h: string): RegExp =>
    new RegExp(
      `the film's tempo differs: script\\.json ${s}, timing\\.json ${t}, audio/hits\\.json ${h}`
    );
  const narrate = /: run "motion-render narrate .*" to lay the scenes out at script\.json's tempo/;
  // a take is measured at the film's tempo before it is scored again
  const rescore =
    /: run "motion-render bgm [^"]* --again" to measure the takes at script\.json's tempo \(no new ones\), then "motion-render score [^"]*"$/;
  const check = (dir: string) => (): void => checkHits(dir, loadScript(dir));
  const edit = (dir: string, file: string, change: (v: Record<string, unknown>) => void): void => {
    const v = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;
    change(v);
    writeFileSync(join(dir, file), JSON.stringify(v));
  };

  it("refuses old hits once script.json drops its bpm, with timing.json still at 120", async () => {
    const { dir, alt } = scored();
    writeFileSync(join(dir, alt.file), ready.other);
    writeFileSync(
      join(dir, "script.json"),
      JSON.stringify({ bgm: "-", scenes: SCRIPT.scenes, score: alt })
    );
    const preview = spawnSync(process.execPath, [CLI, "preview", dir], { encoding: "utf8" });
    expect(preview.stderr).toMatch(tempo("none", "120", "120"));
    expect(preview.stderr).toMatch(beatless);
    await expect(runSync(dir, join(dir, "film.mp4"))).rejects.toThrow(tempo("none", "120", "120"));
  });

  it("checks the tempo both ways, keeps an older take's score, and passes after score", async () => {
    const { dir, bars } = work();
    // before the first score there are no hits to check
    score(dir, { take: 1, bars: `4-${3 + bars}` });
    expect(check(dir)).not.toThrow();
    await runScore(dir);
    // a take's score.json records no bpm: it stands on script.json, timing.json and the hits
    expect(JSON.parse(readFileSync(join(dir, "audio", "score.json"), "utf8"))).not.toHaveProperty(
      "bpm"
    );
    expect(check(dir)).not.toThrow();

    // timing.json without the tempo script.json has
    const timing = readFileSync(join(dir, "timing.json"));
    edit(dir, "timing.json", (v) => {
      delete v.bpm;
      delete v.end;
    });
    expect(check(dir)).toThrow(tempo("120", "none", "120"));
    expect(check(dir)).toThrow(narrate);
    writeFileSync(join(dir, "timing.json"), timing);
    // another tempo in script.json than the scenes were laid out at
    score(dir, { take: 1, bars: `4-${3 + bars}` }, BPM + 10);
    expect(check(dir)).toThrow(tempo("130", "120", "120"));
    score(dir, { take: 1, bars: `4-${3 + bars}` });
    // hits at another tempo than the film's
    edit(dir, "audio/hits.json", (v) => void (v.bpm = 125));
    expect(check(dir)).toThrow(tempo("120", "120", "125"));
    expect(check(dir)).toThrow(rescore);
    await runScore(dir);
    expect(check(dir)).not.toThrow();

    // a file's score.json records its tempo, and it must be the film's too
    const file = scored().dir;
    expect(check(file)).not.toThrow();
    edit(file, "audio/score.json", (v) => void (v.bpm = 125));
    expect(check(file)).toThrow(/audio\/score\.json 125: run "motion-render score/);
    await runScore(file);
    expect(check(file)).not.toThrow();
    expect(scoreInput(file, loadScript(file), -20).gain).toBeGreaterThan(0);
  });

  it("scores only at the tempo the scenes were laid out at, and comes back to the first", async () => {
    const { dir, bars } = work();
    const take = { take: 1, bars: `4-${3 + bars}` };
    score(dir, take);
    await runScore(dir);
    const first = made(dir);
    const before = loadTiming(dir).total;
    const seconds = (): number => decodeMono(join(dir, "audio", "score.wav")).length / SR;
    expect(seconds()).toBeCloseTo(before, 2);

    // 100 BPM in script.json before narrate: refused before the score or the kit is touched
    const refused = (then: string): RegExp =>
      new RegExp(
        `script\\.json 100, timing\\.json 120: run "motion-render narrate .*" to lay the scenes out at script\\.json's tempo, then "motion-render ${then} `
      );
    score(dir, take, 100);
    await expect(runScore(dir)).rejects.toThrow(refused("bgm"));
    expect(made(dir)).toEqual(first);
    // a file too, before it is measured
    const file = scored();
    const files = made(file.dir);
    log = [];
    score(file.dir, file.alt, 100);
    await expect(runScore(file.dir)).rejects.toThrow(refused("score"));
    expect(log).toEqual([]);
    expect(made(file.dir)).toEqual(files);

    // narrate, then score: the take, still as measured at 120, is refused until bgm --again
    writeFileSync(
      join(dir, "audio", "bgm.json"),
      JSON.stringify({ takes: ["audio/bgm/take1.wav"] })
    );
    writeTiming(dir, loadScript(dir));
    await expect(runScore(dir)).rejects.toThrow(
      /take 1 was measured at 120 BPM, the film is at 100: run "motion-render bgm .* --again"/
    );
    expect(made(dir)).toEqual(first);
    await runBeatBgm(dir, loadScript(dir), 100, true);
    await runScore(dir);
    const after = loadTiming(dir).total;
    expect(after).toBeGreaterThan(before);
    expect(seconds()).toBeCloseTo(after, 2);
    expect(JSON.parse(readFileSync(join(dir, "audio", "hits.json"), "utf8")).bpm).toBe(100);
    expect(check(dir)).not.toThrow();

    // back to 120 the same way: the first score again
    score(dir, take);
    writeTiming(dir, loadScript(dir));
    await runBeatBgm(dir, loadScript(dir), BPM, true);
    await runScore(dir);
    expect(made(dir)).toEqual(first);
  });

  it("gives a film with no bpm left none of the old hits", async () => {
    const { dir, bars } = work();
    score(dir, { take: 1, bars: `4-${3 + bars}` });
    await runScore(dir);
    expect(readFileSync(join(dir, "film", "kit", "timing.js"), "utf8")).toMatch(
      /window\.__hits = \{"bpm":120/
    );
    // back to a film without a beat: the narration laid out again, audio/hits.json left there
    writeFileSync(join(dir, "script.json"), JSON.stringify({ bgm: "-", scenes: SCRIPT.scenes }));
    writeTiming(dir, loadScript(dir));
    expect(check(dir)).not.toThrow();
    writeKitTiming(dir);
    expect(readFileSync(join(dir, "film", "kit", "timing.js"), "utf8")).toMatch(
      /window\.__hits = null;/
    );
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
    writeFileSync(join(dir, "audio", "choices", "other.wav"), ready.other);
    const list = join(dir, "audio", "choices", "list.mp3");
    writeFileSync(list, "ffconcat version 1.0\nfile other.wav\n");
    await refused("audio/choices/list.mp3", /audio\/choices\/list\.mp3 is not an MP3 file/);
    expect(() => decodeMono(list)).toThrow(/ffmpeg could not decode/);
    // a choices folder that is a link out of the work
    const outside = tempDir();
    writeFileSync(join(outside, "x.wav"), ready.other);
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
