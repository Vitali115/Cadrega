import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { HistorySearchScope, SemanticEngine, Turn, Session } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import { askOwnMessages } from "./benchmark";
import { Indexer } from "./indexer";
import { HistoryLog } from "./log";
import { measureContents, toolFamily } from "./measure";
import { fuse, rankedWords } from "./rank";
import { HistorySearch } from "./service";
import { VectorStore } from "./store";

const cleanup: (() => void | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-semantic-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const unit = (...values: number[]) => {
  const size = Math.hypot(...values) || 1;
  return new Float32Array(values.map((value) => value / size));
};
const everywhere: HistorySearchScope = { exclude: [] };

describe("the vector index", () => {
  const open = (path = join(folder(), "index.sqlite")) => {
    const store = new VectorStore(path, 2);
    cleanup.push(() => store.close());
    return store;
  };
  it("scores each text once, the newest row standing for it, and comes back from disk the same", () => {
    const path = join(folder(), "index.sqlite");
    const store = new VectorStore(path, 2);
    store.add(
      [
        { id: "a", conversationId: "one", ord: 1, hash: "x" },
        { id: "copy", conversationId: "two", ord: 5, hash: "x" },
        { id: "b", conversationId: "one", ord: 2, hash: "y" },
      ],
      new Map([["x", unit(1, 0)], ["y", unit(0, 1)]]),
      5,
    );
    const query = unit(1, 0.1);
    expect(store.nearest(query, everywhere, 5)).toEqual([
      { id: "copy", chat: "two", by: "meaning" },
      { id: "b", chat: "one", by: "meaning" },
    ]);
    expect(store.indexed).toBe(3);
    expect(store.cursor).toBe(5);
    store.close();
    const again = open(path);
    expect(again.nearest(query, everywhere, 1)).toEqual([{ id: "copy", chat: "two", by: "meaning" }]);
    expect(again.cursor).toBe(5);
    expect(again.has("x")).toBe(true);
  });
  it("keeps to what the reader may see: a chain through its cut, these chats, never those excluded", () => {
    const store = open();
    store.add(
      [
        { id: "parent-before", conversationId: "parent", ord: 10, hash: "p1" },
        { id: "parent-after", conversationId: "parent", ord: 90, hash: "p2" },
        { id: "fork-own", conversationId: "fork", ord: 95, hash: "f" },
        { id: "other", conversationId: "other", ord: 96, hash: "o" },
      ],
      new Map([["p1", unit(1, 0)], ["p2", unit(1, 0.01)], ["f", unit(0.9, 0.2)], ["o", unit(1, 0.02)]]),
      96,
    );
    const ids = (scope: HistorySearchScope) => store.nearest(unit(1, 0), scope, 10).map((hit) => [hit.id, hit.chat]);
    const chain = [{ id: "fork", bound: Number.MAX_SAFE_INTEGER }, { id: "parent", bound: 50 }];
    expect(ids({ chains: [chain], exclude: [] })).toEqual([["parent-before", "fork"], ["fork-own", "fork"]]);
    expect(ids({ chains: [[{ id: "other", bound: Number.MAX_SAFE_INTEGER }]], exclude: [] })).toEqual([["other", "other"]]);
    expect(ids({ exclude: ["other", "parent"] })).toEqual([["fork-own", "fork"]]);
  });
  it("grows past what it first made room for", () => {
    const store = open();
    const rows = Array.from({ length: 1500 }, (_, i) => ({ id: `r${i}`, conversationId: "c", ord: i, hash: `h${i}` }));
    store.add(rows, new Map(rows.map((row, i) => [row.hash, unit(i, 1500 - i)])), 1499);
    expect(store.nearest(unit(1400, 100), everywhere, 1)[0]!.id).toBe("r1400");
  });
});

/** A chat with finished turns in the real journal. */
function history(path: string) {
  const db = new Database(path);
  cleanup.push(() => db.close());
  const chat = (id: string) => ({ id, cwd: "/w", title: id, provider: "codex" as const, model: "", state: "idle" as const, runId: null, updatedAt: 1 });
  const turn = (cid: string, id: string, rows: { id: string; kind: "user" | "assistant" | "tool"; text: string; agent?: string; title?: string }[], end = true) => {
    const session: Session = db.session(cid, "codex", "/w") ?? {
      bindingId: cid + "-b", conversationId: cid, provider: "codex", providerInstanceId: "codex:default", workspace: "/w", generation: 1, nativeId: cid + "-n", model: null, runtimeSignature: "t", lastTurnEndSeq: 0, legacy: false,
    };
    const context = { turnId: id, runId: id, sessionBindingId: session.bindingId, sessionGeneration: 1 };
    const t: Omit<Turn, "startSeq" | "endSeq"> = {
      id, conversationId: cid, runId: id, selection: { provider: "codex", providerInstanceId: "codex:default", model: "", effort: "", fast: false }, effectiveModel: null, workspace: "/w", providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null, status: "running", startedAt: 1, endedAt: null, native: {}, checkpoint: null, legacy: false,
    };
    db.append([
      { type: "turn.started", conversationId: cid, turn: t },
      { type: "session.bound", conversationId: cid, session, context },
      ...rows.flatMap((row) => [
        { type: "item.start" as const, context, item: { id: row.id, conversationId: cid, runId: id, turnId: id, provider: "codex" as const, kind: row.kind, status: "running" as const, title: row.title ?? row.kind, text: row.text, ...(row.agent ? { agent: { id: row.agent } } : {}) } },
        ...(end ? [{ type: "item.complete" as const, conversationId: cid, itemId: row.id, status: "completed" as const, context }] : []),
      ]),
      ...(end ? [{ type: "turn.completed" as const, conversationId: cid, turnId: id, status: "completed" as const, endedAt: 2, context }] : []),
    ]);
  };
  return { db, chat, turn };
}
const LONG = "un messaggio abbastanza lungo perché meriti di essere cercato";

describe("indexing", () => {
  const fake = () => {
    const seen: string[] = [];
    return {
      seen,
      embedder: {
        async embed(texts: string[]) {
          seen.push(...texts);
          return texts.map((text) => unit(text.length % 7, 1));
        },
        async close() {},
      },
    };
  };
  const setup = () => {
    const dir = folder();
    const path = join(dir, "chats.sqlite");
    const live = history(path);
    live.db.append([{ type: "conversation", conversation: live.chat("a") }, { type: "conversation", conversation: live.chat("b") }]);
    const reader = new DatabaseSync(path, { readOnly: true });
    const store = new VectorStore(join(dir, "index.sqlite"), 2);
    cleanup.push(() => { reader.close(); store.close(); });
    return { ...live, reader, store };
  };
  it("takes the dialogue alone, masked, each text once, and picks up where it stopped", async () => {
    const s = setup();
    const key = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
    s.turn("a", "T1", [
      { id: "ask", kind: "user", text: `${LONG}, la chiave è ${key}` },
      { id: "tool", kind: "tool", text: `${LONG} ma è l'output di uno strumento` },
      { id: "lane", kind: "assistant", text: `${LONG} detto da un subagente`, agent: "agent-1" },
      { id: "short", kind: "assistant", text: "ok" },
      { id: "answer", kind: "assistant", text: `${LONG}, la risposta` },
    ]);
    s.turn("b", "T2", [{ id: "same", kind: "assistant", text: `${LONG}, la risposta` }]);
    const { seen, embedder } = fake();
    const shares: number[] = [];
    const finished = await new Indexer(s.reader, s.store, embedder, { paused: () => false, progress: (p) => shares.push(p.share), pauseMs: 0 }).run();
    expect(finished).toBe(true);
    expect(shares.at(-1)).toBe(1);
    expect(seen).toHaveLength(2);
    expect(seen.join()).toContain("[REDACTED_API_KEY]");
    expect(seen.join()).not.toContain("abcdefgh");
    expect(s.store.indexed).toBe(3);
    // More messages, then again: only they are read.
    s.turn("a", "T3", [{ id: "later", kind: "user", text: `${LONG}, scritto dopo` }]);
    const more = fake();
    await new Indexer(s.reader, s.store, more.embedder, { paused: () => false, progress: () => {}, pauseMs: 0 }).run();
    expect(more.seen).toEqual([`${LONG}, scritto dopo`]);
    expect(s.store.indexed).toBe(4);
  });
  it("stops before a running turn, whose rows are not settled, and takes them when they are", async () => {
    const s = setup();
    s.turn("a", "T1", [{ id: "done", kind: "user", text: `${LONG}, prima` }]);
    s.turn("a", "T2", [{ id: "open", kind: "user", text: `${LONG}, in corso` }], false);
    const first = fake();
    await new Indexer(s.reader, s.store, first.embedder, { paused: () => false, progress: () => {}, pauseMs: 0 }).run();
    expect(first.seen).toEqual([`${LONG}, prima`]);
  });
  it("stops when paused, keeping what it has", async () => {
    const s = setup();
    s.turn("a", "T1", Array.from({ length: 80 }, (_, i) => ({ id: `r${i}`, kind: "user" as const, text: `${LONG} ${i}` })));
    let paused = false;
    const { embedder } = fake();
    const done = await new Indexer(s.reader, s.store, embedder, { paused: () => paused, progress: () => (paused = true), pauseMs: 0 }).run();
    expect(done).toBe(false);
    expect(s.store.indexed).toBe(64);
    paused = false;
    await new Indexer(s.reader, s.store, embedder, { paused: () => false, progress: () => {}, pauseMs: 0 }).run();
    expect(s.store.indexed).toBe(80);
  });
});

describe("ranking by words", () => {
  it("orders by relevance, counts copies once, keeps to the chain, skips what is excluded", () => {
    const dir = folder();
    const path = join(dir, "chats.sqlite");
    const live = history(path);
    live.db.append(["a", "b", "gone"].map((id) => ({ type: "conversation" as const, conversation: live.chat(id) })));
    live.turn("a", "T1", [
      { id: "weak", kind: "assistant", text: `il contratto è citato una volta in mezzo a molte altre parole che parlano di altro, ${LONG}` },
      { id: "strong", kind: "assistant", text: "contratto contratto contratto noleggio" },
    ]);
    live.turn("b", "T2", [{ id: "copy", kind: "assistant", text: "contratto contratto contratto noleggio" }]);
    live.turn("gone", "T3", [{ id: "hidden", kind: "assistant", text: "contratto noleggio contratto noleggio contratto noleggio" }]);
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    const words = '"contratto" OR "noleggio"';
    const all = rankedWords(db, words, { exclude: ["gone"] }, 10);
    expect(all.map((hit) => hit.id)).toContain("weak");
    expect(all).toHaveLength(2);
    expect(["strong", "copy"]).toContain(all[0]!.id);
    const own = rankedWords(db, words, { chains: [[{ id: "a", bound: Number.MAX_SAFE_INTEGER }]], exclude: [] }, 10);
    expect(own.map((hit) => [hit.id, hit.chat])).toEqual([["strong", "a"], ["weak", "a"]]);
    expect(own[0]!.by).toBe("words");
  });
  it("filters inside the ranking, so that tools ranked first leave room for the dialogue", () => {
    const dir = folder();
    const path = join(dir, "chats.sqlite");
    const live = history(path);
    live.db.append([{ type: "conversation" as const, conversation: live.chat("a") }]);
    live.turn("a", "T1", [
      ...Array.from({ length: 5 }, (_, i) => ({ id: `tool${i}`, kind: "tool" as const, text: `contratto contratto contratto ${i}` })),
      { id: "said", kind: "assistant" as const, text: `il contratto è citato una volta sola, ${LONG}` },
    ]);
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    expect(rankedWords(db, '"contratto"', { exclude: [] }, 3).map((hit) => hit.id)).not.toContain("said");
    expect(rankedWords(db, '"contratto"', { exclude: [], dialog: true }, 3).map((hit) => hit.id)).toEqual(["said"]);
    expect(rankedWords(db, '"contratto"', { exclude: [], kinds: ["tool"] }, 10)).toHaveLength(5);
  });
  it("puts first what both lists rank well, and says so", () => {
    const hit = (id: string, by: "words" | "meaning") => ({ id, chat: "c", by });
    const fused = fuse([hit("a", "words"), hit("b", "words")], [hit("b", "meaning"), hit("c", "meaning")], 10);
    expect(fused.map((h) => [h.id, h.by])).toEqual([["b", "both"], ["a", "words"], ["c", "meaning"]]);
    expect(fuse([hit("a", "words")], [hit("b", "meaning")], 1)).toHaveLength(1);
  });
});

describe("measuring", () => {
  it("names tools by family, whatever the provider calls them", () => {
    expect(toolFamily("Bash")).toEqual(["Shell", "Shell"]);
    expect(toolFamily(`/bin/zsh -lc "rg -n foo"`)).toEqual(["Shell", "Shell"]);
    expect(toolFamily("mcp__cadrega_canvas__canvas_read")).toEqual(["canvas tools", "canvas_read"]);
    expect(toolFamily("cadrega_canvas · canvas_read")).toEqual(["canvas tools", "canvas_read"]);
    expect(toolFamily("Edit")).toEqual(["Files changed", "Edit"]);
    expect(toolFamily("Read")).toEqual(["Files read", "Read"]);
  });
  it("adds up what the chats hold, tells copies from originals, and reads the receipts", () => {
    const path = join(folder(), "chats.sqlite");
    const live = history(path);
    live.db.append(["a", "b"].map((id) => ({ type: "conversation" as const, conversation: live.chat(id) })));
    const output = `${LONG} ${LONG}`;
    live.turn("a", "T1", [
      { id: "ask", kind: "user", text: "una domanda abbastanza lunga da contare" },
      { id: "said", kind: "assistant", text: output },
      { id: "ran", kind: "tool", title: "Bash", text: output.repeat(2) },
    ]);
    // The same text under another id: what an old fork holds.
    live.turn("b", "T2", [{ id: "ran2", kind: "tool", title: "Bash", text: output.repeat(2) }]);
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    const measured = measureContents(db, 1234);
    expect(measured).toMatchObject({ at: 1234, chats: 2, records: 4, dialogue: { messages: 2 } });
    expect(measured.copies.records).toBe(1);
    const tools = measured.made.find((entry) => entry.name === "Tools")!;
    expect(tools.records).toBe(2);
    expect(tools.uniqueRecords).toBe(1);
    expect(tools.children!.map((family) => family.name)).toEqual(["Shell"]);
    // A box holding one box of its own name says nothing more.
    expect(tools.children![0]!.children).toBeUndefined();
    const dialogue = measured.made.find((entry) => entry.name === "Dialogue")!;
    expect(dialogue.children!.map((one) => one.name).sort()).toEqual(["Agents", "You"]);
    expect(measured.perChat.map((chat) => chat.id).sort()).toEqual(["a", "b"]);
    // The mosaic has the dialogue alone, each row where it is in the history.
    expect(measured.mosaic.map((chat) => [chat.id, chat.steps.length])).toEqual([["a", 2]]);
    expect(measured.mosaic[0]!.steps.every((step) => step > 0)).toBe(true);
    expect(measured.perChat.find((chat) => chat.id === "a")).toMatchObject({ records: 3, dialogue: expect.any(Number) });
  });
  it("asks the index the person's own messages, and a question finding itself does not count", async () => {
    const dir = folder();
    const path = join(dir, "chats.sqlite");
    const live = history(path);
    live.db.append([{ type: "conversation" as const, conversation: live.chat("a") }]);
    live.turn("a", "T1", [
      { id: "ask1", kind: "user", text: "la prima domanda abbastanza lunga da contare" },
      { id: "said1", kind: "assistant", text: "la prima risposta abbastanza lunga da contare" },
    ]);
    live.turn("a", "T2", [
      { id: "ask2", kind: "user", text: "la seconda domanda abbastanza lunga da contare" },
      { id: "said2", kind: "assistant", text: "tutt'altra cosa, senza nulla in comune con le altre" },
    ]);
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    const store = new VectorStore(join(dir, "index.sqlite"), 2);
    cleanup.push(() => store.close());
    // Close when they say «prima», far when they do not.
    const embedder = { embed: async (texts: string[]) => texts.map((text) => (text.includes("prima") ? unit(1, 0) : unit(0, 1))), close: async () => {} };
    await new Indexer(db, store, embedder as never, { paused: () => false, progress: () => {}, pauseMs: 0 }).run();
    const result = await askOwnMessages(db, store, embedder as never, 100, 99);
    expect(result).toMatchObject({ at: 99, asked: 2 });
    expect(result.found).toBeGreaterThanOrEqual(1);
    expect(result.medianRank).toBe(1);
  });
});
describe("the log", () => {
  it("keeps the last events, newest first, and comes back from disk the same", async () => {
    const path = join(folder(), "history.log");
    const log = new HistoryLog(path, 3, () => 7);
    for (const to of ["a", "b", "c", "d"]) log.add({ type: "engine", from: null, to });
    expect((await log.read(10)).map((event: any) => event.to)).toEqual(["d", "c", "b"]);
    expect(await log.read(1)).toEqual([{ at: 7, type: "engine", from: null, to: "d" }]);
    expect((await new HistoryLog(path, 3).read(10)).map((event: any) => event.to)).toEqual(["d", "c", "b"]);
  });
  it("skips a line cut by a crash, and writes the file again past twice what it keeps", async () => {
    const path = join(folder(), "history.log");
    writeFileSync(path, `{"at":1,"type":"engine","from":null,"to":"a"}\n{"at":2,"ty`);
    const log = new HistoryLog(path, 2);
    expect(await log.read(10)).toHaveLength(1);
    for (const to of ["b", "c", "d", "e"]) log.add({ type: "engine", from: null, to });
    await log.read(1);
    const lines = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line).to);
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(lines.slice(-2)).toEqual(["d", "e"]);
    expect(lines).not.toContain("a");
  });
});
describe("the service", () => {
  // Processes to start: a loaded machine needs longer than poll's second.
  const soon = { timeout: 20_000 };
  const payload = "the model file";
  const engine = (sha256: string): SemanticEngine => ({
    id: "test-model", name: "Test", maker: "x", licence: "MIT", pitch: "", kind: "model", platforms: [process.platform], dimensions: 2,
    measured: { found: 0, answers: 0, indexSeconds: 0, ranks: [], searchMs: 0, memory: { work: 0, peak: 0 }, indexMegabytes: 0 }, advantages: [], risks: [],
    model: { repo: "x/y", revision: "abc", onnx: "m.onnx", pooling: "mean", files: [{ path: "nested/m.onnx", bytes: payload.length, sha256 }] },
  });
  const sha = createHash("sha256").update(payload).digest("hex");
  const serve = async (body: string | ((res: any) => void) = payload) => {
    let requested = "";
    const server: Server = createServer((req, res) => {
      requested = req.url ?? "";
      if (typeof body === "function") body(res);
      else res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));
    return { url: `http://127.0.0.1:${(server.address() as any).port}`, requested: () => requested };
  };
  /** Speaks the worker's protocol without a model: enough to test the process's life. */
  const WORKER = `
    process.on("message", (m) => {
      if (m.type === "stop") process.exit(0);
      if (m.type === "configure") process.send({ type: "progress", engine: m.engine, indexed: 7, share: 0.5, pace: 3, memory: 1000 });
      if (m.type === "search") {
        if (m.text === "crash") process.exit(3);
        process.send({ type: "result", id: m.id, hits: [{ id: m.expression, chat: "c", by: "words" }] });
      }
    });
    process.on("disconnect", () => process.exit(0));
    setInterval(() => {}, 1000);
  `;
  const service = (root: string, extra: Partial<ConstructorParameters<typeof HistorySearch>[0]> = {}, source = WORKER) => {
    const workerPath = join(folder(), "worker.mjs");
    writeFileSync(workerPath, source);
    const saved: unknown[] = [];
    const search = new HistorySearch({ database: "", root, workerPath, save: async (s) => void saved.push(s), delayMs: 5, ...extra });
    cleanup.push(() => search.close());
    return { search, saved };
  };
  it("downloads a pinned file, checks it, keeps it, and starts using it", async () => {
    const root = folder();
    const site = await serve();
    const { search } = service(root, { baseUrl: site.url, engines: [engine(sha)] });
    search.configure({ engine: "test-model", paused: false });
    await expect.poll(() => existsSync(join(root, "test-model", "model", "nested", "m.onnx")), soon).toBe(true);
    expect(site.requested()).toBe("/x/y/resolve/abc/nested/m.onnx");
    expect(readFileSync(join(root, "test-model", "model", "nested", "m.onnx"), "utf8")).toBe(payload);
    expect(search.meaningReady).toBe(true);
    await expect.poll(async () => (await search.status()).indexed, soon).toBe(7);
    expect(await search.status()).toMatchObject({ engine: "test-model", phase: "indexing", share: 0.5, pace: 3, memory: 1000 });
  });
  it("throws away a file that is not the one reviewed, and says why", async () => {
    const root = folder();
    const site = await serve("something else");
    const { search } = service(root, { baseUrl: site.url, engines: [engine(sha)] });
    await search.install("test-model");
    expect(existsSync(join(root, "test-model", "model"))).toBe(false);
    expect(existsSync(join(root, "test-model", "model.partial"))).toBe(false);
    const status = await search.status();
    expect(status.engines[0]).toMatchObject({ installed: false, downloadError: "nested/m.onnx does not match the version expected" });
    expect(search.meaningReady).toBe(false);
  });
  it("cancels a download without a word, and leaves nothing behind", async () => {
    const root = folder();
    const site = await serve((res) => res.write("partial"));
    const { search } = service(root, { baseUrl: site.url, engines: [engine(sha)] });
    const installing = search.install("test-model");
    await expect.poll(async () => (await search.status()).engines[0]!.download?.received ?? 0, soon).toBeGreaterThan(0);
    search.cancelInstall("test-model");
    await installing;
    const [state] = (await search.status()).engines;
    expect(state).toMatchObject({ installed: false });
    expect(state!.downloadError).toBeUndefined();
    expect(existsSync(join(root, "test-model", "model.partial"))).toBe(false);
  });
  it("sends a search to the process with its useful words, and a dead process fails the search, not the core", async () => {
    const { search } = service(folder(), { engines: [engine(sha)] });
    const scope = { exclude: [] };
    const hits = await search.search({ text: "il contratto del noleggio", scope, limit: 5, meaning: false });
    expect(hits).toEqual([{ id: '"contratto" OR "noleggio"', chat: "c", by: "words" }]);
    await expect(search.search({ text: "crash", scope, limit: 5, meaning: false })).rejects.toThrow(/stopped|left/);
    // It comes back for the next one.
    expect(await search.search({ text: "ancora contratto", scope, limit: 5, meaning: false })).toHaveLength(1);
  });
  it("forgets an engine whole, and stops using it if it was the chosen one", async () => {
    const root = folder();
    const site = await serve();
    const { search, saved } = service(root, { baseUrl: site.url, engines: [engine(sha)] });
    search.configure({ engine: "test-model", paused: false });
    await expect.poll(() => search.meaningReady, soon).toBe(true);
    await search.forget("test-model");
    expect(existsSync(join(root, "test-model"))).toBe(false);
    expect(saved).toEqual([{ engine: null, paused: false }]);
    expect(search.meaningReady).toBe(false);
    expect((await search.status()).phase).toBe("off");
  });
  it("goes on working on the engine in use when another one is deleted", async () => {
    const root = folder();
    const other: SemanticEngine = { ...engine(sha), id: "other" };
    for (const id of ["test-model", "other"]) mkdirSync(join(root, id, "model"), { recursive: true });
    const { search } = service(root, { engines: [engine(sha), other] });
    search.configure({ engine: "test-model", paused: false });
    await expect.poll(async () => (await search.status()).memory, soon).toBe(1000);
    await search.forget("other");
    expect(existsSync(join(root, "other"))).toBe(false);
    expect(existsSync(join(root, "test-model", "model"))).toBe(true);
    await expect.poll(async () => (await search.status()).memory, soon).toBe(1000);
    expect((await search.status()).phase).toBe("indexing");
  });
  it("brings back a process that died with work left, and says so when it keeps dying", async () => {
    const root = folder();
    mkdirSync(join(root, "test-model", "model"), { recursive: true });
    const counter = join(root, "starts");
    writeFileSync(counter, "");
    const dying = `
      import { appendFileSync } from "node:fs";
      appendFileSync(${JSON.stringify(counter)}, "x");
      process.on("message", (m) => { if (m.type === "configure") { console.error("out of memory"); process.exit(3); } });
      setInterval(() => {}, 1000);
    `;
    const { search } = service(root, { engines: [engine(sha)] }, dying);
    search.configure({ engine: "test-model", paused: false });
    await expect.poll(async () => (await search.status()).phase, soon).toBe("failed");
    expect(readFileSync(counter, "utf8")).toHaveLength(3);
    expect((await search.status()).error).toMatch(/keeps stopping.*out of memory/s);
    // Giving up is not for ever: choosing again tries again.
    search.configure({ engine: "test-model", paused: false });
    expect((await search.status()).error).toBeUndefined();
    await expect.poll(() => readFileSync(counter, "utf8").length, soon).toBeGreaterThan(3);
  });
  it("does nothing for the index while History is off, and goes on when it is on again", async () => {
    const root = folder();
    mkdirSync(join(root, "test-model", "model"), { recursive: true });
    const told = join(root, "told");
    writeFileSync(told, "");
    const listening = `
      import { appendFileSync } from "node:fs";
      process.on("message", (m) => { if (m.type === "configure") appendFileSync(${JSON.stringify(told)}, m.paused ? "paused " : "working "); if (m.type === "stop") process.exit(0); if (m.type === "search") process.send({ type: "result", id: m.id, hits: [] }); });
      process.on("disconnect", () => process.exit(0));
      setInterval(() => {}, 1000);
    `;
    const { search } = service(root, { engines: [engine(sha)] }, listening);
    search.start({ engine: "test-model", paused: false }, false);
    search.configure({ engine: "test-model", paused: false });
    search.changed();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(readFileSync(told, "utf8")).toBe("");
    // A search from the app starts the process: it answers, and does not index.
    await search.search({ text: "contratto", scope: { exclude: [] }, limit: 5, meaning: false });
    expect(readFileSync(told, "utf8")).toBe("paused ");
    search.setEnabled(true);
    await expect.poll(() => readFileSync(told, "utf8"), soon).toBe("paused working ");
    search.setEnabled(false);
    await expect.poll(() => readFileSync(told, "utf8"), soon).toBe("paused working paused ");
  });
  it("does not offer a model where its runtime cannot load", async () => {
    const arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    cleanup.push(() => {
      Object.defineProperty(process, "arch", arch);
      Object.defineProperty(process, "platform", platform);
    });
    Object.defineProperty(process, "platform", { value: "darwin" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const model: SemanticEngine = { ...engine(sha), platforms: ["darwin"] };
    const { search } = service(folder(), { engines: [model] });
    expect((await search.status()).engines[0]!.unavailable).toMatch(/Apple Silicon|macOS 14/);
    search.configure({ engine: "test-model", paused: false });
    expect(search.meaningReady).toBe(false);
  });
  it("disables a native engine whose worker cannot load it and keeps word searches working", async () => {
    const root = folder();
    const addonPath = join(root, "unsupported.node");
    writeFileSync(addonPath, "");
    const native: SemanticEngine = { ...engine(sha), id: "native", kind: "native", model: undefined };
    const worker = WORKER.replace('if (m.type === "configure")', 'if (m.type === "configure" && m.engine) process.send({ type: "native-unavailable" }); if (m.type === "configure")');
    const { search } = service(root, { engines: [native], addonPath }, worker);
    search.configure({ engine: "native", paused: false });
    await expect.poll(() => search.meaningReady, soon).toBe(false);
    expect(await search.search({ text: "chair", scope: { exclude: [] }, limit: 2, meaning: false })).toMatchObject([{ by: "words" }]);
  });
  it("says what cannot run here", async () => {
    const native: SemanticEngine = { ...engine(sha), id: "native", kind: "native", model: undefined };
    const elsewhere: SemanticEngine = { ...engine(sha), id: "elsewhere", platforms: ["plan9"] };
    const { search } = service(folder(), { engines: [native, elsewhere], addonPath: "/not/there.node" });
    const status = await search.status();
    expect(status.engines.find((e) => e.id === "elsewhere")!.unavailable).toBe("Not available on this system");
    expect(status.engines.find((e) => e.id === "native")!.unavailable).toMatch(/this build|macOS 14/);
    search.configure({ engine: "native", paused: false });
    expect(search.meaningReady).toBe(false);
  });
});
