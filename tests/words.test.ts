// When each character of the narration is said (#59): measured on each scene's WAV, given to the
// page for film.word, and checked against the film's stops.
import { describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  charTimes,
  charTiming,
  pageWords,
  ranOnLines,
  resolveSfxTimes,
  voiceInStops,
  writeWords,
} from "../skills/motion-render/scripts/words.ts";
import { loadScript, loadTiming, writeTiming } from "../skills/motion-render/scripts/work.ts";
import { writeKit } from "../skills/motion-render/scripts/kit.ts";
import { openFilm } from "../skills/motion-render/scripts/render.ts";
import { decodeMono, SR } from "../skills/motion-render/scripts/signal.ts";
import { sfxKey } from "../skills/motion-render/scripts/sfx.ts";
import { pcmWav, spoken, wav, workDir } from "./helpers.ts";

const near = (t: number, want: number): void => expect(Math.abs(t - want)).toBeLessThan(0.05);

describe("charTimes", () => {
  it("starts each phrase where its voice rises and spreads its characters evenly", () => {
    // はじめに from 0.20 to 1.00 s, a pause, 動く from 1.25 to 2.05 s
    const t = charTimes(spoken([0.2, 0.8, 0.25, 0.8]), "はじめに、動く。");
    near(t[0]![0], 0.2);
    near(t[3]![0], 0.2 + (3 / 4) * 0.8); // に, the 4th of 4
    near(t[5]![0], 1.25); // 動, after the pause
    near(t[6]![0], 1.25 + 0.4); // く
    // the 、 sits between に and 動, the 。 after く
    expect(t[4]![0]).toBeGreaterThanOrEqual(t[3]![1] - 1e-9);
    expect(t[4]![1]).toBeLessThanOrEqual(t[5]![0] + 1e-9);
    expect(t[7]![0]).toBeGreaterThanOrEqual(t[6]![1] - 1e-9);
  });

  it("joins a pause the text does not mark into its phrase", () => {
    // a breath of 0.12 s inside はじめに: three runs of voice for two phrases
    const t = charTimes(spoken([0.2, 0.4, 0.12, 0.4, 0.3, 0.6]), "はじめに、動く。");
    near(t[0]![0], 0.2);
    near(t[5]![0], 1.42);
  });

  it("spreads the whole voice when it ran on through a pause the text marks", () => {
    const t = charTimes(spoken([0.3, 1.2]), "はじめに、動く。");
    near(t[0]![0], 0.3);
    near(t[5]![0], 0.3 + (4 / 6) * 1.2); // 動 after 4 of the 6 voiced characters
  });

  it("places phrases by position when a small っ leaves a silence and the voice runs on through a 、 (#71)", () => {
    // あいうえ from 0.2 s runs on into かきくけ (no pause at the 、), a 0.12 s silence splits かきくけ like a
    // small っ, then a real pause before さしすせ: three runs for three phrases, but not one each.
    const t = charTimes(spoken([0.2, 1.2, 0.12, 0.4, 0.3, 0.8]), "あいうえ、かきくけ、さしすせ。");
    near(t[0]![0], 0.2); // あ
    near(t[5]![0], 1.0); // か: 4 characters of 0.2 s after あ, inside the first run
    near(t[10]![0], 2.22); // さ: after the real pause
    expect(
      charTiming(spoken([0.2, 1.2, 0.12, 0.4, 0.3, 0.8]), "あいうえ、かきくけ、さしすせ。").ranOn
    ).toBe(1);
  });
});

const SCRIPT = {
  bgm: "x",
  bpm: 120,
  scenes: [
    { id: "intro", narration: "はじめに、動く。", section: "intro" },
    { id: "drop", narration: "一打で着く。", section: "drop" },
  ],
};

// A work whose intro says はじめに at 0.2-1.0 s and 動く at 1.25-2.05 s into its WAV (by default).
function work(intro = [0.2, 0.8, 0.25, 0.8]): string {
  const w = workDir(SCRIPT);
  writeFileSync(join(w, "audio", "intro.wav"), pcmWav(spoken(intro)));
  writeFileSync(join(w, "audio", "drop.wav"), pcmWav(spoken([0.2, 0.7], 5)));
  return w;
}

