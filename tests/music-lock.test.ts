// Two bgm runs on the same film, in two processes, would each read that nothing is made yet and each pay
// for it. A run holds the film's music from before it looks at what is there until its music is saved;
// a second run, plain or beat-synced, by the same path or another one to the same folder, stops before
// it asks. Runs on other films go on side by side.
import { describe, expect, it } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRIPT, tempDir, workDir } from "./helpers.ts";
import { bgm } from "../skills/motion-render/scripts/music.ts";
import { loadScript } from "../skills/motion-render/scripts/work.ts";
import { beatWork, bgmJson, blocked, fakeGemini, read, song, TIMING } from "./lyria.ts";

const SCRIPTS = join(import.meta.dirname, "..", "skills", "motion-render", "scripts");

// One bgm run in its own process, with a fake key and a fetch that only counts: each request adds the
// run's name to `sent`, and its answer (audio that reads as the run's name) waits until `go` exists.
const RUN = `
import { appendFileSync, existsSync } from "node:fs";
const [music, work, kind, name, sent, go, timing] = process.argv.slice(2);
const { bgm, bgmTakes } = await import(music);
const { loadScript } = await import(new URL("work.ts", music).href);
globalThis.fetch = async () => {
  appendFileSync(sent, name + "\\n");
  while (!existsSync(go)) await new Promise((r) => setTimeout(r, 10));
  const data = Buffer.from(name).toString("base64");
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/mpeg", data } }] } }] }));
};
try {
  const script = loadScript(work);
  if (kind === "plain") await bgm(work, script, 30);
  else await bgmTakes(work, script, 120, JSON.parse(timing));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
`;

interface Run {
  proc: ChildProcess;
  done: Promise<{ code: number | null; err: string }>;
}

