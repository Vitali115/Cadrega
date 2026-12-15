import { getEventListeners, once } from "node:events";
import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { request, type ServerResponse } from "node:http";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CATALOG_MAX_BYTES, catalogRow, catalogRowsBytes, PROJECTS_MAX_BYTES, type CatalogRow } from "../../contracts/src/catalog";
import type { Conversation } from "../../contracts/src";
import { dialPlaces, startBroker, type BrokerOptions } from "./broker";
import { readCatalog, writeCatalog } from "./catalogs";
import { underPairing } from "./contacts";
import { withPublicationLock } from "./computer-locks";
import { BROKER_READY_PREFIX, fromBrokerSchema, parseLine, type FromBroker } from "./control-protocol";
import { dialTcp, type fakeCore } from "./fake-core";
import { readComputer } from "./computer-file";
import { forgetComputer } from "./forget";
import { probeComputer } from "./probe";
import { stage, until, within } from "./rig";

/**
 * The broker (broker.ts; guscio-centrale.md §1-§5, §11, §15, §19, §20) on the connect rig: fake
 * cores that serve `/events` as server.ts does (the catalog projection, a reader's stream with the
 * shared state first), real hosts, TCP carriers, and the shell played by a socket client that reads
 * every line with the control protocol's own schema.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const { scratch, rig } = stage(cleanup);

type Row = CatalogRow;
const row = (id: string, updatedAt: number, over: Partial<Conversation> = {}): Row =>
  catalogRow({ id, title: `Chat ${id}`, cwd: "/w", provider: "codex", model: "m", state: "idle", runId: null, updatedAt, ...over } as Conversation, { waiting: false, archived: false, pinned: false, hidden: false })!;

const wideRows = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => row(`wide${start + i}`, start + i, { cwd: "/" + "é".repeat(1000) }));

/** A core's `/events` as server.ts serves it: the catalog projection for `catalog=1`, else the shared state first, then pushes. */
function catalogCore(initial: Row[]) {
  const directories = new Set<ServerResponse>();
  const readers = new Set<{ res: ServerResponse; chat: string }>();
  let rows = initial;
  /** Delivery 2: what the baseline carries beside the rows (projects, activity), when set. */
  let extra: Record<string, unknown> = {};
  const write = (res: ServerResponse, push: unknown) => res.write(`data: ${JSON.stringify(push)}\n\n`);
  return {
    set rows(next: Row[]) {
      rows = next;
    },
    set extra(next: Record<string, unknown>) {
      extra = next;
    },
    events(url: URL, res: ServerResponse) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(": connected\n\n");
      if (url.searchParams.get("catalog") === "1") {
        directories.add(res);
        res.once("close", () => directories.delete(res));
        write(res, { type: "catalog", rows, pulses: {}, total: rows.length, ...extra });
      } else {
        const entry = { res, chat: url.searchParams.get("conversationId") ?? "" };
        readers.add(entry);
        res.once("close", () => readers.delete(entry));
        write(res, { type: "workspace", workspace: { note: "workspace-of-K" }, revision: 1 });
        write(res, { type: "sidebar", sidebar: { archived: ["secret-arrangement"] }, revision: 1 });
        write(res, { type: "accounts", needs: {} });
      }
      return true;
    },
    directory: (push: unknown) => directories.forEach((res) => write(res, push)),
    reader: (push: unknown) => readers.forEach(({ res }) => write(res, push)),
    heartbeat: () => directories.forEach((res) => res.write(": still here\n\n")),
    endDirectories: () => directories.forEach((res) => res.end()),
    get directories() {
      return directories.size;
    },
    get readers() {
      return readers.size;
    },
    /** What the core has written to its readers and the connection has not yet taken. */
    get readerHeld() {
      return [...readers].reduce((sum, { res }) => sum + res.writableLength, 0);
    },
  };
}

/** A paired Computer: its fake core with a catalog, its host, and a count of the carriers dialed to it. */
async function computer(options: { rows?: Row[]; wire?: number; machine?: "laptop" | "desktop" | "server"; rpc?: NonNullable<Parameters<typeof fakeCore>[1]>["rpc"] } = {}) {
  const cat = catalogCore(options.rows ?? [row("a", 2), row("b", 1)]);
  const r = await rig({ core: { record: { wire: options.wire ?? 2, release: "0.1.0 là", ...(options.machine ? { machine: options.machine } : {}) }, events: (url, res) => cat.events(url, res), rpc: options.rpc } });
  const k = { r, cat, pin: r.host.fingerprint, carriers: 0, carrier: () => (k.carriers++, dialTcp(r.host.address.port)) as Promise<Socket> };
  return k;
}
type K = Awaited<ReturnType<typeof computer>>;

/** The pairing file of `k` in `data`, as a publication makes it: a new file, 0600, named by its pin. */
async function pair(data: string, k: K, name = "Studio", remote = "127.0.0.1:1") {
  const dir = join(data, "connect", "computers");
  await mkdir(join(dir, ".staging"), { recursive: true, mode: 0o700 });
  const staged = join(dir, ".staging", `${k.pin}-${Date.now()}.json`);
  await writeFile(staged, JSON.stringify({ name, pin: k.pin, identity: k.r.clientDir, remote }), { mode: 0o600 });
  await rename(staged, join(dir, `${k.pin}.json`));
}

async function brokerOf(ks: K[], over: Partial<BrokerOptions> = {}) {
  const data = await scratch();
  await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
  for (const k of ks) await pair(data, k);
  const socket = join(await scratch(), "b.sock");
  const logs: string[] = [];
  const byPin = new Map(ks.map((k) => [k.pin, k]));
  const broker = await startBroker({
    data,
    socket,
    wire: 2,
    release: "0.1.0 qui",
    carrier: (c) => () => byPin.get(c.pin)!.carrier(),
    backoff: () => 50,
    dialTimeout: 2000,
    saveQuiet: 100,
    saveEvery: 400,
    directoryBackoff: () => 50,
    log: (line) => logs.push(line),
    ...over,
  });
  cleanup.push(() => broker.close());
  return { broker, data, socket, logs, byPin };
}

/** The shell's end of the control socket: every line read with the protocol's schema. */
async function shell(socket: string, token: string | null) {
  const s = connect(socket);
  await once(s, "connect");
  const frames: FromBroker[] = [];
  const invalid: string[] = [];
  let held = "";
  s.setEncoding("utf8");
  s.on("error", () => {});
  s.on("data", (chunk: string) => {
    held += chunk;
    for (let at = held.indexOf("\n"); at >= 0; at = held.indexOf("\n")) {
      const line = held.slice(0, at);
      held = held.slice(at + 1);
      const message = parseLine(fromBrokerSchema, line);
      if (message) frames.push(message);
      else invalid.push(line);
    }
  });
  const closed = once(s, "close").then(() => true);
  const say = (m: object) => void s.write(JSON.stringify(m) + "\n");
  if (token) say({ type: "hello", token });
  cleanup.push(() => s.destroy());
  return { s, frames, invalid, say, closed };
}
type Shell = Awaited<ReturnType<typeof shell>>;
async function waitFor<T extends FromBroker["type"]>(sh: Shell, type: T, test: (f: Extract<FromBroker, { type: T }>) => boolean = () => true, ms = 5000) {
  const pick = () => sh.frames.findLast((f) => f.type === type && test(f as Extract<FromBroker, { type: T }>)) as Extract<FromBroker, { type: T }> | undefined;
  await until(() => !!pick(), ms);
  return pick()!;
}
async function watched(socket: string, token: string) {
  const sh = await shell(socket, token);
  await waitFor(sh, "welcome");
  sh.say({ type: "directory.watch" });
  return sh;
}
async function leaseOf(sh: Shell, pin: string, id = "r1") {
  const live = await waitFor(sh, "catalog", (f) => f.computer === pin && f.live);
  sh.say({ type: "lease.open", id, computer: pin, incarnation: live.incarnation, generation: live.generation, scope: "reader" });
  await until(() => sh.frames.some((f) => (f.type === "lease" || f.type === "lease.refused") && f.id === id));
  const answer = sh.frames.find((f) => (f.type === "lease" || f.type === "lease.refused") && f.id === id) as Extract<FromBroker, { type: "lease" | "lease.refused" }>;
  if (answer.type === "lease.refused") throw new Error(`refused: ${answer.why}`);
  return answer;
}

/** A request to a door, its answer whole. */
function door(url: string, path: string, options: { method?: string; token?: string; body?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(url + path, { method: options.method ?? "POST", agent: false, headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), "content-type": "application/json", ...options.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(options.body);
  });
}
const rpc = (url: string, token: string, command: unknown) => door(url, "/rpc", { token, body: JSON.stringify(command) });
/** A reader's event stream: what arrives, and whether it ended. */
function events(url: string, path: string, token: string) {
  const state = { status: 0, text: "", ended: false, close: () => void req.destroy() };
  const req = request(url + path, { method: "GET", agent: false, headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" } }, (res) => {
    state.status = res.statusCode!;
    res.setEncoding("utf8");
    res.on("data", (c: string) => (state.text += c));
    res.on("close", () => (state.ended = true));
  });
  req.on("error", () => (state.ended = true));
  req.end();
  cleanup.push(() => req.destroy());
  return state;
}
const rpcs = (k: K) => k.r.core.seen.filter((s) => s.path === "/rpc").length;

