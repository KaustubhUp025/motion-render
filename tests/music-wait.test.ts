// A piece of music that a rate limit (HTTP 429) holds back: asked again no sooner than the provider
// said, and not at all once the wait would pass the limit. Narration and sound effects keep their waits.
import { describe, expect, it, vi } from "vitest";
import { SCRIPT, workDir } from "./helpers.ts";
import { bgm, bgmTakes } from "../skills/motion-render/scripts/music.ts";
import { narrate } from "../skills/motion-render/scripts/audio.ts";
import { busyWait } from "../skills/motion-render/scripts/busy.ts";
import { loadScript } from "../skills/motion-render/scripts/work.ts";
import {
  answer,
  audio,
  beatWork,
  busy,
  dropped,
  fakeGemini,
  httpDate,
  limited,
  NOW,
  read,
  type Reply,
  song,
  TIMING,
} from "./lyria.ts";

const gemini = fakeGemini();

// Answers request i with replies[i] (the last one from then on) on a fake clock started at NOW, and
// records when each request was sent, in ms after the start.
function onClock(replies: Reply[]): number[] {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"], now: NOW });
  const sentAt: number[] = [];
  gemini.fetch.mockImplementation(async () => {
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

describe("narration and sound effects keep their own waits", () => {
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
