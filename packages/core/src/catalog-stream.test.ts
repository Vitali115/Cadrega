import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CATALOG_MAX_BYTES, CATALOG_MAX_ROWS, catalogRowSchema, type Approval, type BotPulse, type Conversation, type Push } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import { sidebarDocument } from "./shared-documents";
import type { AsyncPersistence } from "../../persistence/src/client";
import { CatalogHub, type CatalogSource } from "./catalog-stream";
import { Engine } from "./engine";
import type { LiveClient } from "./live-socket";

/** A live client that keeps what it is sent, parsed. */
function client(backlog = 0) {
  const frames: Array<Record<string, any>> = [];
  const state = { ended: false, destroyed: false, beats: 0 };
  const live: LiveClient = {
    send: (text) => void frames.push(JSON.parse(text)),
    beat: () => void state.beats++,
    end: () => void (state.ended = true),
    destroy: () => void (state.destroyed = true),
    get backlog() {
      return backlog;
    },
  };
  return { live, frames, state, setBacklog: (n: number) => void (backlog = n) };
}

/** What the client holds, applying its frames in order, as the broker does. */
function held(frames: Array<Record<string, any>>) {
  const rows = new Map<string, Record<string, any>>();
  let total = 0;
  for (const f of frames) {
    if (f.type === "catalog") {
      rows.clear();
      for (const r of f.rows) rows.set(r.id, r);
      total = f.total;
    } else if (f.type === "catalog.rows") {
      for (const id of f.remove) rows.delete(id);
      for (const r of f.upsert) rows.set(r.id, r);
      total = f.total;
    }
  }
  return { rows, total };
}

const chat = (id: string, updatedAt: number, over: Partial<Conversation> = {}): Conversation =>
  ({ id, title: `Chat ${id}`, cwd: "/w", provider: "codex", model: "m", state: "idle", runId: null, updatedAt, ...over }) as Conversation;

function source(chats: Conversation[] = []) {
  const conversations = new Map(chats.map((c) => [c.id, c]));
  const approvals: Approval[] = [];
  const arrangement = { archived: [] as string[], pinned: [] as string[], hiddenProjects: [] as string[] };
  const pulses = new Map<string, BotPulse>();
  const src: CatalogSource = { conversations, approvals: () => approvals, arrangement: () => arrangement, pulses: () => pulses };
  return { src, conversations, approvals, arrangement, pulses };
}
const changed = (...cs: Conversation[]): Push => ({ type: "events", events: cs.map((conversation, seq) => ({ type: "conversation", conversation, seq }) as never) });

it("publishes scalar text in all catalog fields and preserves pairs that fit the title", () => {
  const high = "\uD800";
  const low = "\uDC00";
  const emoji = "🙂";
  const a = chat("a", 3, {
    title: "x".repeat(198) + emoji + "omitted",
    cwd: "/fixture/" + low,
    bot: { name: high, label: low } as never,
    preview: { text: high + " note " + low, author: low, at: 2 },
    runId: "run" + high,
  });
  const b = chat("b", 2, { title: "x".repeat(199) + emoji });
  const c = chat("c", 1, { title: "x".repeat(199) + high + "z" });
  const hub = new CatalogHub(source([a, b, c]).src);
  const reader = client();
  hub.attach(reader.live);
  const { rows } = held(reader.frames);
  expect(rows.get("a")).toMatchObject({
    title: "x".repeat(198) + emoji,
    cwd: "/fixture/�",
    bot: { name: "�", label: "�" },
    preview: { text: "� note �", author: "�", at: 2 },
    runId: "run�",
  });
  expect(rows.get("b")?.title).toBe("x".repeat(199));
  expect(rows.get("c")?.title).toBe("x".repeat(199) + "�");
  expect(JSON.stringify([...rows.values()])).not.toMatch(/\\ud[89abcdef][0-9a-f]{2}/i);
});

