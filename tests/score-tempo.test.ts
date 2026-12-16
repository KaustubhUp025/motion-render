// A beat-synced film moved to another tempo, scored again by the steps "score" names when it refuses:
// the music of a saved take or of a file in audio/choices plays at the new tempo, the music and the
// narration stay as they were, and nothing is ordered.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { decodeMono } from "../skills/motion-render/scripts/signal.ts";
import { measureTempo } from "../skills/motion-render/scripts/tempo.ts";
import { measureTake, writeWav, type Take } from "../skills/motion-render/scripts/score.ts";
import { checkHits, runScore } from "../skills/motion-render/scripts/beatcli.ts";
import { writeKitTiming } from "../skills/motion-render/scripts/kit.ts";
import { drumTrack, workDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
const BPM = 120;
const SCENES = [
  { id: "intro", narration: "a", section: "intro" },
  { id: "drop", narration: "b", section: "drop" },
];
const ALT = "audio/choices/alt.wav";
const LOUD = new Array<"loud">(12).fill("loud");

const score = (dir: string, cut: object, bpm: number): void =>
  writeFileSync(
    join(dir, "script.json"),
    JSON.stringify({ bgm: "-", bpm, scenes: SCENES, score: cut })
  );

// A work at 120 BPM with take 1 measured as "bgm" leaves it, alt.wav in audio/choices and the
// narration of each scene already made, and the film's bar count.
function film(): { dir: string; bars: number } {
  const dir = workDir({ bgm: "-", bpm: BPM, scenes: SCENES }, { intro: 1.3, drop: 1.0 });
  for (const d of ["audio/bgm", "audio/choices", "film/kit"])
    mkdirSync(join(dir, d), { recursive: true });
  const take = "audio/bgm/take1.wav";
  writeWav(drumTrack(BPM, 0.3, ["pad", "pad", "drums", "drums", ...LOUD]), join(dir, take));
  writeFileSync(
    join(dir, "audio", "bgm", "takes.json"),
    JSON.stringify([measureTake(dir, take, 1, BPM)])
  );
  writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify({ takes: [take] }));
  writeWav(drumTrack(BPM, 0.347, LOUD), join(dir, ALT));
  for (const s of SCENES) writeFileSync(join(dir, "audio", `${s.id}.txt`), s.narration);
  const timing = writeTiming(dir, loadScript(dir));
  return { dir, bars: Math.ceil(timing.total / (240 / BPM) - 1e-6) };
}

// The commands a refusal names, in order, as "narrate", "bgm --again" or "score".
const named = (said: string): string[] =>
  [...said.matchAll(/"motion-render (narrate|bgm|score) \S+( --again)?"/g)].map(
    ([, cmd, again]) => `${cmd}${again ?? ""}`
  );

// Runs one named command as a user would: narrate and bgm through the command line with no API key,
// so neither can order anything.
async function run(dir: string, step: string): Promise<void> {
  if (step === "score") return runScore(dir);
  const [cmd, again] = step.split(" ");
  const ran = spawnSync(process.execPath, [CLI, cmd!, dir, ...(again ? [again] : [])], {
    encoding: "utf8",
    env: { ...process.env, GEMINI_API_KEY: "" },
  });
  expect(ran.stderr).toBe("");
  expect(ran.status).toBe(0);
}

const refusal = (p: Promise<void>): Promise<string> =>
  p.then(
    () => "",
    (e: unknown) => String(e)
  );

// Sets the tempo, then runs each command "score" names when it refuses.
async function follow(dir: string, cut: object, bpm: number): Promise<string[]> {
  score(dir, cut, bpm);
  const steps = named(await refusal(runScore(dir)));
  for (const step of steps) await run(dir, step);
  return steps;
}

const hash = (file: string): string =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const files = (dir: string, names: string[]): string[] => names.map((f) => hash(join(dir, f)));
// What the film is built from after "score".
const MADE = ["audio/score.wav", "audio/hits.json", "audio/score.json", "film/kit/timing.js"];
// The music and the narration, which no step may change.
const KEPT = ["audio/bgm/take1.wav", ALT, "audio/intro.wav", "audio/drop.wav"];
// The tempo the rendered score plays at, measured on its sound.
const tempo = (dir: string): number =>
  measureTempo(decodeMono(join(dir, "audio", "score.wav")), 118).bpm;

