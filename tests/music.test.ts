// BGM (Lyria) as the commands ask for it: Lyria 4 by default on v1beta, a model named in script.json
// kept, music made for the same direction never paid for twice, and a failure that keeps what came back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT, workDir } from "./helpers.ts";
import { bgm, bgmTakes, piecePrompt, takesPrompt } from "../skills/motion-render/scripts/music.ts";
import { busyWait, narrate } from "../skills/motion-render/scripts/audio.ts";
import { loadScript, type Timing } from "../skills/motion-render/scripts/work.ts";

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

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

const answer = (parts: Part[], extra: object = {}): Response =>
  new Response(JSON.stringify({ candidates: [{ content: { parts } }], ...extra }), {
    status: 200,
  });
const audio = (bytes: string, mimeType = "audio/mpeg"): Part => ({
  inlineData: { mimeType, data: Buffer.from(bytes).toString("base64") },
});
const song = (bytes: string): Response =>
  answer([{ text: "[0:00 - 0:08] Intro" }, audio(bytes), { text: "[0:08 - 0:45] Body" }]);
const blocked = (): Response =>
  new Response(JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), { status: 200 });
const timeout = (): Promise<Response> =>
  Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
// The connection dropped: whether Google took the request cannot be told.
const dropped = (): Promise<Response> => Promise.reject(new TypeError("fetch failed"));
const garbled = (): Response => new Response("<html>502 Bad Gateway</html>", { status: 200 });
const failing = (status: number): Response =>
  new Response(JSON.stringify({ error: { message: "Internal error" } }), { status });
// A 429 that names its wait in Gemini's RetryInfo, in a Retry-After header, in both, or in neither.
const limited = (wait: { delay?: string; after?: string } = {}): Response =>
  new Response(
    JSON.stringify({
      error: {
        code: 429,
        message: "Resource exhausted",
        details: wait.delay === undefined ? [] : [{ retryDelay: wait.delay }],
      },
    }),
    { status: 429, headers: wait.after === undefined ? {} : { "retry-after": wait.after } }
  );
const busy = (delay: string): Response => limited({ delay });
// The fake clock's start, on a whole second so that an HTTP date names an exact wait.
const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const httpDate = (s: number): string => new Date(NOW + s * 1000).toUTCString();
// Answers that bring back no music: each is asked once, and none is asked again.
const NO_MUSIC: [string, () => Response | Promise<Response>][] = [
  ["only text", () => answer([{ text: "only a plan" }])],
  ["only an image", () => answer([audio("png", "image/png")])],
  ["empty audio", () => answer([audio("")])],
  ["a dropped connection", dropped],
  ["an answer that is not JSON", garbled],
  ["HTTP 500", () => failing(500)],
  ["HTTP 400", () => failing(400)],
];

let fetchMock: ReturnType<typeof vi.fn>;
const sent = (i: number) => {
  const [url, init] = fetchMock.mock.calls[i] as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) };
};
const promptOf = (i: number): string => sent(i).body.contents[0].parts[0].text;
const read = (dir: string, ...p: string[]): string => readFileSync(join(dir, ...p), "utf8");
const meta = (dir: string) => JSON.parse(read(dir, "audio", "bgm.json"));

