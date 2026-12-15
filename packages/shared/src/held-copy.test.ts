// Publication on a volume without hard links (Sol's eleventh reading): exFAT, MS-DOS and network
// shares answer `link` with ENOTSUP, so `publishExclusive` takes its second no-replace way, a copy
// into a name created exclusively, read back and compared before the source goes. Here `link` is
// made to answer as such a volume does (and a write to fail midway); what a real MS-DOS volume
// does, scripts/shell/no-link-check.mjs runs on a disk image of its own.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const volume = vi.hoisted(() => ({ links: true, failWrite: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync: (...args: Parameters<typeof fs.linkSync>) => {
      if (!volume.links) throw Object.assign(new Error("ENOTSUP: operation not supported on socket, link"), { code: "ENOTSUP" });
      return fs.linkSync(...args);
    },
    writeSync: ((...args: Parameters<typeof fs.writeSync>) => {
      if (volume.failWrite) throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
      return (fs.writeSync as (...a: unknown[]) => number)(...args);
    }) as typeof fs.writeSync,
  };
});
const { hold, publishExclusive, republish, stillHeld } = await import("./held");

const work = mkdtempSync(join(tmpdir(), "cadrega-held-copy-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
afterEach(() => Object.assign(volume, { links: true, failWrite: false }));

describe("publication where the volume has no hard links", () => {
  it("copies into a name created exclusively, verified, and only then lets the source go", () => {
    volume.links = false;
    const folder = mkdtempSync(join(work, "copy-"));
    writeFileSync(join(folder, "made.tmp"), "the finished file");
    const made = hold(join(folder, "made.tmp"));
    const published = publishExclusive(made, join(folder, "report.pdf"));
    expect(readFileSync(join(folder, "report.pdf"), "utf8")).toBe("the finished file");
    expect(stillHeld(published)).toBe(true);
    expect(readdirSync(folder)).toEqual(["report.pdf"]);
  });

  it("leaves a name already taken alone, and the source where it is", () => {
    volume.links = false;
    const folder = mkdtempSync(join(work, "taken-"));
    writeFileSync(join(folder, "report.pdf"), "someone's");
    writeFileSync(join(folder, "made.tmp"), "the finished file");
    expect(() => publishExclusive(hold(join(folder, "made.tmp")), join(folder, "report.pdf"))).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(join(folder, "report.pdf"), "utf8")).toBe("someone's");
    expect(readFileSync(join(folder, "made.tmp"), "utf8")).toBe("the finished file");
  });

  it("removes its own unfinished copy when the copy fails, and keeps the source", () => {
    Object.assign(volume, { links: false, failWrite: true });
    const folder = mkdtempSync(join(work, "full-"));
    writeFileSync(join(folder, "made.tmp"), "the finished file");
    expect(() => publishExclusive(hold(join(folder, "made.tmp")), join(folder, "report.pdf"))).toThrow(/ENOSPC/);
    expect(existsSync(join(folder, "report.pdf"))).toBe(false);
    expect(readFileSync(join(folder, "made.tmp"), "utf8")).toBe("the finished file");
  });

  it("refreshes its own still there too, and leaves nothing beside it", () => {
    volume.links = false;
    const folder = mkdtempSync(join(work, "refresh-"));
    writeFileSync(join(folder, "one.tmp"), "one");
    const first = publishExclusive(hold(join(folder, "one.tmp")), join(folder, "still.png"));
    writeFileSync(join(folder, "two.tmp"), "two");
    republish(hold(join(folder, "two.tmp")), join(folder, "still.png"), first);
    expect(readFileSync(join(folder, "still.png"), "utf8")).toBe("two");
    expect(readdirSync(folder)).toEqual(["still.png"]);
  });
});
