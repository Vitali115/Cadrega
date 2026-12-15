import { afterEach, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { PeerTable, wireInMemory, type PeerAsking } from "./peer-road";
import { notPairedThereWords } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { answerHistory } from "../../history-cli/src/args";
import { demo } from "../../providers/src/demo";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

/**
 * Delivery 4, the round's driver with no model: on the MacBook the diagnostic provider reads a chat
 * of the mini attached to its message with the history CLI's OWN request (`{argv}` POSTed to its
 * turn's `CADREGA_HISTORY_URL` with its token, answered as server.ts answers it), and writes what
 * it got into its answer. The words the bench types: «leggi allegate», «leggi allegate cerca
 * PAROLE», «leggi chat TOKEN».
 */
const BOOK = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123-_x";
const MINI = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
const MARKER = "MARCATORE-T4-demo-91c2";
const KEY = "AKIA1234567890ABCDEF";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

/** A core with the routes an agent's session reaches: its /history, scoped by the turn's own key, as server.ts serves it. */
async function core(adapter: Adapter, peer: { table: PeerTable; computers: Array<{ pin: string; name: string }> }) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-peer-demo-")),
    db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({}, { get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args) }) as AsyncPersistence;
  const scopes = new Map<string, { conversationId: string; runId: string }>();
  let engine: Engine;
  const server: Server = createServer(async (req, res) => {
    const scope = scopes.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    let body = "";
    for await (const chunk of req) body += chunk;
    if (!scope) return void res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "History session expired" }));
    const answer = await answerHistory((JSON.parse(body).argv as unknown[]).map(String), (request) =>
      engine.request({ ...request, method: "history", conversationId: scope.conversationId }, scope.runId, undefined, undefined, "user", "local"),
    );
    res.writeHead(answer.ok ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8" }).end(answer.text);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/history`;
  engine = new Engine(storage, { codex: adapter, demo: adapter }, {
    defaultCwd: root,
    maxRuns: 3,
    botsRoot: join(root, "bots"),
    history: (conversationId, runId) => {
      const key = randomBytes(16).toString("hex");
      scopes.set(key, { conversationId, runId });
      return { instruction: "HISTORY", env: { CADREGA_HISTORY_URL: url, CADREGA_HISTORY_TOKEN: key }, revoke: () => void scopes.delete(key) };
    },
    // The table and the pairing at construction; the asking side by the one entry once the wire is made (`attachPeer`).
    peer: { table: peer.table, computers: async () => peer.computers },
  });
  cleanup.push(async () => {
    await engine.close();
    server.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  const chat = async (title: string, provider = "codex") => (await engine.request({ method: "conversation.create", title, cwd: root, provider })) as Conversation;
  const run = async (cid: string, text: string, chats?: unknown[]) => {
    await engine.request({ method: "run.start", conversationId: cid, text, chats });
    await engine.runs.get(cid)?.done;
    await engine.flush();
    const page = await engine.request({ method: "timeline.page", conversationId: cid });
    return ((page as { items: Array<{ kind: string; text: string }> }).items.filter((i) => i.kind === "assistant").at(-1)?.text ?? "") as string;
  };
  return { engine, chat, run };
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

const echo: Adapter = async (c) => {
  const emitter = new TurnEmitter(c);
  emitter.session(c.session?.nativeId ?? `native-${c.conversationId}`);
  emitter.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
  emitter.start("answer", "assistant", "Answer", "ricevuto: " + c.text.split("\n")[0]);
  emitter.complete("answer");
};

it("the diagnostic provider reads an attached chat of the other Computer with the CLI's own request, and says what it got", async () => {
  const tables = { book: new PeerTable({ jobsAccepted: async () => false }), mini: new PeerTable({ jobsAccepted: async () => false }) };
  const book = await core(demo, { table: tables.book, computers: [{ pin: MINI, name: "Mac mini" }] });
  const mini = await core(echo, { table: tables.mini, computers: [{ pin: BOOK, name: "MacBook" }] });
  const wire = wireInMemory([
    { pin: BOOK, table: tables.book, names: { [MINI]: "Mac mini" } },
    { pin: MINI, table: tables.mini, names: { [BOOK]: "MacBook" } },
  ]);
  book.engine.attachPeer({ asking: wire.asking(BOOK) });
  mini.engine.attachPeer({ asking: wire.asking(MINI) });
  const there = await mini.chat("Prova del banco");
  const never = await mini.chat("Mai allegata");
  await mini.run(there.id, `${MARKER} con la chiave ${KEY}`);
  await mini.run(never.id, "NON-DEVE-USCIRE");
  const ref = { id: there.id, title: there.title, computer: { pin: MINI, name: "Mac mini" } };
  const here = await book.chat("Banco", "demo");

  const read = await book.run(here.id, "leggi allegate", [ref]);
  expect(read).toContain("«Prova del banco» su Mac mini (letta)");
  expect(read).toContain(MARKER);
  expect(read).toContain("[REDACTED_AWS_KEY]");
  expect(read).not.toContain(KEY);

  expect(await book.run(here.id, `leggi allegate cerca ${MARKER}`, [ref])).toContain(MARKER);

  const refused = await book.run(here.id, `leggi chat ${MINI}/chat/${never.id}`);
  expect(refused).toContain("(non letta)");
  expect(refused).toContain("non è allegata");
  expect(refused).not.toContain("NON-DEVE-USCIRE");

  wire.drop(BOOK, MINI);
  const away = await book.run(here.id, "leggi allegate", [ref]);
  expect(away).toContain("Mac mini non è raggiungibile ora");
  expect(away).not.toContain(MARKER);
});

it("the diagnostic provider says a one-way pairing in the same words the agent reads", async () => {
  const tables = { book: new PeerTable({ jobsAccepted: async () => false }), mini: new PeerTable({ jobsAccepted: async () => false }) };
  const book = await core(demo, { table: tables.book, computers: [{ pin: MINI, name: "Mac mini" }] });
  const mini = await core(echo, { table: tables.mini, computers: [{ pin: BOOK, name: "MacBook" }] });
  const wire = wireInMemory([
    { pin: BOOK, table: tables.book, names: { [MINI]: "Mac mini" } },
    { pin: MINI, table: tables.mini, names: {} },
  ]);
  book.engine.attachPeer({ asking: notPairedThere(wire.asking(BOOK), MINI) });
  const there = await mini.chat("Prova del banco");
  await mini.run(there.id, MARKER);
  const here = await book.chat("Banco", "demo");
  const ref = { id: there.id, title: there.title, computer: { pin: MINI, name: "Mac mini" } };
  const answer = await book.run(here.id, "leggi allegate", [ref]);
  expect(answer).toContain("«Prova del banco» su Mac mini (non letta)");
  expect(answer).toContain(notPairedThereWords("Mac mini"));
  expect(answer).not.toContain(MARKER);
  const named = await book.run(here.id, `leggi chat ${MINI}/chat/${there.id}`);
  expect(named).toContain(notPairedThereWords("Mac mini"));
});