function harness() {
  const dir = tempDir("mr-lock-");
  const runFile = join(dir, "run.mjs"),
    sent = join(dir, "sent.txt"),
    go = join(dir, "go");
  writeFileSync(runFile, RUN);
  writeFileSync(sent, "");
  const sends = (): string[] => readFileSync(sent, "utf8").split("\n").filter(Boolean);
  const start = (work: string, kind: "plain" | "rich", name: string): Run => {
    const proc = spawn(
      process.execPath,
      [
        runFile,
        pathToFileURL(join(SCRIPTS, "music.ts")).href,
        work,
        kind,
        name,
        sent,
        go,
        JSON.stringify(TIMING),
      ],
      {
        env: { ...process.env, GEMINI_API_KEY: "test-key", MOTION_RENDER_DOWNBEAT: "off" },
        stdio: ["ignore", "ignore", "pipe"],
      }
    );
    let err = "";
    proc.stderr!.on("data", (d) => (err += String(d)));
    const done = once(proc, "exit").then(([code]) => ({ code: code as number | null, err }));
    return { proc, done };
  };
  // Until `run` has sent `n` requests in all (or ended before that).
  const sentBy = async (n: number, run?: Run): Promise<void> => {
    let ended = false;
    void run?.done.then(() => (ended = true));
    const t0 = Date.now();
    while (sends().length < n && !ended) {
      if (Date.now() - t0 > 30_000) throw new Error(`waited 30 s for ${n} requests: ${sends()}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const release = (): void => writeFileSync(go, "");
  return { start, sends, sentBy, release };
}

const BUSY =
  /Another "motion-render bgm" is making music for this film \(pid \d+.*\)\. Nothing was sent/s;

describe("two bgm runs at once", () => {
  it.each([
    ["plain", "plain", "the same path", 1],
    ["rich", "rich", "the same path", 4],
    ["plain", "rich", "the same path", 1],
    ["rich", "plain", "the same path", 4],
    ["plain", "plain", "a symlink", 1],
    ["rich", "rich", "a symlink", 4],
  ] as const)(
    "send only the first run's requests when a %s run and a %s run make music for one film by %s",
    async (first, second, by, n) => {
      const work = beatWork();
      const other = by === "a symlink" ? join(tempDir("mr-link-"), "film") : work;
      if (other !== work) symlinkSync(work, other);
      const h = harness();
      const a = h.start(work, first, "a");
      await h.sentBy(n, a);
      const b = h.start(other, second, "b");
      await h.sentBy(n + 1, b);
      h.release();
      const [ra, rb] = await Promise.all([a.done, b.done]);

      expect(h.sends()).toEqual(Array(n).fill("a"));
      expect(ra).toEqual({ code: 0, err: expect.any(String) });
      expect(rb.code).toBe(1);
      expect(rb.err).toMatch(BUSY);
      if (first === "plain") expect(read(work, "audio", "bgm.mp3")).toBe("a");
      else expect(bgmJson(work).takes).toHaveLength(4);
      expect(existsSync(join(work, "audio", "bgm.lock"))).toBe(false);
    }
  );

  it("go on side by side for two films", async () => {
    const one = workDir(SCRIPT),
      two = beatWork();
    const h = harness();
    const a = h.start(one, "plain", "a");
    await h.sentBy(1, a);
    const b = h.start(two, "rich", "b");
    await h.sentBy(5, b);
    h.release();
    const [ra, rb] = await Promise.all([a.done, b.done]);

    expect(h.sends().sort()).toEqual(["a", "b", "b", "b", "b"]);
    expect([ra.code, rb.code]).toEqual([0, 0]);
    expect(read(one, "audio", "bgm.mp3")).toBe("a");
    expect(bgmJson(two).takes).toHaveLength(4);
    expect(read(two, "audio", "bgm", "take3.mp3")).toBe("b");
  });

  it("leave a killed run's hold to be cleared by hand, and send nothing until it is", async () => {
    const work = workDir(SCRIPT);
    const h = harness();
    const a = h.start(work, "plain", "a");
    await h.sentBy(1, a);
    a.proc.kill("SIGKILL");
    await a.done;
    h.release();

    const b = h.start(work, "plain", "b");
    const rb = await b.done;
    expect(rb.code).toBe(1);
    expect(rb.err).toMatch(
      new RegExp(
        `pid ${a.proc.pid} .*is not running.*Nothing was sent.*Check audio/ .*\\.tmp.*then delete .*audio/bgm\\.lock and run again`,
        "s"
      )
    );
    expect(h.sends()).toEqual(["a"]);
    expect(existsSync(join(work, "audio", "bgm.mp3"))).toBe(false);

    rmSync(join(work, "audio", "bgm.lock"));
    const c = h.start(work, "plain", "c");
    expect((await c.done).code).toBe(0);
    expect(h.sends()).toEqual(["a", "c"]);
    expect(read(work, "audio", "bgm.mp3")).toBe("c");
  });
});

describe("the film's bgm hold within one process", () => {
  const gemini = fakeGemini();

  it("is let go when a run fails, so the next run asks", async () => {
    const dir = workDir(SCRIPT);
    gemini.fetch.mockImplementation(async () => blocked());
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(/Nothing was saved/);
    expect(existsSync(join(dir, "audio", "bgm.lock"))).toBe(false);

    gemini.fetch.mockImplementation(async () => song("new"));
    await bgm(dir, loadScript(dir), 30);
    expect(gemini.fetch).toHaveBeenCalledTimes(2);
    expect(existsSync(join(dir, "audio", "bgm.lock"))).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["unreadable", "{pid"],
  ])("stops before asking when the hold is %s, and leaves it", async (_, text) => {
    const dir = workDir(SCRIPT);
    writeFileSync(join(dir, "audio", "bgm.lock"), text);
    gemini.fetch.mockImplementation(async () => song("new"));

    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /audio\/bgm\.lock does not say which run holds it.*Nothing was sent.*delete .*audio\/bgm\.lock/s
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.lock")).toBe(text);
  });

  it.each([
    ["a process that has ended", spawnSync(process.execPath, ["-e", ""]).pid, hostname()],
    ["another computer", process.ppid, "elsewhere"],
  ])("stops before asking when %s holds it, and leaves it", async (_, pid, host) => {
    const dir = workDir(SCRIPT);
    const hold = JSON.stringify({ pid, host, started: "2020-01-01T00:00:00.000Z" });
    writeFileSync(join(dir, "audio", "bgm.lock"), hold);
    gemini.fetch.mockImplementation(async () => song("new"));

    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      host === "elsewhere"
        ? /pid \d+ on elsewhere, .*Nothing was sent/s
        : /is not running.*Nothing was sent/s
    );
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.lock")).toBe(hold);
  });

  it("stops before asking while a live process holds it, however long ago it started", async () => {
    const dir = workDir(SCRIPT);
    const hold = JSON.stringify({
      pid: process.ppid,
      host: hostname(),
      started: "2020-01-01T00:00:00.000Z",
    });
    writeFileSync(join(dir, "audio", "bgm.lock"), hold);
    gemini.fetch.mockImplementation(async () => song("new"));

    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(BUSY);
    expect(gemini.fetch).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.lock")).toBe(hold);
  });
});
