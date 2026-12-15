import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createContext, runInContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { BrowserPageOpen } from "../../packages/contracts/src/browser-door";
import { BROWSER_DOWNLOAD_MAX } from "../../packages/contracts/src/browser-remote";
import type { Opened, PictureToPage } from "./browser-viewer";

vi.mock("electron", () => ({ app: { getPath: () => "/nowhere" }, dialog: {}, clipboard: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {}, BrowserWindow: class {} }));
const { fileName, saveDownload } = await import("./browser-viewer-wire");
const { trueName } = await import("./browser-viewer");

/**
 * Delivery 3, «Salva qui…» (browser-viewer-wire.ts `saveDownload`, powers.ts `saveFromComputer`): the
 * place chosen first in this Mac's panel, the download fetched by its id on its own road, counted by
 * the quit's chosen writes, written by powers.ts after `files.chosen`: bounded, whole or not at all.
 */
const offer = { conversationId: "m1", pageId: "p1", downloadId: "d1", name: "report.pdf", size: 6 };
const roadOf = (bytes: Buffer[], headers: Record<string, string> = {}, opened = true) => {
  const asked: BrowserPageOpen[] = [];
  const sockets: PassThrough[] = [];
  return {
    asked,
    sockets,
    road: async (o: BrowserPageOpen): Promise<Opened> => {
      asked.push(o);
      if (!opened) return { ok: false, status: 403, code: "download" };
      const socket = new PassThrough();
      sockets.push(socket);
      setImmediate(() => {
        for (const b of bytes) socket.write(b);
        socket.end();
      });
      return { ok: true, socket, head: Buffer.alloc(0), headers };
    },
  };
};
const writes = () => {
  const names: string[] = [];
  return { names, run: async <T,>(name: string, work: (admit: () => void, rename: (n: string) => void, check: () => void) => Promise<T>) => (names.push(name), work(() => {}, () => {}, () => {})) };
};
const outcome = (save: ReturnType<typeof saveDownload>, o = offer) => new Promise<PictureToPage>((resolve) => save(o, resolve));

describe("«Salva qui…», the helper's side", () => {
  it("chooses the place first, then fetches that download by its id and hands its bytes to powers.ts", async () => {
    const { road, asked } = roadOf([Buffer.from("abcdef")], { "content-length": "6" });
    const w = writes();
    const written: unknown[] = [];
    const save = saveDownload(road, w, async (name) => `/chosen/${name}`, async (path, first, rest, length, limit) => {
      let n = first.length;
      for await (const chunk of rest) n += (chunk as Buffer).length;
      written.push({ path, n, length, limit });
      return "saved";
    });
    expect(await outcome(save)).toEqual({ t: "saved", downloadId: "d1", outcome: "saved", path: "/chosen/report.pdf" });
    expect(asked).toEqual([{ mode: "download", stream: expect.any(String), conversationId: "m1", pageId: "p1", downloadId: "d1" }]);
    expect(written).toEqual([{ path: "/chosen/report.pdf", n: 6, length: 6, limit: BROWSER_DOWNLOAD_MAX }]);
    expect(w.names).toEqual(["download:d1"]);
  });

  it("a cancelled panel fetches nothing; over the bound (offered or announced) nothing is written; a refused road says so", async () => {
    const write = vi.fn(async () => "saved" as const);
    const none = roadOf([Buffer.from("x")]);
    expect(await outcome(saveDownload(none.road, writes(), async () => null, write))).toMatchObject({ outcome: "cancelled" });
    expect(none.asked).toEqual([]);
    const choose = vi.fn(async () => "/chosen/x");
    expect(await outcome(saveDownload(none.road, writes(), choose, write), { ...offer, size: BROWSER_DOWNLOAD_MAX + 1 })).toMatchObject({ outcome: "large" });
    expect(choose).not.toHaveBeenCalled();
    const announced = roadOf([], { "content-length": String(BROWSER_DOWNLOAD_MAX + 1) });
    expect(await outcome(saveDownload(announced.road, writes(), async () => "/chosen/x", write))).toMatchObject({ outcome: "large" });
    expect(announced.sockets[0]!.destroyed).toBe(true);
    expect(await outcome(saveDownload(roadOf([], {}, false).road, writes(), async () => "/chosen/x", write))).toMatchObject({ outcome: "failed" });
    expect(write).not.toHaveBeenCalled();
    expect(fileName("../../etc/passwd")).toBe("passwd");
    expect(fileName(".hidden")).toBe("hidden");
    expect(fileName("")).toBe("download");
    // LB-8: no character that makes the name lie (direction marks and overrides, DEL, C0 and C1 controls).
    expect(fileName("fattura-novembre\u202efdp.exe")).toBe("fattura-novembrefdp.exe");
    expect(fileName("a\u007fb\u0085c\u200e\u2066.txt")).toBe("abc.txt");
    expect(trueName("re\u202dport\u2069.pdf")).toBe("report.pdf");
  });
});

