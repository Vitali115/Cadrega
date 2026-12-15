import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { DRAFTS_FILE, draftsStore, type Sealer } from "./drafts-store";
// @ts-expect-error: a script's module, plain JavaScript.
import { readArbiterFile } from "../../scripts/connect/arbiter-file.mjs";

// The window checks' reader of the arbiter's file (scripts/connect/arbiter-file.mjs, used by
// passo1-check.mjs P5 and p2-down), probed against the file the REAL arbiter writes, and against
// P5's file from before the arbiter, which it must say it does not know rather than read as nothing.
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const sealer: Sealer = {
  available: async () => true,
  seal: async (text) => Buffer.from(`k:${text}`),
  open: async (sealed) => sealed.toString().slice(2),
};
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "cadrega-arbiter-file-"));
  folders.push(made);
  return made;
};
const content = (text: string) => ({ text, attachments: [], selection: { provider: "codex" }, mode: "next_turn", computer: "Studio" });

it("reads the real arbiter's file: a typed draft and a held attempt by key, as sealed bytes, never the text", async () => {
  const at = folder();
  const store = draftsStore(at, sealer, () => {});
  await store.load("doc");
  expect(await store.save("chat-a", { text: "una bozza segreta", files: [] }, 0, "doc", 1)).not.toMatchObject({ failed: true });
  expect(await store.begin("chat-b", crypto.randomUUID(), "doc", content("un invio segreto"), 0)).toMatchObject({ yours: true });
  const read = readArbiterFile(join(at, DRAFTS_FILE));
  expect(read.unknown).toBeNull();
  expect(Object.keys(read.drafts)).toEqual(["chat-a"]);
  expect(Object.keys(read.attempts)).toEqual(["chat-b"]);
  expect(read.drafts["chat-a"]).toBeGreaterThan(0);
  expect(read.attempts["chat-b"]).toBeGreaterThan(0);
  expect(read.raw.includes("segret"), "nothing in clear").toBe(false);
  // A longer draft seals longer: what the checks compare.
  const before = read.drafts["chat-a"];
  await store.save("chat-a", { text: "una bozza segreta e il resto scritto dopo il taglio", files: [] }, 0, "doc", 2);
  expect(readArbiterFile(join(at, DRAFTS_FILE)).drafts["chat-a"]).toBeGreaterThanOrEqual(before + 32);
});

it("no file is nothing kept yet; every shape it does not know is said, never read as nothing kept", () => {
  const at = folder();
  const file = join(at, DRAFTS_FILE);
  expect(readArbiterFile(file)).toMatchObject({ drafts: {}, attempts: {}, unknown: null });
  for (const [what, body] of [
    ["P5's kept-draft file, from before the arbiter", JSON.stringify({ drafts: { "chat-a": { sealed: "a2Fh" } } })],
    ["version 1", JSON.stringify({ version: 1, drafts: { "chat-a": { sealed: "a2Fh" } } })],
    ["keys as an array", JSON.stringify({ version: 3, keys: [] })],
    ["a part it does not know", JSON.stringify({ version: 3, keys: { "chat-a": { draft: { sealed: "a2Fh" }, other: {} } } })],
    ["a draft without its sealed bytes", JSON.stringify({ version: 3, keys: { "chat-a": { draft: {} } } })],
    ["not JSON", "{"],
  ] as const) {
    writeFileSync(file, body);
    const read = readArbiterFile(file);
    expect(read.unknown, what).toMatch(/shape this check does not know/);
    expect({ drafts: read.drafts, attempts: read.attempts }, what).toEqual({ drafts: {}, attempts: {} });
  }
});