it("the baseline is made at attach from the records in memory, approvals and pulses included", () => {
  const s = source([chat("a", 2), chat("b", 1, { bot: { name: "Ada", label: "x" } as never }), chat("c", 3)]);
  s.approvals.push({ id: "p1", conversationId: "a", runId: "r", title: "Permesso", detail: "" });
  s.pulses.set("b", { doing: "writing", at: 5 });
  s.pulses.set("zzz", { doing: "tool", at: 5 });
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  expect(c.frames).toHaveLength(1);
  const [baseline] = c.frames;
  expect(baseline!.type).toBe("catalog");
  expect(baseline!.rows.map((r: { id: string }) => r.id)).toEqual(["c", "a", "b"]);
  expect(baseline!.rows.find((r: { id: string }) => r.id === "a").waiting).toBe(true);
  expect(baseline!.pulses).toEqual({ b: { doing: "writing", at: 5 } });
  expect(baseline!.total).toBe(3);
  for (const r of baseline!.rows) expect(catalogRowSchema.parse(r)).toEqual(r);
});

it("an event's copy never goes back on the record as it is when sent (A pending, B snapshotted, A delivered)", () => {
  const s = source([chat("a", 1, { title: "A1" })]);
  const hub = new CatalogHub(s.src);
  const c = client();
  // The record moved to A2 while the event carrying A1 waited for its append.
  const old = chat("a", 1, { title: "A1" });
  s.conversations.set("a", chat("a", 2, { title: "A2" }));
  hub.attach(c.live);
  expect(held(c.frames).rows.get("a")!.title).toBe("A2");
  // The flush delivers A1's event: the record is still A2, nothing moves back.
  hub.push(changed(old));
  expect(held(c.frames).rows.get("a")!.title).toBe("A2");
  expect(c.frames.flatMap((f) => (f.type === "catalog.rows" ? f.upsert : [])).some((r: { title: string }) => r.title === "A1")).toBe(false);
  // A3 lands, and the event delivered is still A2's copy: the row sent is A3, the record now.
  s.conversations.set("a", chat("a", 3, { title: "A3" }));
  hub.push(changed(chat("a", 2, { title: "A2" })));
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: "a", title: "A3" }], remove: [], total: 1 });
});

it("nothing but catalog frames ever reaches a catalog client", () => {
  const s = source([chat("a", 1), chat("b", 2, { bot: { name: "B", label: "" } as never })]);
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  const pushes: Push[] = [
    { type: "workspace", workspace: {} as never, revision: 1 },
    { type: "sidebar", sidebar: { archived: ["a"] } as never, revision: 2 },
    { type: "appearance", appearance: {} as never },
    { type: "accounts", needs: {} },
    { type: "media", conversationIds: ["a"] },
    { type: "executions", conversationId: "a", executions: [] },
    { type: "approvals", approvals: [] },
    { type: "events", events: [{ type: "item.delta", conversationId: "a", itemId: "i", text: "segreto", seq: 1 } as never] },
    { type: "events", events: [{ type: "outbox.updated", conversationId: "a", message: { text: "segreto" }, seq: 2 } as never] },
    { type: "bot.pulse", conversationId: "b", pulse: { doing: "tool", tool: "command", at: 9 } },
    { type: "bot.pulse", conversationId: "nobody", pulse: { doing: "tool", at: 9 } },
    { type: "pullRequests", pullRequests: {} } as never,
    { type: "reset" },
  ];
  s.arrangement.archived.push("a");
  for (const p of pushes) hub.push(p);
  const types = new Set(c.frames.map((f) => f.type));
  for (const t of types) expect(["catalog", "catalog.rows", "catalog.pulse", "reset"]).toContain(t);
  expect(JSON.stringify(c.frames)).not.toContain("segreto");
  expect(c.frames.filter((f) => f.type === "catalog.pulse")).toEqual([{ type: "catalog.pulse", conversationId: "b", pulse: { doing: "tool", tool: "command", at: 9 } }]);
  expect(held(c.frames).rows.get("a")!.archived).toBe(true);
  expect(c.frames.at(-1)).toEqual({ type: "reset" });
});

it("an unrelated row refresh cannot consume an approval change before its push", () => {
  const a = chat("a", 1), b = chat("b", 2), c = chat("c", 3);
  const s = source([a, b, c]);
  const hub = new CatalogHub(s.src);
  const reader = client();
  hub.attach(reader.live);
  s.approvals.push(
    { id: "p1", conversationId: "b", runId: "r", title: "Permesso", detail: "" },
    { id: "p2", conversationId: "c", runId: "r", title: "Permesso", detail: "" },
  );
  hub.push(changed(a));
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(held(reader.frames).rows.get("b")?.waiting).toBe(true);
  expect(held(reader.frames).rows.get("c")?.waiting).toBe(true);

  s.approvals.pop();
  hub.push(changed(a));
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(held(reader.frames).rows.get("b")?.waiting).toBe(true);
  expect(held(reader.frames).rows.get("c")?.waiting).toBe(false);
});