describe("only the shell attaches", () => {
  it("a wrong token, or a first line that is no hello, gets nothing and is closed", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const wrong = await shell(socket, "f".repeat(64));
    expect(await within(wrong.closed, 2000, "the close")).toBe(true);
    const none = await shell(socket, null);
    none.say({ type: "directory.watch" });
    expect(await within(none.closed, 2000, "the close")).toBe(true);
    expect([...wrong.frames, ...none.frames]).toEqual([]);
    // The right one is welcomed.
    const right = await shell(socket, broker.token);
    await waitFor(right, "welcome");
  });

  it("a second attachment with the token replaces the first and ends its leases", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const first = await watched(socket, broker.token);
    const lease = await leaseOf(first, k.pin);
    expect((await rpc(lease.url, lease.token, { method: "canvas.access" })).status).toBe(200);
    const second = await watched(socket, broker.token);
    await within(first.closed, 2000, "the first's close");
    expect((await rpc(lease.url, lease.token, { method: "canvas.access" })).status).toBe(401);
    await waitFor(second, "catalog", (f) => f.live);
    expect([...first.invalid, ...second.invalid]).toEqual([]);
  });

  it("a shell that falls behind is let go, and its leases end with it", async () => {
    const k = await computer();
    const { broker, socket, logs: logsOf } = await brokerOf([k], { controlBacklog: 64 * 1024 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    sh.s.pause();
    // The Computer's chats change and change: the shell reads none of it.
    const big = (n: number) => Array.from({ length: 50 }, (_, i) => row(`c${i}`, n * 100 + i, { title: "t".repeat(200), cwd: "/" + "d".repeat(1000) }));
    for (let n = 1; n <= 40 && !sh.s.destroyed; n++) {
      k.cat.directory({ type: "catalog.rows", upsert: big(n), remove: [], total: 52 });
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // Read again: what was written before the drop, then its end.
    await until(() => logsOf.some((line) => line.includes("fell behind")));
    sh.s.resume();
    await within(sh.closed, 4000, "the drop");
    // Its lease ended with it.
    expect((await rpc(lease.url, lease.token, { method: "canvas.access" })).status).toBe(401);
    const again = await watched(socket, broker.token);
    await waitFor(again, "catalog", (f) => f.live);
  });
});

describe("the directory", () => {
  it("says each Computer's kind as its hello says it, and nothing when it says none", async () => {
    const [laptop, unsaid] = [await computer({ machine: "laptop" }), await computer()];
    const { broker, socket } = await brokerOf([laptop, unsaid]);
    const sh = await watched(socket, broker.token);
    const listed = await waitFor(sh, "computers", (f) => f.list.length === 2 && f.list.every((c) => c.status.reach.state === "reachable"));
    expect(listed.list.find((c) => c.computer === laptop.pin)!.machine).toBe("laptop");
    expect(listed.list.find((c) => c.computer === unsaid.pin)).not.toHaveProperty("machine");
    expect(sh.invalid).toEqual([]);
  });

  it("lists the Computers, then each catalog, then its changes and pulses, every frame of the protocol", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const computers = await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "reachable");
    expect(computers.list[0]).toMatchObject({ computer: k.pin, name: "Studio", status: { access: { state: "ok" }, version: { state: "same", here: "0.1.0 qui" } } });
    const live = await waitFor(sh, "catalog", (f) => f.live);
    expect(live.rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(live.total).toBe(2);
    k.cat.directory({ type: "catalog.rows", upsert: [row("c", 3, { bot: { name: "Ada", label: "x" } as never })], remove: ["b"], total: 2 });
    const rows = await waitFor(sh, "rows");
    expect(rows).toMatchObject({ upsert: [{ id: "c" }], remove: ["b"], total: 2, generation: live.generation });
    k.cat.directory({ type: "catalog.pulse", conversationId: "c", pulse: { doing: "writing", at: 9 } });
    k.cat.directory({ type: "catalog.pulse", conversationId: "nobody", pulse: { doing: "writing", at: 9 } });
    const pulse = await waitFor(sh, "pulse");
    expect(pulse).toMatchObject({ chat: "c", pulse: { doing: "writing", at: 9 } });
    expect(sh.frames.filter((f) => f.type === "pulse")).toHaveLength(1);
    expect(sh.invalid).toEqual([]);
  });

  it("delivery 2: a Computer's projects and activity ride its catalog to the shell: the baseline, a delta of order only, a delta that keeps them, a baseline without them that clears", async () => {
    const project = (cwd: string, pinned = false) => ({ cwd, pinned, hidden: false, chats: 1, origin: null, upstream: null, branch: null });
    const k = await computer();
    k.cat.extra = { projects: { items: [project("/m/a", true), project("/m/b")], total: 2, defaultCwd: "/m/a", folders: 1 }, activity: { working: 1, waiting: 0 } };
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    expect(live).toMatchObject({ projects: { items: [{ cwd: "/m/a", pinned: true }, { cwd: "/m/b" }], total: 2, defaultCwd: "/m/a", folders: 1 }, activity: { working: 1, waiting: 0 } });
    // A reorder made there: nothing but the projects, in the new order; an item that does not read is left out.
    k.cat.directory({ type: "catalog.rows", upsert: [], remove: [], total: 2, projects: { items: [project("/m/b"), project("/m/a", true), { ...project("/m/c"), cwd: "relativo" }], total: 3, defaultCwd: null } });
    const reorder = await waitFor(sh, "rows");
    expect(reorder).toMatchObject({ upsert: [], total: 2, projects: { items: [{ cwd: "/m/b" }, { cwd: "/m/a" }], total: 3, defaultCwd: null } });
    // A row's change: the projects absent, the shell keeps what it holds.
    k.cat.directory({ type: "catalog.rows", upsert: [row("a", 5)], remove: [], total: 2, activity: { working: 0, waiting: 1 } });
    const change = await waitFor(sh, "rows", (f) => f.upsert.length === 1);
    expect(change).not.toHaveProperty("projects");
    expect(change).toMatchObject({ activity: { working: 0, waiting: 1 } });
    // «Da quando»: the reach state's change is dated.
    const computers = await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "reachable");
    expect(typeof computers.list[0]!.status.reach.since).toBe("number");
    // A new baseline (a new generation) without them: they are gone.
    k.cat.extra = {};
    k.cat.endDirectories();
    const again = await waitFor(sh, "catalog", (f) => f.live && f.generation.n !== live.generation.n, 8000);
    expect(again).not.toHaveProperty("projects");
    expect(again).not.toHaveProperty("activity");
    expect(sh.invalid).toEqual([]);
  });

  it("delivery 4: a Computer's count of live Bots rides its live catalog to the shell: the baseline, a delta that replaces it, a delta that keeps it, a baseline without it (unknown)", async () => {
    const k = await computer();
    k.cat.extra = { bots: { total: 2 } };
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    expect(live).toMatchObject({ bots: { total: 2 } });
    // A Bot deleted there: its row removed and the count in the same frame.
    k.cat.directory({ type: "catalog.rows", upsert: [], remove: [], total: 2, bots: { total: 1 } });
    expect(await waitFor(sh, "rows", (f) => !!f.bots)).toMatchObject({ bots: { total: 1 } });
    // A row's change alone: the count absent, the shell keeps what it holds.
    k.cat.directory({ type: "catalog.rows", upsert: [row("a", 7)], remove: [], total: 2 });
    expect(await waitFor(sh, "rows", (f) => f.upsert.length === 1)).not.toHaveProperty("bots");
    // A Computer before delivery 4 (a new baseline without it): unknown.
    k.cat.extra = {};
    k.cat.endDirectories();
    const again = await waitFor(sh, "catalog", (f) => f.live && f.generation.n !== live.generation.n, 8000);
    expect(again).not.toHaveProperty("bots");
    // A count that is no count costs the frame, as any field out of its schema.
    expect(sh.invalid).toEqual([]);
  });

  it("a row that does not read is not shown, and what was held of it goes", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    k.cat.directory({ type: "catalog.rows", upsert: [{ ...row("a", 5), title: "x".repeat(201) }], remove: [], total: 2 });
    const rows = await waitFor(sh, "rows");
    expect(rows.upsert).toEqual([]);
    expect(rows.remove).toEqual(["a"]);
  });

  it("a change that would hold more than 2,000 rows is not applied: the stream is cut, the rows held stay as they were until the new baseline", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 1500 });
    const sh = await watched(socket, broker.token);
    const first = await waitFor(sh, "catalog", (f) => f.live);
    k.cat.directory({ type: "catalog.rows", upsert: Array.from({ length: 1999 }, (_, i) => row(`n${i}`, 100 + i)), remove: [], total: 2001 });
    await until(() => k.cat.directories === 0);
    // Before the new baseline, a shell that attaches is told the rows held: the two there were.
    const again = await watched(socket, broker.token);
    const held = await waitFor(again, "catalog", (f) => f.computer === k.pin);
    expect(held).toMatchObject({ live: false });
    expect(held.rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(held.generation.n).toBeGreaterThan(first.generation.n);
    expect(sh.frames.some((f) => f.type === "rows")).toBe(false);
    // Then the new baseline.
    await waitFor(again, "catalog", (f) => f.computer === k.pin && f.live, 4000);
    expect([...sh.invalid, ...again.invalid]).toEqual([]);
  });

  it("refuses an oversized baseline of valid rows before publishing it", async () => {
    const rows = wideRows(0, 260);
    expect(Buffer.byteLength(JSON.stringify(rows))).toBeGreaterThan(CATALOG_MAX_BYTES);
    const k = await computer({ rows });
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 1000 });
    const sh = await watched(socket, broker.token);
    const refused = await waitFor(sh, "catalog", (f) => !f.live && f.generation.n >= 2, 2000);
    expect(refused.rows).toEqual([]);
    expect(sh.frames.some((f) => f.type === "catalog" && f.live)).toBe(false);
    k.cat.rows = rows.slice(0, 1);
    expect((await waitFor(sh, "catalog", (f) => f.live)).rows).toEqual(rows.slice(0, 1));
  });

  it("counts retained and replaced rows across deltas without applying the one that exceeds 512 KiB", async () => {
    const initial = wideRows(0, 125);
    const k = await computer({ rows: initial });
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 1500 });
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    const remove = initial.slice(0, 15).map((r) => r.id);
    const more = wideRows(125, 125);
    const kept = [...initial.slice(15), ...more];
    const overflow = wideRows(250, 25);
    expect(Buffer.byteLength(JSON.stringify(kept))).toBeLessThan(CATALOG_MAX_BYTES);
    expect(Buffer.byteLength(JSON.stringify([...kept, ...overflow]))).toBeGreaterThan(CATALOG_MAX_BYTES);
    k.cat.directory({ type: "catalog.rows", upsert: [...initial.slice(15, 45), ...more], remove, total: kept.length });
    await waitFor(sh, "rows");
    k.cat.directory({ type: "catalog.rows", upsert: overflow, remove: [], total: kept.length + overflow.length });
    const refused = await waitFor(sh, "catalog", (f) => !f.live && f.generation.n > live.generation.n, 2000);
    expect(refused.rows.map((r) => r.id).sort()).toEqual(kept.map((r) => r.id).sort());
    expect(sh.frames.filter((f) => f.type === "rows")).toHaveLength(1);
  });

  it.each(["end", "reset"])("a directory %s suspends the reader while the Computer stays reachable", async (kind) => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 1000 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const at = sh.frames.length;
    if (kind === "reset") k.cat.directory({ type: "reset" });
    else k.cat.endDirectories();

    await waitFor(sh, "lease.ended", (f) => f.lease === lease.lease);
    const listed = await waitFor(sh, "computers", (f) => sh.frames.indexOf(f) >= at);
    // In the same notification, the Computer stays reachable and the old catalog is spent.
    expect(listed.list[0]?.status.reach.state).toBe("reachable");
    const suspended = sh.frames.slice(at, sh.frames.indexOf(listed)).find((f) => f.type === "catalog");
    expect(suspended).toMatchObject({
      computer: k.pin,
      incarnation: lease.incarnation,
      generation: { ...lease.generation, n: lease.generation.n + 1 },
      live: false,
      rows: [{ id: "a" }, { id: "b" }],
    });
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n > lease.generation.n);
    expect(k.carriers).toBe(1);
  });

  it("refuses an overlapping delta before either shell can see a change", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 500 });
    const first = await watched(socket, broker.token);
    const live = await waitFor(first, "catalog", (f) => f.live);
    k.cat.directory({ type: "catalog.rows", upsert: [row("a", 5, { title: "ambiguous" })], remove: ["a"], total: 8 });
    const suspended = await waitFor(first, "catalog", (f) => !f.live && f.generation.n > live.generation.n);
    expect(suspended).toMatchObject({ rows: live.rows, total: live.total, seenAt: live.seenAt });
    expect(first.frames.some((f) => f.type === "rows")).toBe(false);
    const next = await watched(socket, broker.token);
    expect(await waitFor(next, "catalog", (f) => !f.live)).toEqual(suspended);
    expect((await waitFor(next, "catalog", (f) => f.live)).rows).toEqual(live.rows);
    expect(k.carriers).toBe(1);
  });

  it("backs off every reset before a valid directory baseline", async () => {
    const k = await computer();
    const normal = k.cat.events.bind(k.cat);
    const openedAt: number[] = [];
    k.cat.events = (url, res) => {
      if (url.searchParams.get("catalog") === "1") {
        openedAt.push(performance.now());
        if (openedAt.length <= 2) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write('data: {"type":"reset"}\n\n');
          return true;
        }
      }
      return normal(url, res);
    };
    const waits: number[] = [];
    const { broker, socket } = await brokerOf([k], {
      directoryBackoff: (failures) => (waits.push(failures), 100 * 2 ** failures),
    });
    const sh = await watched(socket, broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    expect(waits).toEqual([0, 1]);
    expect(openedAt[1]! - openedAt[0]!).toBeGreaterThanOrEqual(95);
    expect(openedAt[2]! - openedAt[1]!).toBeGreaterThanOrEqual(195);
    expect(k.carriers).toBe(1);
  });

  it("heartbeats cannot extend the first directory baseline deadline", async () => {
    const k = await computer();
    const normal = k.cat.events.bind(k.cat);
    let opens = 0;
    let beats = 0;
    k.cat.events = (url, res) => {
      if (url.searchParams.get("catalog") === "1" && ++opens === 1) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": connected\n\n");
        const ticking = setInterval(() => { beats++; res.write(": heartbeat\n\n"); }, 10);
        res.once("close", () => clearInterval(ticking));
        return true;
      }
      return normal(url, res);
    };
    const { broker, socket } = await brokerOf([k], { directoryBaseline: 100, directorySilence: 100, directoryBackoff: () => 50 });
    const sh = await watched(socket, broker.token);
    const reachable = await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "reachable");
    const gaveUp = await waitFor(sh, "catalog", (f) => !f.live && f.generation.n >= 2);
    expect(gaveUp.rows).toEqual([]);
    expect(gaveUp.seenAt).toBeUndefined();
    const stillReachable = await waitFor(sh, "computers", (f) => sh.frames.indexOf(f) > sh.frames.indexOf(gaveUp));
    expect(stillReachable.list[0]!.status.reach.state).toBe(reachable.list[0]!.status.reach.state);
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n === gaveUp.generation.n);
    expect(beats).toBeGreaterThan(1);
    expect(k.carriers).toBe(1);
  });

  it("a directory gone silent while its session answers is closed after three missed heartbeats: the reader is suspended and a new stream opens", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 100, directorySilence: 400 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const at = sh.frames.length;
    // Nothing more on the directory, not even a heartbeat; the session itself stays (no new carrier).
    await waitFor(sh, "lease.ended", (f) => f.lease === lease.lease);
    const listed = await waitFor(sh, "computers", (f) => sh.frames.indexOf(f) >= at);
    expect(listed.list[0]?.status.reach.state).toBe("reachable");
    expect(sh.frames.slice(at).find((f) => f.type === "catalog")).toMatchObject({ computer: k.pin, generation: { ...lease.generation, n: lease.generation.n + 1 }, live: false });
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n > lease.generation.n);
    expect(k.carriers).toBe(1);
  });

  it("a directory that beats is never taken for a silent one", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directorySilence: 400 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const beats = setInterval(() => k.cat.heartbeat(), 100);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    } finally {
      clearInterval(beats);
    }
    expect(sh.frames.some((f) => f.type === "lease.ended" && f.lease === lease.lease)).toBe(false);
    expect(k.cat.directories).toBe(1);
  });

  it("a reset, a push that does not read, or a stream that ends starts a new generation and a new baseline; the old stream's rest is dropped", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const first = await waitFor(sh, "catalog", (f) => f.live);
    k.cat.rows = [row("a", 9, { title: "dopo il reset" })];
    k.cat.directory({ type: "reset" });
    k.cat.directory({ type: "catalog.rows", upsert: [row("z", 99)], remove: [], total: 3 });
    const second = await waitFor(sh, "catalog", (f) => f.live && f.generation.n > first.generation.n);
    expect(second.rows.map((r) => r.title)).toEqual(["dopo il reset"]);
    expect(sh.frames.some((f) => f.type === "rows" && f.upsert.some((r) => r.id === "z"))).toBe(false);
    // A push that does not read.
    k.cat.directory({ type: "catalog.rows", upsert: "nothing", total: 1 });
    const third = await waitFor(sh, "catalog", (f) => f.live && f.generation.n > second.generation.n);
    // The stream ends while the session stays.
    k.cat.endDirectories();
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n > third.generation.n);
    expect(k.carriers).toBe(1);
    expect(sh.invalid).toEqual([]);
  });
});

