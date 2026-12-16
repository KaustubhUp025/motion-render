// The score lock when the disk is full: a run that could not write its lock leaves none behind and
// does not run, and leaves a lock another command put in its place.
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withScoreLock } from "../skills/motion-render/scripts/lock.ts";
import { workDir } from "./helpers.ts";

// Set by a test: runs in place of the next write into a file descriptor.
const disk = vi.hoisted(() => ({
  write: undefined as ((fd: number, data: string | Buffer) => number) | undefined,
}));
vi.mock("node:fs", async (load) => {
  const real = await load<typeof import("node:fs")>();
  const writeSync = (fd: number, data: string | Buffer, ...rest: never[]): number => {
    const write = disk.write;
    disk.write = undefined;
    return write ? write(fd, data) : real.writeSync(fd, data as Buffer, ...rest);
  };
  return { ...real, writeSync, default: { ...real, writeSync } };
});
afterEach(() => void (disk.write = undefined));

const full = (): never => {
  throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
};

describe("the score lock on a full disk", () => {
  const lockOf = (work: string): string => join(work, "audio", "score.lock");

  it("runs nothing and leaves no lock when it cannot write the lock, and the next run takes it", async () => {
    const work = workDir({});
    const run = vi.fn(() => Promise.resolve("ran"));
    for (const write of [
      full,
      // half of it written, then the disk full
      (fd: number, data: string | Buffer): number => {
        writeFileSync(fd, String(data).slice(0, 5));
        return 5;
      },
    ]) {
      disk.write = write;
      const failed: unknown = await withScoreLock(work, "score", run).catch((e: unknown) => e);
      expect(existsSync(lockOf(work))).toBe(false);
      expect(run).not.toHaveBeenCalled();
      expect(failed).toBeInstanceOf(Error);
      expect(String(failed)).toMatch(/could not write the score lock .*score\.lock/);
    }
    await expect(withScoreLock(work, "score", run)).resolves.toBe("ran");
    expect(existsSync(lockOf(work))).toBe(false);
  });

  it("leaves the lock of another command that took the place of its own", async () => {
    const work = workDir({});
    const other = '{"pid":4242,"cmd":"bui';
    disk.write = () => {
      // its empty lock taken for a stale one, deleted, and another command's lock half written there
      rmSync(lockOf(work));
      writeFileSync(lockOf(work), other);
      return full();
    };
    const run = vi.fn(() => Promise.resolve());
    await expect(withScoreLock(work, "score", run)).rejects.toThrow(/no space left on device/);
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(lockOf(work), "utf8")).toBe(other);
  });
});
