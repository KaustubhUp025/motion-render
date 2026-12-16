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

// A run that stops after writing the music beside its place and before moving it there, for the
// music whose .tmp `only` matches.
const disk = vi.hoisted(() => ({ stops: false, only: /./ }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof real.renameSync = (from, to) => {
    const f = String(from);
    if (disk.stops && /\.(mp3|wav)\.tmp$/.test(f) && disk.only.test(f)) throw new Error("stopped");
    real.renameSync(from, to);
  };
  return { ...real, default: { ...real, renameSync }, renameSync };
});

const gemini = fakeGemini();
afterEach(() => {
  disk.stops = false;
  disk.only = /./;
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

// What the next run stops on, named once the takes come back: as its own check before asking for
// anything sees it, so that moving what is named, and only that, lets it make the missing takes.
const MOVE = "out of audio/ under a name that no file has yet";
const said = (lines: string[]): string => lines.join("\n");
// Moves each file out of audio/ to a name nothing has, as the user is told to.
const moveAway = (dir: string, files: string[]): void => {
  for (const f of files) renameSync(join(dir, "audio", "bgm", f), join(dir, `kept-${f}`));
};

describe("what to move after takes failed while saving", () => {
  it("names the old take and the .tmp beside it when --new could not move take 2 into place", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("old"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "take2.old.mp3"), "mine");
    gemini.fetch.mockImplementation(async () => song("new"));
    disk.stops = true;
    disk.only = /take2\.mp3\.tmp$/;

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
    disk.stops = false;
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(said(lines)).toMatch(/take 2: audio\/bgm\/take2\.mp3 is not one of these takes/);
    expect(said(lines)).toMatch(/take 2: audio\/bgm\/take2\.mp3\.tmp /);
    expect(said(lines)).toContain(`move each ${MOVE}`);
    expect(said(lines)).toMatch(
      /then "motion-render bgm .*" makes takes 2 \(\$0\.10 with lyria-4\)/
    );
    expect(said(lines)).not.toMatch(/\bmv\b|\.old\.|makes only the missing ones/);
    // nothing is moved for the user
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("old");
    expect(read(dir, "audio", "bgm", "take2.mp3.tmp")).toBe("new");
    gemini.fetch.mockClear();

    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(/take2\.mp3\.tmp/);
    expect(gemini.fetch).not.toHaveBeenCalled();

    moveAway(dir, ["take2.mp3", "take2.mp3.tmp"]);
    gemini.fetch.mockImplementation(async () => song("new-2"));
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(next.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("new-2");
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("new");
    expect(read(dir, "take2.old.mp3")).toBe("mine");
    expect(read(dir, "kept-take2.mp3")).toBe("old");
    expect(read(dir, "kept-take2.mp3.tmp")).toBe("new");
  });

  it("names the .tmp of a take that had no file before", async () => {
    const dir = beatWork();
    gemini.fetch.mockImplementation(async () => song("new"));
    disk.stops = true;
    disk.only = /take2\.mp3\.tmp$/;

    const { lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    disk.stops = false;
    expect(said(lines)).toMatch(/take 2: audio\/bgm\/take2\.mp3\.tmp /);
    expect(said(lines)).not.toMatch(/take2\.mp3 is not one of these takes|makes only the missing/);
    expect(said(lines)).toContain(`move it ${MOVE}`);
    expect(said(lines)).toMatch(
      /then "motion-render bgm .*" makes takes 2 \(\$0\.10 with lyria-4\)/
    );
    gemini.fetch.mockClear();

    moveAway(dir, ["take2.mp3.tmp"]);
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(next.made).toHaveLength(4);
  });

  it("names every file of every failed number, in either format, and none for a number with no file", async () => {
    const dir = beatWork();
    mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
    writeFileSync(join(dir, "audio", "bgm", "take2.wav"), "old-2");
    writeFileSync(join(dir, "audio", "bgm", "take3.mp3"), "old-3");
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n >= 3 ? blocked() : song("new")));
    disk.stops = true;
    disk.only = /take2\.mp3\.tmp$/;

    // take 2 is saved and not moved into place, takes 3 and 4 fail, and take 4 never had a file
    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
    disk.stops = false;
    expect(made).toEqual(["audio/bgm/take1.mp3"]);
    for (const f of ["take2.mp3.tmp", "take2.wav", "take3.mp3"])
      expect(said(lines)).toContain(`audio/bgm/${f}`);
    expect(said(lines)).not.toMatch(/take 4: audio/);
    expect(said(lines)).toContain(`move each ${MOVE}`);
    expect(said(lines)).toMatch(
      /then "motion-render bgm .*" makes takes 2, 3, 4 \(\$0\.30 with lyria-4\)/
    );
    gemini.fetch.mockClear();

    moveAway(dir, ["take2.mp3.tmp", "take2.wav", "take3.mp3"]);
    gemini.fetch.mockImplementation(async () => song("again"));
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(3);
    expect(next.made).toHaveLength(4);
    expect(read(dir, "kept-take2.wav")).toBe("old-2");
  });

  it.each([
    ["--new, over the takes of an earlier run", true],
    ["the first run", false],
  ])("names the .tmp when no take came back, with %s", async (_, fresh) => {
    const dir = beatWork();
    if (fresh) {
      gemini.fetch.mockImplementation(async () => song("old"));
      await bgmTakes(dir, loadScript(dir), 120, TIMING);
    }
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 1 ? song("paid") : blocked()));
    disk.stops = true;
    disk.only = /take1\.mp3\.tmp$/;

    const again = `"motion-render bgm ${dir}${fresh ? " --new" : ""}"`;
    const run = bgmTakes(dir, loadScript(dir), 120, TIMING, fresh);
    await expect(run).rejects.toThrow(/Lyria returned no take/);
    const message = await run.catch((e: Error) => e.message);
    disk.stops = false;
    expect(message).toMatch(/take 1: audio\/bgm\/take1\.mp3\.tmp /);
    expect(message).not.toMatch(/is not one of these takes/);
    expect(message).toContain(`move it ${MOVE}`);
    expect(message).toContain(`then ${again} makes takes 1, 2, 3, 4 ($0.40 with lyria-4)`);
    gemini.fetch.mockClear();

    moveAway(dir, ["take1.mp3.tmp"]);
    gemini.fetch.mockImplementation(async () => song("new"));
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING, fresh);
    expect(gemini.fetch).toHaveBeenCalledTimes(4);
    expect(next.made).toHaveLength(4);
    expect(read(dir, "kept-take1.mp3.tmp")).toBe("paid");
  });
});

