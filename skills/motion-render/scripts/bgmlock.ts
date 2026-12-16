// One bgm run at a time for a film. Two runs that both read what is saved before either saves would each
// pay for the same music, so a run holds audio/bgm.lock, created only if no other run holds it, from
// before it looks at what is saved until its music is saved. The file sits in the film's own folder, so
// every path to that folder, and the plain piece and the takes alike, meet the same hold. A hold is never
// taken over, however old: a run that died leaves it for the user to clear after checking what it left.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { isRecord } from "./json.ts";

interface Holder {
  pid: number;
  host: string;
  started: string;
}

function parse(text: string): Holder | null {
  try {
    const v: unknown = JSON.parse(text);
    if (!isRecord(v)) return null;
    const { pid, host, started } = v;
    return typeof pid === "number" && typeof host === "string" && typeof started === "string"
      ? { pid, host, started }
      : null;
  } catch {
    return null; // cut off when the run that made it stopped
  }
}

// EPERM: the process is there but not ours to signal.
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function heldError(file: string): Error {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // let go between the failed create and this read: say so as an unreadable hold, and stop all the same
  }
  const h = parse(text);
  const clear = `delete ${file} and run again`;
  if (!h)
    return new Error(
      `${file} does not say which run holds it. Nothing was sent. If no "motion-render bgm" runs on this film, ${clear}.`
    );
  if (h.host === hostname() && !running(h.pid))
    return new Error(
      `${file}: the "motion-render bgm" run that held it (pid ${h.pid} on this computer, started ${h.started}) is not running: it stopped part way. Nothing was sent. Check audio/ for music it may have left (a .tmp may be cut off), then ${clear}.`
    );
  const where = h.host === hostname() ? "" : ` on ${h.host}`;
  return new Error(
    `Another "motion-render bgm" is making music for this film (pid ${h.pid}${where}, started ${h.started}). Nothing was sent; run again when it has finished. If it is not running, ${clear}.`
  );
}

export async function holdingBgm<T>(work: string, run: () => Promise<T>): Promise<T> {
  const file = join(work, "audio", "bgm.lock");
  const mine = JSON.stringify({
    pid: process.pid,
    host: hostname(),
    started: new Date().toISOString(),
  });
  mkdirSync(join(work, "audio"), { recursive: true });
  try {
    writeFileSync(file, mine, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw heldError(file);
    throw e;
  }
  try {
    return await run();
  } finally {
    // only our own hold: one a user cleared and another run made since is left to that run
    let now = "";
    try {
      now = readFileSync(file, "utf8");
    } catch {
      // already gone
    }
    if (now === mine) rmSync(file, { force: true });
  }
}
