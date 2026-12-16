// Gemini and Lyria as the music tests see them: a fake key, a mocked fetch, and the answers it gives.
import { afterEach, beforeEach, vi, type Mock } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT, workDir } from "./helpers.ts";
import type { Timing } from "../skills/motion-render/scripts/work.ts";

export type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

export const answer = (parts: Part[], extra: object = {}): Response =>
  new Response(JSON.stringify({ candidates: [{ content: { parts } }], ...extra }), {
    status: 200,
  });
export const audio = (bytes: string, mimeType = "audio/mpeg"): Part => ({
  inlineData: { mimeType, data: Buffer.from(bytes).toString("base64") },
});
export const song = (bytes: string): Response =>
  answer([{ text: "[0:00 - 0:08] Intro" }, audio(bytes), { text: "[0:08 - 0:45] Body" }]);
export const blocked = (): Response =>
  new Response(JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }), { status: 200 });
export const timeout = (): Promise<Response> =>
  Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
// The connection dropped: whether Google took the request cannot be told.
export const dropped = (): Promise<Response> => Promise.reject(new TypeError("fetch failed"));
export const garbled = (): Response =>
  new Response("<html>502 Bad Gateway</html>", { status: 200 });
export const failing = (status: number): Response =>
  new Response(JSON.stringify({ error: { message: "Internal error" } }), { status });
// A 429 that names its wait in Gemini's RetryInfo, in a Retry-After header, in both, or in neither.
export const limited = (wait: { delay?: string; after?: string } = {}): Response =>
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
export const busy = (delay: string): Response => limited({ delay });
// The fake clock's start, on a whole second so that an HTTP date names an exact wait.
export const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
export const httpDate = (s: number): string => new Date(NOW + s * 1000).toUTCString();
export type Reply = () => Response | Promise<Response>;

export const read = (dir: string, ...p: string[]): string => readFileSync(join(dir, ...p), "utf8");
export const bgmJson = (dir: string) => JSON.parse(read(dir, "audio", "bgm.json"));

// Gives each test of the calling file a fake GEMINI_API_KEY and a fresh mocked fetch.
export function fakeGemini(): { fetch: Mock } {
  const gemini = { fetch: vi.fn() };
  beforeEach(() => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    gemini.fetch = vi.fn();
    vi.stubGlobal("fetch", gemini.fetch);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return gemini;
}

// A beat-synced film at 120 BPM (a bar is 2 s): a drop at 6 s, a stop in the bar before 14 s, the
// final hit at 20 s.
export const TIMING: Timing = {
  total: 23,
  bpm: 120,
  end: 20,
  scenes: [
    { id: "a", name: "a", start: 0, dur: 6, speech: 4, section: "intro" },
    { id: "b", name: "b", start: 6, dur: 8, speech: 6, section: "drop" },
    { id: "c", name: "c", start: 14, dur: 9, speech: 5, section: "drop", stop: true },
  ],
};
export const BEAT = { ...SCRIPT, bgm: "see score.txt", bpm: 120 };

export function beatWork(
  script: object = BEAT,
  direction = "Instrumental jazz drum and bass."
): string {
  const dir = workDir(script);
  writeFileSync(join(dir, "score.txt"), `${direction}\n`);
  return dir;
}
