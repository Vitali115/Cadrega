import { afterEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import { clipboardSources, dropSources, storeSource } from "./attach";

/**
 * A window on another Computer sends a file's bytes (attachments.upload); importing by a path is
 * for this Mac's own core only (packages/shared/src/core-routes.ts, attachments.import, which no
 * longer crosses; docs/connect.md, «Chi chiede: questo Mac o un altro Mac»).
 */
const stored = { id: "00000000-0000-0000-0000-000000000000", name: "nota.txt", type: "text/plain", size: 5 };
function client() {
  const importPath = vi.fn(async () => stored), upload = vi.fn(async () => stored);
  return { client: { transport: { importPath, upload } } as unknown as Client, importPath, upload };
}
function windowOn(computer: string | null) {
  vi.stubGlobal("window", { cadregaDesktop: { computer, pathForFile: () => "/Users/someone/nota.txt" } });
}
afterEach(() => vi.unstubAllGlobals());

const file = new File(["nota\n"], "nota.txt", { type: "text/plain" });

it("a window on another Computer sends the file's bytes, even when it was given a path", async () => {
  windowOn("Casa");
  const { client: c, importPath, upload } = client();
  await expect(storeSource(c, { file, path: "/Users/someone/nota.txt" })).resolves.toBe(stored);
  expect(importPath).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledWith(file, undefined);
});

it("a window on another Computer gives no path of this Mac to what it attaches", () => {
  windowOn("Casa");
  const data = { files: [file], items: [], getData: () => "" } as unknown as DataTransfer;
  expect(clipboardSources(data)).toEqual([{ file, path: undefined }]);
  expect(dropSources(data).sources).toEqual([{ file, path: undefined }]);
});

it("a window on this Mac's own core still imports by path", async () => {
  windowOn(null);
  const { client: c, importPath, upload } = client();
  await expect(storeSource(c, { file, path: "/Users/someone/nota.txt" })).resolves.toBe(stored);
  expect(importPath).toHaveBeenCalledWith("/Users/someone/nota.txt", undefined);
  expect(upload).not.toHaveBeenCalled();
  const data = { files: [file], items: [], getData: () => "" } as unknown as DataTransfer;
  expect(clipboardSources(data)).toEqual([{ file, path: "/Users/someone/nota.txt" }]);
});