it("an approval's opening and closing move only the chat it is of", () => {
  const s = source([chat("a", 1), chat("b", 2)]);
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  s.approvals.push({ id: "p", conversationId: "b", runId: "r", title: "?", detail: "" });
  hub.push({ type: "approvals", approvals: [] });
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: "b", waiting: true }], remove: [] });
  s.approvals.length = 0;
  hub.push({ type: "approvals", approvals: [] });
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: "b", waiting: false }] });
  const count = c.frames.length;
  hub.push({ type: "approvals", approvals: [] });
  expect(c.frames).toHaveLength(count);
});

it("a chat that still waits once its oldest approval closes is sent again, since its newer one; the turn's start rides on the row", () => {
  const s = source([chat("a", 1, { state: "running", runId: "r" })]);
  const src: CatalogSource = { ...s.src, turnStartedAt: (id) => (id === "a" ? 900 : undefined) };
  const hub = new CatalogHub(src);
  const c = client();
  hub.attach(c.live);
  expect(held(c.frames).rows.get("a")).toMatchObject({ turnStartedAt: 900 });
  s.approvals.push(
    { id: "p1", conversationId: "a", runId: "r", title: "Permesso", detail: "", createdAt: 1000 },
    { id: "p2", conversationId: "a", runId: "r", title: "Domanda", detail: "", createdAt: 2000, questions: [{ id: "q", question: "?", options: [] }] },
  );
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(held(c.frames).rows.get("a")).toMatchObject({ waiting: true, asked: { since: 1000, permission: true } });
  // The permission is answered; the question still waits: same `waiting`, another `asked`.
  s.approvals.shift();
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(held(c.frames).rows.get("a")).toMatchObject({ waiting: true, asked: { since: 2000 } });
  expect(held(c.frames).rows.get("a")!.asked).not.toHaveProperty("permission");
  s.approvals.length = 0;
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(held(c.frames).rows.get("a")).not.toHaveProperty("asked");
});

it("the limits hold across deltas: eviction, backfill and total", () => {
  const n = CATALOG_MAX_ROWS + 5;
  const s = source(Array.from({ length: n }, (_, i) => chat(`c${String(i).padStart(5, "0")}`, 1000 + i)));
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  let now = held(c.frames);
  expect(now.rows.size).toBe(CATALOG_MAX_ROWS);
  expect(now.total).toBe(n);
  // The oldest chats are out; one of them comes back by moving: the one now last goes.
  expect(now.rows.has("c00000")).toBe(false);
  const lastIn = `c${String(5).padStart(5, "0")}`;
  expect(now.rows.has(lastIn)).toBe(true);
  const framesBeforeChange = c.frames.length;
  s.conversations.set("c00000", chat("c00000", 99_999));
  hub.push(changed(s.conversations.get("c00000")!));
  expect(c.frames).toHaveLength(framesBeforeChange + 1);
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: "c00000" }], remove: [lastIn], total: n });
  const afterChange = held(c.frames);
  expect(afterChange.rows.has("c00000")).toBe(true);
  expect(afterChange.rows.size).toBe(CATALOG_MAX_ROWS);
  expect(afterChange.total - afterChange.rows.size).toBe(5);
  // A Bot deleted softly leaves, and the next most recent fills its place.
  s.conversations.set("c00010", chat("c00010", 1010, { bot: { name: "x", label: "" } as never, botDeletedAt: 5 }));
  hub.push(changed(s.conversations.get("c00010")!));
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", upsert: [{ id: lastIn }], remove: ["c00010"], total: n - 1 });
  now = held(c.frames);
  expect(now.rows.size).toBe(CATALOG_MAX_ROWS);
  // A new chat counts in the total.
  s.conversations.set("new", chat("new", 200_000));
  hub.push(changed(s.conversations.get("new")!));
  expect(held(c.frames).total).toBe(n);
  expect(held(c.frames).rows.size).toBe(CATALOG_MAX_ROWS);
});