describe("word times of a work", () => {
  it("writes words.json and gives a page each character's time from its scene's start", () => {
    const w = work();
    const script = loadScript(w);
    const timing = writeTiming(w, script);
    expect(writeWords(w, script)).toBe(2);
    const saved = JSON.parse(readFileSync(join(w, "words.json"), "utf8"));
    near(saved.scenes.intro.chars[5][0], 1.25);
    const p = pageWords(w, script, timing);
    // lead 0.25 s, then the WAV's time at 1.1x
    expect(p.intro!.at![5]).toBeCloseTo(0.25 + saved.scenes.intro.chars[5][0] / 1.1, 2);
    expect(p.intro!.text).toBe("はじめに、動く。");
  });
});

describe("the narration against the stops", () => {
  // 120 BPM: bars of 2 s. The stop is bar 2 (4-6 s); the drop starts at 6 s.
  const timing = {
    total: 10,
    bpm: 120,
    end: 8,
    scenes: [
      { id: "intro", name: "intro", start: 0, dur: 6, speech: 2, section: "intro" as const },
      { id: "drop", name: "drop", start: 6, dur: 4, speech: 0.8, section: "drop" as const },
    ],
  };
  const scored = (w: string, bars: string) => ({ ...loadScript(w), score: { take: 1, bars } });

  it("passes a film whose narration rests in the stop", () => {
    const w = work();
    const r = voiceInStops(w, scored(w, "0-1,-1,2-4"), timing);
    expect(r).toEqual({ lines: ["stop 0:04.00-0:06.00: no voice in it"], problems: [] });
  });

  it("names the words said in the stop", () => {
    // 動く said 4.3-5.1 s into the WAV: 4.2-4.9 s into the film at 1.1x, inside the stop
    const w = work([0.2, 0.8, 3.3, 0.8]);
    const r = voiceInStops(w, scored(w, "0-1,-1,2-4"), timing);
    expect(r.problems[0]).toMatch(/speaks in the stop at 0:04\.00-0:06\.00 \("動く" of "intro"\)/);
    expect(r.lines).toEqual(["stop 0:04.00-0:06.00: voice in it"]);
  });

  it("checks nothing without a score or a stop", () => {
    const w = work();
    expect(voiceInStops(w, loadScript(w), timing)).toEqual({ lines: [], problems: [] });
    expect(voiceInStops(w, scored(w, "0-4"), timing).lines).toEqual([]);
  });
});

