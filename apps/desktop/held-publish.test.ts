// «Still what I hold» in the helper (Sol's ninth reading): a picture is published only into the very
// folder the shell holds (its identity sent with the destination), checked at the moment of
// publication; a download's name is reserved exclusively before Electron is given it, and released
// when it does not complete. What Electron itself does with the reserved name:
// scripts/shell/download-reserve-check.mjs runs it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const downloads = mkdtempSync(join(tmpdir(), "cadrega-held-downloads-"));
vi.mock("electron", () => ({ app: { getPath: () => downloads }, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { downloadEnded, startDownload, windowPicture } = await import("./powers");
const { folderIdentity } = await import("../../packages/shared/src/held");
const { actor } = await import("./computer");

const work = mkdtempSync(join(tmpdir(), "cadrega-held-publish-"));
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
  rmSync(downloads, { recursive: true, force: true });
});
// This Mac's own window: the person.
const person = actor();

describe("a picture is published only into the folder the shell holds", () => {
  it("publishes into the held folder, never into one put at its path since, and leaves nothing of its own behind", async () => {
    const stills = join(work, "stills");
    mkdirSync(stills);
    const held = folderIdentity(stills)!;
    await windowPicture(person, join(stills, "tab.png"), Buffer.from("first"), held);
    expect(readFileSync(join(stills, "tab.png"), "utf8")).toBe("first");
    // The folder moved aside, a copy restored at its path: nothing is written in the copy.
    renameSync(stills, join(work, "stills-moved"));
    mkdirSync(stills);
    writeFileSync(join(stills, "tab.png"), "the restored copy's picture");
    await expect(windowPicture(person, join(stills, "tab.png"), Buffer.from("second"), held)).rejects.toThrow(/no longer the folder the shell holds/);
    expect(readFileSync(join(stills, "tab.png"), "utf8")).toBe("the restored copy's picture");
    expect(readdirSync(stills)).toEqual(["tab.png"]);
    // No identity, or a relative destination: never written.
    await expect(windowPicture(person, join(stills, "tab.png"), Buffer.from("third"), "")).rejects.toThrow(/no longer the folder/);
    await expect(windowPicture(person, "tab.png", Buffer.from("fourth"), held)).rejects.toThrow(/not an absolute path/);
    expect(existsSync("tab.png")).toBe(false);
  });

  // Sol's tenth reading: publication never clobbers; a still refreshed in place replaces only its own.
  it("never publishes over a file it did not publish, and refreshes only its own", async () => {
    const previews = join(work, "previews");
    mkdirSync(previews);
    const held = folderIdentity(previews)!;
    writeFileSync(join(previews, "restored.png"), "a file restored by the person");
    await expect(windowPicture(person, join(previews, "restored.png"), Buffer.from("capture"), held)).rejects.toThrow();
    expect(readFileSync(join(previews, "restored.png"), "utf8")).toBe("a file restored by the person");
    // Its own, refreshed: the old one goes, the new one is there.
    const first = await windowPicture(person, join(previews, "still.png"), Buffer.from("one"), held);
    const second = await windowPicture(person, join(previews, "still.png"), Buffer.from("two"), held);
    expect(readFileSync(join(previews, "still.png"), "utf8")).toBe("two");
    expect(first).not.toBe(second);
    // Its own replaced by someone's: that stays, and nothing is published over it.
    writeFileSync(join(work, "theirs"), "someone's, put at the still's name");
    renameSync(join(work, "theirs"), join(previews, "still.png"));
    await expect(windowPicture(person, join(previews, "still.png"), Buffer.from("three"), held)).rejects.toThrow();
    expect(readFileSync(join(previews, "still.png"), "utf8")).toBe("someone's, put at the still's name");
    expect(readdirSync(previews).sort()).toEqual(["restored.png", "still.png"]);
  });
});

describe("a download's name is reserved before Electron is given it", () => {
  const item = () => ({ setSavePath: vi.fn(), cancel: vi.fn() }) as never as Electron.DownloadItem & { setSavePath: ReturnType<typeof vi.fn> };
  it("gives two downloads of one name two names; Electron writes in a private folder, and the download goes to its name", () => {
    const [first, second] = [item(), item()];
    const one = startDownload(person, first, "report.pdf");
    const two = startDownload(person, second, "report.pdf");
    expect([one, two]).toEqual([join(downloads, "report.pdf"), join(downloads, "report (2).pdf")]);
    expect(statSync(one!).size).toBe(0);
    const staged = first.setSavePath.mock.calls[0]![0] as string;
    expect(staged).not.toBe(one);
    expect(staged).toMatch(/\/\.cadrega-download-[^/]+\/report\.pdf$/);
    // One that did not complete gives its name back, and its private folder goes.
    downloadEnded(person, one!, false);
    expect(existsSync(one!)).toBe(false);
    expect(existsSync(dirname(staged))).toBe(false);
    // One that completed: Electron's file put at its name, its private folder gone.
    const stagedTwo = second.setSavePath.mock.calls[0]![0] as string;
    writeFileSync(stagedTwo, "Electron's file");
    expect(downloadEnded(person, two!, true)).toEqual({ path: two });
    expect(readFileSync(two!, "utf8")).toBe("Electron's file");
    expect(existsSync(dirname(stagedTwo))).toBe(false);
  });

  // Sol's tenth reading: a file restored over the reservation while the download is pending stays;
  // the download takes a new exclusive name, said.
  it("leaves a file restored over a pending reservation, and gives the download a new name", () => {
    const pending = item();
    const path = startDownload(person, pending, "invoice.pdf")!;
    writeFileSync(join(work, "restored"), "a file restored by the person");
    renameSync(join(work, "restored"), path);
    writeFileSync(pending.setSavePath.mock.calls[0]![0] as string, "the download");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const landed = downloadEnded(person, path, true);
    warn.mockRestore();
    expect(readFileSync(path, "utf8")).toBe("a file restored by the person");
    expect(landed).toEqual({ path: join(downloads, "invoice (2).pdf") });
    expect(readFileSync(landed!.path, "utf8")).toBe("the download");
  });

  it("never takes a name someone's file has, and leaves a reserved name that is no longer empty", () => {
    writeFileSync(join(downloads, "notes.txt"), "someone's");
    const path = startDownload(person, item(), "notes.txt");
    expect(path).toBe(join(downloads, "notes (2).txt"));
    expect(readFileSync(join(downloads, "notes.txt"), "utf8")).toBe("someone's");
    writeFileSync(path!, "partly written");
    downloadEnded(person, path!, false);
    expect(readFileSync(path!, "utf8")).toBe("partly written");
  });
});