it("the bytes are bounded too, the most recent first", () => {
  const s = source(Array.from({ length: 900 }, (_, i) => chat(`c${String(i).padStart(4, "0")}`, i, { title: "t".repeat(200), cwd: "/" + "d".repeat(1000) })));
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  const [baseline] = c.frames;
  expect(Buffer.byteLength(JSON.stringify(baseline!.rows))).toBeLessThanOrEqual(CATALOG_MAX_BYTES);
  expect(baseline!.rows.length).toBeLessThan(900);
  expect(baseline!.total).toBe(900);
  expect(baseline!.rows[0].id).toBe("c0899");
  // A longer title on a listed chat keeps the whole within the bound: the last one goes.
  const before = held(c.frames).rows.size;
  const first = baseline!.rows[0].id as string;
  s.conversations.set(first, chat(first, 899, { title: "u".repeat(200), cwd: "/" + "e".repeat(1024) }));
  hub.push(changed(s.conversations.get(first)!));
  const after = held(c.frames);
  const bytes = Buffer.byteLength(JSON.stringify([...after.rows.values()]));
  expect(bytes).toBeLessThanOrEqual(CATALOG_MAX_BYTES);
  expect(after.rows.size).toBeLessThanOrEqual(before);
});

it("an approval opened at the byte limit removes no row: what a chat waits for counts in no bound", () => {
  const s = source(Array.from({ length: 900 }, (_, i) => chat(`c${String(i).padStart(4, "0")}`, i, { title: "t".repeat(200), cwd: "/" + "d".repeat(1000) })));
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  const before = [...held(c.frames).rows.keys()];
  // The chats held fill the bound to within less than one row: any growth counted would evict the last.
  const room = CATALOG_MAX_BYTES - Buffer.byteLength(JSON.stringify([...held(c.frames).rows.values()]));
  expect(room).toBeLessThan(Buffer.byteLength(JSON.stringify(held(c.frames).rows.get(before[0]!))));
  const count = c.frames.length;
  for (const [i, id] of before.slice(0, 40).entries())
    s.approvals.push({ id: `p${i}`, conversationId: id, runId: "r", title: "Permesso", detail: "", createdAt: 1_800_000_000_000 + i });
  hub.push({ type: "approvals", approvals: s.approvals });
  const deltas = c.frames.slice(count);
  expect(deltas.length).toBeGreaterThan(0);
  expect(deltas.flatMap((f) => f.remove ?? [])).toEqual([]);
  expect([...held(c.frames).rows.keys()]).toEqual(before);
  expect(held(c.frames).rows.get(before[0]!)).toMatchObject({ waiting: true, asked: { since: 1_800_000_000_000, permission: true } });
  // Closed again: the same rows, nothing ever removed.
  s.approvals.length = 0;
  hub.push({ type: "approvals", approvals: s.approvals });
  expect(c.frames.slice(count).flatMap((f) => f.remove ?? [])).toEqual([]);
});

it("a client that stops reading is dropped, and the others go on", () => {
  const s = source([chat("a", 1)]);
  const hub = new CatalogHub(s.src);
  const slow = client(),
    fine = client();
  hub.attach(slow.live);
  hub.attach(fine.live);
  slow.setBacklog(2_000_000);
  s.conversations.set("a", chat("a", 2, { title: "nuovo" }));
  hub.push(changed(s.conversations.get("a")!));
  expect(slow.state.destroyed).toBe(true);
  expect(hub.size).toBe(1);
  expect(held(fine.frames).rows.get("a")!.title).toBe("nuovo");
});

