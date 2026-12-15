import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { pageDocuments } from "./arbiter-pages";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { commandLine: { hasSwitch: () => false } }, safeStorage: {} }));
import { DRAFTS_FILE, draftsStore, durableWrite, type Sealer } from "./drafts-store";

const folders: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
async function folder() {
  const at = await mkdtemp(join(tmpdir(), "cadrega-arbiter-independent-"));
  folders.push(at);
  return at;
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const normal: Sealer = {
  available: async () => true,
  seal: async (plain) => Buffer.from(plain),
  open: async (bytes) => bytes.toString(),
};
const text = (value: string) => ({ text: value, files: [] });
const content = (value: string) => ({ text: value, attachments: [], cwd: "/work", selection: { provider: "codex" }, mode: "next_turn" });
const grant = () => crypto.randomUUID();
const log = () => {};
const storeAt = (at: string, sealer = normal, options: Parameters<typeof draftsStore>[4] = {}) =>
  draftsStore(at, sealer, log, () => false, options);

it("RED an unacknowledged own typing save cannot resurrect the sent launcher text", async () => {
  const at = await folder();
  const entered = gate();
  const release = gate();
  let gated = false;
  const store = storeAt(at, normal, {
    write: async (path, data) => {
      if (!gated) {
        gated = true;
        entered.resolve();
        await release.promise;
      }
      await durableWrite(path, data);
    },
  });
  // Glue (stage 3, the cut, version 4.1): a save names the key's clear number (0: nothing emptied yet)
  // and the document; a begin no longer names a step. Its sequence and assertion are Sol's, unchanged.
  const loaded = await store.load("doc-a");
  expect(loaded.state).toBe("open");
  const ownSave = store.save("new", text("the first message"), 0, "doc-a");
  await entered.promise;
  const first = grant();
  // Glue (4.3): only the holder's own begin empties the stored draft; doc-a read the drafts above.
  const begin = store.begin("new", first, "doc-a", content("the first message"));
  release.resolve();
  await ownSave;
  const taken = await begin;
  if (!("yours" in taken) || !taken.yours) return;
  expect(await store.finish(first, { kind: "done" })).toMatchObject({ ok: true });
  const restarted = storeAt(at);
  const draft = await restarted.load();
  expect(draft.state).toBe("open");
  if (draft.state !== "open") return;
  const resurrected = draft.drafts.new as { text: string } | undefined;
  if (!resurrected) return;
  const second = await restarted.begin("new", grant(), "doc-after-restart", content(resurrected.text));
  expect(second, "there must be no second launch for text already delivered").not.toMatchObject({
    yours: true, attempt: { content: { text: "the first message" } },
  });
});

it("RED a consumed grant cannot begin another attempt when its invocation is replayed", async () => {
  const at = await folder();
  const store = storeAt(at);
  await store.load("doc-a"); // glue (version 5): the acting document holds the drafts
  const first = grant();
  expect(await store.begin("new", first, "doc-a", content("one gesture"))).toMatchObject({ yours: true });
  expect(await store.finish(first, { kind: "done" })).toMatchObject({ ok: true });
  expect(await store.begin("new", first, "doc-a", content("one gesture"))).not.toMatchObject({ yours: true });
  expect(store.read().attempts.new).toBeUndefined();
});

it("RED one grant cannot own two keys or leave a dead sender after finish", async () => {
  const at = await folder();
  const store = storeAt(at);
  await store.load("doc-a"); // glue (version 5): the acting document holds the drafts
  const shared = grant();
  expect(await store.begin("chat-a", shared, "doc-a", content("A"))).toMatchObject({ yours: true });
  const second = await store.begin("chat-b", shared, "doc-a", content("B"));
  await store.finish(shared, { kind: "done" });
  expect({ secondWasGranted: "yours" in second && second.yours, b: store.read().attempts["chat-b"] })
    .toEqual({ secondWasGranted: false, b: undefined });
});

it("RED a temporarily unopenable attempt must not be published as no attempt or deleted from the primary file", async () => {
  const at = await folder();
  const store = storeAt(at);
  await store.load("old-doc"); // glue (version 5): the acting document holds the drafts
  const first = grant();
  expect(await store.begin("new", first, "old-doc", content("cannot discard"))).toMatchObject({ yours: true });
  const originalFile = await readFile(join(at, DRAFTS_FILE), "utf8");
  const badKey = storeAt(at, { ...normal, open: async () => { throw new Error("Keychain temporarily denied"); } });
  await badKey.load();
  const afterFailure = await readFile(join(at, DRAFTS_FILE), "utf8");
  const recovered = storeAt(at);
  await recovered.load();
  expect({
    unavailable: badKey.read().state === "unavailable",
    fileStillIntact: afterFailure === originalFile,
    recovered: !!recovered.read().attempts.new,
  }).toEqual({ unavailable: true, fileStillIntact: true, recovered: true });
});

it("RED a seal operation that never answers must be covered by the arbiter deadline", async () => {
  const at = await folder();
  const release = gate();
  const entered = gate();
  const store = storeAt(at, {
    ...normal,
    seal: async (value) => {
      entered.resolve();
      await release.promise;
      return Buffer.from(value);
    },
  }, { within: 30 });
  await store.load("doc-a"); // glue (version 5): the acting document holds the drafts
  vi.useFakeTimers();
  const begin = store.begin("new", grant(), "doc-a", content("T"));
  await entered.promise;
  await vi.advanceTimersByTimeAsync(1_000);
  const timedOut = store.read();
  vi.useRealTimers();
  release.resolve();
  await begin;
  expect(timedOut).toMatchObject({ state: "unavailable", reason: "writeLate" });
});

it("RED a failing sealer makes the store unavailable before a rival is admitted", async () => {
  const at = await folder();
  let fail = true;
  const store = storeAt(at, {
    ...normal,
    seal: async (value) => {
      if (fail) throw new Error("Keychain unavailable");
      return Buffer.from(value);
    },
  });
  await store.load("doc-a"); // glue (version 5): the acting document holds the drafts
  const failed = await store.begin("new", grant(), "doc-a", content("A"));
  const state = store.read().state;
  fail = false;
  // Glue (version 5): the rival is a new document of the composer surface (doc-b), refused: the store is unavailable.
  const rival = await store.begin("new", grant(), "doc-a", content("B"));
  expect({ failed, state, rival }).toEqual({
    failed: { refused: "writeFailed" }, state: "unavailable", rival: { refused: "writeFailed" },
  });
});

// «RED read and push expose the current typed stamp for none as well as held»: deleted (the conductor's
// amendment, version 3). Version 4 took the stamp out altogether; version 4.1's clear number, which
// read and push DO carry for every key, is pinned in arbiter.test.ts («read and push …»).

it("a late finish from a killed document cannot touch a successor claim with a different grant", async () => {
  const at = await folder();
  const store = storeAt(at);
  await store.load("doc-before-reload"); // glue (version 5): the acting document holds the drafts
  const first = grant();
  const old = await store.begin("new", first, "doc-before-reload", content("T"));
  expect(old).toMatchObject({ yours: true });
  if (!("attempt" in old)) throw new Error("begin did not create an attempt");
  store.pageGone("doc-before-reload");
  await store.load("doc-after-reload"); // glue (version 5): the reloaded document reads before it acts
  const fresh = grant();
  expect(await store.claim("new", fresh, "doc-after-reload", old.attempt.attemptId)).toMatchObject({ yours: true });
  expect(await store.finish(first, { kind: "done" })).toEqual({ refused: "notSender" });
  expect(store.read().attempts.new).toMatchObject({ attempt: { attemptId: old.attempt.attemptId }, sending: true });
  expect(await store.finish(fresh, { kind: "done" })).toMatchObject({ ok: true });
});

it("RED a stale refused IPC cannot make preload revoke a newer live document grant", async () => {
  const at = await folder();
  const store = storeAt(at);
  await store.load();
  const events = new Map<string, (...args: any[]) => void>();
  const contents = { id: 1, on: (event: string, listener: (...args: any[]) => void) => events.set(event, listener) };
  const documents = pageDocuments((doc) => store.pageGone(doc));
  // Glue: the preload's bridge to the arbiter is now one self-contained function, `arbiterBridge`
  // (its document token inside it); evaluated as the probe evaluated the earlier block.
  const p = await readFile("apps/desktop/preload.ts", "utf8");
  const begin = p.indexOf("function arbiterBridge(");
  const code = ts.transpileModule(p.slice(begin), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const staleA = gate(), staleB = gate();
  let oldCalls = 0;
  // Glue (version 5, one actor): each new document reads the drafts before it acts, as its page does at its start.
  const read = new Set<string>();
  const ipc = {
    sendSync: () => documents.hello(contents),
    async invoke(_channel: string, doc: string, key: string, id: string, payload: unknown) {
      if (!documents.current(contents.id, doc)) {
        await (oldCalls++ === 0 ? staleA.promise : staleB.promise);
        return { refused: "document" };
      }
      if (!read.has(doc)) {
        read.add(doc);
        await store.load(doc);
      }
      return store.begin(key, id, doc, payload);
    },
  };
  const bridge = new Function("ipcRenderer", `${code}; return arbiterBridge(ipcRenderer).attempts;`)(ipc);
  const registration = await bridge.begin("setup", grant(), content("setup"));
  expect(registration).toMatchObject({ yours: true });
  events.get("did-start-navigation")!({ isMainFrame: true, isSameDocument: false });
  const lateA = bridge.begin("a", grant(), content("A"));
  const lateB = bridge.begin("b", grant(), content("B"));
  staleA.resolve();
  await lateA;
  const current = grant();
  await bridge.begin("new", current, content("live worked"));
  staleB.resolve();
  await lateB;
  // A call on another key must not rotate the current token due to B's old refusal.
  await bridge.begin("other", grant(), content("other"));
  expect(store.read().attempts.new?.sending).toBe(true);
});
