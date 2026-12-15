// Connect's locks on Windows: share modes (libuv's UV_FS_O_EXLOCK) stand for macOS's O_EXLOCK and
// O_SHLOCK and Linux's flock. macOS's and Linux's flags are proved unchanged.
import { constants } from "node:fs";
import { describe, expect, it } from "vitest";
import { lockBusy, lockFlags, WINDOWS_EXCLUSIVE_OPEN } from "./computer-locks";

describe("the locks of a Computer's files, per platform", () => {
  it("keeps macOS's and Linux's flags exactly", () => {
    expect(lockFlags("shared", "darwin")).toBe(constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | 0x10);
    expect(lockFlags("exclusive", "darwin")).toBe(constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | 0x20);
    expect(lockFlags("shared", "linux")).toBe(constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    expect(lockFlags("exclusive", "linux")).toBe(constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    expect(() => lockFlags("shared", "freebsd")).toThrow(/macOS's/);
  });

  it("opens with no sharing for an exclusive lock on Windows, with the default sharing for a shared one", () => {
    expect(WINDOWS_EXCLUSIVE_OPEN).toBe(0x10000000);
    expect(lockFlags("exclusive", "win32") & WINDOWS_EXCLUSIVE_OPEN).toBe(WINDOWS_EXCLUSIVE_OPEN);
    expect(lockFlags("shared", "win32") & WINDOWS_EXCLUSIVE_OPEN).toBe(0);
  });

  it("takes Windows' sharing violation for a holder there, and only there", () => {
    const code = (c: string) => Object.assign(new Error(c), { code: c });
    for (const platform of ["darwin", "linux", "win32"] as const) {
      expect(lockBusy(code("EAGAIN"), platform)).toBe(true);
      expect(lockBusy(code("EWOULDBLOCK"), platform)).toBe(true);
      expect(lockBusy(code("ENOENT"), platform)).toBe(false);
    }
    expect(lockBusy(code("EBUSY"), "win32")).toBe(true);
    expect(lockBusy(code("EBUSY"), "darwin")).toBe(false);
    expect(lockBusy(code("EBUSY"), "linux")).toBe(false);
  });
});