it("server.ts sends a catalog client to the hub before anything else, and holds it nowhere else", () => {
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  // Its last parameter, since delivery 3: who a window elsewhere is (the browser's pushes go per recipient).
  const attach = /const attach = \(client: LiveClient, url: URL, actor: RequestActor, asker: BrowserAsker \| null\) => \{\n([^\n]*)\n([^\n]*)/.exec(server);
  expect(attach?.[1]).toBe(`  if (url.searchParams.get("catalog") === "1") return catalogs.attach(client);`);
  expect(attach?.[2]).toContain("for (const push of engine.sharedState()) sendPush(client, actor, push)");
  // The hub is the only writer: server.ts never names its clients.
  expect(server.match(/catalogs\.\w+/g)?.sort()).toEqual(["catalogs.attach", "catalogs.beat", "catalogs.end", "catalogs.push"]);
});

// The engine's own source, with a journal whose append waits: the flush of a change made before the
// baseline arrives after it, as the record is when sent.
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function engineWithGate(over: Partial<ConstructorParameters<typeof Engine>[2]> = {}) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-catalog-test-"));
  const db = new Database(join(root, "test.sqlite"));
  let gate: Promise<void> | undefined;
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((method) => [
      method,
      async (...args: any[]) => {
        if (method === "append" && gate) await gate;
        return (db as any)[method](...args);
      },
    ]),
  ) as AsyncPersistence;
  const engine = new Engine(storage, {}, { defaultCwd: root, maxRuns: 6, history: () => ({ instruction: "", env: {}, revoke() {} }), ...over });
  await engine.init();
  cleanup.push(async () => {
    gate = undefined;
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    engine,
    root,
    hold() {
      let open!: () => void;
      gate = new Promise((resolve) => (open = resolve));
      return () => {
        gate = undefined;
        open();
      };
    },
  };
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

it("with the engine: a change queued before attach is not in the baseline; flushed after, it arrives as the committed row", async () => {
  const { engine, hold, root } = await engineWithGate();
  const made = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root, title: "Prima" })) as Conversation;
  const hub = new CatalogHub(engine.catalogSource());
  engine.listeners.add((push) => hub.push(push));
  const release = hold();
  const first = engine.request({ method: "conversation.rename", conversationId: made.id, title: "Seconda" });
  await until(() => engine.conversations.get(made.id)?.title === "Seconda");
  const c = client();
  hub.attach(c.live);
  // Wire 4: the baseline is the committed record, never one waiting for its write.
  expect(held(c.frames).rows.get(made.id)!.title).toBe("Prima");
  const second = engine.request({ method: "conversation.rename", conversationId: made.id, title: "Terza" });
  await until(() => engine.conversations.get(made.id)?.title === "Terza");
  release();
  await Promise.all([first, second]);
  // Each delta is the record as committed when sent: forward only, ending at «Terza».
  const titles = c.frames.flatMap((f) => (f.type === "catalog" ? f.rows : f.type === "catalog.rows" ? f.upsert : [])).map((r: { title: string }) => r.title);
  expect(titles[0]).toBe("Prima");
  expect(titles.at(-1)).toBe("Terza");
  expect(titles.indexOf("Terza")).toBeGreaterThan(titles.lastIndexOf("Seconda"));
  expect(held(c.frames).rows.get(made.id)!.title).toBe("Terza");
});

it("with the engine: an approval older than the attach is in the baseline", async () => {
  const { engine, root } = await engineWithGate();
  const made = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root, title: "Chiede" })) as Conversation;
  engine.approvals.set("p1", { data: { id: "p1", conversationId: made.id, runId: "r", title: "Permesso", detail: "" } } as never);
  const hub = new CatalogHub(engine.catalogSource());
  const c = client();
  hub.attach(c.live);
  expect(c.frames[0]!.rows.find((r: { id: string }) => r.id === made.id).waiting).toBe(true);
  expect(JSON.stringify(c.frames)).not.toContain("Permesso");
});

