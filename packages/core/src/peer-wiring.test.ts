import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { PEER_CATALOG, PEER_HISTORY_VERB, peerCatalogSchema, type Conversation } from "@cadrega/contracts";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
import type { AsyncPersistence } from "../../persistence/src/client";
import { Database } from "../../persistence/src/database";
import { computersDir } from "../../connect/src/app-files";
import { saveComputer } from "../../connect/src/computer-file";
import { Engine } from "./engine";
import { LINK_SOCKET_FOLDER, LINK_SOCKET_NAME, LINK_SOCKET_PATH_MAX, linkSocketPlace, PeerLink, removeLinkSocket } from "./peer-link";
import { PeerTable } from "./peer-road";
import { wireRoad } from "./peer-wiring";

/**
 * Delivery 4, THE ROAD ON THE REAL WIRING (not the in-memory one): the engine built first, then the
 * table, the link, the paired Computers and the offer by `wireRoad`, the very function server.ts
 * calls, handed to the engine by its ONE entry `attachPeer`. What the road's users read is
 * `engine.peer`: a verb registered on its table answers, its asking side is the link, its offer is
 * the one `peer.catalog` answers with.
 */
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const PIN = `${"B".repeat(42)}A`;

async function engineAlone(peer?: ConstructorParameters<typeof Engine>[2]["peer"]) {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-peer-wiring-"));
  // The preferred socket directory must be private, even when the runner uses a shared /tmp.
  vi.stubEnv("TMPDIR", root);
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((method) => [method, async (...args: unknown[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const engine = new Engine(storage, {}, { botsRoot: join(root, "bots"), defaultCwd: root, maxRuns: 2, history: () => ({ instruction: "", env: {}, revoke() {} }), ...(peer ? { peer } : {}) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, engine };
}

it("as server.ts does: engine first, then the road attached by its one entry; a verb a user registers answers, the user's asking is the link, the offer is peer.catalog's", async () => {
  const { root, engine } = await engineAlone();
  const data = join(root, "data");
  // One pairing of this Mac's own (the name it gave the other Computer).
  await mkdir(computersDir(data), { recursive: true, mode: 0o700 });
  await saveComputer(computersDir(data), { name: "Mac mini", pin: PIN, identity: join(data, "connect", "identity"), remote: { host: "127.0.0.1", port: 1 } });
  let started = 0;
  const road = wireRoad(engine, {
    dataDir: data,
    wire: 4,
    connectBundle: "unused",
    runDir: root,
    // No link process here: a start that fails, as a link that cannot start (its call is `unreachable`).
    startLink: async () => (started++, Promise.reject(new Error("not in this test"))),
  });
  cleanup.push(async () => road.link.close());
  // What every user reads: the server's own pieces, all four.
  expect(engine.peer.table).toBe(road.table);
  expect(engine.peer.asking).toBe(road.link);
  expect(engine.peer.asking).toBeInstanceOf(PeerLink);
  expect(engine.peer.offered).toBe(road.offered);
  expect(await engine.peer.computers!()).toEqual([{ pin: PIN, name: "Mac mini" }]);
  // A verb a user registers on the table the engine holds answers through the fenced table.
  engine.peer.table!.register("peer.wiring.echo", { schema: z.object({ say: z.string() }).strict(), handle: async (body, asker) => ({ heard: body.say, from: asker.name }) });
  expect(await road.table.call({ verb: "peer.wiring.echo", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: { say: "ciao" } }, { pin: PIN, name: "MacBook" })).toEqual({ ok: true, body: { heard: "ciao", from: "MacBook" } });
  // peer.catalog answers with the very offer the engine holds (one source).
  const answer = await road.table.call({ verb: PEER_CATALOG, callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5c", body: {} }, { pin: PIN, name: "MacBook" });
  expect(answer.ok).toBe(true);
  const catalog = peerCatalogSchema.parse((answer as { body: unknown }).body);
  const offer = await engine.peer.offered!();
  expect({ providers: catalog.providers, defaultSelection: catalog.defaultSelection }).toEqual(offer);
  // The jobs, history and voice verbs, registered in the «table arrived» place of the one entry.
  expect(catalog.verbs).toEqual([PEER_CATALOG, PEER_HISTORY_VERB, "peer.job.send", "peer.job.start", "peer.job.state", "peer.job.stop", "peer.voice.bot", "peer.voice.card", "peer.wiring.echo"]);
  expect(await road.table.call({ verb: "peer.job.state", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5d", body: { delegationId: "d1a2b3c4-0000-4000-8000-000000000001", afterSeq: 0 } }, { pin: PIN, name: "MacBook" })).toMatchObject({ ok: false, refusal: { code: "not-found" } });
  // The user's asking side is the link: it starts on demand, only with a pairing; failing, `unreachable`.
  expect(await engine.peer.asking!.call(PIN, PEER_CATALOG, {})).toMatchObject({ ok: false, refusal: { code: "unreachable" } });
  expect(started).toBe(1);
  // The jobs' follower is attached in the «asking arrived» place: a chat is offered the tool, and a
  // delegation started after wireRoad reaches the link (refused at once, nothing kept, since it cannot start).
  const chat = (await engine.request({ method: "conversation.create", title: "Chiede", cwd: root, provider: "codex" })) as { id: string };
  await engine.delegations.refreshPaired();
  expect(engine.delegations.offered(engine.conversations.get(chat.id)!)).toBe(true);
  await expect(engine.delegations.start(chat.id, undefined, { computer: "Mac mini", task: "marcatore T4-ORDINE-VERO" })).rejects.toMatchObject({ code: "unreachable" });
  expect(started).toBe(2);
  expect(engine.conversations.get(chat.id)!.delegations ?? []).toEqual([]);
});

it("the one entry: the same part again does nothing, another table or link is refused; a road handed at construction takes the same entry", async () => {
  const { engine } = await engineAlone();
  const table = new PeerTable({ jobsAccepted: async () => false });
  engine.attachPeer({ table });
  engine.attachPeer({ table });
  expect(engine.peer.table).toBe(table);
  expect(() => engine.attachPeer({ table: new PeerTable({ jobsAccepted: async () => false }) })).toThrow(/once/);
  expect(engine.peer.table).toBe(table);
  const computers = async () => [{ pin: PIN, name: "Mac mini" }];
  engine.attachPeer({ computers });
  expect(engine.peer).toEqual({ table, computers });
  const entry = vi.spyOn(Engine.prototype, "attachPeer");
  const handed = new PeerTable({ jobsAccepted: async () => false });
  const { engine: built } = await engineAlone({ table: handed });
  expect(entry).toHaveBeenCalledWith({ table: handed });
  expect(built.peer.table).toBe(handed);
});

it("the link's socket (F8): a folder made for each start, unpredictable, this user's alone, in this user's temporary folder, /tmp only when the path would not fit; it goes when the link ends", async () => {
  const { root } = await engineAlone();
  const { lstatSync, existsSync, writeFileSync } = await import("node:fs");
  const own = linkSocketPlace(join(root, "run"), root);
  // This user's temporary folder (the tests' TMPDIR here), a new mkdtemp folder, the whole path within 104 bytes.
  expect(own.startsWith(join(tmpdir(), LINK_SOCKET_FOLDER))).toBe(true);
  expect(own.endsWith(`/${LINK_SOCKET_NAME}`)).toBe(true);
  expect(Buffer.byteLength(own)).toBeLessThanOrEqual(LINK_SOCKET_PATH_MAX);
  const folder = lstatSync(join(own, ".."));
  expect([folder.isDirectory(), folder.uid, folder.mode & 0o777]).toEqual([true, process.getuid!(), 0o700]);
  // Each start its own: never the same twice.
  expect(linkSocketPlace(join(root, "run"), root)).not.toBe(own);
  // A temporary folder whose path would not fit: /tmp's (here a short stand-in), with mkdtemp too.
  const long = join(root, "x".repeat(90));
  await mkdir(long);
  const short = join(root, "t");
  await mkdir(short);
  const far = linkSocketPlace(join(root, "run"), root, undefined, short, long);
  expect(far.startsWith(join(short, LINK_SOCKET_FOLDER))).toBe(true);
  // A temporary folder others may write in (a caller's TMPDIR, say) is not this user's own: /tmp's.
  const { chmodSync } = await import("node:fs");
  const open = join(root, "open");
  await mkdir(open);
  chmodSync(open, 0o777);
  expect(linkSocketPlace(join(root, "run"), root, undefined, short, open).startsWith(join(short, LINK_SOCKET_FOLDER))).toBe(true);
  chmodSync(open, 0o700);
  expect(linkSocketPlace(join(root, "run"), root, undefined, short, open).startsWith(join(open, LINK_SOCKET_FOLDER))).toBe(true);
  // Removed with the link: the socket and its folder, and nothing of any other shape.
  writeFileSync(own, "");
  removeLinkSocket(own);
  expect(existsSync(join(own, ".."))).toBe(false);
  const other = join(root, "keep", "link.sock");
  await mkdir(join(root, "keep"));
  writeFileSync(other, "");
  removeLinkSocket(other);
  expect(existsSync(other)).toBe(true);
});

it("the link's socket folder cleaned under a running link (macOS's cleaning of temporary folders): its calls go on; a link lost is started again in a new folder, and answers", async () => {
  const { root } = await engineAlone();
  const { rmSync } = await import("node:fs");
  const { startLink } = await import("../../connect/src/link");
  const places: string[] = [];
  const links: Array<{ close(): Promise<void> }> = [];
  const peer = new PeerLink({
    dataDir: root,
    connectBundle: "unused",
    runDir: root,
    paired: async () => true,
    start: async () => {
      const socket = linkSocketPlace(root, root);
      places.push(socket);
      const link = await startLink({ data: root, socket });
      links.push(link);
      return { socket, token: link.token, stop: () => void link.close().then(() => removeLinkSocket(socket)) };
    },
  });
  cleanup.push(async () => peer.close());
  // The link answers (a Computer not paired here: its own words, not PeerLink's «not active»).
  const answered = { ok: false, refusal: { code: "unreachable", words: "Quel Computer non è abbinato qui." } };
  expect(await peer.call(PIN, PEER_CATALOG, {})).toMatchObject(answered);
  peer.keep([PIN]);
  // Its folder cleaned under it: the connection the core holds goes on.
  rmSync(join(places[0]!, ".."), { recursive: true, force: true });
  expect(await peer.call(PIN, PEER_CATALOG, {})).toMatchObject(answered);
  // The link lost: started again (kept), in a new folder, and it answers.
  await links[0]!.close();
  const deadline = Date.now() + 8000;
  while (places.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  expect(places).toHaveLength(2);
  expect(places[1]).not.toBe(places[0]);
  await new Promise((r) => setTimeout(r, 100));
  expect(await peer.call(PIN, PEER_CATALOG, {})).toMatchObject(answered);
  peer.close();
});

it("the Bots' history verb on the real order: registered when the table arrives, it answers for a chat here; an attached chat of the other Computer is asked through the link", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-peer-wiring-history-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({}, { get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args) }) as AsyncPersistence;
  let hold: Promise<void> | undefined;
  const said: string[] = [];
  const adapter: Adapter = async (c) => {
    said.push(c.text);
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.conversationId}`);
    emitter.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
    emitter.start("answer", "assistant", "Answer", "answer about " + c.text.split("\n")[0]);
    emitter.complete("answer");
    await hold;
  };
  // The engine first, with no road: as server.ts builds it.
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: root, maxRuns: 2, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const data = join(root, "data");
  await mkdir(computersDir(data), { recursive: true, mode: 0o700 });
  await saveComputer(computersDir(data), { name: "Mac mini", pin: PIN, identity: join(data, "connect", "identity"), remote: { host: "127.0.0.1", port: 1 } });
  let started = 0;
  // Then the road, by its one entry.
  const road = wireRoad(engine, { dataDir: data, wire: 4, connectBundle: "unused", runDir: root, startLink: async () => (started++, Promise.reject(new Error("not in this test"))) });
  cleanup.push(async () => road.link.close());
  expect(road.table.served()).toContain(PEER_HISTORY_VERB);
  // The owning side: a chat here, read by the other Computer with its masking always on.
  const here = (await engine.request({ method: "conversation.create", title: "Qui", cwd: root, provider: "codex" })) as Conversation;
  await engine.request({ method: "run.start", conversationId: here.id, text: "MARCATORE-CABLAGGIO AKIA1234567890ABCDEF" });
  await engine.runs.get(here.id)?.done;
  await engine.flush();
  const read = { chat: here.id, action: "show", after: 0, offset: 0, limit: 10, dialog: true, oldest: false, match: "all" };
  const answer = await road.table.call({ verb: PEER_HISTORY_VERB, callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5d", body: read }, { pin: PIN, name: "Mac mini" });
  expect(answer.ok).toBe(true);
  expect(JSON.stringify(answer)).toContain("MARCATORE-CABLAGGIO");
  expect(JSON.stringify(answer)).toContain("[REDACTED_AWS_KEY]");
  expect(await road.table.call({ verb: PEER_HISTORY_VERB, callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5e", body: { ...read, all: true } }, { pin: PIN, name: "Mac mini" })).toMatchObject({ ok: false, refusal: { code: "fields" } });
  // The asking side: a chat of the mini attached here (a Computer paired by the road's `computers`), read through the link.
  const reader = (await engine.request({ method: "conversation.create", title: "Lettore", cwd: root, provider: "codex" })) as Conversation;
  const ref = { id: "chat-del-mini", title: "Sul mini", computer: { pin: PIN, name: "Mac mini" } };
  let release = () => {};
  hold = new Promise<void>((resolve) => (release = resolve));
  await engine.request({ method: "run.start", conversationId: reader.id, text: "leggi", chats: [ref] });
  for (let i = 0; i < 200 && !engine.runs.get(reader.id)?.nativeId; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const run = engine.runs.get(reader.id)!;
  try {
    expect(said.at(-1)).toContain(`--chat ${PIN}/chat/chat-del-mini`);
    const before = started;
    const refused = await engine.request({ method: "history", conversationId: reader.id, action: "show", chat: `${PIN}/chat/chat-del-mini` }, run.id).then(
      () => "",
      (e: Error) => e.message,
    );
    // Asked of the link (it tried to start: no process here), and said as the road answered: unreachable.
    expect(started).toBeGreaterThan(before);
    expect(refused).toMatch(/Mac mini non è raggiungibile ora/);
  } finally {
    hold = undefined;
    release();
    await run.done;
    await engine.flush();
  }
});

it("the link's own lines reach this core's log, bounded: each cut at 300 characters, at most 60 a minute, only those said.ts made (the rest counted, never shown); the link ends with the core", async () => {
  const { root } = await engineAlone();
  const { writeFile } = await import("node:fs/promises");
  // A stand-in for connect.mjs `link`: its socket, its ready line, 70 lines on stderr, alive until its stdin ends.
  const stub = join(root, "link-stub.mjs");
  await writeFile(
    stub,
    `import { createServer } from "node:net";
const socket = process.argv[process.argv.indexOf("--socket") + 1];
import("node:fs").then((fs) => fs.writeFileSync(${JSON.stringify(join(root, "socket-path"))}, socket));
createServer((s) => s.on("error", () => {})).listen(socket, () => {
  process.stdout.write("connect-link " + JSON.stringify({ token: "a".repeat(64) }) + "\\n");
  for (let i = 0; i < 70; i++) process.stderr.write("link: line " + i + " " + "x".repeat(400) + "\\n");
  // Words the link did not make with said.ts (a library's, a stack): never shown, counted.
  for (let i = 0; i < 3; i++) process.stderr.write("Error: connect ECONNREFUSED 10.1.2.3:443 (wss://relay.example.invalid)\\n");
});
process.stdin.resume();
process.stdin.once("end", () => process.exit(0));
`,
  );
  const lines: string[] = [];
  const peer = new PeerLink({ dataDir: root, connectBundle: stub, runDir: root, paired: async () => true, node: process.execPath, log: (line) => void lines.push(line) });
  cleanup.push(async () => peer.close());
  peer.keep([PIN]);
  const deadline = Date.now() + 8000;
  while (lines.length < 60 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 300));
  expect(lines).toHaveLength(60);
  expect(lines.every((line) => line.startsWith("peer link: link: line ") && line.length <= "peer link: ".length + 300)).toBe(true);
  peer.close();
  const ended = Date.now() + 5000;
  while (!lines.some((line) => /lines of its own not shown/.test(line)) && Date.now() < ended) await new Promise((r) => setTimeout(r, 20));
  expect(lines).toContain("peer link: 10 more lines left out");
  expect(lines).toContain("peer link: 3 lines of its own not shown (not made by said.ts)");
  expect(lines.some((line) => /10\.1\.2\.3|relay\.example/.test(line))).toBe(false);
  // F8: the socket's folder was made for this start, in this user's temporary folder, and went with the link.
  const { existsSync, readFileSync } = await import("node:fs");
  const place = readFileSync(join(root, "socket-path"), "utf8");
  expect(place.startsWith(join(tmpdir(), LINK_SOCKET_FOLDER))).toBe(true);
  expect(existsSync(join(place, ".."))).toBe(false);
});
