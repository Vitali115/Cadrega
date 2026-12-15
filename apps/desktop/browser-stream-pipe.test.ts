import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pipePlace, socketPlace } from "./browser-stream";

/**
 * The browser's pictures' channel on Windows (Wave Win/Linux): no socket file there, a named pipe
 * of its own for each data folder and start; macOS and Linux keep their owner-only socket file.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("is a named pipe on Windows, new at each start, and nothing is made in the data folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stream-pipe-"));
  dirs.push(dir);
  const first = await socketPlace(dir, 0, "/tmp", "win32");
  const second = await socketPlace(dir, 0, "/tmp", "win32");
  expect(first).toMatch(/^\\\\\.\\pipe\\cadrega-[0-9a-f]{16}-[0-9a-f]{12}-b$/);
  expect(second).not.toBe(first);
  // The same data folder names the same stem; its nonce is what is new.
  expect(first.slice(0, -16)).toBe(second.slice(0, -16));
  expect(pipePlace(dir, "abc")).toBe(pipePlace(dir, "abc"));
  expect(pipePlace(join(dir, "other"), "abc")).not.toBe(pipePlace(dir, "abc"));
  expect(existsSync(join(dir, "s"))).toBe(false);
});

it("is the owner-only socket file elsewhere, as it was", async () => {
  const dir = mkdtempSync(join("/tmp", "stream-sock-"));
  dirs.push(dir);
  const uid = process.getuid?.() ?? 0;
  expect(await socketPlace(dir, uid, "/tmp", "linux")).toBe(join(dir, "s", "b.sock"));
  expect(existsSync(join(dir, "s"))).toBe(true);
});