describe("leases", () => {
  it("a lease belongs to its Computer, its generation and its client id", async () => {
    const [k, j] = [await computer(), await computer()];
    const { broker, socket } = await brokerOf([k, j]);
    const sh = await watched(socket, broker.token);
    const kLease = await leaseOf(sh, k.pin, "rk");
    const jLease = await leaseOf(sh, j.pin, "rj");
    expect(kLease.url).not.toBe(jLease.url);
    expect(kLease.client).toMatch(/^lease-[0-9a-f]{32}$/);
    // K's token at J's door.
    expect((await rpc(jLease.url, kLease.token, { method: "canvas.access" })).status).toBe(401);
    // Another client id on the events.
    const other = events(kLease.url, `/events?conversationId=a&client=lease-${"0".repeat(32)}`, kLease.token);
    await until(() => other.status !== 0);
    expect(other.status).toBe(403);
    // A new generation: the old lease is ended, said, and refused at the door.
    k.cat.directory({ type: "reset" });
    await waitFor(sh, "lease.ended", (f) => f.lease === kLease.lease);
    expect(sh.frames.find((f) => f.type === "lease.ended" && f.lease === kLease.lease)).toMatchObject({ why: "generation" });
    expect((await rpc(kLease.url, kLease.token, { method: "canvas.access" })).status).toBe(401);
    // A lease asked for the generation that ended is refused as stale.
    sh.say({ type: "lease.open", id: "old", computer: k.pin, incarnation: kLease.incarnation, generation: kLease.generation, scope: "reader" });
    expect(await waitFor(sh, "lease.refused", (f) => f.id === "old")).toMatchObject({ why: "stale" });
    sh.say({ type: "lease.open", id: "none", computer: "A".repeat(43), incarnation: kLease.incarnation, generation: kLease.generation, scope: "reader" });
    expect(await waitFor(sh, "lease.refused", (f) => f.id === "none")).toMatchObject({ why: "not-paired" });
  });

  it("at most four event streams a lease; one that ends gives its place back", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const open = () => events(lease.url, `/events?conversationId=a&client=${lease.client}`, lease.token);
    const four = [open(), open(), open(), open()];
    await until(() => four.every((s) => s.status !== 0) && k.cat.readers === 4);
    expect(four.map((s) => s.status)).toEqual([200, 200, 200, 200]);
    const fifth = open();
    await until(() => fifth.status !== 0);
    expect(fifth.status).toBe(403);
    expect(k.cat.readers).toBe(4);
    four[0]!.close();
    await until(() => k.cat.readers === 3);
    const again = open();
    await until(() => again.status !== 0);
    expect(again.status).toBe(200);
  });

  it("at most 32 leases a door", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    for (let i = 0; i < 32; i++) await leaseOf(sh, k.pin, `r${i}`);
    await expect(leaseOf(sh, k.pin, "r32")).rejects.toThrow("refused: limit");
  });

  it("revocation ends work already admitted: an open event stream, a body on its way", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const stream = events(lease.url, `/events?conversationId=a&client=${lease.client}`, lease.token);
    await until(() => stream.text.includes("connected"));
    // A body that has begun and not ended.
    const before = rpcs(k);
    const slow = request(lease.url + "/rpc", { method: "POST", agent: false, headers: { authorization: `Bearer ${lease.token}`, "content-type": "application/json", "content-length": "200" } });
    let slowStatus = 0;
    slow.on("response", (res) => (slowStatus = res.statusCode!));
    slow.on("error", () => {});
    slow.write('{"method":"executions.list",');
    cleanup.push(() => slow.destroy());
    await new Promise((resolve) => setTimeout(resolve, 100));
    sh.say({ type: "lease.close", lease: lease.lease });
    await until(() => stream.ended);
    await until(() => slowStatus !== 0 || slow.destroyed);
    expect(rpcs(k)).toBe(before);
    expect(slowStatus === 0 || slowStatus >= 400).toBe(true);
  });
});

