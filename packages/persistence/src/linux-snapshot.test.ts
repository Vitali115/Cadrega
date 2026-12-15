import { constants, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { Database } from "./database";

const clone = vi.hoisted(() => vi.fn());
vi.mock("node:fs", async (original) => ({ ...await original<typeof import("node:fs")>(), copyFileSync: clone }));

it("requests only an exclusive forced reflink and finishes migration on a filesystem without CoW", () => {
  const folder = mkdtempSync(join(tmpdir(), "linux-snapshot-"));
  const file = join(folder, "cadrega.sqlite");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    new Database(file).close();
    const previous = new DatabaseSync(file);
    previous.exec("PRAGMA user_version=14");
    previous.close();
    clone.mockImplementation(() => { throw Object.assign(new Error("no reflink"), { code: "EOPNOTSUPP" }); });
    new Database(file).close();
    const target = join(folder, "cadrega.v14.sqlite");
    expect(clone.mock.calls).toEqual([[file, target, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL]]);
    expect(existsSync(target)).toBe(false);
    const migrated = new DatabaseSync(file);
    try { expect(Number(migrated.prepare("PRAGMA user_version").get()?.user_version)).toBeGreaterThan(14); }
    finally { migrated.close(); }
  } finally {
    Object.defineProperty(process, "platform", platform);
    rmSync(folder, { recursive: true, force: true });
  }
});

it("stops Linux offline compaction before opening the archive if lsof cannot run", async () => {
  const folder = mkdtempSync(join(tmpdir(), "compact-refusal-"));
  const file = join(folder, "cadrega.sqlite");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const argv = process.argv;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    process.argv = [process.execPath, "compact-database", file];
    writeFileSync(file, "still here");
    const spawnSync = vi.fn(() => ({ error: new Error("ENOENT"), status: null }));
    vi.doMock("../../shared/src/processes", () => ({ own: () => ({ spawnSync }) }));
    await expect(import("./compact")).rejects.toThrow(/compaction stopped/);
    expect(spawnSync).toHaveBeenCalledWith("/usr/bin/lsof", ["-w", "-t", file], { encoding: "utf8" });
    expect(readFileSync(file, "utf8")).toBe("still here");
  } finally {
    vi.doUnmock("../../shared/src/processes");
    process.argv = argv;
    Object.defineProperty(process, "platform", platform);
    rmSync(folder, { recursive: true, force: true });
  }
});