/** powers.ts `saveFromComputer` as written there, run with the table's `need` and the real files. */
function saveFromComputer(need: (power: string) => Promise<void>) {
  const source = readFileSync(new URL("./powers.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function saveFromComputer(");
  const end = source.indexOf("\n}\n", start) + 2;
  const js = ts.transpileModule(source.slice(start, end).replace(/^export /, ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = createContext({ need, openFile: open, rename, unlink, RangeError, Promise, Uint8Array });
  return runInContext(`${js}; saveFromComputer`, context) as (
    who: unknown,
    path: string,
    first: Uint8Array,
    rest: AsyncIterable<Uint8Array>,
    length: number | null,
    limit: number,
    admit: () => void,
  ) => Promise<string>;
}
async function* chunks(...parts: string[]) {
  for (const part of parts) yield Buffer.from(part);
}

describe("a download's road that stops sending", () => {
  it("is let go after its idle time: the save says stalled and nothing is written", async () => {
    const socket = new PassThrough();
    const road = async (): Promise<Opened> => (setImmediate(() => socket.write(Buffer.from("ab"))), { ok: true, socket, head: Buffer.alloc(0), headers: {} });
    let wrote = "";
    const write = async (_path: string, _first: Uint8Array, rest: AsyncIterable<Uint8Array>) => {
      try {
        for await (const chunk of rest) wrote += Buffer.from(chunk).toString();
        return "saved" as const;
      } catch {
        return "failed" as const;
      }
    };
    const said = await outcome(saveDownload(road, writes(), async () => "/chosen/x", write, 50));
    expect(said).toMatchObject({ outcome: "stalled" });
    expect(wrote).toBe("ab");
    expect(socket.destroyed).toBe(true);
  });
});

describe("powers.ts saveFromComputer", () => {
  it("asks files.chosen first, then writes beside the place and renames once whole", async () => {
    const asked: string[] = [];
    const save = saveFromComputer(async (power) => void asked.push(power));
    const folder = mkdtempSync(join(tmpdir(), "viewer-save-"));
    let admitted = 0;
    expect(await save({}, join(folder, "a.pdf"), Buffer.from("ab"), chunks("cd", "ef"), 6, 100, () => admitted++)).toBe("saved");
    expect(asked).toEqual(["files.chosen"]);
    expect(admitted).toBe(1);
    expect(readFileSync(join(folder, "a.pdf"), "utf8")).toBe("abcdef");
    expect(readdirSync(folder)).toEqual(["a.pdf"]);
  });

  it("short of its length, over the bound, the road failing, or the table refusing: nothing left behind", async () => {
    const folder = mkdtempSync(join(tmpdir(), "viewer-save-"));
    const save = saveFromComputer(async () => {});
    expect(await save({}, join(folder, "b.pdf"), Buffer.alloc(0), chunks("abc"), 6, 100, () => {})).toBe("failed");
    expect(await save({}, join(folder, "c.pdf"), Buffer.alloc(0), chunks("abc", "def"), null, 4, () => {})).toBe("large");
    async function* broken() {
      yield Buffer.from("ab");
      throw new Error("the road went down");
    }
    expect(await save({}, join(folder, "d.pdf"), Buffer.alloc(0), broken(), null, 100, () => {})).toBe("failed");
    expect(readdirSync(folder)).toEqual([]);
    const refused = saveFromComputer(async () => {
      throw new Error("refused");
    });
    await expect(refused({}, join(folder, "e.pdf"), Buffer.alloc(0), chunks("x"), null, 100, () => {})).rejects.toThrow("refused");
    expect(readdirSync(folder)).toEqual([]);
  });
});