// Before asking, a run names every file it stops on at once: moving what it names lets the next run go
// on, rather than stopping again on a file it did not name.
describe("the check before asking, with an old file and a .tmp of the same music", () => {
  it("names the old take and the .tmp of the same number together, and only the .tmp with --new", async () => {
    const dir = beatWork();
    let n = 0;
    gemini.fetch.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "audio", "bgm", "take2.mp3"), "old");
    writeFileSync(join(dir, "audio", "bgm", "take2.mp3.tmp"), "left");
    gemini.fetch.mockClear();

    const message = await bgmTakes(dir, loadScript(dir), 120, TIMING).catch(
      (e: Error) => e.message
    );
    expect(message).toContain("audio/bgm/take2.mp3.tmp");
    expect(message).toMatch(/audio\/bgm\/take2\.mp3(?!\.tmp)/);
    expect(message).toMatch(/makes takes 2 \(\$0\.10 with lyria-4\)/);
    const fresh = await bgmTakes(dir, loadScript(dir), 120, TIMING, true).catch(
      (e: Error) => e.message
    );
    expect(fresh).toContain("audio/bgm/take2.mp3.tmp");
    expect(fresh).not.toMatch(/audio\/bgm\/take2\.mp3(?!\.tmp)/);
    expect(gemini.fetch).not.toHaveBeenCalled();

    moveAway(dir, ["take2.mp3", "take2.mp3.tmp"]);
    gemini.fetch.mockImplementation(async () => song("take-2"));
    const next = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(next.made).toHaveLength(4);
    expect(read(dir, "kept-take2.mp3")).toBe("old");
  });

  it("names the unlisted piece and its .tmp together, and only the .tmp with --new", async () => {
    const dir = workDir(SCRIPT);
    writeFileSync(join(dir, "audio", "bgm.mp3"), "old");
    writeFileSync(join(dir, "audio", "bgm.mp3.tmp"), "left");
    gemini.fetch.mockImplementation(async () => song("new"));

    const message = await bgm(dir, loadScript(dir), 30).catch((e: Error) => e.message);
    expect(message).toContain("audio/bgm.mp3.tmp");
    expect(message).toMatch(/audio\/bgm\.mp3(?!\.tmp)/);
    const fresh = await bgm(dir, loadScript(dir), 30, true).catch((e: Error) => e.message);
    expect(fresh).toContain("audio/bgm.mp3.tmp");
    expect(fresh).not.toMatch(/audio\/bgm\.mp3(?!\.tmp)/);
    expect(gemini.fetch).not.toHaveBeenCalled();

    for (const f of ["bgm.mp3", "bgm.mp3.tmp"])
      renameSync(join(dir, "audio", f), join(dir, `kept-${f}`));
    await bgm(dir, loadScript(dir), 30);
    expect(gemini.fetch).toHaveBeenCalledTimes(1);
    expect(read(dir, "kept-bgm.mp3")).toBe("old");
  });
});
