// «Still what I hold» (held.ts): what this process made goes only while its path still leads to it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { folderIdentity, hold, publishExclusive, removeHeld, republish, stillHeld } from "./held";

const work = mkdtempSync(join(tmpdir(), "cadrega-held-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("what this process made, by its identity", () => {
  it("removes what it made while its path leads to it, and nothing put there since", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const made = join(work, "made");
    mkdirSync(made);
    writeFileSync(join(made, "inside"), "its own");
    const held = hold(made);
    expect(stillHeld(held)).toBe(true);
    // Moved aside, a copy put at its path: the copy stays, said once.
    renameSync(made, join(work, "moved"));
    mkdirSync(made);
    writeFileSync(join(made, "inside"), "the copy's");
    expect(stillHeld(held)).toBe(false);
    expect(removeHeld(held, "the fixture's folder")).toBe(false);
    expect(removeHeld(held, "the fixture's folder")).toBe(false);
    expect(readFileSync(join(made, "inside"), "utf8")).toBe("the copy's");
    expect(said).toHaveBeenCalledTimes(1);
    // A link put at its path is not it either, and is never followed.
    rmSync(made, { recursive: true });
    symlinkSync(join(work, "moved"), made);
    expect(removeHeld(held)).toBe(false);
    expect(readFileSync(join(work, "moved", "inside"), "utf8")).toBe("its own");
    unlinkSync(made);
    // Its own, still at its path: it goes, with what is in it.
    const own = hold(join(work, "moved"));
    expect(removeHeld(own)).toBe(true);
    expect(existsSync(join(work, "moved"))).toBe(false);
    // Gone already: nothing, and nothing said.
    expect(removeHeld(own)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  });

  it("says a folder's identity as the shell sends it, and none for what is not a folder", () => {
    const folder = join(work, "folder");
    mkdirSync(folder);
    expect(folderIdentity(folder)).toMatch(/^\d+:\d+$/);
    writeFileSync(join(work, "file"), "x");
    expect(folderIdentity(join(work, "file"))).toBeUndefined();
    expect(folderIdentity(join(work, "nothing"))).toBeUndefined();
  });
});

// Sol's eleventh reading: a still refreshed in place sets the old one aside in a folder made
// exclusively for it, never at a name derived from the process and the clock.
describe("a still refreshed in place", () => {
  it("never uses a name derived from the clock, so an entry already at such a name stays", () => {
    const folder = mkdtempSync(join(work, "refresh-"));
    const path = join(folder, "picture.png");
    const time = 1720000000000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(time);
    const derived = `${path}.${process.pid}.${time}.old`;
    writeFileSync(join(folder, "one.tmp"), "previous picture");
    const previous = publishExclusive(hold(join(folder, "one.tmp")), path);
    writeFileSync(derived, "an unrelated entry");
    writeFileSync(join(folder, "two.tmp"), "new picture");
    republish(hold(join(folder, "two.tmp")), path, previous);
    clock.mockRestore();
    expect(readFileSync(path, "utf8")).toBe("new picture");
    expect(readFileSync(derived, "utf8")).toBe("an unrelated entry");
    expect(readdirSync(folder).sort()).toEqual([`picture.png`, `picture.png.${process.pid}.${time}.old`].sort());
  });

  it("puts someone's file at the name back, publishes nothing, and leaves no folder of its own", () => {
    const folder = mkdtempSync(join(work, "theirs-"));
    const path = join(folder, "picture.png");
    writeFileSync(join(folder, "one.tmp"), "previous picture");
    const previous = publishExclusive(hold(join(folder, "one.tmp")), path);
    rmSync(path);
    writeFileSync(path, "someone's");
    writeFileSync(join(folder, "two.tmp"), "new picture");
    expect(() => republish(hold(join(folder, "two.tmp")), path, previous)).toThrow();
    expect(readFileSync(path, "utf8")).toBe("someone's");
    expect(readdirSync(folder).sort()).toEqual(["picture.png", "two.tmp"]);
  });
});
