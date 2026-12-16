// A beat-synced film moved to another tempo, scored again by the steps "score" names when it refuses:
// the music of a saved take or of a file in audio/choices plays at the new tempo, the music and the
// narration stay as they were, and nothing is ordered.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadScript, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { decodeMono } from "../skills/motion-render/scripts/signal.ts";
import { measureTempo } from "../skills/motion-render/scripts/tempo.ts";
import { measureTake, writeWav } from "../skills/motion-render/scripts/score.ts";
import { runScore } from "../skills/motion-render/scripts/beatcli.ts";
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

// Sets the tempo, then runs each command "score" names when it refuses, as a user would: narrate and
// bgm through the command line with no API key, so neither can order anything.
async function follow(dir: string, cut: object, bpm: number): Promise<string[]> {
  score(dir, cut, bpm);
  const said = await runScore(dir).then(
    () => "",
    (e: unknown) => String(e)
  );
  const steps = [...said.matchAll(/"motion-render (narrate|bgm|score) \S+( --again)?"/g)];
  for (const [, cmd, again] of steps) {
    if (cmd === "score") {
      await runScore(dir);
      continue;
    }
    const run = spawnSync(process.execPath, [CLI, cmd!, dir, ...(again ? ["--again"] : [])], {
      encoding: "utf8",
      env: { ...process.env, GEMINI_API_KEY: "" },
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  }
  return steps.map(([, cmd, again]) => `${cmd}${again ?? ""}`);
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

beforeEach(() => {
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
