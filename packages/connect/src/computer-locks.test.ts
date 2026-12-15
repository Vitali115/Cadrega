import { chmod, mkdtemp, rm } from "node:fs/promises";
import { fstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { LockRefused, takeUseLock, useLockFile, WindowOpen } from "./computer-locks";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("../../shared/src/processes", () => ({ own: () => ({ spawnSync: spawn }) }));

it("hands Linux flock the verified descriptor and fails closed on contention or a missing utility", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const root = await mkdtemp(join(tmpdir(), "computer-lock-"));
  const pin = "k".repeat(43);
  let inherited = -1;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    spawn.mockImplementationOnce((file, args, options) => {
      inherited = options.stdio[3];
      expect(file).toBe("/usr/bin/flock");
      expect(args).toEqual(["-x", "-n", "-E", "42", "3"]);
      expect(fstatSync(inherited).mode & 0o7777).toBe(0o600);
      return { status: 0 };
    });
    const lock = await takeUseLock(root, pin);
    expect(fstatSync(inherited).nlink).toBe(1);
    await lock.release();
    expect(() => fstatSync(inherited)).toThrow();
    spawn.mockReturnValueOnce({ status: 42 });
    await expect(takeUseLock(root, pin)).rejects.toBeInstanceOf(WindowOpen);
    spawn.mockReturnValueOnce({ status: null, error: new Error("ENOENT") });
    await expect(takeUseLock(root, pin)).rejects.toThrow(/util-linux.*ENOENT/);
    spawn.mockReturnValueOnce({ status: null, stderr: Buffer.alloc(0), signal: "SIGTERM" });
    await expect(takeUseLock(root, pin)).rejects.toThrow(/util-linux.*SIGTERM/);
    await chmod(useLockFile(root, pin), 0o644);
    await expect(takeUseLock(root, pin)).rejects.toBeInstanceOf(LockRefused);
    expect(spawn).toHaveBeenCalledTimes(4);
  } finally {
    Object.defineProperty(process, "platform", platform);
    await rm(root, { recursive: true, force: true });
  }
});