it("with the engine: a chat's state is its Computer's: archived, unarchived, pinned, a project hidden, each arrives as a change of the rows it touches", async () => {
  let saved: unknown = null;
  const { engine, root } = await engineWithGate({ sidebar: sidebarDocument({ get: async () => saved as never, save: async (next) => void (saved = next) }) });
  await engine.request({ method: "sidebar.get" });
  const one = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root, title: "Uno" })) as Conversation;
  const two = (await engine.request({ method: "conversation.create", provider: "codex", cwd: root, title: "Due" })) as Conversation;
  const other = join(root, "altro");
  await import("node:fs/promises").then((fs) => fs.mkdir(other));
  const three = (await engine.request({ method: "conversation.create", provider: "codex", cwd: other, title: "Tre" })) as Conversation;
  const hub = new CatalogHub(engine.catalogSource());
  engine.listeners.add((push) => hub.push(push));
  const c = client();
  hub.attach(c.live);
  const last = () => c.frames.at(-1)!;
  const apply = (op: object) => engine.request({ method: "sidebar.apply", ops: [op as never] });
  await apply({ type: "chat.archive", id: one.id, archived: true });
  expect(last()).toMatchObject({ type: "catalog.rows", upsert: [{ id: one.id, archived: true }], remove: [] });
  await apply({ type: "chat.archive", id: one.id, archived: false });
  expect(last().upsert).toEqual([expect.not.objectContaining({ archived: expect.anything() })]);
  expect(last().upsert[0].id).toBe(one.id);
  await apply({ type: "chat.pin", id: two.id, pinned: true });
  expect(last()).toMatchObject({ type: "catalog.rows", upsert: [{ id: two.id, pinned: true }] });
  // A project hidden: every chat of it, and no other.
  await apply({ type: "project.hide", cwd: root, hidden: true });
  expect(last().upsert.map((r: { id: string }) => r.id).sort()).toEqual([one.id, two.id].sort());
  expect(last().upsert.every((r: { hidden?: boolean }) => r.hidden === true)).toBe(true);
  expect(held(c.frames).rows.get(three.id)!.hidden).toBeUndefined();
  // Something of the arrangement that is no chat's state moves no row.
  const count = c.frames.length;
  await apply({ type: "width.set", width: 300 });
  expect(c.frames).toHaveLength(count);
});

it("a row built for another Computer carries silent exactly while its run is silent, as one delta at each change", () => {
  const s = source([chat("a", 2, { state: "running", runId: "r1" }), chat("b", 1)]);
  const quiet = new Set<string>();
  s.src.silent = (id, runId) => quiet.has(id) && runId === "r1";
  const hub = new CatalogHub(s.src);
  const c = client();
  hub.attach(c.live);
  expect(held(c.frames).rows.get("a")).not.toHaveProperty("silent");
  // The silence begins: the engine pushes the chat's committed record; one delta, the row with the flag.
  quiet.add("a");
  hub.push(changed(s.conversations.get("a")!));
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", remove: [] });
  expect(c.frames.at(-1)!.upsert).toEqual([expect.objectContaining({ id: "a", silent: true })]);
  expect(catalogRowSchema.parse(c.frames.at(-1)!.upsert[0])).toMatchObject({ silent: true });
  // A reader that comes now gets it in its baseline.
  const late = client();
  hub.attach(late.live);
  expect(held(late.frames).rows.get("a")).toMatchObject({ silent: true });
  // The same record again changes nothing: no frame.
  const sent = c.frames.length;
  hub.push(changed(s.conversations.get("a")!));
  expect(c.frames.length).toBe(sent);
  // It ends: one delta, the row without it; a chat with no run is never said silent.
  quiet.delete("a");
  hub.push(changed(s.conversations.get("a")!));
  expect(held(c.frames).rows.get("a")).not.toHaveProperty("silent");
  quiet.add("b");
  hub.push(changed(s.conversations.get("b")!));
  expect(held(c.frames).rows.get("b")).not.toHaveProperty("silent");
});

it("the deadlines of one tick reach another Computer as one update, the catalogue sorted once, as the engine tells them", async () => {
  const { vi } = await import("vitest");
  const { Silence, SILENT_AFTER } = await import("./silence");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  try {
    const rows = Array.from({ length: 128 }, (_, i) => chat(`r${i}`, i + 1, { state: "running", runId: `run-${i}` }));
    const s = source([...rows, ...Array.from({ length: 1000 }, (_, i) => chat(`idle${i}`, 2000 + i))]);
    let silence: InstanceType<typeof Silence> | undefined;
    s.src.silent = (id, runId) => silence?.is(id, runId) ?? false;
    const hub = new CatalogHub(s.src);
    const c = client();
    hub.attach(c.live);
    const sorts = vi.spyOn(hub as unknown as { chosen: () => unknown }, "chosen");
    // As Engine.silenceChanged: the chats of one tick in ONE push, a wake alone.
    const tell = (ids: readonly string[]) => hub.push({ type: "events", events: ids.map((id) => ({ type: "conversation", conversation: s.conversations.get(id)!, seq: 0 }) as never) });
    silence = new Silence((id) => tell([id]), undefined, tell);
    for (const r of rows) silence.opened(r.id, r.runId!);
    const frames = c.frames.length;
    vi.advanceTimersByTime(SILENT_AFTER);
    const deltas = c.frames.slice(frames);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]!.upsert).toHaveLength(128);
    expect(deltas[0]!.upsert.every((r: { silent?: true }) => r.silent)).toBe(true);
    expect(sorts).toHaveBeenCalledTimes(1);
    // A wake: one row, at once, alone.
    silence.heard("r5");
    expect(c.frames.slice(frames + 1)).toEqual([expect.objectContaining({ upsert: [expect.objectContaining({ id: "r5" })] })]);
    expect(c.frames.at(-1)!.upsert[0]).not.toHaveProperty("silent");
    silence.close();
  } finally {
    vi.useRealTimers();
  }
});

