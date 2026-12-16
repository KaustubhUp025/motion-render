// 混雑（HTTP 429）の応答を待ってから送り直す。ナレーション・BGM・効果音の呼び出しが共通で使う。
import { errorMessage, field } from "./json.ts";

export const RETRIES = 3;

// A provider's "too many requests" (HTTP 429). Calls run several at once, so a rate limit is a normal
// answer: the call waits `wait` ms and tries again without using up one of its attempts.
export class Busy extends Error {
  wait: number;
  constructor(message: string, wait: number) {
    super(message);
    this.wait = wait;
  }
}
// Most a call waits on rate limits, in time and in tries, before a 429 counts as a failed attempt.
const BUSY_TOTAL_MS = 180_000;
const BUSY_TRIES = 10;

// Gemini's RetryInfo in a 429's body ("retryDelay": "23s").
function retryDelay(body: unknown): unknown {
  const details = field(field(body, "error"), "details");
  return Array.isArray(details)
    ? details.map((d: unknown) => field(d, "retryDelay")).find((d) => typeof d === "string")
    : undefined;
}

// The wait a speech or sound-effect 429 asks for: Gemini's RetryInfo or a Retry-After header in
// seconds, else `fallback` ms. Never more than a minute at a time, as narration and sound effects have
// always waited; music waits as long as its 429 asks (paidWait).
export function busyWait(body: unknown, retryAfter: string | null, fallback: number): number {
  const delay = retryDelay(body);
  const s = typeof delay === "string" ? parseFloat(delay) : Number(retryAfter ?? NaN);
  return Math.min(60_000, Number.isFinite(s) && s >= 0 ? s * 1000 : fallback);
}

// The least a paid call's 429 asks it to wait, in ms: the later of Gemini's RetryInfo and a
// Retry-After header (seconds or an HTTP date), each only when valid; null when neither is. Never cut
// short, so a paid request is not sent before the provider said it would take it.
export function paidWait(body: unknown, retryAfter: string | null): number | null {
  const delay = retryDelay(body);
  const after = retryAfter?.trim() ?? "";
  const waits = [
    typeof delay === "string" && /^\d+(\.\d+)?s$/.test(delay) ? parseFloat(delay) * 1000 : NaN,
    /^\d+$/.test(after)
      ? Number(after) * 1000
      : /^[A-Za-z]{3}\b/.test(after) // an HTTP date starts with its day's name
        ? Date.parse(after) - Date.now()
        : NaN,
  ].filter(Number.isFinite);
  return waits.length ? Math.max(0, ...waits) : null;
}

// Runs `attempt` up to `tries` times, logging each failure under `label`, and rethrows the last error.
export async function withRetries<T>(
  label: string,
  attempt: () => Promise<T>,
  tries = RETRIES
): Promise<T> {
  let last: unknown;
  let waited = 0,
    waits = 0;
  for (let i = 1; i <= tries;) {
    try {
      return await attempt();
    } catch (e) {
      last = e;
      if (e instanceof Busy && waits < BUSY_TRIES && waited + e.wait <= BUSY_TOTAL_MS) {
        console.error(`motion-render: ${label} is rate-limited, trying again in ${e.wait / 1000}s`);
        waited += e.wait;
        waits++;
        await new Promise((ok) => setTimeout(ok, e.wait));
        continue;
      }
      console.error(`motion-render: ${label} attempt ${i}/${tries} failed: ${errorMessage(e)}`);
      i++;
    }
  }
  throw last;
}
