// Music already made is not paid for again when bgm.json cannot say what it is, nor filled in for other
// times than the kept takes were asked for; bgm.json itself is never left half written.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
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
const UNLISTED_PIECE =
  /Not in audio\/bgm\.json: audio\/bgm\.mp3\. .*nothing was generated\. Move them away to make a new piece, or "motion-render bgm .* --new" replaces them .*\$0\.10 with lyria-4/s;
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

      await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(UNLISTED_PIECE);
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
        /Not in audio\/bgm\.json: audio\/bgm\/take2\.mp3\. .*nothing was generated\. Move them away to make takes 1, 2, 3, 4, or "motion-render bgm .* --new" makes 4 new takes \(\$0\.40 with lyria-4\)/s
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("kept-2");

      const { made } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
      expect(gemini.fetch).toHaveBeenCalledTimes(4);
      expect(made).toHaveLength(4);
    }
  );

  it("keeps a piece it saved but could not record, and does not pay for it again", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);
    writeFileSync(join(dir, "script.json"), JSON.stringify({ ...SCRIPT, bgm: "warm piano" }));

    disk.fails = true;
    gemini.fetch.mockImplementation(async () => song("second"));
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(/ENOSPC/);
    disk.fails = false;
    gemini.fetch.mockClear();

    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(UNLISTED_PIECE);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.mp3")).toBe("second");
  });

  it("keeps new takes it saved but could not record, and does not pay for them again", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("old"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "score.txt"), "A new direction.");

    disk.fails = true;
    gemini.fetch.mockImplementation(async () => song("new"));
    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(/ENOSPC/);
    disk.fails = false;
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Not in audio\/bgm\.json: audio\/bgm\/take1\.mp3, /
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("new");
  });

  it("leaves the takes' bgm.json as it was when writing it stops part way, and keeps the take it saved", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    const before = read(dir, "audio", "bgm.json");

    disk.fails = true;
    gemini.fetch.mockImplementation(async () => song("again"));
    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(lines.join("\n")).toMatch(/take 2: .*ENOSPC/);
    expect(made).not.toContain("audio/bgm/take2.mp3");
    expect(read(dir, "audio", "bgm.json")).toBe(before);
    disk.fails = false;
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Not in audio\/bgm\.json: audio\/bgm\/take2\.mp3\./
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("again");
  });
});

describe("take files bgm.json does not list, beside a bgm.json that can be read", () => {
  it.each([["take2.mp3"], ["take3.wav"]])(
    "does not fill in the missing takes over %s, which no run recorded",
    async (stray) => {
      const dir = beatWork();
      let n = 0;
      gemini.fetch.mockImplementation(async () => (++n === 1 ? song("take-1") : blocked()));
      await bgmTakes(dir, loadScript(dir), 120, TIMING);
      expect(bgmJson(dir).takes).toEqual(["audio/bgm/take1.mp3"]);
      writeFileSync(join(dir, "audio", "bgm", stray), "saved before a stop");
      gemini.fetch.mockReset();
      gemini.fetch.mockImplementation(async () => song("new"));

      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
        new RegExp(
          `Not in audio/bgm\\.json: audio/bgm/${stray.replace(".", "\\.")}\\. .*nothing was generated\\. Move them away to make takes 2, 3, 4, or "motion-render bgm .* --new" makes 4 new takes \\(\\$0\\.40 with lyria-4\\)`,
          "s"
        )
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", stray)).toBe("saved before a stop");
    }
  );

  it("makes no take over the files when bgm.json lists none of them", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("kept"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(
      join(dir, "audio", "bgm.json"),
      JSON.stringify({ ...bgmJson(dir), takes: [] }, null, 2)
    );
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Not in audio\/bgm\.json: audio\/bgm\/take1\.mp3, audio\/bgm\/take2\.mp3, audio\/bgm\/take3\.mp3, audio\/bgm\/take4\.mp3\./
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("kept");
  });

  it("does not mix an old take into the new ones when --new brings back only some", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("old"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    // a file the user keeps, under the name an old take could be moved to
    writeFileSync(join(dir, "take2.old.mp3"), "mine");
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 2 ? blocked() : song("new")));

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(bgmJson(dir).takes).toEqual(made);
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("old");
    const said = lines.join("\n");
    expect(said).not.toMatch(/makes only the missing ones/);
    expect(said).toMatch(
      /take 2: audio\/bgm\/take2\.mp3 is not one of these takes .*"motion-render bgm .*" stops on it and makes nothing.*move it out of audio\/ under a name that no file has yet.*then "motion-render bgm .*" makes takes 2 \(\$0\.10 with lyria-4\)/s
    );
    expect(said).not.toMatch(/\bmv\b|\.old\./);
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Not in audio\/bgm\.json: audio\/bgm\/take2\.mp3\./
    );
    expect(gemini.fetch).not.toHaveBeenCalled();

    // moved as it says, the next run makes take 2 only
    renameSync(join(dir, "audio", "bgm", "take2.mp3"), join(dir, "take2-earlier.mp3"));
    gemini.fetch.mockImplementation(async () => song("new-2"));
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(next.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("new-2");
    expect(read(dir, "take2.old.mp3")).toBe("mine");
    expect(read(dir, "take2-earlier.mp3")).toBe("old");
  });

  it("names the old take that stays apart from a take that is only missing, when --new brings back only some", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 4 ? blocked() : song("old")));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    n = 0;
    gemini.fetch.mockImplementation(async () => (++n >= 3 ? blocked() : song("new")));

    // takes 3 and 4 fail: the old take 3 stays on disk, and take 4 never had a file
    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take2.mp3"]);
    const said = lines.join("\n");
    expect(said).toMatch(/take 3: audio\/bgm\/take3\.mp3 is not one of these takes/);
    expect(said).not.toMatch(/take 4: audio/);
    expect(said).toMatch(/then "motion-render bgm .*" makes takes 3, 4 \(\$0\.20 with lyria-4\)/);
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
