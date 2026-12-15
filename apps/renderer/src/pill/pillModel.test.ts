import { describe, expect, it, vi } from "vitest";
import type { ChatPresence, Conversation, OrchestraAsk } from "@cadrega/contracts";
import type { OrchestraNode } from "../orchestraTree";

// orchestraTree reads the usage page's labels, which touch the page on import.
vi.mock("../UsageActivity", () => ({ countLabel: (n: number) => `${n}`, dollarLabel: (n: number) => `$${n.toFixed(2)}` }));
const { pillCards, pillRows, nested } = await import("./pillModel");

const NOW = 10_000_000;
const chat = (id: string, more: Partial<Conversation> = {}): Conversation =>
  ({ id, title: id, cwd: "/", provider: "codex", model: "", state: "idle", runId: null, updatedAt: NOW - 1000, createdAt: NOW - 5000, ...more }) as Conversation;
const startedBy = (id: string, root: string, more: Partial<Conversation> = {}, parent = root) =>
  chat(id, { provider: "claude", orchestra: { parent, root, depth: 1, key: id, context: "none" } as unknown as Conversation["orchestra"], ...more });
const cards = (conversations: Conversation[], since = NOW - 60_000, extra: Partial<Parameters<typeof pillCards>[0]> = {}) =>
  pillCards({ conversations, approvals: [], since, now: NOW, ...extra });

describe("the pill's cards (pillModel.ts)", () => {
  it("takes each chat's FIRST approval, read once for the whole catalogue (as `find` did per chat)", () => {
    const first = { id: "p1", conversationId: "w", title: "Prima" } as unknown as Parameters<typeof pillCards>[0]["approvals"][number];
    const second = { id: "p2", conversationId: "w", title: "Seconda" } as unknown as typeof first;
    const other = { id: "p3", conversationId: "x", title: "Altra" } as unknown as typeof first;
    const out = cards([chat("w", { state: "running" }), chat("x", { state: "running" }), chat("y", { state: "running" })], NOW - 60_000, { approvals: [first, second, other] });
    expect(out.find((c) => c.c.id === "w")).toMatchObject({ kind: "waiting", approval: { id: "p1" } });
    expect(out.find((c) => c.c.id === "x")).toMatchObject({ kind: "waiting", approval: { id: "p3" } });
    expect(out.find((c) => c.c.id === "y")?.approval).toBeUndefined();
  });

  it("draws the chats an agent started inside their starter's card, never as cards of their own", () => {
    const list = [chat("dir", { state: "completed" }), startedBy("a", "dir", { state: "running" }), startedBy("b", "dir", { state: "completed" })];
    const out = cards(list);
    expect(out.map((c) => c.c.id)).toEqual(["dir"]);
    // Its own turn has ended, its chats work: the work is at work.
    expect(out[0]).toMatchObject({ kind: "running", atWork: 1 });
    expect(out[0]!.started.map((c) => c.id)).toEqual(["a", "b"]);
    expect(nested(list[1]!, new Map(list.map((c) => [c.id, c])))).toBe(true);
  });

  it("gives a started chat its own card when its starter is gone, and one the person detached", () => {
    const orphan = startedBy("a", "gone", { state: "running" });
    const detached = chat("d", { state: "running", orchestraWas: { parent: "dir", key: "d", at: 1 } });
    expect(cards([orphan, detached]).map((c) => c.c.id).sort()).toEqual(["a", "d"]);
  });

  it("waits for the person while a chat of the tree asks, or the work's budget or tree is used up, and puts that card first", () => {
    const ask: OrchestraAsk = { chat: "a", at: NOW - 10, kind: "question", question: "Quale branch?" };
    const asking = chat("dir", { state: "completed", updatedAt: NOW - 50_000, orchestraAsks: [ask] });
    const over = chat("money", { state: "idle", updatedAt: NOW - 40_000, orchestraOver: { at: NOW - 40_000 } });
    const busy = chat("busy", { state: "running", updatedAt: NOW - 100 });
    const out = cards([busy, asking, startedBy("a", "dir", { state: "approval" }), over]);
    expect(out.map((c) => [c.c.id, c.kind])).toEqual([
      ["dir", "waiting"],
      ["money", "waiting"],
      ["busy", "running"],
    ]);
    expect(out[0]!.asks).toEqual([ask]);
  });

  it("keeps what ended as news only while the pill was on, and a card closed with × until its work moves again", () => {
    const old = chat("old", { state: "completed", updatedAt: NOW - 120_000 });
    const fresh = chat("fresh", { state: "completed", updatedAt: NOW - 1_000 });
    expect(cards([old, fresh]).map((c) => c.c.id)).toEqual(["fresh"]);
    expect(cards([fresh], NOW - 60_000, { dismissed: { fresh: NOW - 1_000 } })).toEqual([]);
    // The tree's time is the card's: a started chat that moved brings it back.
    const dir = chat("dir", { state: "completed", updatedAt: NOW - 30_000 });
    const kid = startedBy("k", "dir", { state: "completed", updatedAt: NOW - 500 });
    expect(cards([dir, kid], NOW - 60_000, { dismissed: { dir: NOW - 30_000 } }).map((c) => c.c.id)).toEqual(["dir"]);
  });

  it("has no card for Bots, group chats and chats at rest with nothing to say", () => {
    const list = [chat("bot", { state: "running", bot: {} as never }), chat("group", { state: "running", group: {} as never }), chat("rest")];
    expect(cards(list)).toEqual([]);
  });
});

