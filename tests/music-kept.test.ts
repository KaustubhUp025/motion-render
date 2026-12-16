// Music already made is not paid for again when bgm.json cannot say what it is, nor filled in for other
// times than the kept takes were asked for; bgm.json itself is never left half written.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT, workDir } from "./helpers.ts";
import { bgm, bgmTakes } from "../skills/motion-render/scripts/music.ts";
import { loadScript, type Timing } from "../skills/motion-render/scripts/work.ts";
import { beatWork, blocked, bgmJson, fakeGemini, read, song, TIMING } from "./lyria.ts";

// A disk that fails part way through writing bgm.json, or the file it is written through, as a full
// disk or a stopped run would.
const disk = vi.hoisted(() => ({ fails: false }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const writeFileSync: typeof real.writeFileSync = (file, data, options) => {
    if (disk.fails && /bgm\.json/.test(String(file))) {
      real.writeFileSync(file, String(data).slice(0, 20));
      throw new Error("ENOSPC: no space left on device");
    }
    real.writeFileSync(file, data, options);
  };
  return { ...real, default: { ...real, writeFileSync }, writeFileSync };
});

const gemini = fakeGemini();
afterEach(() => {
  disk.fails = false;
});

// bgm.json as a stop part way, a full disk or a hand edit can leave it.
const BROKEN_META: [string, string | null][] = [
  ["missing", null],
  ["cut off part way", '{"file": "bgm.mp3", "pro'],
  ["without the list of its music", '{"prompt": "p"}'],
];
const setMeta = (dir: string, text: string | null): void => {
  if (text !== null) writeFileSync(join(dir, "audio", "bgm.json"), text);
};

describe("music kept when bgm.json cannot say what it is", () => {
  it.each(BROKEN_META)(
    "does not make a new piece over bgm.mp3 when bgm.json is %s, unless --new asks",
    async (_, text) => {
      const dir = workDir(SCRIPT);
      writeFileSync(join(dir, "audio", "bgm.mp3"), "kept");
      setMeta(dir, text);
      gemini.fetch.mockImplementation(async () => song("new"));

      await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
        /audio\/bgm\.mp3 is kept: audio\/bgm\.json .* nothing was generated\. "motion-render bgm .* --new" replaces it .*\$0\.10 with lyria-4/s
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm.mp3")).toBe("kept");

      await bgm(dir, loadScript(dir), 30, true);
      expect(gemini.fetch).toHaveBeenCalledTimes(1);
      expect(read(dir, "audio", "bgm.mp3")).toBe("new");
      expect(bgmJson(dir).direction).toBe("calm synth");
    }
  );

  it.each(BROKEN_META)(
    "does not make new takes over the kept ones when bgm.json is %s, unless --new asks",
    async (_, text) => {
      const dir = beatWork();
      mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
      writeFileSync(join(dir, "audio", "bgm", "take2.mp3"), "kept-2");
      setMeta(dir, text);
      gemini.fetch.mockImplementation(async () => song("new"));

      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
        /takes 2 are kept: audio\/bgm\.json .* nothing was generated\. "motion-render bgm .* --new" makes 4 new takes \(\$0\.40 with lyria-4\)/s
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("kept-2");

      const { made } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
      expect(gemini.fetch).toHaveBeenCalledTimes(4);
      expect(made).toHaveLength(4);
    }
  );

  it("leaves bgm.json as it was when writing the new one stops part way", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);
    const before = read(dir, "audio", "bgm.json");

    disk.fails = true;
    gemini.fetch.mockImplementation(async () => song("second"));
    await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(/ENOSPC/);
    expect(read(dir, "audio", "bgm.json")).toBe(before);
  });

  it("leaves the takes' bgm.json as it was when writing it stops part way", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    const before = read(dir, "audio", "bgm.json");

    disk.fails = true;
    gemini.fetch.mockImplementation(async () => song("again"));
    const { lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(lines.join("\n")).toMatch(/take 2: .*ENOSPC/);
    expect(read(dir, "audio", "bgm.json")).toBe(before);
  });
});

describe("missing takes after the film's times changed", () => {
  it("keeps the takes it has and does not fill in the missing ones for other times", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    gemini.fetch.mockClear();

    // the same score.txt and tempo, but the drop moved from 6 s to 8 s
    const moved: Timing = {
      ...TIMING,
      scenes: [
        { ...TIMING.scenes[0], dur: 8 },
        { ...TIMING.scenes[1], start: 8, dur: 6 },
        TIMING.scenes[2],
      ],
    };
    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, moved);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(bgmJson(dir).takes).toEqual(made);
    expect(lines.join("\n")).toMatch(
      /takes 2 are missing, and the film's times changed since the kept takes were asked for: not filled in[\s\S]*--new" makes 4 new takes \(\$0\.40 with lyria-4\)/
    );

    // the same times again fill in only take 2
    gemini.fetch.mockImplementation(async () => song("take-2"));
    const again = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(again.made).toHaveLength(4);
  });
});