beforeEach(() => {
  vi.stubEnv("GEMINI_API_KEY", "test-key");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  disk.fails = false;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the plain film's piece", () => {
  it("asks Lyria 4 on v1beta by default for an instrumental that ends with a film shorter than 45 s, and waits 300 s for it", async () => {
    const dir = workDir(SCRIPT);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockImplementation(async () => song("mp3"));
    const { made, lines } = await bgm(dir, loadScript(dir), 30);

    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(lines).toEqual([]);
    const { url, body } = sent(0);
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/lyria-4:generateContent"
    );
    expect(body.generationConfig).toEqual({ responseModalities: ["AUDIO", "TEXT"] });
    expect(body).not.toHaveProperty("systemInstruction");
    expect(promptOf(0)).toMatch(/^calm synth\n\nInstrumental only, no vocals\. A 45-second piece/);
    expect(promptOf(0)).toContain("a final chord that lands at 0:27");
    expect(promptOf(0)).toContain("[0:27 - 0:45] Tail");
    expect(timeouts).toHaveBeenCalledWith(300_000);
    // the audio between the song plan's text parts is the file, and the plan is kept beside it
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
    expect(read(dir, "audio", "bgm.plan.txt")).toContain("[0:08 - 0:45] Body");
    expect(meta(dir)).toMatchObject({
      file: "bgm.mp3",
      direction: "calm synth",
      model: "lyria-4",
      seconds: 30,
    });
  });

  it("plans a longer film's ending at its fade, and gives a film longer than 5 minutes a full piece to loop", () => {
    const two = piecePrompt("x", 120, "lyria-4");
    expect(two).toContain("A 122-second piece (2:02)");
    expect(two).toContain("[1:49 - 1:57] Ending: wind down to a final chord that lands at 1:57.");
    const long = piecePrompt("x", 385, "lyria-4");
    expect(long).toContain("A 300-second piece (5:00)");
    expect(long).toContain("[4:52 - 5:00] Ending: a short, clean ending.");
    expect(long).not.toContain("Tail");
  });

  it("keeps the music made for the same direction, whatever the film's length, and says how to replace it", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);
    fetchMock.mockClear();

    const { made, lines } = await bgm(dir, loadScript(dir), 34);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(lines.join("\n")).toMatch(
      /kept audio\/bgm\.mp3 .*lyria-4.*planned to end at 0:30, and the film now runs 0:34[\s\S]*--new" replaces it .*\$0\.10 with lyria-4/
    );
  });

  it("makes a new piece when the direction changed or --new asks for one, and a failure keeps the old one", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);

    writeFileSync(join(dir, "script.json"), JSON.stringify({ ...SCRIPT, bgm: "warm piano" }));
    fetchMock.mockImplementation(async () => song("second"));
    await bgm(dir, loadScript(dir), 30);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(read(dir, "audio", "bgm.mp3")).toBe("second");

    fetchMock.mockImplementation(timeout);
    fetchMock.mockClear();
    await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(
      /no answer in 300s\. Not asked again.*billed.*\nNothing was saved; audio\/bgm\.mp3 is as it was\. To try again: motion-render bgm .* --new \(\$0\.10 with lyria-4\)/s
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(read(dir, "audio", "bgm.mp3")).toBe("second");
    expect(meta(dir).direction).toBe("warm piano");
  });

  it("keeps a piece from before Lyria 4 even when the direction and the default model changed", async () => {
    const dir = workDir({ ...SCRIPT, bgm: "rewritten direction" });
    writeFileSync(join(dir, "audio", "bgm.mp3"), "old");
    const old = { file: "bgm.mp3", prompt: "calm synth\n\nInstrumental only, no vocals. About 71" };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(old));

    const { lines } = await bgm(dir, loadScript(dir), 60);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(read(dir, "audio", "bgm.mp3")).toBe("old");
    expect(meta(dir)).toEqual(old);
    expect(lines[0]).toMatch(/made before bgm\.json recorded its direction/);
  });

  it("keeps a piece made with the model script.json named before, and says the model changed", async () => {
    const dir = workDir({ ...SCRIPT, bgmModel: "lyria-3.5" });
    fetchMock.mockImplementation(async () => song("v35"));
    await bgm(dir, loadScript(dir), 60);
    writeFileSync(join(dir, "script.json"), JSON.stringify(SCRIPT));
    fetchMock.mockClear();

    const { lines } = await bgm(dir, loadScript(dir), 60);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lines[0]).toMatch(/\(lyria-3\.5\).*script\.json now asks for lyria-4/);
  });
});

