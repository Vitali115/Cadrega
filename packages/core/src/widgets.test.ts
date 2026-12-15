import { describe, expect, it } from "vitest";
import type { Conversation, VisualRef } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import { WidgetIndex, type WidgetChats } from "./widgets";

const sha = (n: number) => n.toString(16).padStart(64, "0");
const widget = (n: number, title = `Widget ${n}`): VisualRef => ({ kind: "widget", sha256: sha(n), width: 916, height: 400, posters: { dark: `${sha(n).slice(0, 20)}.916x400.dark.jpg` }, title });
const chat = (id: string, extra: Partial<Conversation> = {}) => ({ id, title: `Chat ${id}`, cwd: `/p/${id}`, provider: "claude", ...extra }) as Conversation;

/** A journal as the worker answers: rows by chat, last saves by chat, reads counted. */
function journal(rows: { conversationId: string; itemId: string; seq: number; createdAt?: number; visual: VisualRef }[], times: Record<string, number>) {
  const asked: string[][] = [];
  return {
    asked,
    times,
    storage: {
      visuals: async (ids: string[]) => {
        asked.push(ids);
        return rows.filter((r) => ids.includes(r.conversationId));
      },
      conversationTimes: async () => ({ ...times }),
    },
  };
}
const chats = (list: Conversation[], extra: Partial<WidgetChats> = {}): WidgetChats => ({ conversations: list, archived: new Set(), running: new Set(), ...extra });

describe("the Widget panel's list", () => {
  it("lists every chat's pages newest first, a page at a time, the next page from the cursor", async () => {
    const rows = [
      { conversationId: "a", itemId: "a1", seq: 1, createdAt: 1_000, visual: widget(1) },
      { conversationId: "b", itemId: "b1", seq: 2, createdAt: 2_000, visual: widget(2) },
      { conversationId: "a", itemId: "a2", seq: 3, createdAt: 3_000, visual: widget(3) },
      { conversationId: "c", itemId: "c1", seq: 4, createdAt: 4_000, visual: widget(4) },
    ];
    const j = journal(rows, { a: 3_500, b: 2_500, c: 4_500 });
    const index = new WidgetIndex(j.storage);
    const all = [chat("a"), chat("b"), chat("c")];
    const first = await index.list({ limit: 2 }, chats(all));
    expect(first.widgets.map((w) => w.itemId)).toEqual(["c1", "a2"]);
    expect(first.next).toBe("3000/a/3");
    const second = await index.list({ limit: 2, before: first.next }, chats(all));
    expect(second.widgets.map((w) => w.itemId)).toEqual(["b1", "a1"]);
    expect(second.next).toBeUndefined();
    // What the grid needs: the page, the message, the chat.
    expect(first.widgets[0]).toMatchObject({ itemId: "c1", conversationId: "c", createdAt: 4_000, visual: { sha256: sha(4), posters: { dark: expect.any(String) } }, chat: { title: "Chat c", provider: "claude", cwd: "/p/c" } });
  });

  it("leaves out the pages of deleted Bots (the Cestino); keeps archived chats, said so; marks Bots and started chats", async () => {
    const rows = [
      { conversationId: "gone", itemId: "g1", seq: 1, createdAt: 5_000, visual: widget(1) },
      { conversationId: "bot", itemId: "t1", seq: 2, createdAt: 4_000, visual: widget(2) },
      { conversationId: "old", itemId: "o1", seq: 3, createdAt: 3_000, visual: widget(3) },
      { conversationId: "kid", itemId: "k1", seq: 4, createdAt: 2_000, visual: widget(4) },
    ];
    const j = journal(rows, { gone: 5_000, bot: 4_000, old: 3_000, kid: 2_000 });
    const list = await new WidgetIndex(j.storage).list(
      { limit: 10 },
      chats([chat("gone", { bot: {} as never, botDeletedAt: 1 }), chat("bot", { bot: {} as never }), chat("old"), chat("kid", { orchestra: {} as never })], { archived: new Set(["old"]) }),
    );
    expect(list.widgets.map((w) => w.itemId)).toEqual(["t1", "o1", "k1"]);
    expect(list.widgets.map((w) => w.chat)).toEqual([
      { title: "Chat bot", provider: "claude", bot: true },
      { title: "Chat old", provider: "claude", cwd: "/p/old", archived: true },
      { title: "Chat kid", provider: "claude", cwd: "/p/kid", started: true },
    ]);
  });

  it("searches the page's title and the chat's, every word, accents aside; keeps one chat's or one project's", async () => {
    const rows = [
      { conversationId: "a", itemId: "a1", seq: 1, createdAt: 1_000, visual: widget(1, "Vendite per città") },
      { conversationId: "b", itemId: "b1", seq: 2, createdAt: 2_000, visual: widget(2, "Grafico") },
      { conversationId: "c", itemId: "c1", seq: 3, createdAt: 3_000, visual: widget(3, "Tabella") },
    ];
    const j = journal(rows, { a: 1_000, b: 2_000, c: 3_000 });
    const index = new WidgetIndex(j.storage);
    const all = [chat("a"), chat("b", { title: "Report delle vendite" }), chat("c", { projectless: true })];
    expect((await index.list({ limit: 10, search: "vendite" }, chats(all))).widgets.map((w) => w.itemId)).toEqual(["b1", "a1"]);
    expect((await index.list({ limit: 10, search: "citta vendite" }, chats(all))).widgets.map((w) => w.itemId)).toEqual(["a1"]);
    expect((await index.list({ limit: 10, search: "grafico report" }, chats(all))).widgets.map((w) => w.itemId)).toEqual(["b1"]);
    expect((await index.list({ limit: 10, conversationId: "c" }, chats(all))).widgets.map((w) => w.itemId)).toEqual(["c1"]);
    expect((await index.list({ limit: 10, cwd: "/p/a" }, chats(all))).widgets.map((w) => w.itemId)).toEqual(["a1"]);
    // A chat without a project is in no project.
    expect((await index.list({ limit: 10, cwd: "/p/c" }, chats(all))).widgets).toEqual([]);
  });

  it("reads again only the chats that changed, and a chat at work every time", async () => {
    const rows = [
      { conversationId: "a", itemId: "a1", seq: 1, createdAt: 1_000, visual: widget(1) },
      { conversationId: "b", itemId: "b1", seq: 2, createdAt: 2_000, visual: widget(2) },
    ];
    const j = journal(rows, { a: 1_000, b: 2_000 });
    const index = new WidgetIndex(j.storage);
    const all = [chat("a"), chat("b")];
    await index.list({ limit: 10 }, chats(all));
    expect(j.asked).toEqual([["b", "a"]]);
    await index.list({ limit: 10 }, chats(all));
    expect(j.asked).toHaveLength(1);
    j.times.a = 9_000;
    rows.push({ conversationId: "a", itemId: "a2", seq: 3, createdAt: 8_000, visual: widget(3) });
    const after = await index.list({ limit: 10 }, chats(all));
    expect(j.asked.at(-1)).toEqual(["a"]);
    expect(after.widgets.map((w) => w.itemId)).toEqual(["a2", "b1", "a1"]);
    // Its turn runs: what it shows is newer than its last save.
    rows.push({ conversationId: "b", itemId: "b2", seq: 4, createdAt: 10_000, visual: widget(4) });
    const running = await index.list({ limit: 10 }, chats(all, { running: new Set(["b"]) }));
    expect(j.asked.at(-1)).toEqual(["b"]);
    expect(running.widgets[0]!.itemId).toBe("b2");
  });

  it("stops reading once no chat left can hold a newer page: thousands of chats, the first page reads the newest", async () => {
    const rows = Array.from({ length: 2_000 }, (_, i) => ({ conversationId: `c${i}`, itemId: `i${i}`, seq: i + 1, createdAt: 1_000 + i, visual: widget(i + 1) }));
    const times = Object.fromEntries(rows.map((r) => [r.conversationId, r.createdAt + 10]));
    const j = journal(rows, times);
    const list = await new WidgetIndex(j.storage).list({ limit: 60 }, chats(rows.map((r) => chat(r.conversationId))));
    expect(list.widgets).toHaveLength(60);
    expect(list.widgets[0]!.itemId).toBe("i1999");
    expect(list.next).toBe(`${1_000 + 1_940}/c1940/1941`);
    // 60 chats wanted, read 24 at a time: three reads, not eighty-four.
    expect(j.asked.length).toBe(3);
  });
});

