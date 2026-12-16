// A run stopped while saving music leaves the file it was writing as <name>.tmp: paid for, maybe whole,
// maybe cut off. The next run asks for nothing in its place, with or without --new, and leaves it as it
// is until it is moved away.
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT, workDir } from "./helpers.ts";
import { bgm, bgmTakes } from "../skills/motion-render/scripts/music.ts";
import { loadScript } from "../skills/motion-render/scripts/work.ts";
import { beatWork, blocked, bgmJson, fakeGemini, read, song, TIMING } from "./lyria.ts";

// A run that stops after writing the music beside its place and before moving it there.
const disk = vi.hoisted(() => ({ stops: false }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof real.renameSync = (from, to) => {
    if (disk.stops && /\.(mp3|wav)\.tmp$/.test(String(from))) throw new Error("stopped");
    real.renameSync(from, to);
  };
  return { ...real, default: { ...real, renameSync }, renameSync };
});

const gemini = fakeGemini();
afterEach(() => {
  disk.stops = false;
});

// What a stop while saving can leave: the whole piece, part of it, or nothing yet.
const LEFT: [string, string][] = [
  ["whole", "whole piece"],
  ["cut off", "whole pi"],
  ["empty", ""],
];

describe("the piece a run stopped saving", () => {
  it("is not asked for again, with or without --new, after the run stopped before moving it into place", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("paid"));
    disk.stops = true;
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(/stopped/);
    disk.stops = false;
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    gemini.fetch.mockClear();

    for (const fresh of [false, true]) {
      await expect(bgm(dir, loadScript(dir), 30, fresh)).rejects.toThrow(
        /audio\/bgm\.mp3\.tmp.*nothing was generated.*Listen to it.*move it out of audio\/.*"motion-render bgm .*" makes a new piece \(\$0\.10 with lyria-4\)/s
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm.mp3.tmp")).toBe("paid");
    }
  });

  it.each(LEFT)(
    "stops before asking when bgm.wav.tmp is %s, whatever bgm.json says",
    async (_, left) => {
      for (const meta of [null, "{broken", JSON.stringify({ file: "bgm.mp3", direction: "x" })]) {
        const dir = workDir(SCRIPT);
        writeFileSync(join(dir, "audio", "bgm.wav.tmp"), left);
        if (meta !== null) {
          writeFileSync(join(dir, "audio", "bgm.json"), meta);
          writeFileSync(join(dir, "audio", "bgm.mp3"), "old");
        }
        gemini.fetch.mockImplementation(async () => song("new"));

        await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(/audio\/bgm\.wav\.tmp/);
        await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(/audio\/bgm\.wav\.tmp/);
        expect(gemini.fetch).not.toHaveBeenCalled();
        expect(read(dir, "audio", "bgm.wav.tmp")).toBe(left);
      }
    }
  );

  it("keeps the piece made for the same direction and leaves the .tmp beside it", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => song("kept"));
    await bgm(dir, loadScript(dir), 30);
    writeFileSync(join(dir, "audio", "bgm.mp3.tmp"), "left");
    gemini.fetch.mockClear();

    const { lines } = await bgm(dir, loadScript(dir), 30);
    expect(lines[0]).toMatch(/kept audio\/bgm\.mp3/);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.mp3.tmp")).toBe("left");
  });

  it("makes the piece once the .tmp is moved away", async () => {
    const dir = workDir(SCRIPT);
    writeFileSync(join(dir, "audio", "bgm.mp3.tmp"), "cut");
    gemini.fetch.mockImplementation(async () => song("new"));
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(/bgm\.mp3\.tmp/);

    renameSync(join(dir, "audio", "bgm.mp3.tmp"), join(dir, "old.mp3"));
    await bgm(dir, loadScript(dir), 30);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(read(dir, "audio", "bgm.mp3")).toBe("new");
    expect(read(dir, "old.mp3")).toBe("cut");
  });
});

describe("takes a run stopped saving", () => {
  it("are not asked for again, with or without --new, after the run stopped before moving them into place", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("paid"));
    disk.stops = true;
    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(/stopped/);
    disk.stops = false;
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    gemini.fetch.mockClear();

    for (const fresh of [false, true]) {
      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING, fresh)).rejects.toThrow(
        /audio\/bgm\/take1\.mp3\.tmp, audio\/bgm\/take2\.mp3\.tmp, audio\/bgm\/take3\.mp3\.tmp, audio\/bgm\/take4\.mp3\.tmp.*nothing was generated.*Listen to them.*move them out of audio\/.*"motion-render bgm .*" makes takes 1, 2, 3, 4 \(\$0\.40 with lyria-4\)/s
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", "take1.mp3.tmp")).toBe("paid");
    }
  });

  it.each(LEFT)(
    "stops before asking when take1.wav.tmp is %s and no bgm.json lists anything",
    async (_, left) => {
      const dir = beatWork();
      mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
      writeFileSync(join(dir, "audio", "bgm", "take1.wav.tmp"), left);
      gemini.fetch.mockImplementation(async () => song("new"));

      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
        /audio\/bgm\/take1\.wav\.tmp/
      );
      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING, true)).rejects.toThrow(
        /audio\/bgm\/take1\.wav\.tmp/
      );
      expect(gemini.fetch).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", "take1.wav.tmp")).toBe(left);
      expect(existsSync(join(dir, "audio", "bgm", "take2.mp3"))).toBe(false);
    }
  );

  it("stops before filling in a missing take whose .tmp is there", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 3 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "audio", "bgm", "take3.wav.tmp"), "half");
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /audio\/bgm\/take3\.wav\.tmp.*makes takes 3 \(\$0\.10 with lyria-4\)/s
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
  });

  it("fills in a missing take beside the .tmp of a take it keeps, and leaves that .tmp", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 3 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "audio", "bgm", "take1.mp3.tmp"), "left");
    gemini.fetch.mockReset();
    gemini.fetch.mockImplementation(async () => song("take-3"));

    const { made } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(made).toHaveLength(4);
    expect(bgmJson(dir).takes).toEqual(made);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(read(dir, "audio", "bgm", "take1.mp3.tmp")).toBe("left");
  });
});
