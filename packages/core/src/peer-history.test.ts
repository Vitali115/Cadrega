import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation, HistorySettings } from "@cadrega/contracts";
import { Engine } from "./engine";
import { PeerTable, wireInMemory, type PeerAsking } from "./peer-road";
import { notPairedThereWords } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

/**
 * Delivery 4, part C: the agent of a chat on the MacBook reads, live, a chat of the mini attached to
 * a message it was sent; two cores wired in memory behind the road's seam (peer-road.ts). Nothing
 * of the owner's: a marker and a fake key planted in the fixture.
 */
const BOOK = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_x";
const MINI = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
const MARKER = "MARCATORE-T4-7f3a";
const KEY = "AKIA1234567890ABCDEF";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function core(peer: { table: PeerTable; computers: Array<{ pin: string; name: string }> }, seed: Conversation[] = []) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-peer-history-")),
    db = new Database(join(root, "test.sqlite"));
  if (seed.length) db.append(seed.map((conversation) => ({ type: "conversation" as const, conversation: { ...conversation, cwd: root } })));
  const storage = new Proxy({}, { get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args) }) as AsyncPersistence;
  const said: string[] = [];
  let hold: Promise<void> | undefined;
  const adapter: Adapter = async (c) => {
    said.push(c.text);
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.conversationId}`);
    emitter.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
    emitter.start("answer", "assistant", "Answer", "answer about " + (c.text.split("\n")[0] || "chats"));
    emitter.complete("answer");
    await hold;
  };
  let settings: HistorySettings | null = null;
  const engine = new Engine(storage, { codex: adapter }, {
    defaultCwd: root,
    maxRuns: 3,
    botsRoot: join(root, "bots"),
    history: () => ({ instruction: "HISTORY", env: {}, revoke() {} }),
    historySettings: { get: async () => settings, save: async (value) => void (settings = value) },
    // The table and the pairing at construction; the asking side by the one entry once the wire is made (`attachPeer`).
    peer: { table: peer.table, computers: async () => peer.computers },
  });
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  const chat = async (title = "Chat") => (await engine.request({ method: "conversation.create", title, cwd: root, provider: "codex" })) as Conversation;
  const run = async (cid: string, text: string, chats?: unknown[]) => {
    await engine.request({ method: "run.start", conversationId: cid, text, chats });
    await engine.runs.get(cid)?.done;
    await engine.flush();
  };
  /** While a turn runs, reads as the /history route does for its provider session. */
  const during = async (cid: string, text: string, chats: unknown[] | undefined, check: (read: (command: Record<string, unknown>) => Promise<unknown>) => Promise<void>) => {
    let release = () => {};
    hold = new Promise<void>((resolve) => (release = resolve));
    await engine.request({ method: "run.start", conversationId: cid, text, chats });
    for (let i = 0; i < 200 && !engine.runs.get(cid)?.nativeId; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    const run = engine.runs.get(cid)!;
    try {
      await check((command) => engine.request({ method: "history", conversationId: cid, action: "show", ...command }, run.id));
    } finally {
      hold = undefined;
      release();
      await run.done;
      await engine.flush();
    }
  };
  const settle = (value: Partial<HistorySettings>) => engine.request({ method: "history.settings.save", settings: value });
  return { engine, db, chat, run, during, said, settle };
}

/** The link's answer for a one-way pairing (peer-link.ts at 3ff03e13): this Mac lists the mini, the mini's host does not list this Mac. */
const notPairedThere = (wrapped: PeerAsking, pin: string): PeerAsking => ({
  ...wrapped,
  call: async (to, verb, body) =>
    to === pin ? { ok: false, refusal: { code: "not-paired-there", words: "Quel Computer non riconosce questo Mac." } } : wrapped.call(to, verb, body),
  reach: (to) => wrapped.reach(to),
  onPush: (listener) => wrapped.onPush(listener),
  onReach: (listener) => wrapped.onReach(listener),
  keep: (pins) => wrapped.keep(pins),
});

async function twoMacs(seed: { book?: Conversation[]; mini?: Conversation[] } = {}, oneWay = false) {
  const tables = { book: new PeerTable({ jobsAccepted: async () => false }), mini: new PeerTable({ jobsAccepted: async () => false }) };
  const book = await core({ table: tables.book, computers: [{ pin: MINI, name: "Mac mini" }] }, seed.book);
  const mini = await core({ table: tables.mini, computers: [{ pin: BOOK, name: "MacBook" }] }, seed.mini);
  const wire = wireInMemory([
    { pin: BOOK, table: tables.book, names: { [MINI]: "Mac mini" } },
    { pin: MINI, table: tables.mini, names: { [BOOK]: "MacBook" } },
  ]);
  book.engine.attachPeer({ asking: oneWay ? notPairedThere(wire.asking(BOOK), MINI) : wire.asking(BOOK) });
  mini.engine.attachPeer({ asking: wire.asking(MINI) });
  return { book, mini, wire };
}
const onMini = (c: { id: string; title: string }) => ({ id: c.id, title: c.title, computer: { pin: MINI, name: "Mac mini" } });
const token = (id: string, pin = MINI) => `${pin}/chat/${id}`;
const refused = (p: Promise<unknown>) => p.then((v) => { throw new Error(`read: ${JSON.stringify(v).slice(0, 200)}`); }, (e: Error) => e.message);
const text = (value: unknown) => JSON.stringify(value);

it("the agent reads an attached chat of the other Computer live, masked there whatever its own setting, by the token its note gives", async () => {
  const { book, mini } = await twoMacs();
  const there = await mini.chat("Prova sul mini");
  // The mini's own agents read keys unmasked: from afar it masks all the same.
  await mini.settle({ maskSecrets: false });
  await mini.run(there.id, `${MARKER} la chiave è ${KEY}`);
  const here = await book.chat("Qui");
  await book.during(here.id, "leggi la chat del mini", [onMini(there)], async (read) => {
    const note = book.said.at(-1)!;
    expect(note).toContain(`"Prova sul mini" on Mac mini: --chat ${token(there.id)}`);
    expect(note).toContain("only by its own --chat token");
    const shown = await read({ chat: token(there.id), dialog: true });
    expect(text(shown)).toContain(MARKER);
    expect(text(shown)).toContain("[REDACTED_AWS_KEY]");
    expect(text(shown)).not.toContain(KEY);
    expect(text(await read({ chat: token(there.id), action: "search", query: MARKER }))).toContain(MARKER);
    expect(await read({ chat: token(there.id), action: "turns" })).toMatchObject([{ ask: expect.stringContaining(MARKER) }]);
    expect(await read({ chat: token(there.id), action: "stats" })).toBeTruthy();
    // One record of that chat, by its id: looked up only inside that chat.
    const rows = (await read({ chat: token(there.id) })) as Array<{ id: string }>;
    expect(text(await read({ chat: token(there.id), itemId: rows[0]!.id }))).toContain("answer about");
  });
});

it("a chat never attached cannot be read from here by any spelling", async () => {
  const shared = { id: "shared-id-1", title: "Stesso id", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, cwd: "/w" } as Conversation;
  const { book, mini } = await twoMacs({ book: [{ ...shared, title: "Locale con lo stesso id" }], mini: [shared] });
  const attached = await mini.chat("Allegata");
  const other = await mini.chat("Mai allegata");
  await mini.run(attached.id, `${MARKER} allegata`);
  await mini.run(other.id, "SEGRETO-NON-ALLEGATO");
  await mini.run(shared.id, "SEGRETO-STESSO-ID");
  await book.run(shared.id, "testo locale");
  const here = await book.chat("Qui");
  await book.settle({ acrossChats: false });
  await book.during(here.id, "leggi", [onMini(attached), onMini(shared)], async (read) => {
    // Another chat of the same Computer, never attached.
    expect(await refused(read({ chat: token(other.id) }))).toMatch(/non è allegata/);
    // The same id on another Computer (this Mac's pin spelled in, a third one).
    expect(await refused(read({ chat: token(attached.id, BOOK) }))).toMatch(/non è allegata/);
    // A bare id is a chat of THIS Computer: an equal id on the mini widened nothing here.
    expect(await refused(read({ chat: shared.id }))).toMatch(/turned off reading other chats/);
    expect(await refused(read({ chat: other.id }))).toMatch(/Unknown chat/);
    // What never crosses, said in words before anything is asked.
    expect(await refused(read({ chat: token(attached.id), action: "chats" }))).toMatch(/chats elenca/);
    expect(await refused(read({ chat: token(attached.id), action: "search", query: "x", all: true }))).toMatch(/--all/);
    expect(await refused(read({ chat: token(attached.id), action: "search", query: "x", meaning: true }))).toMatch(/--meaning/);
    expect(await refused(read({ chat: `${MINI}/project/p_aaaaaaaaaaaaaaaaaaaaaa` }))).toMatch(/non è il token di una chat/);
    // A search across reads only what this Computer may read, never the mini.
    expect(text(await read({ action: "search", query: "SEGRETO", all: true }))).not.toContain("SEGRETO");
    // The attached one reads.
    expect(text(await read({ chat: token(attached.id) }))).toContain(MARKER);
    expect(text(await read({ chat: token(shared.id) }))).toContain("SEGRETO-STESSO-ID");
  });
  // A draft, a queue, or the app's own views give no right: only a session reading for its sent message.
  await book.engine.request({ method: "queue.add", id: "4f9c1a52-0c1e-4d6b-9b9a-5e8b9c1d2e3f", conversationId: here.id, text: "dopo", chats: [onMini(other)], selection: { provider: "codex" } });
  await book.during(here.id, "ancora", undefined, async (read) => {
    expect(await refused(read({ chat: token(other.id) }))).toMatch(/non è allegata/);
  });
  expect(await refused(book.engine.request({ method: "history", conversationId: here.id, action: "show", chat: token(attached.id) }))).toMatch(/solo dall'agente/);
});

it("unreachable, older, history off there, a chat no longer offered: the answer says which, and nothing is invented", async () => {
  const { book, mini, wire } = await twoMacs();
  const there = await mini.chat("Sul mini");
  await mini.run(there.id, MARKER);
  const bot = (await mini.engine.request({ method: "bot.create", profile: { name: "Bot del mini" }, selection: { provider: "codex" } })) as Conversation;
  await mini.run(bot.id, "ciao bot");
  const here = await book.chat("Qui");
  await book.run(here.id, "allego", [onMini(there), onMini({ id: bot.id, title: "Bot del mini" })]);
  // Unreachable: said, with no preview in the text's place.
  wire.drop(BOOK, MINI);
  await book.during(here.id, "leggi", undefined, async (read) => {
    const said = await refused(read({ chat: token(there.id) }));
    expect(said).toMatch(/Mac mini non è raggiungibile ora/);
    expect(said).not.toContain(MARKER);
  });
  // The next turn's note says it up front.
  await book.during(here.id, "riprova", [onMini(there)], async () => {
    expect(book.said.at(-1)).toContain("not reachable now");
  });
  wire.restore(BOOK, MINI);
  // History off on the mini: refused there, in its words.
  await mini.settle({ enabled: false });
  await book.during(here.id, "leggi", undefined, async (read) => {
    expect(await refused(read({ chat: token(there.id) }))).toMatch(/Su Mac mini la Cronologia di Cadrega è spenta/);
  });
  await mini.settle({ enabled: true });
  // A deleted Bot is no row of its catalog: not offered.
  await mini.engine.request({ method: "bot.delete", conversationId: bot.id });
  await book.during(here.id, "leggi", undefined, async (read) => {
    expect(await refused(read({ chat: token(bot.id) }))).toMatch(/non offre più/);
    expect(text(await read({ chat: token(there.id) }))).toContain(MARKER);
  });
  // An older mini: no such verb.
  wire.old(MINI);
  await book.during(here.id, "leggi", undefined, async (read) => {
    expect(await refused(read({ chat: token(there.id) }))).toMatch(/non ha ancora questa funzione/);
  });
});

it("a pairing that is one way (the mini removed this Mac): said as likely, with what the person can do there, and nothing in the text's place", async () => {
  const { book, mini } = await twoMacs({}, true);
  const there = await mini.chat("Sul mini");
  await mini.run(there.id, MARKER);
  const here = await book.chat("Qui");
  await book.during(here.id, "leggi", [onMini(there)], async (read) => {
    const said = await refused(read({ chat: token(there.id) }));
    expect(said).toContain(notPairedThereWords("Mac mini"));
    expect(said).toContain("«Sul mini»");
    expect(said).not.toContain(MARKER);
    expect(said).not.toContain(MINI);
  });
});