describe("a piece that fails or comes back without usable audio", () => {
  it("does not ask again for a blocked request, nor for an answer without audio", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () => blocked());
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /blocked \(SAFETY\)\. Blocked requests are not billed.*rewrite the direction/s
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, "audio", "bgm.json"))).toBe(false);

    fetchMock.mockClear();
    fetchMock.mockImplementation(async () => answer([{ text: "only a plan" }]));
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /no audio in the response\. Not asked again: .*may already have been billed/s
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("saves the first audio part that holds sound, past an image and an empty audio part", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () =>
      answer([{ text: "[0:00 - 0:08] Intro" }, audio("png", "image/png"), audio(""), audio("mp3")])
    );
    const { made } = await bgm(dir, loadScript(dir), 30);
    expect(made).toBe(join(dir, "audio", "bgm.mp3"));
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(NO_MUSIC)(
    "asks once on %s, and leaves the kept piece and bgm.json as they were",
    async (_, reply) => {
      const dir = workDir(SCRIPT);
      fetchMock.mockImplementation(async () => song("first"));
      await bgm(dir, loadScript(dir), 30);
      const before = read(dir, "audio", "bgm.json");
      fetchMock.mockReset();
      fetchMock.mockImplementation(reply);

      await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(
        /Not asked again: .*billed.*\nNothing was saved; audio\/bgm\.mp3 is as it was\. To try again: motion-render bgm .* --new \(\$0\.10 with lyria-4\)/s
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(read(dir, "audio", "bgm.mp3")).toBe("first");
      expect(read(dir, "audio", "bgm.json")).toBe(before);
      expect(read(dir, "audio", "bgm.plan.txt")).toContain("[0:08 - 0:45] Body");
    }
  );

  it("waits as long as a rate limit asks before asking again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const dir = workDir(SCRIPT);
    let n = 0;
    fetchMock.mockImplementation(async () => (++n === 1 ? busy("7s") : song("mp3")));
    const piece = bgm(dir, loadScript(dir), 30);
    await vi.advanceTimersByTimeAsync(6_900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    await piece;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(read(dir, "audio", "bgm.mp3")).toBe("mp3");
  });

  it("stops once rate limits have used up their 180 s, without asking again at once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () => busy("60s"));
    const failed = bgm(dir, loadScript(dir), 30).then(
      () => null,
      (e: unknown) => e
    );
    await vi.advanceTimersByTimeAsync(180_000);
    expect(String(await failed)).toMatch(/HTTP 429 .*\nNothing was saved/s);
    // three waits of 60 s, and the fourth 429 ends it
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(existsSync(join(dir, "audio", "bgm.json"))).toBe(false);
  });

  it("reads a blocked answer's finish reason too", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [{ finishReason: "RECITATION", finishMessage: "too close to a song" }],
          }),
          { status: 200 }
        )
    );
    await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
      /blocked \(RECITATION: too close to a song\)/
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

type Reply = () => Response | Promise<Response>;

// Answers request i with replies[i] (the last one from then on) on a fake clock started at NOW, and
// records when each request was sent, in ms after the start.
function onClock(replies: Reply[]): number[] {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"], now: NOW });
  const sentAt: number[] = [];
  fetchMock.mockImplementation(async () => {
    sentAt.push(Date.now() - NOW);
    return replies[Math.min(sentAt.length, replies.length) - 1]();
  });
  return sentAt;
}

// The plain film's piece against `replies`: when each request was sent, and how it ended once the
// clock has run far past any wait.
async function plainPiece(replies: Reply[]): Promise<{ sentAt: number[]; end: string }> {
  const sentAt = onClock(replies);
  const dir = workDir(SCRIPT);
  const end = bgm(dir, loadScript(dir), 30).then(
    () => "saved",
    (e: unknown) => String(e)
  );
  await vi.advanceTimersByTimeAsync(900_000);
  return { sentAt, end: await end };
}

const piece = (): Response => song("mp3");

