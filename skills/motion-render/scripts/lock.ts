// One command at a time on a beat-synced work's score. "score" writes audio/score.wav, hits.json and
// score.json one after another, and preview, build and sync read them, so two at once can leave or
// use a score made of two runs. The lock is a file in the work, found through any path to it. A run
// that was killed leaves its lock behind; a lock is only ever removed by the run that took it.
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { errorMessage, field } from "./json.ts";

const held = new Map<string, string>(); // lock file -> what this process wrote in it

// Who holds a lock, as its file says.
function holder(file: string, work: string): string {
  let v: unknown;
  try {
    v = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return `another motion-render command is using the score of ${work}`; // written halfway
  }
  const [cmd, pid, since] = ["cmd", "pid", "since"].map((k) => String(field(v, k)));
  return `"motion-render ${cmd}" (pid ${pid}) is using the score of ${work}, since ${since}`;
}

function release(file: string): void {
  const mine = held.get(file);
  held.delete(file);
  try {
    if (readFileSync(file, "utf8") === mine) rmSync(file);
  } catch {
    // removed by hand: nothing to release
  }
}

export async function withScoreLock<T>(
  work: string,
  cmd: string,
  run: () => Promise<T>
): Promise<T> {
  const file = join(work, "audio", "score.lock");
  const mine = JSON.stringify({ pid: process.pid, cmd, since: new Date().toISOString() });
  mkdirSync(dirname(file), { recursive: true });
  let fd: number;
  try {
    fd = openSync(file, "wx");
  } catch (e) {
    if (field(e, "code") !== "EEXIST") throw e;
    throw new Error(
      `${holder(file, work)}: run this again when it ends. If it is not running any more, delete ${file}`
    );
  }
  try {
    const b = Buffer.from(mine);
    const n = writeSync(fd, b);
    if (n !== b.length) throw new Error(`wrote ${n} of its ${b.length} bytes`);
  } catch (e) {
    // A lock this run could not write would stop every run after it: the file this run made goes,
    // and not one another command put at its name meanwhile.
    try {
      const a = fstatSync(fd),
        b = lstatSync(file);
      if (a.ino === b.ino && a.dev === b.dev) rmSync(file);
    } catch {
      // gone already
    }
    throw new Error(`could not write the score lock ${file}: ${errorMessage(e)}`);
  } finally {
    closeSync(fd);
  }
  held.set(file, mine);
  try {
    return await run();
  } finally {
    release(file);
  }
}

// At exit: a command stopped by a signal (cli.ts) leaves no lock of its own.
export function releaseScoreLocks(): void {
  for (const file of [...held.keys()]) release(file);
}