// The tests measure and score synchronously, so the file would run as one block that keeps Node
// from its own messages to the runner: let them through before each test.
const yieldToNode = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeEach(async () => {
  await yieldToNode();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("score makes no request");
    })
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("scores at a new tempo by the steps its refusal names, for a take and for a file", async () => {
  const { dir, bars } = film();
  const kept = files(dir, KEPT);
  for (const [cut, steps] of [
    [{ take: 1, bars: `4-${3 + bars}` }, ["narrate", "bgm --again", "score"]],
    [{ file: ALT, bars: `0-${bars - 1}` }, ["narrate", "score"]],
  ] as const) {
    score(dir, cut, BPM);
    await runScore(dir);
    const first = files(dir, MADE);
    for (const bpm of [116, BPM]) {
      const ran = await follow(dir, cut, bpm);
      expect(tempo(dir)).toBeCloseTo(bpm, 0);
      expect(ran).toEqual(steps);
    }
    expect(files(dir, MADE)).toEqual(first);
  }
  expect(files(dir, KEPT)).toEqual(kept);
  expect(fetch).not.toHaveBeenCalled();
});

const hitsBpm = (dir: string): unknown =>
  JSON.parse(readFileSync(join(dir, "audio", "hits.json"), "utf8")).bpm;

it("refuses a take measured 0.2 BPM off once the scenes are laid out again, and plays it at the film's tempo after bgm --again", async () => {
  const { dir, bars } = film();
  const cut = { take: 1, bars: `4-${3 + bars}` };
  score(dir, cut, BPM);
  await runScore(dir);
  const first = files(dir, MADE);
  for (const [bpm, was] of [
    [119.8, BPM],
    [BPM, 119.8],
  ] as const) {
    // the user lays the scenes out at the new tempo, then scores
    score(dir, cut, bpm);
    await run(dir, "narrate");
    const before = files(dir, MADE);
    const said = await refusal(runScore(dir));
    expect(said).toMatch(
      new RegExp(`take 1 was measured at ${was} BPM, the film is at ${bpm}: run "motion-render bgm`)
    );
    expect(files(dir, MADE)).toEqual(before);
    for (const step of named(said)) await run(dir, step);
    expect(named(said)).toEqual(["bgm --again", "score"]);
    expect(hitsBpm(dir)).toBe(bpm);
    expect(tempo(dir)).toBeCloseTo(bpm, 1);
  }
  expect(files(dir, MADE)).toEqual(first);
  expect(fetch).not.toHaveBeenCalled();
});