describe("a piece that is rate-limited", () => {
  it.each<[string, Reply, number]>([
    ["Retry-After: 120", () => limited({ after: "120" }), 120_000],
    ['retryDelay "110s"', () => limited({ delay: "110s" }), 110_000],
    ["Retry-After as an HTTP date 150 s ahead", () => limited({ after: httpDate(150) }), 150_000],
    ["both, Retry-After the later", () => limited({ delay: "30s", after: "100" }), 100_000],
    ["both, retryDelay the later", () => limited({ delay: "100s", after: "30" }), 100_000],
    [
      "an invalid retryDelay beside a valid Retry-After",
      () => limited({ delay: "soon", after: "100" }),
      100_000,
    ],
    ['a short retryDelay "7s", as before', () => busy("7s"), 7_000],
    ["no wait named: 5 s, as before", () => limited(), 5_000],
    ["only invalid waits: 5 s, as before", () => limited({ delay: "soon", after: "-5" }), 5_000],
  ])("asks again no sooner than %s says", async (_, wait, ms) => {
    const { sentAt, end } = await plainPiece([wait, piece]);
    expect(sentAt).toEqual([0, ms]);
    expect(end).toBe("saved");
  });

  it.each<[string, Reply[], number[]]>([
    ["Retry-After: 240, past the 180 s at once", [() => limited({ after: "240" })], [0]],
    ['retryDelay "181s"', [() => limited({ delay: "181s" })], [0]],
    ["an HTTP date 200 s ahead", [() => limited({ after: httpDate(200) })], [0]],
    ["120 s, then 120 s more", [() => limited({ after: "120" })], [0, 120_000]],
    [
      "90 s each time, up to exactly 180 s",
      [() => limited({ delay: "90s" })],
      [0, 90_000, 180_000],
    ],
    [
      "1 s each time, for 10 waits",
      [() => limited({ delay: "1s" })],
      Array.from({ length: 11 }, (_, i) => i * 1000),
    ],
  ])("stops at once when a wait would pass the limit: %s", async (_, replies, times) => {
    const { sentAt, end } = await plainPiece(replies);
    expect(sentAt).toEqual(times);
    expect(end).toMatch(/HTTP 429 .*\nNothing was saved/s);
  });

  it("waits a full 180 s when one 429 asks for exactly that", async () => {
    const { sentAt, end } = await plainPiece([() => limited({ after: "180" }), piece]);
    expect(sentAt).toEqual([0, 180_000]);
    expect(end).toBe("saved");
  });

  it("does not ask a third time when the request after the wait loses its connection", async () => {
    const { sentAt, end } = await plainPiece([() => limited({ after: "120" }), dropped]);
    expect(sentAt).toEqual([0, 120_000]);
    expect(end).toMatch(/fetch failed\. Not asked again.*\nNothing was saved/s);
  });

  it("waits for each take as its own 429 asks, and drops a take whose wait is past the limit", async () => {
    // takes start in order 1-4: take 1 waits 120 s, take 2 is told 240 s, take 3 waits 110 s, take 4
    // comes back at once; take 3 is asked again before take 1
    const sentAt = onClock([
      () => limited({ after: "120" }),
      () => limited({ after: "240" }),
      () => limited({ delay: "110s" }),
      () => song("take-4"),
      () => song("take-3"),
      () => song("take-1"),
    ]);
    const dir = beatWork();
    const takes = bgmTakes(dir, loadScript(dir), 120, TIMING);
    await vi.advanceTimersByTimeAsync(900_000);
    const { made, lines } = await takes;
    expect(sentAt).toEqual([0, 0, 0, 0, 110_000, 120_000]);
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");
    expect(lines.join("\n")).toMatch(/1 of 4 takes failed \(take 2: .*HTTP 429/);
  });
});

// A beat-synced film at 120 BPM (a bar is 2 s): a drop at 6 s, a stop in the bar before 14 s, the
// final hit at 20 s.
const TIMING: Timing = {
  total: 23,
  bpm: 120,
  end: 20,
  scenes: [
    { id: "a", name: "a", start: 0, dur: 6, speech: 4, section: "intro" },
    { id: "b", name: "b", start: 6, dur: 8, speech: 6, section: "drop" },
    { id: "c", name: "c", start: 14, dur: 9, speech: 5, section: "drop", stop: true },
  ],
};
const BEAT = { ...SCRIPT, bgm: "see score.txt", bpm: 120 };

function beatWork(script: object = BEAT, direction = "Instrumental jazz drum and bass."): string {
  const dir = workDir(script);
  writeFileSync(join(dir, "score.txt"), `${direction}\n`);
  return dir;
}

describe("the takes of a beat-synced film", () => {
  it("gives Lyria 4 the film's drops, stop, final hit and tempo as a timed structure", () => {
    const p = takesPrompt("Direction.", 120, TIMING, "lyria-4");
    expect(p).toMatch(
      /^Direction\.\n\nInstrumental only, no vocals\. Keep exactly 120 BPM in 4\/4 from the first beat to the last\.\n\nFixed times in the film \(m:ss\.s; one bar is 2\.00 s\)/
    );
    expect(p).toContain("[0:06.0] Drop: the full groove");
    expect(p).toContain("[0:12.0 - 0:14.0] Stop: the music stops dead for this one bar");
    expect(p).toContain("[0:14.0] Drop:");
    expect(p).toContain("[0:20.0] Final hit:");
    expect(p).toContain("Length: 45 seconds (0:45).");
    expect(takesPrompt("Direction.", 120, TIMING, "lyria-3.5")).toBe(
      "Direction.\n\nInstrumental only, no vocals. Keep exactly 120 BPM in 4/4 from the first beat to the last."
    );
  });

  it("asks a film longer than 5 minutes for the cues that fit, and a final hit with a bar left to ring", () => {
    const long: Timing = { ...TIMING, total: 385, end: 380 };
    const p = takesPrompt("D.", 120, long, "lyria-4");
    expect(p).toContain("[4:58.0] Final hit:");
    expect(p).toContain("Length: 300 seconds (5:00).");
  });

  it("keeps the takes that came back, makes only the missing ones next time, and none after that", async () => {
    const dir = beatWork();
    let n = 0;
    // takes start in order 1-4; 2 is blocked and 4 times out, and neither is asked again
    fetchMock.mockImplementation(async () => {
      n++;
      return n === 2 ? blocked() : n === 4 ? timeout() : song(`take-${n}`);
    });
    const first = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(first.made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3"]);
    expect(first.lines.join("\n")).toMatch(
      /2 of 4 takes failed \(take 2: .*blocked.*; take 4: .*no answer in 300s.*\)\. Takes 1, 3 are kept\. "motion-render bgm .*" makes only the missing ones \(\$0\.20 with lyria-4\); a take that was not blocked may already have been billed\./
    );
    expect(meta(dir)).toMatchObject({
      takes: first.made,
      direction: "Instrumental jazz drum and bass.",
      bpm: 120,
      model: "lyria-4",
    });
    expect(read(dir, "audio", "bgm", "take1.plan.txt")).toContain("[0:00 - 0:08] Intro");

    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => song("again"));
    const second = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("again");

    fetchMock.mockClear();
    const third = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(third.lines.join("\n")).toMatch(
      /kept takes 1, 2, 3, 4 .*nothing was generated.*--new" makes 4 new takes \(\$0\.40 with lyria-4\)/
    );
  });

  it("asks each take once whatever went wrong, saves only real audio, and fills in only the gaps next time", async () => {
    const dir = beatWork();
    let n = 0;
    // takes start in order 1-4: 1 brings only its plan, 2 loses its connection, 3 has an image before
    // its audio, 4 comes back whole
    fetchMock.mockImplementation(async () => {
      n++;
      if (n === 1) return answer([{ text: "plan only" }]);
      if (n === 2) return dropped();
      if (n === 3) return answer([audio("png", "image/png"), audio(""), audio("take-3")]);
      return song("take-4");
    });
    const first = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(first.made).toEqual(["audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");
    expect(first.lines.join("\n")).toMatch(
      /2 of 4 takes failed \(take 1: .*no audio in the response.*; take 2: .*fetch failed.*\)\. Takes 3, 4 are kept\. "motion-render bgm .*" makes only the missing ones \(\$0\.20 with lyria-4\)/
    );
    expect(meta(dir).takes).toEqual(first.made);

    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => song("again"));
    const second = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second.made).toHaveLength(4);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("again");
    expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("again");
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("take-3");

    fetchMock.mockClear();
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("which takes are made again", () => {
  it("makes four new takes when score.txt or bpm changed, or --new asks for them", async () => {
    const dir = beatWork();
    fetchMock.mockImplementation(async () => song("t"));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "score.txt"), "A new direction.");
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    await bgmTakes(dir, loadScript(dir), 124, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(12);
    await bgmTakes(dir, loadScript(dir), 124, TIMING, true);
    expect(fetchMock).toHaveBeenCalledTimes(16);
  });

  it("does not fill in missing takes with another model than the kept ones were made with", async () => {
    const dir = beatWork({ ...BEAT, bgmModel: "lyria-3.5" });
    let n = 0;
    fetchMock.mockImplementation(async () => (++n <= 2 ? song("t") : blocked()));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    writeFileSync(join(dir, "script.json"), JSON.stringify(BEAT));
    fetchMock.mockClear();

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take2.mp3"]);
    expect(lines[0]).toMatch(
      /takes 3, 4 are missing, and the kept takes were made with lyria-3\.5 while script\.json asks for lyria-4: not filled in/
    );
  });

  it("keeps takes from before Lyria 4 whatever changed since, and never fills them in", async () => {
    const dir = beatWork(BEAT, "A rewritten direction.");
    mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
    for (const n of [1, 3]) writeFileSync(join(dir, "audio", "bgm", `take${n}.mp3`), `old-${n}`);
    const old = {
      takes: ["audio/bgm/take1.mp3", "audio/bgm/take3.mp3"],
      prompt: "Old.\n\nInstrumental only, no vocals. Keep exactly 118 BPM in 4/4",
    };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(old));

    const { made, lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(made).toEqual(old.takes);
    expect(meta(dir)).toEqual(old);
    expect(read(dir, "audio", "bgm", "take3.mp3")).toBe("old-3");
    expect(lines.join("\n")).toMatch(/made with an earlier version .*not filled in/);
  });

  it("names every failure and how to try again when no take came back", async () => {
    const dir = beatWork();
    fetchMock.mockImplementation(async () => blocked());
    await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
      /Lyria returned no take \(take 1: .*SAFETY.*take 4: .*\)\. To try again: motion-render bgm .* \(\$0\.40 with lyria-4\)/s
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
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
      fetchMock.mockImplementation(async () => song("new"));

      await expect(bgm(dir, loadScript(dir), 30)).rejects.toThrow(
        /audio\/bgm\.mp3 is kept: audio\/bgm\.json .* nothing was generated\. "motion-render bgm .* --new" replaces it .*\$0\.10 with lyria-4/s
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm.mp3")).toBe("kept");

      await bgm(dir, loadScript(dir), 30, true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(read(dir, "audio", "bgm.mp3")).toBe("new");
      expect(meta(dir).direction).toBe("calm synth");
    }
  );

  it.each(BROKEN_META)(
    "does not make new takes over the kept ones when bgm.json is %s, unless --new asks",
    async (_, text) => {
      const dir = beatWork();
      mkdirSync(join(dir, "audio", "bgm"), { recursive: true });
      writeFileSync(join(dir, "audio", "bgm", "take2.mp3"), "kept-2");
      setMeta(dir, text);
      fetchMock.mockImplementation(async () => song("new"));

      await expect(bgmTakes(dir, loadScript(dir), 120, TIMING)).rejects.toThrow(
        /takes 2 are kept: audio\/bgm\.json .* nothing was generated\. "motion-render bgm .* --new" makes 4 new takes \(\$0\.40 with lyria-4\)/s
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(read(dir, "audio", "bgm", "take2.mp3")).toBe("kept-2");

      const { made } = await bgmTakes(dir, loadScript(dir), 120, TIMING, true);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(made).toHaveLength(4);
    }
  );

  it("leaves bgm.json as it was when writing the new one stops part way", async () => {
    const dir = workDir(SCRIPT);
    fetchMock.mockImplementation(async () => song("first"));
    await bgm(dir, loadScript(dir), 30);
    const before = read(dir, "audio", "bgm.json");

    disk.fails = true;
    fetchMock.mockImplementation(async () => song("second"));
    await expect(bgm(dir, loadScript(dir), 30, true)).rejects.toThrow(/ENOSPC/);
    expect(read(dir, "audio", "bgm.json")).toBe(before);
  });

  it("leaves the takes' bgm.json as it was when writing it stops part way", async () => {
    const dir = beatWork();
    let n = 0;
    fetchMock.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    const before = read(dir, "audio", "bgm.json");

    disk.fails = true;
    fetchMock.mockImplementation(async () => song("again"));
    const { lines } = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(lines.join("\n")).toMatch(/take 2: .*ENOSPC/);
    expect(read(dir, "audio", "bgm.json")).toBe(before);
  });
});

describe("missing takes after the film's times changed", () => {
  it("keeps the takes it has and does not fill in the missing ones for other times", async () => {
    const dir = beatWork();
    let n = 0;
    fetchMock.mockImplementation(async () => (++n === 2 ? blocked() : song(`take-${n}`)));
    await bgmTakes(dir, loadScript(dir), 120, TIMING);
    fetchMock.mockClear();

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
    expect(fetchMock).not.toHaveBeenCalled();
    expect(made).toEqual(["audio/bgm/take1.mp3", "audio/bgm/take3.mp3", "audio/bgm/take4.mp3"]);
    expect(read(dir, "audio", "bgm", "take1.mp3")).toBe("take-1");
    expect(meta(dir).takes).toEqual(made);
    expect(lines.join("\n")).toMatch(
      /takes 2 are missing, and the film's times changed since the kept takes were asked for: not filled in[\s\S]*--new" makes 4 new takes \(\$0\.40 with lyria-4\)/
    );

    // the same times again fill in only take 2
    fetchMock.mockImplementation(async () => song("take-2"));
    const again = await bgmTakes(dir, loadScript(dir), 120, TIMING);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(again.made).toHaveLength(4);
  });
});

describe("narration and sound effects keep their own waits", () => {
  it("retries a narration that timed out or came back without audio, on the 90 s limit", async () => {
    const dir = workDir(SCRIPT);
    const timeouts = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockImplementation(timeout);
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/timeout/);
    expect(fetchMock).toHaveBeenCalledTimes(6); // two scenes, 3 attempts each
    expect(timeouts).toHaveBeenCalledWith(90_000);
    expect(timeouts).not.toHaveBeenCalledWith(300_000);

    fetchMock.mockClear();
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ candidates: [{ finishReason: "OTHER" }] }), { status: 200 })
    );
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/no audio in the response/);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    fetchMock.mockClear();
    fetchMock.mockImplementation(dropped);
    await expect(narrate(dir, loadScript(dir))).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("still waits a narration's 429 a minute at most, as before", async () => {
    const sentAt = onClock([
      () => limited({ after: "120" }),
      () => answer([audio("pcm", "audio/L16;rate=24000")]),
    ]);
    const dir = workDir({ ...SCRIPT, scenes: [SCRIPT.scenes[0]] });
    const done = narrate(dir, loadScript(dir));
    await vi.advanceTimersByTimeAsync(900_000);
    await done;
    expect(sentAt).toEqual([0, 60_000]);
  });

  it("still reads a sound effect's 429 as before: seconds up to a minute, else its own fallback", () => {
    expect(busyWait({}, "120", 2_000)).toBe(60_000);
    expect(busyWait({}, "7", 2_000)).toBe(7_000);
    expect(busyWait({}, httpDate(30), 2_000)).toBe(2_000);
    expect(busyWait({}, null, 2_000)).toBe(2_000);
  });
});

describe("bgm on the command line", () => {
  const cli = join(import.meta.dirname, "..", "skills", "motion-render", "scripts", "cli.ts");
  const run = (args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      stdio: "pipe",
      env: { ...process.env, GEMINI_API_KEY: "" },
    }).toString();

  it("refuses --again with --new, and keeps a saved piece without an API key", () => {
    const dir = workDir(SCRIPT);
    expect(() => run(["bgm", dir, "--again", "--new"])).toThrow(/--again .* or --new, not both/);
    writeFileSync(join(dir, "timing.json"), JSON.stringify({ total: 30, scenes: [] }));
    writeFileSync(join(dir, "audio", "bgm.mp3"), "kept");
    const json = { file: "bgm.mp3", prompt: "p", direction: "calm synth", model: "lyria-4" };
    writeFileSync(join(dir, "audio", "bgm.json"), JSON.stringify(json));
    expect(run(["bgm", dir])).toMatch(
      /^bgm: kept audio\/bgm\.mp3 .*\n.*--new.*\nbgm: .*bgm\.mp3$/m
    );
  });
});