const node = (id: string, presence: Partial<ChatPresence> = {}, children: OrchestraNode[] = []): OrchestraNode => ({
  chat: { id, key: id, title: id, provider: "claude", state: "running", ...presence },
  depth: 0,
  children,
  startedAt: 1000,
  endedAt: null,
});
const done = (id: string, presence: Partial<ChatPresence> = {}) => node(id, { state: "completed", settled: true, chatsAtWork: 0, ...presence });
const cuts = () => undefined;
const shape = (rows: ReturnType<typeof pillRows>) =>
  rows.map((r) => (r.kind === "chat" ? `${"  ".repeat(r.depth)}${r.node.chat.id}` : r.kind === "more" ? `+${r.nodes.length} more` : `${"  ".repeat(r.depth)}${r.nodes.length} done`));

describe("a card's tree in the pill (pillRows)", () => {
  it("reads a small session whole: each chat at work, its own chats under it, the finished folded where they live", () => {
    const tree = [node("a", {}, [node("a1"), done("a2")]), node("b"), done("c")];
    expect(shape(pillRows(tree, { cuts }))).toEqual(["a", "  a1", "  1 done", "b", "1 done"]);
  });

  it("folds the first level's other chats at work past three in sight, never one alone, and opens them on request", () => {
    const four = ["a", "b", "c", "d"].map((id) => node(id));
    expect(shape(pillRows(four, { cuts }))).toEqual(["a", "b", "c", "d"]);
    const nine = ["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((id) => node(id));
    expect(shape(pillRows([...nine, done("z")], { cuts }))).toEqual(["a", "b", "c", "+6 more", "1 done"]);
    expect(shape(pillRows(nine, { cuts, open: true }))).toHaveLength(9);
  });

  it("never folds what ended badly and is still news with those at work", () => {
    const failed = node("x", { state: "failed", unread: true });
    const tree = [...["a", "b", "c", "d", "e"].map((id) => node(id)), failed];
    expect(shape(pillRows(tree, { cuts }))).toEqual(["a", "b", "c", "+2 more", "x"]);
  });

  it("leaves to «Per te» the chats it holds, keeping their own chats in their place", () => {
    const tree = [node("asks", { state: "approval", asks: true }, [node("kid")]), node("b")];
    expect(shape(pillRows(tree, { cuts, inForYou: new Set(["asks"]) }))).toEqual(["kid", "b"]);
  });
});

describe("what Consenti allows (fullRequest, the consent guard)", () => {
  it("shows the request exactly, and allows it only when plainly readable", async () => {
    const { fullRequest } = await import("./pillModel");
    expect(fullRequest({ detail: "pnpm test", resource: "" })).toMatchObject({ whole: true, fits: true, parts: [{ text: "pnpm test", code: true }] });
    // Never trimmed: what is shown is what is allowed.
    expect(fullRequest({ detail: " pnpm test", resource: "" }).parts[0]!.text).toBe(" pnpm test");
    for (const odd of [" pnpm test", "pnpm test ", "pnpm\ttest", "pnpm\u00a0test", "echo \u202Etxt.safe\u202C", "rm\u200b -rf x", "\ufeffls", "a\rb"])
      expect(fullRequest({ detail: odd, resource: "" })).toMatchObject({ whole: true, fits: false });
    expect(fullRequest({ detail: "line1\nline2\nline3", resource: "" }).fits).toBe(true);
    expect(fullRequest({ detail: "x".repeat(241), resource: "" })).toMatchObject({ whole: false, fits: false });
  });

  it("lets a button answer only the permission drawn in its place, as drawn", async () => {
    const { consentShown, consentShownNow } = await import("./pillModel");
    expect(consentShown("ask:a", "p1", "cmd")).toBe("p1");
    expect(consentShownNow("ask:a", "p1", "cmd")).toBe(true);
    // Another permission drawn in its place: the first one's buttons resolve nothing.
    consentShown("ask:a", "p2", "cmd");
    expect(consentShownNow("ask:a", "p1", "cmd")).toBe(false);
    // The same permission changed: its old text answers nothing.
    consentShown("ask:a", "p2", "cmd --force");
    expect(consentShownNow("ask:a", "p2", "cmd")).toBe(false);
    expect(consentShownNow("ask:b", "p2", "cmd --force")).toBe(false);
  });
});