const WORD_PAGE = (word: string) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<link rel="stylesheet" href="kit/fonts.css"><link rel="stylesheet" href="kit/base.css">
<script src="kit/gsap.min.js"></script><script src="kit/timing.js"></script><script src="kit/player.js"></script>
<style>body { background: #0b1622; color: #e9f0f7; } #t { position:absolute; left:200px; top:200px; font-size:60px; }</style>
</head><body><div id="root">
  <section class="scene" id="intro"><p id="t">-</p></section>
  <section class="scene" id="drop"></section>
</div>
<script>
  film.build(function () {
    document.getElementById("t").textContent = "at " + film.word("intro", "${word}").toFixed(3);
  });
</script></body></html>`;

describe("film.word", () => {
  async function pageText(w: string, word: string): Promise<string> {
    const dir = writeKit(w);
    writeFileSync(join(dir, "index.html"), WORD_PAGE(word));
    const film = await openFilm(dir);
    try {
      const boxes = (await film.inspect?.(0.5)) ?? [];
      return boxes.find((b) => b.label.startsWith("#t"))?.label ?? "";
    } finally {
      await film.close();
    }
  }

  it("returns when the word starts, in seconds from its scene's start", async () => {
    const w = work();
    const script = loadScript(w);
    const timing = writeTiming(w, script);
    const at = pageWords(w, script, timing).intro!.at![5]!;
    expect(await pageText(w, "動く")).toContain(`at ${at.toFixed(3)}`);
  });

  it("stops the page on a word the narration does not say", async () => {
    const w = work();
    writeTiming(w, loadScript(w));
    await expect(pageText(w, "止まる")).rejects.toThrow(/does not say "止まる"/);
  });
});

describe("resolveSfxTimes", () => {
  const timedScript = (at: object) => ({
    ...SCRIPT,
    scenes: [
      { ...SCRIPT.scenes[0], sfx: [{ at, prompt: "pop", duration: 0.5 }] },
      SCRIPT.scenes[1],
    ],
  });

  it("puts an effect timed by a word where film.word puts that word, plus its offset", () => {
    const work = workDir(timedScript({ word: "めに", offset: 0.1 }), { intro: 1.3, drop: 1 });
    const script = loadScript(work);
    const timing = writeTiming(work, script);
    const film = pageWords(work, script, timing).intro!.at![2]!;
    const at = resolveSfxTimes(work, script, timing).scenes[0]!.sfx[0]!.at;
    expect(at).toBeCloseTo(film + 0.1, 3);
  });

  it("snaps to the nearest hit within an eighth of a bar, and keeps the word time without one", () => {
    const work = workDir(timedScript({ word: "めに", snap: "hit" }), { intro: 1.3, drop: 1 });
    const script = loadScript(work);
    const timing = writeTiming(work, script);
    const word = resolveSfxTimes(work, script, timing).scenes[0]!.sfx[0]!.at;
    const hits = (t: number) =>
      writeFileSync(
        join(work, "audio", "hits.json"),
        JSON.stringify({ bar: 2, hits: [{ t, k: "kick", v: 1 }] })
      );
    hits(word + 0.2);
    expect(resolveSfxTimes(work, script, timing).scenes[0]!.sfx[0]!.at).toBeCloseTo(word + 0.2, 3);
    hits(word + 0.6); // farther than 2 / 8 s: no snap
    expect(resolveSfxTimes(work, script, timing).scenes[0]!.sfx[0]!.at).toBeCloseTo(word, 3);
  });

  it("names the scene when its narration does not say the word", () => {
    const work = workDir(timedScript({ word: "おわり" }), { intro: 1.3, drop: 1 });
    const script = loadScript(work);
    expect(() => resolveSfxTimes(work, script, writeTiming(work, script))).toThrow(
      /"intro" does not say "おわり"/
    );
  });
});

describe("ranOnLines", () => {
  it("names a scene whose voice ran on through a pause, and only that scene", () => {
    const script = {
      bgm: "x",
      scenes: [
        { id: "ran", narration: "あいうえ、かきくけ、さしすせ。" },
        { id: "fine", narration: "はじめに、動く。" },
      ],
    };
    const work = workDir(script);
    writeFileSync(join(work, "audio", "ran.wav"), pcmWav(spoken([0.2, 1.2, 0.12, 0.4, 0.3, 0.8])));
    writeFileSync(join(work, "audio", "fine.wav"), pcmWav(spoken([0.2, 0.8, 0.25, 0.8])));
    const lines = ranOnLines(work, loadScript(work));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/the voice of "ran" ran on through 1 of 2 pauses/);
  });
});

describe("a sound effect snapped to a hit, once the film has no beat", () => {
  const CLI = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
  const pop = { at: { word: "動く", offset: 0.1, snap: "hit" }, prompt: "pop", duration: 0.5 };
  const intro = { ...SCRIPT.scenes[0]!, sfx: [pop] };
  const rich = { ...SCRIPT, scenes: [intro, SCRIPT.scenes[1]] };
  // Laid out again without "bpm", the drop first: the intro's pop, 1.483 s into it, is 0.083 s from
  // a beat of the old score.
  const plain = { bgm: "x", scenes: [SCRIPT.scenes[1], intro] };
  const WORD = 1.483;

  const hitsFile = (w: string): string => join(w, "audio", "hits.json");
  // What a scored 120 BPM film leaves: a kick or a snare on every beat of its 6 s.
  const oldHits = (w: string): void =>
    writeFileSync(
      hitsFile(w),
      JSON.stringify({
        bpm: 120,
        bar: 2,
        hits: Array.from({ length: 12 }, (_, i) => ({
          t: i * 0.5,
          slot: i * 4,
          k: i % 2 ? "snare" : "kick",
          v: 0.9,
        })),
      })
    );
  const of = (script: object): string => {
    const w = work();
    writeFileSync(join(w, "script.json"), JSON.stringify(script));
    writeTiming(w, loadScript(w));
    return w;
  };
  const popAt = (w: string): number =>
    resolveSfxTimes(w, loadScript(w), loadTiming(w)).scenes.find((s) => s.id === "intro")!.sfx[0]!
      .at;

  it("moves the pop of a beat-synced film to its hit, and not of a film without one", () => {
    const r = of(rich);
    expect(popAt(r)).toBeCloseTo(WORD, 3); // before the first score
    oldHits(r);
    expect(popAt(r)).toBeCloseTo(1.5, 3);

    const p = of(plain);
    expect(popAt(p)).toBeCloseTo(WORD, 3);
    oldHits(p);
    expect(popAt(p)).toBeCloseTo(WORD, 3);
    writeFileSync(hitsFile(p), '{"bpm":120,"bar":2,"hits":[{"t":');
    expect(popAt(p)).toBeCloseTo(WORD, 3);
  });

  // The pop as audio/sfx keeps it: a 6 kHz tone, leveled to play at full scale.
  const madePop = (w: string): void => {
    mkdirSync(join(w, "audio", "sfx"), { recursive: true });
    const tone = Float32Array.from(
      { length: 4800 },
      (_, i) => Math.min(1, i / 120) * 0.5 * Math.sin((2 * Math.PI * 6000 * i) / 24000)
    );
    writeFileSync(join(w, "audio", "sfx", `${sfxKey("pop", 0.5)}.mp3`), pcmWav(tone));
    writeFileSync(
      join(w, "audio", "sfx", `${sfxKey("pop", 0.5)}.json`),
      JSON.stringify({ prompt: "pop", duration: 0.5, mean: -100, max: -1 })
    );
  };
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, MOTION_RENDER_PAGES: "1" },
    });

  it("lists the pop at its word in the sfx preview, with old or broken hits", () => {
    const w = of(plain);
    madePop(w);
    for (const hits of [() => oldHits(w), () => writeFileSync(hitsFile(w), '{"hits":[')]) {
      hits();
      const r = cli("sfx", w);
      expect(r.stderr).toBe("");
      expect(r.stdout).toContain(`intro +${WORD}s\tpop`);
    }
  });

  it("mixes the pop at its word in build, with old or broken hits", () => {
    const w = of(plain);
    madePop(w);
    writeFileSync(join(w, "audio", "bgm.json"), JSON.stringify({ file: "bgm.wav" }));
    writeFileSync(join(w, "audio", "bgm.wav"), wav(loadTiming(w).total));
    writeFileSync(join(writeKit(w), "index.html"), PLAIN_PAGE);
    const start = loadTiming(w).scenes.find((s) => s.id === "intro")!.start;
    for (const hits of [() => oldHits(w), () => writeFileSync(hitsFile(w), '{"hits":[')]) {
      hits();
      const r = cli("build", w, join(w, "film.mp4"), "--fps", "10");
      expect(r.status, r.stderr).toBe(0);
      // where the tone starts in the mix: nothing else in it is at 6 kHz
      const x = decodeMono(
        join(w, "audio", "mix.m4a"),
        "bandpass=f=6000:t=q:w=20,bandpass=f=6000:t=q:w=20"
      );
      const first = x.findIndex((v) => Math.abs(v) > 0.2) / SR;
      expect(Math.abs(first - start - WORD)).toBeLessThan(0.03);
    }
  });
});

const PLAIN_PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<link rel="stylesheet" href="kit/fonts.css"><link rel="stylesheet" href="kit/base.css">
<script src="kit/gsap.min.js"></script><script src="kit/timing.js"></script><script src="kit/player.js"></script>
<style>body { background: #0b1622; color: #e9f0f7; } h1 { position:absolute; left:200px; top:200px; font-size:60px; }</style>
</head><body><div id="root">
  <section class="scene" id="drop"><h1>一打</h1></section>
  <section class="scene" id="intro"><h1>はじめに</h1></section>
</div>
<script>film.build(function () {});</script></body></html>`;