describe("the list's cursor", () => {
  it("skips nothing when widgets share a time across a page's end (imported chats)", async () => {
    // Five shown at the same moment in three chats, and one older.
    const rows = [
      { conversationId: "a", itemId: "a1", seq: 1, createdAt: 7_000, visual: widget(1) },
      { conversationId: "a", itemId: "a2", seq: 2, createdAt: 7_000, visual: widget(2) },
      { conversationId: "b", itemId: "b1", seq: 1, createdAt: 7_000, visual: widget(3) },
      { conversationId: "c", itemId: "c1", seq: 5, createdAt: 7_000, visual: widget(4) },
      { conversationId: "c", itemId: "c2", seq: 6, createdAt: 7_000, visual: widget(5) },
      { conversationId: "c", itemId: "c0", seq: 1, createdAt: 1_000, visual: widget(6) },
    ];
    // The chats' last saves are the same moment too: none may be left unread for it.
    const j = journal(rows, { a: 7_000, b: 7_000, c: 7_000 });
    const index = new WidgetIndex(j.storage);
    const all = [chat("a"), chat("b"), chat("c")];
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const list = await index.list({ limit: 2, ...(before ? { before } : {}) }, chats(all));
      seen.push(...list.widgets.map((w) => w.itemId));
      before = list.next;
      if (!before) break;
    }
    expect(seen).toEqual(["c2", "c1", "b1", "a2", "a1", "c0"]);
  });
});

describe("the journal's pages for the panel", () => {
  it("reads a chat's own pages of the main lane, valid ones only", () => {
    const db = new Database(":memory:");
    const insert = (db as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): void } } }).db.prepare(
      "INSERT INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq,detail,scope_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    const add = (id: string, chatId: string, seq: number, detail: object, scope = "root") =>
      insert.run(id, chatId, "r", "tool", "show_widget", "", "completed", "claude", seq, seq, JSON.stringify(detail), scope);
    add("w1", "a", 1, { createdAt: 10, visual: widget(1) });
    add("w2", "a", 2, { createdAt: 20, visual: { ...widget(2), empty: true } });
    add("w3", "a", 3, { createdAt: 30, visual: { kind: "app", callId: "11111111-1111-4111-8111-111111111111", sha256: sha(3), width: 1, posters: {} } });
    add("w4", "a", 4, { createdAt: 40, visual: widget(4) }, "agent-1");
    add("w5", "b", 5, { createdAt: 50, visual: { kind: "board", artifactId: "22222222-2222-4222-8222-222222222222", board: "chat-1", sha256: sha(5), width: 800, posters: {} } });
    add("t1", "a", 6, { createdAt: 60 });
    expect(db.visuals(["a", "b"]).map((r) => [r.conversationId, r.itemId, r.createdAt, r.visual.kind])).toEqual([
      ["a", "w1", 10, "widget"],
      ["b", "w5", 50, "board"],
    ]);
  });
});