it("bot-remoto (rule 5): a Bot's row carries its response view, and a change of it reaches the reader", async () => {
  const bot = (id: string, display?: string) =>
    chat(id, 10, { bot: { name: `Bot ${id}`, label: "", description: "", shape: "cloud", color: "green", photo: "", ...(display ? { display } : {}) } as never });
  const s = source([bot("b-final", "final"), bot("b-messages", "messages"), bot("b-full", "full"), bot("b-before")]);
  const hub = new CatalogHub(s.src);
  const reader = client();
  hub.attach(reader.live);
  const { rows } = held(reader.frames);
  expect(rows.get("b-final")?.bot).toMatchObject({ shape: "cloud", color: "green", display: "final" });
  expect(rows.get("b-messages")?.bot).toMatchObject({ display: "messages" });
  expect(rows.get("b-full")?.bot).toMatchObject({ display: "full" });
  // A record that names none (a Bot written before the field): its row names none, drawn by its page.
  expect(rows.get("b-before")?.bot).not.toHaveProperty("display");
  // Switched to the whole activity on that Computer: the reader hears it in the next frame.
  const now = { ...bot("b-messages", "full"), updatedAt: 11 };
  s.conversations.set("b-messages", now);
  hub.push(changed(now));
  expect(held(reader.frames).rows.get("b-messages")?.bot).toMatchObject({ display: "full" });
});

it("delivery 4: Bots at rest are rows, kept first in the cut, counted; a deleted one is withdrawn with the count in the same frame", async () => {
  const bot = (id: string, updatedAt: number) => chat(id, updatedAt, { bot: { name: `Bot ${id}`, label: "", description: "", shape: "cloud", color: "green", photo: "", display: "messages" } as never });
  // More chats than a catalog holds, every one more recent than the three Bots at rest.
  const chats = Array.from({ length: CATALOG_MAX_ROWS + 5 }, (_, i) => chat(`c${i}`, 1000 + i));
  const bots = [bot("b1", 1), bot("b2", 2), bot("b3", 3)];
  const s = source([...chats, ...bots]);
  const hub = new CatalogHub(s.src);
  const reader = client();
  hub.attach(reader.live);
  const baseline = reader.frames[0]!;
  expect(baseline.bots).toEqual({ total: 3 });
  expect(baseline.total).toBe(CATALOG_MAX_ROWS + 8);
  const { rows } = held(reader.frames);
  expect(rows.size).toBe(CATALOG_MAX_ROWS);
  for (const id of ["b1", "b2", "b3"]) expect(rows.get(id)?.bot).toMatchObject({ shape: "cloud", color: "green" });
  // Sent in the catalog's order, the most recent first: the Bots at rest last.
  expect(baseline.rows.slice(-3).map((r: { id: string }) => r.id)).toEqual(["b3", "b2", "b1"]);
  // A Bot deleted: withdrawn, and the count says so in the same frame.
  const gone = { ...bots[1]!, botDeletedAt: 5, updatedAt: 5 };
  s.conversations.set("b2", gone);
  hub.push(changed(gone));
  const delta = reader.frames.at(-1)!;
  expect(delta).toMatchObject({ type: "catalog.rows", remove: ["b2"], bots: { total: 2 } });
  // A change that moves no Bot says no count: the reader keeps what it holds.
  const later = { ...chats[0]!, title: "rinominata", updatedAt: 9_999_999 };
  s.conversations.set(later.id, later);
  hub.push(changed(later));
  expect(reader.frames.at(-1)).not.toHaveProperty("bots");
});