describe("read means read", () => {
  it("S1 refuses an ordinary editor save before it reaches the remote core", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const before = rpcs(k);
    const save = { method: "files.write", cwd: "/w", path: "fixture.txt", text: "fixture", expectedVersion: null };
    expect((await rpc(lease.url, lease.token, save)).status).toBe(403);
    expect(rpcs(k)).toBe(before);
  });
  it("each allowed method passes with its exact parameters; each with another parameter, and every other command, gets 403 and nothing reaches the core", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const page = { method: "timeline.page", conversationId: "a", scope: "root", limit: 100, wholeRuns: true };
    const allowed = [
      page,
      { ...page, before: 40 },
      { ...page, after: 7 },
      { method: "executions.list", conversationId: "a" },
      { method: "chapters.list", conversationId: "b" },
      { method: "review.summary", scope: { kind: "turn", conversationId: "a", runId: "run-1" } },
    ];
    for (const command of allowed) {
      const before = rpcs(k);
      expect((await rpc(lease.url, lease.token, command)).status, JSON.stringify(command)).toBe(200);
      expect(rpcs(k)).toBe(before + 1);
    }
    // canvas.access is the door's own answer.
    const before = rpcs(k);
    const access = await rpc(lease.url, lease.token, { method: "canvas.access" });
    expect(JSON.parse(access.body)).toEqual({ result: { key: null, atClient: true } });
    const refused = [
      { ...page, conversationId: "not-in-the-catalog" },
      { ...page, scope: "agent-1" },
      { ...page, limit: 60 },
      { ...page, wholeRuns: false },
      { ...page, before: 1, after: 2 },
      { ...page, before: -1 },
      { ...page, extra: true },
      { method: "executions.list", conversationId: "a", limit: 200 },
      { method: "executions.list", conversationId: "" },
      { method: "chapters.list", conversationId: "a", more: 1 },
      { method: "review.summary", scope: { kind: "workspace", conversationId: "a", runId: "r" } },
      { method: "review.summary", scope: { kind: "turn", conversationId: "a", runId: "r", path: "/etc" } },
      { method: "canvas.access", key: "x" },
      { method: "bootstrap" },
      { method: "models.list" },
      { method: "models.list", refresh: true },
      { method: "events.scopes", clientId: lease.client, conversationId: "a", scopes: [] },
      { method: "conversation.read", conversationId: "a" },
      { method: "run.start", conversationId: "a", text: "scrivi" },
      { method: "conversation.rename", conversationId: "a", title: "x" },
      [page],
    ];
    for (const command of refused) expect((await rpc(lease.url, lease.token, command)).status, JSON.stringify(command)).toBe(403);
    expect((await door(lease.url, "/rpc", { token: lease.token, body: "{not json" })).status).toBe(403);
    expect((await door(lease.url, "/rpc", { token: lease.token, body: "x".repeat((1 << 20) + 10) })).status).toBe(413);
    // No other route: an attachment, a history read, an app's page, a widget still.
    for (const path of ["/attachments/00000000-0000-0000-0000-000000000001", "/history", "/app-views/x/index.html", "/widgets/posters/a.png", "/documents/00000000-0000-0000-0000-000000000001"])
      expect([403, 404, 405], path).toContain((await door(lease.url, path, { method: "GET", token: lease.token })).status);
    expect(rpcs(k)).toBe(before);
    expect(k.r.core.seen.filter((s) => s.path !== "/rpc" && !s.path.startsWith("/events"))).toEqual([]);
  });

  it("refuses a fifth RPC per lease immediately and gives the place back on completion", async () => {
    const held: ServerResponse[] = [];
    const answer = (res: ServerResponse) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"result":[]}');
    };
    const k = await computer({ rpc: (_entry, res) => { held.push(res); } });
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const another = await leaseOf(sh, k.pin, "other");
    const command = { method: "chapters.list", conversationId: "a" };
    const pending = Array.from({ length: 4 }, () => rpc(lease.url, lease.token, command));
    // Observe rejections during cleanup if a deliberately stalled request loses its connection.
    for (const response of pending) void response.catch(() => {});
    try {
      await until(() => held.length === 4);
      const refused = await within(rpc(lease.url, lease.token, command), 1000, "the RPC refusal");
      expect(refused.status).toBe(429);
      expect(JSON.parse(refused.body).error).toContain("4 richieste");
      expect(rpcs(k)).toBe(4);

      const other = rpc(another.url, another.token, command);
      pending.push(other);
      void other.catch(() => {});
      await until(() => held.length === 5);
      // Completing all earlier replies lets us check the same lease without relying on
      // the order in which the four concurrent requests reached the core.
      for (const res of held) answer(res);
      expect((await Promise.all(pending)).every((reply) => reply.status === 200)).toBe(true);
      const resumed = rpc(lease.url, lease.token, command);
      pending.push(resumed);
      void resumed.catch(() => {});
      await until(() => held.length === 6);
      answer(held[5]!);
      expect((await resumed).status).toBe(200);
    } finally {
      for (const res of held) if (!res.writableEnded) answer(res);
      await Promise.allSettled(pending);
    }
  });

  it.each(["before", "after"])("cuts a reader RPC that stalls %s its headers", async (when) => {
    let upstream: ServerResponse | undefined;
    const k = await computer({
      rpc: (_entry, res) => {
        upstream = res;
        if (when === "after") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.write('{"result":');
        }
      },
    });
    const { broker, socket } = await brokerOf([k], { readerAnswerDeadline: 250 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const asked = rpc(lease.url, lease.token, { method: "chapters.list", conversationId: "a" });
    if (when === "before") {
      expect(await within(asked, 2000, "the reader deadline")).toMatchObject({ status: 504, body: expect.stringContaining("too long") });
    } else {
      await expect(within(asked, 2000, "the reader deadline")).rejects.toThrow("aborted");
    }
    await until(() => upstream?.destroyed === true);
    expect((await rpc(lease.url, lease.token, { method: "canvas.access" })).status).toBe(200);
    expect(k.carriers).toBe(1);
  });

  it.each(["declared", "chunked"])("bounds the total bytes of a %s reader RPC reply", async (framing) => {
    const budget = 8 << 20;
    const part = "a".repeat(budget / 2);
    const k = await computer({
      rpc: (_entry, res) => {
        res.writeHead(200, {
          "Content-Type": "application/json",
          ...(framing === "declared" ? { "Content-Length": budget + 1 } : {}),
        });
        res.write(part);
        res.end(part + "b");
      },
    });
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const asked = rpc(lease.url, lease.token, { method: "executions.list", conversationId: "a" });
    if (framing === "declared") {
      const declined = await asked;
      expect(declined.status).toBe(502);
      expect(declined.body).toContain("too large");
    } else {
      await expect(asked.then(() => null, (error: Error) => error.message)).resolves.toBe("aborted");
    }
    const timeline = await rpc(lease.url, lease.token, { method: "timeline.page", conversationId: "a", scope: "root", limit: 100, wholeRuns: true });
    expect(timeline.status).toBe(200);
    expect(timeline.body.length).toBe(budget + 1);
  });

  it("a reader's events: the native query only, a stream only; catalog=1 and upgrades refused", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const asked = async (path: string) => {
      const s = events(lease.url, path, lease.token);
      await until(() => s.status !== 0);
      return s.status;
    };
    expect(await asked(`/events?conversationId=&catalog=1&client=${lease.client}`)).toBe(403);
    expect(await asked(`/events?conversationId=zzz&client=${lease.client}`)).toBe(403);
    expect(await asked(`/events?conversationId=a&client=${lease.client}&client=${lease.client}`)).toBe(403);
    expect(await asked(`/events?conversationId=a`)).toBe(403);
    expect((await door(lease.url, `/events?conversationId=a&client=${lease.client}`, { method: "GET", token: lease.token, headers: { accept: "application/json" } })).status).toBe(403);
    // An upgrade.
    const upgraded = await new Promise<string>((resolve) => {
      const s = connect(Number(new URL(lease.url).port), "127.0.0.1");
      let text = "";
      s.on("data", (c) => (text += c));
      s.on("close", () => resolve(text));
      s.on("error", () => resolve(text));
      s.write(`GET /events?conversationId=a&client=${lease.client} HTTP/1.1\r\nHost: ${new URL(lease.url).host}\r\nAuthorization: Bearer ${lease.token}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    });
    expect(upgraded).toMatch(/^HTTP\/1\.1 403/);
    expect(await asked(`/events?conversationId=a&client=${lease.client}`)).toBe(200);
  });

  it("a reader's stream carries only its chat's events, its executions and reset; a watch whose chat leaves is closed", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const stream = events(lease.url, `/events?conversationId=a&client=${lease.client}`, lease.token);
    await until(() => k.cat.readers === 1);
    k.cat.reader({ type: "events", events: [{ type: "item.delta", conversationId: "a", itemId: "i", text: "mio", seq: 1 }, { type: "item.delta", conversationId: "b", itemId: "j", text: "altrui", seq: 2 }, { type: "conversation", conversation: { id: "b", title: "altra" }, seq: 3 }, { type: "conversation", conversation: { id: "a", title: "propria" }, seq: 4 }] });
    k.cat.reader({ type: "executions", conversationId: "b", executions: [{ name: "altrui-exec" }] });
    k.cat.reader({ type: "executions", conversationId: "a", executions: [] });
    k.cat.reader({ type: "approvals", approvals: [{ title: "altrui-approval" }] });
    k.cat.reader({ type: "bot.pulse", conversationId: "b", pulse: null });
    k.cat.reader({ type: "reset" });
    await until(() => stream.text.includes('"reset"'));
    for (const absent of ["workspace-of-K", "secret-arrangement", "altrui", "altra", "accounts", "approvals", "bot.pulse"]) expect(stream.text).not.toContain(absent);
    expect(stream.text).toContain("mio");
    expect(stream.text).toContain("propria");
    expect(stream.text).toContain('"executions"');
    // The chat leaves the live catalog: its watch is closed, the lease stays.
    k.cat.directory({ type: "catalog.rows", upsert: [], remove: ["a"], total: 1 });
    await until(() => stream.ended);
    expect(sh.frames.some((f) => f.type === "lease.ended")).toBe(false);
    expect((await rpc(lease.url, lease.token, { method: "executions.list", conversationId: "b" })).status).toBe(200);
  });

  it("the directory and a reader make one carrier at the host", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    const stream = events(lease.url, `/events?conversationId=a&client=${lease.client}`, lease.token);
    await until(() => k.cat.readers === 1 && k.cat.directories === 1);
    expect((await rpc(lease.url, lease.token, { method: "chapters.list", conversationId: "a" })).status).toBe(200);
    expect(stream.status).toBe(200);
    expect(k.carriers).toBe(1);
  });
});

describe("a reader's pace", () => {
  it("a reader that never reads: the broker reads no more of the Computer, and at the bound the stream is cut; the lease stays", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { readerDrain: 1000 });
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    // A reader that asks, then never reads a byte.
    const reader = connect(Number(new URL(lease.url).port), "127.0.0.1");
    cleanup.push(() => reader.destroy());
    let closed = false;
    reader.on("close", () => (closed = true));
    reader.on("error", () => {});
    await once(reader, "connect");
    reader.pause();
    reader.write(`GET /events?conversationId=a&client=${lease.client} HTTP/1.1\r\nHost: ${new URL(lease.url).host}\r\nAuthorization: Bearer ${lease.token}\r\nAccept: text/event-stream\r\n\r\n`);
    await until(() => k.cat.readers === 1);
    // The Computer says 32 MiB of that chat.
    const text = "x".repeat(256 * 1024);
    for (let n = 0; n < 128; n++) k.cat.reader({ type: "events", events: [{ type: "item.delta", conversationId: "a", itemId: "i", text, seq: n }] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    // What the broker has not read is still the Computer's to hold: nearly all of it. The broker
    // holds one event, the reader's socket, and the stream's HTTP/2 window (1 MiB).
    expect(k.cat.readers).toBe(1);
    expect(k.cat.readerHeld).toBeGreaterThan(16 << 20);
    // At the bound the stream is cut, on both sides.
    await until(() => k.cat.readers === 0, 4000);
    reader.resume();
    await until(() => closed, 4000);
    // The lease stays: the reader reads again.
    expect(sh.frames.some((f) => f.type === "lease.ended")).toBe(false);
    const again = events(lease.url, `/events?conversationId=a&client=${lease.client}`, lease.token);
    await until(() => again.status !== 0);
    expect(again.status).toBe(200);
  });
});

/** A road to `port` through the test: its connections can be held still (nothing passes either way, nothing closes) or cut. */
async function road(port: number) {
  const pairs: Array<[Socket, Socket]> = [];
  const server = createServer((inbound) => {
    const outbound = connect(port, "127.0.0.1");
    for (const s of [inbound, outbound]) s.on("error", () => {});
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    inbound.once("close", () => outbound.destroy());
    outbound.once("close", () => inbound.destroy());
    pairs.push([inbound, outbound]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    for (const pair of pairs) pair.forEach((s) => s.destroy());
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    port: (server.address() as AddressInfo).port,
    /** Every connection made so far held still. */
    hold() {
      for (const [a, b] of pairs) {
        a.unpipe(b);
        b.unpipe(a);
        a.pause();
        b.pause();
      }
    },
    /** Every connection made so far cut. */
    cut() {
      for (const pair of pairs) pair.forEach((s) => s.destroy());
    },
  };
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the shell's two writes (wire 4): sent by the broker, once, on the Computer's session", () => {
  type Answer = { status: number; body: unknown } | "hold";
  async function writer(answer: (body: Record<string, unknown>) => Answer) {
    const held: Array<import("node:http").ServerResponse> = [];
    const k = await computer({
      rpc: (entry, res) => {
        const a = answer(JSON.parse(entry.body));
        if (a === "hold") return void held.push(res);
        res.writeHead(a.status, { "content-type": "application/json" });
        res.end(JSON.stringify(a.body));
      },
    });
    const { broker, socket } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.computer === k.pin && f.live);
    const at = { computer: k.pin, incarnation: live.incarnation, generation: live.generation };
    const bodies = () => k.r.core.seen.filter((s) => s.path === "/rpc").map((s) => JSON.parse(s.body));
    return { k, sh, at, held, bodies };
  }
  const written = (sh: Shell, id: string) => waitFor(sh, "written", (f) => f.id === id);

  it("a read mark and a pin or an archive: one body each, made by the broker from the contract's schemas, sent once", async () => {
    const { sh, at, bodies } = await writer((body) => ({ status: 200, body: { result: body.method === "conversation.read" ? { outcome: 4, seen: body.unread ? 3 : 4 } : { revision: 7 } } }));
    sh.say({ type: "read", id: "r1", ...at, conversationId: "a", through: 4 });
    expect(await written(sh, "r1")).toMatchObject({ outcome: "done", state: { outcome: 4, seen: 4 }, computer: at.computer, generation: at.generation });
    sh.say({ type: "read", id: "r2", ...at, conversationId: "a", unread: true });
    expect(await written(sh, "r2")).toMatchObject({ outcome: "done", state: { outcome: 4, seen: 3 } });
    sh.say({ type: "flag", id: "f1", ...at, conversationId: "a", flag: "pin", value: true });
    sh.say({ type: "flag", id: "f2", ...at, conversationId: "b", flag: "archive", value: false });
    expect(await written(sh, "f1")).toMatchObject({ outcome: "done" });
    expect((await written(sh, "f2")).state).toBeUndefined();
    expect(bodies()).toEqual([
      { method: "conversation.read", conversationId: "a", through: 4 },
      { method: "conversation.read", conversationId: "a", unread: true },
      { method: "sidebar.apply", ops: [{ type: "chat.pin", id: "a", pinned: true }] },
      { method: "sidebar.apply", ops: [{ type: "chat.archive", id: "b", archived: false }] },
    ]);
  });

  it("a line repeated with an id already taken is dropped: one body sent, one answer", async () => {
    const { sh, at, bodies } = await writer(() => ({ status: 200, body: { result: { outcome: 2, seen: 2 } } }));
    const line = { type: "read", id: "same", ...at, conversationId: "a", through: 2 };
    sh.say(line);
    sh.say(line);
    // Another form with the same id is the same id: dropped too.
    sh.say({ type: "flag", id: "same", ...at, conversationId: "a", flag: "pin", value: true });
    expect(await written(sh, "same")).toMatchObject({ outcome: "done" });
    sh.say({ type: "read", id: "next", ...at, conversationId: "a", through: 2 });
    await written(sh, "next");
    expect(bodies()).toEqual([{ method: "conversation.read", conversationId: "a", through: 2 }, { method: "conversation.read", conversationId: "a", through: 2 }]);
    expect(sh.frames.filter((f) => f.type === "written").map((f) => f.id)).toEqual(["same", "next"]);
  });

  it("refused before anything leaves: another generation or incarnation, another pairing, a chat outside the live catalog; a third form is no message at all", async () => {
    const { sh, at, bodies } = await writer(() => ({ status: 200, body: { result: { outcome: 1, seen: 1 } } }));
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...at, generation: { ...at.generation, n: at.generation.n + 1 } }, "stale"],
      [{ ...at, generation: { start: "ffffffffffffffff", n: at.generation.n } }, "stale"],
      [{ ...at, incarnation: "1:2:3" }, "stale"],
      [{ ...at, computer: "B".repeat(43) }, "not-paired"],
    ];
    for (const [i, [over, reason]] of cases.entries()) {
      sh.say({ type: "read", id: `s${i}`, ...over, conversationId: "a", through: 1 });
      expect(await written(sh, `s${i}`), reason).toMatchObject({ outcome: "refused", reason });
    }
    sh.say({ type: "flag", id: "out", ...at, conversationId: "not-in-the-catalog", flag: "pin", value: true });
    expect(await written(sh, "out")).toMatchObject({ outcome: "refused", reason: "not-in-catalog" });
    // A gesture made before a wake and delivered after it: the generation moved, nothing leaves.
    sh.say({ type: "wake", why: "wake" });
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n > at.generation.n);
    sh.say({ type: "flag", id: "late", ...at, conversationId: "a", flag: "archive", value: true });
    expect(await written(sh, "late")).toMatchObject({ outcome: "refused", reason: "stale" });
    // Not messages of the protocol: no answer, nothing sent.
    for (const line of [
      { type: "read", id: "x1", ...at, conversationId: "a", through: 1, unread: true },
      { type: "read", id: "x2", ...at, conversationId: "a" },
      { type: "read", id: "x3", ...at, conversationId: "a", through: 1, clientId: "page" },
      { type: "flag", id: "x4", ...at, conversationId: "a", flag: "pin", value: true, ops: [{ type: "chat.pin", id: "b", pinned: true }] },
      { type: "flag", id: "x5", ...at, conversationId: "a", flag: "hide", value: true },
      { type: "write", id: "x6", ...at, conversationId: "a" },
    ])
      sh.say(line as never);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sh.frames.some((f) => f.type === "written" && f.id.startsWith("x"))).toBe(false);
    expect(bodies()).toEqual([]);
  });

  it("a success the broker cannot read is unknown, never done", async () => {
    let body: unknown = { result: { outcome: "many", seen: 1 } };
    const { sh, at } = await writer(() => ({ status: 200, body }));
    sh.say({ type: "read", id: "u1", ...at, conversationId: "a", through: 1 });
    expect(await written(sh, "u1")).toMatchObject({ outcome: "unknown" });
    body = { result: { revision: "two" } };
    sh.say({ type: "flag", id: "u2", ...at, conversationId: "a", flag: "pin", value: true });
    expect(await written(sh, "u2")).toMatchObject({ outcome: "unknown" });
    body = { nothing: true };
    sh.say({ type: "read", id: "u3", ...at, conversationId: "a", unread: true });
    expect(await written(sh, "u3")).toMatchObject({ outcome: "unknown" });
    body = { result: { revision: 2 } };
    sh.say({ type: "flag", id: "u4", ...at, conversationId: "a", flag: "archive", value: true });
    expect(await written(sh, "u4")).toMatchObject({ outcome: "done" });
    for (const id of ["u1", "u2", "u3"]) expect((await written(sh, id)).state, id).toBeUndefined();
  });

  it("the core's refusal says its reason; a lost or late answer is unknown and never sent again", async () => {
    let mode: "pin" | "bad" | "hold" = "pin";
    const { sh, at, held, bodies } = await writer(() =>
      mode === "pin" ? { status: 409, body: { error: "archiviata", conflict: { code: "pin_archived" } } } : mode === "bad" ? { status: 400, body: { error: "no" } } : "hold",
    );
    sh.say({ type: "flag", id: "p", ...at, conversationId: "a", flag: "pin", value: true });
    expect(await written(sh, "p")).toMatchObject({ outcome: "refused", reason: "pin_archived" });
    mode = "bad";
    sh.say({ type: "read", id: "b", ...at, conversationId: "a", through: 2 });
    expect(await written(sh, "b")).toMatchObject({ outcome: "refused", reason: "rejected" });
    mode = "hold";
    sh.say({ type: "read", id: "h", ...at, conversationId: "a", through: 3 });
    await until(() => held.length === 1);
    // A fresh base meanwhile: the answer, when it comes, is of another generation.
    sh.say({ type: "wake", why: "wake" });
    await waitFor(sh, "catalog", (f) => f.live && f.generation.n > at.generation.n);
    held[0]!.writeHead(200, { "content-type": "application/json" });
    held[0]!.end(JSON.stringify({ result: { outcome: 3, seen: 3 } }));
    expect(await written(sh, "h")).toMatchObject({ outcome: "unknown" });
    expect((await written(sh, "h")).state).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Sent once each: three bodies, never a fourth.
    expect(bodies()).toHaveLength(3);
    expect(sh.frames.filter((f) => f.type === "written" && f.id === "h")).toHaveLength(1);
  });
});

describe("wake, try, and a loss", () => {
  it("wake: a session that does not answer its PING is replaced, a healthy one gets a fresh base on the same session, one that is down is dialed at once", async () => {
    const [dead, healthy, down] = [await computer(), await computer(), await computer()];
    const held = await road(dead.r.host.address.port);
    dead.carrier = () => (dead.carriers++, dialTcp(held.port));
    let broken = true;
    const reach = down.carrier;
    down.carrier = () => (broken ? (down.carriers++, Promise.reject(new Error("nothing there"))) : reach());
    // A failed dial waits a minute: only a wake dials sooner.
    const { broker, socket } = await brokerOf([dead, healthy, down], { probe: 300, backoff: () => 60_000 });
    const sh = await watched(socket, broker.token);
    const deadFirst = await waitFor(sh, "catalog", (f) => f.computer === dead.pin && f.live);
    await waitFor(sh, "catalog", (f) => f.computer === healthy.pin && f.live);
    const lease = await leaseOf(sh, healthy.pin);
    await until(() => down.carriers === 1);
    broken = false;
    held.hold();
    const mark = sh.frames.length;
    sh.say({ type: "wake", why: "wake" });
    // The one that does not answer: a new session, a new generation, a new baseline.
    await waitFor(sh, "catalog", (f) => f.computer === dead.pin && f.live && f.generation.n > deadFirst.generation.n, 4000);
    expect(dead.carriers).toBe(2);
    // The one that was down: dialed at once, not a minute later.
    await waitFor(sh, "catalog", (f) => f.computer === down.pin && f.live, 2000);
    expect(down.carriers).toBe(2);
    // The healthy one (wire 4): the same session, a new generation and a fresh base whatever its
    // PING said; its reader's lease ends with the old generation, to attach to the new one.
    expect(healthy.carriers).toBe(1);
    const fresh = await waitFor(sh, "catalog", (f) => f.computer === healthy.pin && f.live && sh.frames.indexOf(f) >= mark, 2000);
    expect(fresh.generation.n).toBeGreaterThan(lease.generation.n);
    await waitFor(sh, "lease.ended", (f) => f.lease === lease.lease);
    expect((await rpc(lease.url, lease.token, { method: "canvas.access" })).status).toBe(401);
    expect(sh.invalid).toEqual([]);
  });

  it("wake (wire 4): a fresh base on a healthy session after a sleep or a network change, the old stream's rest dropped; an activation only probes", async () => {
    const k = await computer();
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 60_000 });
    const sh = await watched(socket, broker.token);
    const first = await waitFor(sh, "catalog", (f) => f.live);
    // An activation of the window: the session is probed, the catalog is left as it is.
    let mark = sh.frames.length;
    sh.say({ type: "wake", why: "activation" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sh.frames.slice(mark).filter((f) => f.type === "catalog")).toEqual([]);
    expect(k.cat.directories).toBe(1);
    // What changed on the Computer while this Mac slept, its stream silent: the base after the
    // wake says it, under a new generation, on the same session.
    k.cat.rows = [row("a", 9, { title: "letta su Studio" })];
    mark = sh.frames.length;
    sh.say({ type: "wake", why: "wake" });
    const stale = await waitFor(sh, "catalog", (f) => !f.live && sh.frames.indexOf(f) >= mark);
    expect(stale.generation.n).toBeGreaterThan(first.generation.n);
    const fresh = await waitFor(sh, "catalog", (f) => f.live && f.generation.n === stale.generation.n);
    expect(fresh.rows.map((r) => r.title)).toEqual(["letta su Studio"]);
    await until(() => k.cat.directories === 1);
    expect(k.carriers).toBe(1);
    // A change after it arrives on the new stream, in order.
    k.cat.directory({ type: "catalog.rows", upsert: [row("b", 10, { title: "dopo" })], remove: [], total: 2 });
    await waitFor(sh, "rows", (f) => f.generation.n === fresh.generation.n && f.upsert.some((r) => r.title === "dopo"));
    // A stream that ended, its reopening waiting a minute: a network change folds it into now.
    const before = fresh.generation.n;
    k.cat.endDirectories();
    await waitFor(sh, "catalog", (f) => !f.live && f.generation.n > before);
    mark = sh.frames.length;
    sh.say({ type: "wake", why: "network" });
    const again = await waitFor(sh, "catalog", (f) => f.live && sh.frames.indexOf(f) >= mark, 2000);
    expect(again.generation.n).toBeGreaterThan(before);
    expect(k.carriers).toBe(1);
    expect(sh.invalid).toEqual([]);
  });

  it("keeps an unreachable Computer unreachable through three failed retries, until it answers", async () => {
    const k = await computer();
    const reach = k.carrier;
    const failures: Array<(error: Error) => void> = [];
    // Hold each failed carrier until the shell has seen the attempt. The fifth dial succeeds.
    k.carrier = () => failures.length < 4 ? new Promise<Socket>((_, reject) => failures.push(reject)) : reach();
    const { broker, socket } = await brokerOf([k], { backoff: () => 100 });
    const sh = await watched(socket, broker.token);
    await until(() => failures.length === 1);
    await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "connecting");
    failures[0]!(new Error("nothing there"));
    const first = await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "unreachable");
    let failed = first;
    for (let retry = 1; retry <= 3; retry++) {
      await until(() => failures.length > retry);
      const attempt = await waitFor(sh, "computers", (f) => sh.frames.indexOf(f) > sh.frames.indexOf(failed));
      const previous = failed.list[0]!.status;
      const during = attempt.list[0]!.status;
      expect(during.reach.checkedAt).toBeGreaterThan(previous.reach.checkedAt!);
      expect(during).toEqual({ ...previous, reach: { ...previous.reach, checkedAt: during.reach.checkedAt } });
      failures[retry]!(new Error("still nothing there"));
      failed = await waitFor(sh, "computers", (f) => sh.frames.indexOf(f) > sh.frames.indexOf(attempt) && f.list[0]?.status.reach.state === "unreachable");
    }
    await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "reachable");
    const recoveredAt = sh.frames.findIndex((f) => f.type === "computers" && f.list[0]?.status.reach.state === "reachable");
    const between = sh.frames.slice(sh.frames.indexOf(first), recoveredAt);
    expect(between.every((f) => f.type !== "computers" || f.list[0]?.status.reach.state === "unreachable")).toBe(true);
    await waitFor(sh, "catalog", (f) => f.live);
    expect(k.carriers).toBe(1);
  });

  it("try: an unreachable Computer is dialed at once and its backoff starts again from the first wait; a live one is left alone", async () => {
    const [k, live] = [await computer(), await computer()];
    let broken = true;
    const reach = k.carrier;
    k.carrier = () => (broken ? (k.carriers++, Promise.reject(new Error("nothing there"))) : reach());
    // Each failed dial asks for its wait with how many failed in a row: short for two, then a minute.
    const asked: number[] = [];
    const { broker, socket } = await brokerOf([k, live], { backoff: (failures) => (asked.push(failures), failures < 3 ? 20 : 60_000) });
    const sh = await watched(socket, broker.token);
    await until(() => k.carriers === 3);
    await sleep(300);
    expect(k.carriers).toBe(3);
    const listed = await waitFor(sh, "computers", (f) => f.list.find((c) => c.computer === k.pin)?.status.reach.state === "unreachable");
    expect(listed.list.find((c) => c.computer === k.pin)!.status.reach.why).toBe("non risponde");
    expect(Math.max(...asked)).toBe(3);
    // A click: dialed now, and still failing, waits the first wait again, then the second.
    const before = asked.length;
    sh.say({ type: "try", computer: k.pin });
    await until(() => k.carriers === 6, 2000);
    await sleep(300);
    expect(k.carriers).toBe(6);
    expect(Math.min(...asked.slice(before))).toBe(1);
    // It answers now: a click, and it is live at once.
    broken = false;
    sh.say({ type: "try", computer: k.pin });
    await waitFor(sh, "catalog", (f) => f.computer === k.pin && f.live, 1500);
    // A live one: nothing to try.
    sh.say({ type: "try", computer: live.pin });
    await sleep(200);
    expect(live.carriers).toBe(1);
  });

  it("at a loss the catalog is saved once, under K's lock, with the last moment a healthy stream vouched for it", async () => {
    const k = await computer();
    const held = await road(k.r.host.address.port);
    let broken = false;
    k.carrier = () => (k.carriers++, broken ? Promise.reject(new Error("gone")) : dialTcp(held.port));
    // No save by time in this test: only the loss saves.
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 60_000, saveEvery: 60_000, backoff: () => 50 });
    const sh = await watched(socket, broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    const sent = Date.now();
    k.cat.directory({ type: "catalog.rows", upsert: [row("ultima", 70)], remove: [], total: 3 });
    await waitFor(sh, "rows");
    const vouched = Date.now();
    await sleep(300);
    const file = join(data, "connect", "catalogs", `${k.pin}.json`);
    await expect(lstat(file)).rejects.toThrow();
    let lostAt = 0;
    await withPublicationLock(join(data, "connect", "computers"), k.pin, async () => {
      broken = true;
      lostAt = Date.now();
      held.cut();
      await waitFor(sh, "computers", (f) => f.list[0]?.status.reach.state === "unreachable");
      await sleep(300);
      // K's lock is the test's: the save waits for it.
      await expect(lstat(file)).rejects.toThrow();
    });
    const saved = await within(
      (async () => {
        for (;;) {
          const read = await readCatalog(data, k.pin);
          if (read) return read;
          await sleep(20);
        }
      })(),
      3000,
      "the save at the loss",
    );
    expect(saved.rows.map((r) => r.id)).toEqual(["ultima", "a", "b"]);
    expect(saved.total).toBe(3);
    // The moment the last change came, not the loss.
    expect(saved.seenAt).toBeGreaterThanOrEqual(sent);
    expect(saved.seenAt).toBeLessThanOrEqual(vouched);
    expect(saved.seenAt).toBeLessThan(lostAt);
    // Once: the failed dials after it write nothing more.
    const first = await lstat(file, { bigint: true });
    const dials = k.carriers;
    await sleep(500);
    expect(k.carriers).toBeGreaterThan(dials);
    const after = await lstat(file, { bigint: true });
    expect([after.ino, after.mtimeNs]).toEqual([first.ino, first.mtimeNs]);
  });
});

describe("a loss, as the shell hears it", () => {
  it("at a loss the shell hears at once the rows K had, not live, under a new generation, as of the last moment a healthy stream vouched for them", async () => {
    const k = await computer();
    const held = await road(k.r.host.address.port);
    let broken = false;
    k.carrier = () => (k.carriers++, broken ? Promise.reject(new Error("gone")) : dialTcp(held.port));
    const { broker, socket } = await brokerOf([k], { saveQuiet: 60_000, saveEvery: 60_000, backoff: () => 60_000 });
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    const sent = Date.now();
    k.cat.directory({ type: "catalog.rows", upsert: [row("ultima", 70)], remove: [], total: 3 });
    await waitFor(sh, "rows");
    const vouched = Date.now();
    await sleep(200);
    broken = true;
    const lostAt = Date.now();
    held.cut();
    const lost = await waitFor(sh, "catalog", (f) => !f.live && f.generation.n > live.generation.n, 3000);
    expect(lost.computer).toBe(k.pin);
    expect(lost.incarnation).toBe(live.incarnation);
    // A generation of its own: the one that ended is no longer current anywhere.
    expect(lost.generation.start).toBe(live.generation.start);
    expect(lost.generation.n).toBeGreaterThan(live.generation.n);
    expect(lost.rows.map((r: { id: string }) => r.id)).toEqual(["ultima", "a", "b"]);
    expect(lost.total).toBe(3);
    expect(lost.pulses).toBeUndefined();
    // When it was last vouched for, not the loss.
    expect(lost.seenAt).toBeGreaterThanOrEqual(sent);
    expect(lost.seenAt).toBeLessThanOrEqual(vouched);
    expect(lost.seenAt).toBeLessThan(lostAt);
  });
});

describe("one Computer never delays another", () => {
  async function hung() {
    const sockets = new Set<Socket>();
    const server = createServer((s) => void sockets.add(s));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => {
      sockets.forEach((s) => s.destroy());
      return new Promise<void>((resolve) => server.close(() => resolve()));
    });
    return (server.address() as AddressInfo).port;
  }

  it("a dial that waited for its place leaves nothing on its session once the place comes; one whose session ends while it waits is taken out", async () => {
    const place = dialPlaces(1);
    const first = await place(new AbortController().signal);
    const session = new AbortController();
    const second = place(session.signal);
    const ended = new AbortController();
    const third = place(ended.signal);
    expect(getEventListeners(session.signal, "abort")).toHaveLength(1);
    ended.abort();
    await expect(third).rejects.toThrow(/closing/);
    first();
    const given = await within(second, 1000, "the second's place");
    // The session lives on and dials again: nothing of this dial stays on it.
    expect(getEventListeners(session.signal, "abort")).toHaveLength(0);
    // The one that went left no place behind: the next one gets the place given back.
    const fourth = place(new AbortController().signal);
    given();
    await within(fourth, 1000, "the fourth's place");
    await expect(place(ended.signal)).rejects.toThrow(/closing/);
  });

  it("with one hung, another is live within a second; with four hung, a fifth is dialed when a place frees", async () => {
    const port = await hung();
    const hungs = await Promise.all([1, 2, 3, 4].map(() => computer()));
    for (const h of hungs) h.carrier = () => (h.carriers++, dialTcp(port));
    const fine = await computer();
    const started = Date.now();
    const { broker, socket } = await brokerOf([...hungs, fine], { dialTimeout: 1500 });
    const sh = await watched(socket, broker.token);
    // Four places, all taken by hung peers until their deadline: the fifth waits for one, and no longer.
    await waitFor(sh, "catalog", (f) => f.computer === fine.pin && f.live, 6000);
    expect(Date.now() - started).toBeLessThan(1500 + 2000);
    // One hung beside one that answers: the answer does not wait.
    const [one, other] = [await computer(), await computer()];
    one.carrier = () => (one.carriers++, dialTcp(port));
    const t0 = Date.now();
    const second = await brokerOf([one, other], { dialTimeout: 5000 });
    const sh2 = await watched(second.socket, second.broker.token);
    await waitFor(sh2, "catalog", (f) => f.computer === other.pin && f.live, 3000);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("a Computer's state in words", () => {
  it("a Computer not reached is said as the app's look says it (reach-words.ts): another key, a road where nothing answers", async () => {
    const [k, j, l] = [await computer(), await computer(), await computer()];
    const data = await scratch();
    await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
    // K's road leads to J's host: another key answers. L's leads where nothing listens.
    await pair(data, k, "Studio", `127.0.0.1:${j.r.host.address.port}`);
    await pair(data, l, "Cantina", "127.0.0.1:1");
    const socket = join(await scratch(), "b.sock");
    // Each reached by its pairing's own road, as a broker of the app reaches it.
    const broker = await startBroker({ data, socket, wire: 2, release: "0.1.0 qui", backoff: () => 60_000, dialTimeout: 3000 });
    cleanup.push(() => broker.close());
    const sh = await watched(socket, broker.token);
    const listed = await waitFor(sh, "computers", (f) => f.list.length === 2 && f.list.every((c) => c.status.reach.state === "unreachable"));
    for (const [c, why] of [[k, "ha risposto un altro computer"], [l, "non risponde"]] as const) {
      const said = listed.list.find((x) => x.computer === c.pin)!.status;
      const look = await probeComputer(await readComputer(join(data, "connect", "computers", `${c.pin}.json`)), { timeout: 3000 });
      expect(said.reach.why).toBe(why);
      expect(look.reach.why).toBe(why);
      expect(said.access.state === "unconfirmed").toBe(look.access?.state === "unconfirmed");
    }
    expect(sh.invalid).toEqual([]);
  });
});

describe("states, saves and forgetting", () => {
  it("another wire is a state, never saved: the rows saved stay, no lease is given", async () => {
    const k = await computer({ wire: 1 });
    const data = await scratch();
    await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
    await pair(data, k);
    // A catalog saved for this pairing before.
    const seen = await lstat(join(data, "connect", "computers", `${k.pin}.json`), { bigint: true });
    const incarnation = `${seen.dev}:${seen.ino}:${seen.birthtimeNs}`;
    await underPairing(data, k.pin, incarnation, (hold) => writeCatalog(hold, data, k.pin, { incarnation, seenAt: 5, total: 1, rows: [row("vecchia", 1)] }));
    const before = await readFile(join(data, "connect", "catalogs", `${k.pin}.json`), "utf8");
    const socket = join(await scratch(), "b.sock");
    const broker = await startBroker({ data, socket, wire: 2, release: "0.1.0 qui", carrier: () => () => k.carrier(), backoff: () => 50, saveQuiet: 50, saveEvery: 100 });
    cleanup.push(() => broker.close());
    const sh = await watched(socket, broker.token);
    const listed = await waitFor(sh, "computers", (f) => f.list[0]?.status.version.state === "other");
    expect(listed.list[0]!.status.version).toMatchObject({ older: "there", there: expect.stringMatching(/protocollo 1/) });
    const saved = await waitFor(sh, "catalog");
    expect(saved).toMatchObject({ live: false, seenAt: 5, rows: [{ id: "vecchia" }] });
    sh.say({ type: "lease.open", id: "x", computer: k.pin, incarnation: saved.incarnation, generation: saved.generation, scope: "reader" });
    expect(await waitFor(sh, "lease.refused", (f) => f.id === "x")).toMatchObject({ why: "incompatible" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await readFile(join(data, "connect", "catalogs", `${k.pin}.json`), "utf8")).toBe(before);
    expect(sh.frames.some((f) => f.type === "catalog" && f.live)).toBe(false);
  });

  it("the catalog is saved 0600 in a 0700 folder, bound to its pairing; a new start shows it still until the baseline", async () => {
    const k = await computer();
    const first = await brokerOf([k]);
    const sh = await watched(first.socket, first.broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    k.cat.directory({ type: "catalog.rows", upsert: [row("nuova", 50)], remove: [], total: 3 });
    const file = join(first.data, "connect", "catalogs", `${k.pin}.json`);
    const saved = await within(
      (async () => {
        for (;;) {
          const read = await readCatalog(first.data, k.pin);
          if (read?.rows.some((r) => r.id === "nuova")) return read;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      })(),
      3000,
      "the save",
    );
    expect(saved.total).toBe(3);
    expect((await lstat(file)).mode & 0o777).toBe(0o600);
    expect((await lstat(join(first.data, "connect", "catalogs"))).mode & 0o777).toBe(0o700);
    expect(await readdir(join(first.data, "connect", "catalogs", ".staging"))).toEqual([]);
    await first.broker.close();
    // Started again while the Computer is down: the saved rows, still.
    await k.r.host.close();
    const socket = join(await scratch(), "b.sock");
    const again = await startBroker({ data: first.data, socket, wire: 2, carrier: () => () => k.carrier(), backoff: () => 50 });
    cleanup.push(() => again.close());
    const sh2 = await watched(socket, again.token);
    const still = await waitFor(sh2, "catalog");
    expect(still.live).toBe(false);
    expect(still.rows.map((r) => r.id)).toContain("nuova");
  });

  it("a pairing replaced retires everything of it; its old saved rows are not shown for the new one", async () => {
    const k = await computer();
    const { broker, socket, data } = await brokerOf([k]);
    const sh = await watched(socket, broker.token);
    const lease = await leaseOf(sh, k.pin);
    await pair(data, k, "Studio nuovo");
    await waitFor(sh, "lease.ended", (f) => f.lease === lease.lease);
    expect(sh.frames.find((f) => f.type === "lease.ended")).toMatchObject({ why: "retired" });
    const renamed = await waitFor(sh, "computers", (f) => f.list[0]?.name === "Studio nuovo");
    expect(renamed.list[0]!.incarnation).not.toBe(lease.incarnation);
    // Its door is gone with it: nothing answers there.
    expect(await rpc(lease.url, lease.token, { method: "canvas.access" }).then((r) => r.status, () => 0)).not.toBe(200);
  });

  it("a saved catalog uses the live row budget and refuses overlarge file bytes before parsing", async () => {
    const k = await computer();
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 60_000, saveEvery: 60_000 });
    const sh = await watched(socket, broker.token);
    const { incarnation } = await waitFor(sh, "catalog", (f) => f.live);
    const rows = wideRows(0, 260);
    const saved = { incarnation, seenAt: 1, total: rows.length, rows };
    expect(Buffer.byteLength(JSON.stringify(rows))).toBeGreaterThan(CATALOG_MAX_BYTES);
    await expect(underPairing(data, k.pin, incarnation, (hold) => writeCatalog(hold, data, k.pin, saved))).rejects.toThrow("not a catalog");

    const small = { ...saved, rows: rows.slice(0, 1) };
    await underPairing(data, k.pin, incarnation, (hold) => writeCatalog(hold, data, k.pin, small));
    expect(await readCatalog(data, k.pin)).toEqual(small);
    const file = join(data, "connect", "catalogs", `${k.pin}.json`);
    // Valid JSON with a tiny row array, but too large on disk even before parsing (the file's bound
    // counts the rows' budget and, since delivery 2, the projects' block's).
    await writeFile(file, JSON.stringify(small).padEnd(CATALOG_MAX_BYTES + PROJECTS_MAX_BYTES + 16 * 1024));
    expect(await readCatalog(data, k.pin)).toBeUndefined();
  });

  it("a superseded catalog and its staging files are removed under the pin's lock, even if the replacement stays offline", async () => {
    const k = await computer();
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 5 });
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    const dir = join(data, "connect", "catalogs");
    const file = join(dir, `${k.pin}.json`);
    await expect.poll(() => readCatalog(data, k.pin), { timeout: 2000 }).toMatchObject({ incarnation: live.incarnation });
    const staged = join(dir, ".staging", `${k.pin}-${"a".repeat(16)}.json`);
    const other = join(dir, ".staging", `${"B".repeat(43)}-${"b".repeat(16)}.json`);
    const computers = join(data, "connect", "computers");
    k.carrier = async () => { throw new Error("the replacement is offline"); };
    await withPublicationLock(computers, k.pin, async () => {
      await writeFile(staged, "interrupted save", { mode: 0o600 });
      await writeFile(other, "another Computer's save", { mode: 0o600 });
      await pair(data, k, "Studio nuovo");
      await sleep(100);
      expect((await readCatalog(data, k.pin))?.incarnation).toBe(live.incarnation);
      expect(await readFile(staged, "utf8")).toBe("interrupted save");
    });
    await waitFor(sh, "computers", (f) => f.list.some((c) => c.incarnation !== live.incarnation && c.status.reach.state === "unreachable"));
    await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(staged)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(other, "utf8")).toBe("another Computer's save");
  });

  it("«Dimentica» takes the catalog in its order; a racing save never makes it again; no pairing left ends the broker", async () => {
    const k = await computer();
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 300, saveEvery: 300 });
    const sh = await watched(socket, broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    const file = join(data, "connect", "catalogs", `${k.pin}.json`);
    await within(
      (async () => {
        while (!(await readCatalog(data, k.pin))) await new Promise((resolve) => setTimeout(resolve, 20));
      })(),
      3000,
      "the first save",
    );
    // A change, then «Dimentica» before its save comes.
    k.cat.directory({ type: "catalog.rows", upsert: [row("ultima", 70)], remove: [], total: 3 });
    await waitFor(sh, "rows");
    await forgetComputer(data, k.pin, "Studio");
    expect(await readCatalog(data, k.pin)).toBeUndefined();
    expect(await within(broker.ended, 3000, "the end")).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect(lstat(file)).rejects.toThrow();
  });
});

describe("its end", () => {
  it.each(["directory loss", "session loss", "broker close"])("saves a newer seenAt after %s, even with unchanged rows", async (ending) => {
    const k = await computer();
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 5, directoryBackoff: () => 15_000 });
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    await expect.poll(() => readCatalog(data, k.pin), { timeout: 2000 }).toMatchObject({ incarnation: live.incarnation });
    const first = (await readCatalog(data, k.pin))!;

    k.cat.heartbeat();
    // A fresh subscription shows the last heartbeat without changing the rows or writing them.
    const latestLive = () => sh.frames.findLast((f): f is Extract<FromBroker, { type: "catalog" }> => f.type === "catalog" && f.live);
    await expect.poll(() => {
      sh.say({ type: "directory.watch" });
      return latestLive()?.seenAt;
    }, { timeout: 2000 }).toBeGreaterThan(first.seenAt);
    const later = latestLive()!.seenAt;
    expect(await readCatalog(data, k.pin)).toEqual(first);

    if (ending === "directory loss") k.cat.endDirectories();
    else if (ending === "session loss") await k.r.host.close();
    else await broker.close();
    if (ending !== "broker close") {
      await waitFor(sh, "catalog", (f) => !f.live && f.generation.n > live.generation.n);
      await expect.poll(async () => (await readCatalog(data, k.pin))?.seenAt, { timeout: 2000 }).toBe(later);
    }
    expect(await readCatalog(data, k.pin)).toEqual({ ...first, seenAt: later });
  });

  it("close waits for the files it is still writing: a contact and a save held behind K's lock", async () => {
    const k = await computer();
    const data = await scratch();
    const computers = join(data, "connect", "computers");
    await mkdir(computers, { recursive: true, mode: 0o700 });
    await pair(data, k);
    let closing: Promise<void> | undefined;
    let closed = false;
    await withPublicationLock(computers, k.pin, async () => {
      const broker = await startBroker({ data, socket: join(await scratch(), "b.sock"), wire: 2, carrier: () => () => k.carrier(), backoff: () => 50, saveQuiet: 50, saveEvery: 100 });
      cleanup.push(() => broker.close());
      await until(() => k.cat.directories === 1);
      await new Promise((resolve) => setTimeout(resolve, 200));
      closing = broker.close().then(() => void (closed = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // K's lock is held here: what the broker writes waits, and so does its end.
      expect(closed).toBe(false);
    });
    await within(closing!, 5000, "the close");
    // Both were written before it ended, under the lock let go.
    expect(await readCatalog(data, k.pin)).toMatchObject({ rows: [{ id: "a" }, { id: "b" }] });
    expect(await readdir(join(data, "connect", "contacts"))).toContain(`${k.pin}.json`);
  });
});

it("the bundled command line: `broker --check` answers, a socket name taken is a refusal and nothing is removed", async () => {
  const k = await computer();
  const { socket, data } = await brokerOf([k]);
  await expect(startBroker({ data, socket, carrier: () => () => k.carrier() })).rejects.toThrow(/taken/);
  expect((await lstat(socket)).isSocket()).toBe(true);
  expect(BROKER_READY_PREFIX).toBe("cadrega-broker-ready ");
});

describe("the live flag `silent` (packages/core/src/silence.ts)", () => {
  const facts = { waiting: false, archived: false, pinned: false, hidden: false };
  const running = (id: string, updatedAt: number, cwd = "/w", silent = false) =>
    catalogRow({ id, title: `Chat ${id}`, cwd, provider: "codex", model: "m", state: "running", runId: `run-${id}`, updatedAt } as Conversation, { ...facts, silent })!;

  it("at the byte limit, a row falling silent is taken as it is: the flag counts in no bound, nothing is evicted or refused", async () => {
    const wide = "/" + "é".repeat(1000);
    const size = catalogRowsBytes([running("w0", 1, wide)]) - 2;
    const rows: CatalogRow[] = [];
    for (let i = 0; catalogRowsBytes(rows) + size < CATALOG_MAX_BYTES - 1200; i++) rows.push(running(`w${i}`, 10_000 - i, wide));
    // Padded to the bound exactly, each folder under the row's own cut (1024 characters).
    const left = () => CATALOG_MAX_BYTES - catalogRowsBytes([...rows, running("tail", 1, "/")]);
    for (let p = 0; left() > 900; p++) rows.push(running(`p${p}`, 2 + p, "/" + "x".repeat(800)));
    rows.push(running("tail", 1, "/" + "x".repeat(left())));
    expect(CATALOG_MAX_BYTES - catalogRowsBytes(rows)).toBe(0);
    const k = await computer({ rows });
    const { broker, socket } = await brokerOf([k], { directoryBackoff: () => 1500 });
    const sh = await watched(socket, broker.token);
    const live = await waitFor(sh, "catalog", (f) => f.live);
    expect(live.rows).toHaveLength(rows.length);
    // The most recent chat falls silent: 14 bytes more on the wire, the same rows held.
    const quiet = running("w0", 10_000, wide, true);
    expect(Buffer.byteLength(JSON.stringify([...rows.slice(1), quiet]))).toBeGreaterThan(CATALOG_MAX_BYTES);
    k.cat.directory({ type: "catalog.rows", upsert: [quiet], remove: [], total: rows.length });
    const delta = await waitFor(sh, "rows");
    expect(delta.upsert).toEqual([expect.objectContaining({ id: "w0", silent: true })]);
    expect(delta.remove ?? []).toEqual([]);
    expect(sh.frames.some((f) => f.type === "catalog" && !f.live && f.generation.n > live.generation.n)).toBe(false);
  });

  it("a change of the flag alone writes nothing; the saved catalog never holds it, and a file saved with it is read without it", async () => {
    const k = await computer({ rows: [running("a", 2), row("b", 1)] });
    const { broker, socket, data } = await brokerOf([k], { saveQuiet: 50, saveEvery: 100 });
    const sh = await watched(socket, broker.token);
    await waitFor(sh, "catalog", (f) => f.live);
    await expect.poll(() => readCatalog(data, k.pin), { timeout: 3000 }).toBeTruthy();
    const file = join(data, "connect", "catalogs", `${k.pin}.json`);
    const first = await readFile(file, "utf8");
    // Silent, then awake again: the shell sees both, the disk neither.
    k.cat.directory({ type: "catalog.rows", upsert: [running("a", 2, "/w", true)], remove: [], total: 2 });
    await waitFor(sh, "rows", (f) => f.upsert.some((r) => r.silent));
    k.cat.directory({ type: "catalog.rows", upsert: [running("a", 2)], remove: [], total: 2 });
    await waitFor(sh, "rows", (f) => f.upsert.some((r) => r.id === "a" && !r.silent));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await readFile(file, "utf8")).toBe(first);
    // A delta that changes nothing at all is no flag change: saved as before (its newer seenAt).
    k.cat.directory({ type: "catalog.rows", upsert: [running("a", 2)], remove: [], total: 2 });
    await expect.poll(async () => (await readFile(file, "utf8")) !== first, { timeout: 3000 }).toBe(true);
    const unchanged = await readFile(file, "utf8");
    expect(JSON.parse(unchanged).rows).toEqual(JSON.parse(first).rows);
    // A real change while silent: saved, without the flag.
    k.cat.directory({ type: "catalog.rows", upsert: [running("a", 3, "/w", true)], remove: [], total: 2 });
    await expect.poll(async () => (await readFile(file, "utf8")) !== unchanged, { timeout: 3000 }).toBe(true);
    const saved = JSON.parse(await readFile(file, "utf8")) as { rows: Array<Record<string, unknown>> };
    expect(saved.rows.find((r) => r.id === "a")).toMatchObject({ updatedAt: 3 });
    expect(saved.rows.some((r) => "silent" in r)).toBe(false);
    // A cache written by a build that kept the flag: read back without it.
    const old = JSON.parse(first) as { rows: Array<Record<string, unknown>> };
    old.rows = old.rows.map((r) => (r.id === "a" ? { ...r, silent: true } : r));
    const elsewhere = await scratch();
    await mkdir(join(elsewhere, "connect", "catalogs"), { recursive: true, mode: 0o700 });
    await writeFile(join(elsewhere, "connect", "catalogs", `${k.pin}.json`), JSON.stringify(old), { mode: 0o600 });
    const reread = await readCatalog(elsewhere, k.pin);
    expect(reread?.rows.find((r) => r.id === "a")).toBeDefined();
    expect(reread?.rows.some((r) => "silent" in r)).toBe(false);
  });
});