describe("the tempo a saved take was measured at", () => {
  const takes = (dir: string): string => join(dir, "audio", "bgm", "takes.json");
  const saved = (dir: string): Take => JSON.parse(readFileSync(takes(dir), "utf8"))[0];
  const save = (dir: string, take: object): void =>
    writeFileSync(takes(dir), JSON.stringify([take]));
  // A take as "bgm" wrote it before takes recorded their tempo.
  const older = ({ targetBpm: _, ...take }: Take): Take => take;
  // Bar starts `240 / bpm` apart from `first` as "bgm" stores them, to the ms.
  const starts = (first: number, n: number, bpm: number): number[] =>
    Array.from({ length: n }, (_, b) => Math.round((first + (b * 240) / bpm) * 1000) / 1000);
  // Of the stored bar starts from each sub-ms start, the ones whose span is furthest from the true one.
  const worst = (n: number, bpm: number): number[] =>
    Array.from({ length: 100 }, (_, i) => starts(10 + i / 100_000, n, bpm))
      .map((t) => ({ t, off: Math.abs(t.at(-1)! - t[0]! - ((n - 1) * 240) / bpm) }))
      .sort((a, b) => b.off - a.off)[0]!.t;
  const lay = (dir: string, cut: object, bpm: number): void => {
    score(dir, cut, bpm);
    writeTiming(dir, loadScript(dir));
  };
  const all = (dir: string, bar: number): string =>
    Array.from({ length: Math.ceil(loadTiming(dir).total / (240 / loadTiming(dir).bpm!)) }, () =>
      String(bar)
    ).join(",");

  it("records the tempo it was measured at, also when its bars are moved", () => {
    const { dir } = film();
    expect(saved(dir).targetBpm).toBe(BPM);
    expect(measureTake(dir, "audio/bgm/take1.wav", 1, 119.8, 1).targetBpm).toBe(119.8);
  });

  it("refuses a take of one bar at a tempo it does not record, however close", async () => {
    const { dir } = film();
    const take = saved(dir);
    save(dir, { ...take, bars: take.bars.slice(4, 5) });
    lay(dir, { take: 1, bars: "0" }, BPM + 0.05);
    await expect(runScore(dir)).rejects.toThrow(
      /take 1 was measured at 120 BPM, the film is at 120\.05: run "motion-render bgm .* --again"/
    );
    expect(existsSync(join(dir, "audio", "hits.json"))).toBe(false);
  });

  it("keeps scoring an older take of no or one bar, which tells no tempo", async () => {
    const { dir } = film();
    const take = older(saved(dir));
    lay(dir, { take: 1, bars: "0" }, BPM + 0.05);
    save(dir, { ...take, bars: take.bars.slice(4, 5) });
    score(dir, { take: 1, bars: all(dir, 0) }, BPM + 0.05);
    await runScore(dir);
    expect(hitsBpm(dir)).toBe(BPM + 0.05);
    save(dir, { ...take, bars: [] });
    score(dir, { take: 1, bars: all(dir, -1) }, BPM + 0.05);
    await runScore(dir);
  });

  it("tells an older take's tempo by its bar starts, to the ms they are stored to", async () => {
    const { dir } = film();
    const take = older(saved(dir));
    const at = (t: number[]): Take => ({
      ...take,
      bars: t.map((s, b) => ({ ...take.bars[b % take.bars.length]!, t: s })),
    });
    // a take measured at 119.8 BPM, its bar starts rounded as far from the true span as they get
    const odd = worst(take.bars.length, 119.8);
    expect(Math.abs(odd.at(-1)! - odd[0]! - ((odd.length - 1) * 240) / 119.8)).toBeGreaterThan(
      0.0009
    );
    save(dir, at(odd));
    lay(dir, { take: 1, bars: "4-5" }, 119.8);
    await runScore(dir);
    expect(hitsBpm(dir)).toBe(119.8);
    for (const bpm of [BPM, 119.6]) {
      lay(dir, { take: 1, bars: "4-5" }, bpm);
      await expect(runScore(dir)).rejects.toThrow(
        new RegExp(`take 1 was measured at 119\\.8 BPM, the film is at ${bpm}: run`)
      );
    }
    // two bars stored at 200 (1.200 s apart) and at 199.8 rounded furthest (1.202 s) are each over
    // 1 ms from the other tempo's bar, so both ways stop (the tempo shown is as near as the ms tell)
    for (const [was, bpm] of [
      [200, 199.8],
      [199.8, 200],
    ] as const) {
      save(dir, at(worst(2, was)));
      lay(dir, { take: 1, bars: "0-1" }, bpm);
      await expect(runScore(dir)).rejects.toThrow(
        new RegExp(`take 1 was measured at [\\d.]+ BPM, the film is at ${bpm}: run`)
      );
    }
  });
});

it("names only narrate once bpm is dropped with a take or a file still in score", async () => {
  const { dir, bars } = film();
  for (const cut of [
    { take: 1, bars: `4-${3 + bars}` },
    { file: ALT, bars: `0-${bars - 1}` },
  ]) {
    score(dir, cut, BPM);
    writeTiming(dir, loadScript(dir));
    await runScore(dir);
    writeFileSync(
      join(dir, "script.json"),
      JSON.stringify({ bgm: "-", scenes: SCENES, score: cut })
    );
    let said = "";
    try {
      checkHits(dir, loadScript(dir));
    } catch (e) {
      said = String(e);
    }
    expect(said).toMatch(/then run this command again/);
    expect(named(said)).toEqual(["narrate"]);
    for (const step of named(said)) await run(dir, step);
    expect(() => checkHits(dir, loadScript(dir))).not.toThrow();
    writeKitTiming(dir);
    expect(readFileSync(join(dir, "film", "kit", "timing.js"), "utf8")).toMatch(
      /window\.__hits = null;/
    );
  }
});
