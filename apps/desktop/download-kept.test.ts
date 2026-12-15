// Sol's eleventh reading: whatever fails, a completed download is never removed. When it cannot be
// put at its name (here `publishExclusive` fails as a volume or a disk might), it stays in the
// private folder Electron wrote it into; `downloadEnded` throws nothing into Electron's `done`
// handler, and the downloads list says it was not put in Downloads, why, and where it is.
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const downloads = mkdtempSync(join(tmpdir(), "cadrega-kept-downloads-"));
const lists = mkdtempSync(join(tmpdir(), "cadrega-kept-lists-"));
const failing = vi.hoisted(() => ({ code: "" }));
vi.mock("electron", () => ({ app: { getPath: () => downloads }, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
vi.mock("../../packages/shared/src/held", async (original) => {
  const held = await original<typeof import("../../packages/shared/src/held")>();
  return {
    ...held,
    publishExclusive: (...args: Parameters<typeof held.publishExclusive>) => {
      if (failing.code) throw Object.assign(new Error(`${failing.code}: the publication failed`), { code: failing.code });
      return held.publishExclusive(...args);
    },
  };
});
const { downloadEnded, startDownload } = await import("./powers");
const { BrowserDownloads } = await import("./browser-downloads");
const { actor } = await import("./computer");
afterAll(() => {
  rmSync(downloads, { recursive: true, force: true });
  rmSync(lists, { recursive: true, force: true });
});
const person = actor();

/** A stand-in for Electron's DownloadItem: its save path, and its `done` when the test says. */
function item(filename: string) {
  const events = new EventEmitter();
  let saved = "";
  return Object.assign(events, {
    getFilename: () => filename,
    getURL: () => "https://example.invalid/" + filename,
    getTotalBytes: () => 18,
    getReceivedBytes: () => 18,
    setSavePath: (path: string) => void (saved = path),
    cancel: vi.fn(),
    saved: () => saved,
  });
}

describe("a completed download that cannot be published", () => {
  for (const code of ["ENOTSUP", "ENOSPC", "EIO"]) {
    it(`is kept where Electron wrote it when publication fails with ${code}, and nothing is thrown`, () => {
      failing.code = code;
      const one = item(`report-${code}.pdf`);
      const path = startDownload(person, one as never, `report-${code}.pdf`)!;
      writeFileSync(one.saved(), "completed download", { flag: "wx" });
      const landed = downloadEnded(person, path, true);
      failing.code = "";
      expect(landed?.path).toBe(one.saved());
      expect(landed?.failed).toMatch(new RegExp(code));
      expect(readFileSync(one.saved(), "utf8")).toBe("completed download");
      expect(existsSync(dirname(one.saved()))).toBe(true);
    });
  }

  it("is shown in the list as not put in Downloads, with where it is kept", async () => {
    const list = new BrowserDownloads(lists);
    const one = item("invoice.pdf");
    failing.code = "ENOTSUP";
    list.start(one as never, "profile", "00000000-0000-4000-8000-000000000001");
    writeFileSync(one.saved(), "completed download", { flag: "wx" });
    expect(() => one.emit("done", {}, "completed")).not.toThrow();
    failing.code = "";
    const [shown] = await list.list(["profile"]);
    expect(shown).toMatchObject({ state: "completed", present: true, kept: one.saved() });
    expect(shown!.failed).toMatch(/ENOTSUP/);
    expect(readFileSync(one.saved(), "utf8")).toBe("completed download");
  });

  it("goes to its name once publication works, and only then does its private folder go", () => {
    const one = item("notes.txt");
    const path = startDownload(person, one as never, "notes.txt")!;
    writeFileSync(one.saved(), "completed download", { flag: "wx" });
    expect(downloadEnded(person, path, true)).toEqual({ path });
    expect(readFileSync(path, "utf8")).toBe("completed download");
    expect(existsSync(dirname(one.saved()))).toBe(false);
  });

  it("a download that did not complete takes its reservation and its private folder away", () => {
    const one = item("partial.zip");
    const path = startDownload(person, one as never, "partial.zip")!;
    writeFileSync(one.saved(), "half", { flag: "wx" });
    expect(downloadEnded(person, path, false)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(existsSync(dirname(one.saved()))).toBe(false);
  });
});
