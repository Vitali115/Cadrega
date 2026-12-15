import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ANTIGRAVITY_PAGE_BYTES,
  CURSOR_TOKEN_LENGTH,
  ERROR_BYTES,
  ORCHESTRA_BOUNDS,
  OrchestraToolError,
  OwnerQueue,
  PAGE_BYTES,
  PageCursors,
  composePage,
  hoistPage,
  listConflicts,
  listKey,
  nestRows,
  normalizeListInput,
  orchestraFailure,
  pageBudgetFor,
  planReceipts,
  resultBytes,
  unknownRef,
  type ListOptions,
  type PageInfo,
  type PageUnit,
  type Row,
} from "./orchestra-pages";
import { boundedError, boundedResult, toolResultBytes } from "./mcp-authority";
import { catalogSelection, composeCatalog, normalizeQuery, type CatalogModel } from "./orchestra-catalog";

const expectCode = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(OrchestraToolError);
    expect((error as OrchestraToolError).code).toBe(code);
    return error as OrchestraToolError;
  }
  throw new Error(`expected ${code}`);
};

describe("list input", () => {
  it("lists compact by default in v2, full in v1 and whenever detail is asked", () => {
    expect(normalizeListInput({}).options.view).toBe("compact");
    expect(normalizeListInput({}, { listVersion: 1 }).options.view).toBe("full");
    expect(normalizeListInput({ answers: true }).options.view).toBe("full");
    expect(normalizeListInput({ tail: true }).options.view).toBe("full");
    expect(normalizeListInput({ of: ["a"] }).options.view).toBe("full");
    // An explicit view rules the metadata, never the answers asked.
    const r = normalizeListInput({ answers: true, view: "compact" });
    expect(r.options.view).toBe("compact");
    expect(r.detail).toBe(true);
    expect(normalizeListInput({}).options.limit).toBe(20);
  });
  it("tells a field left out from one given its default", () => {
    const left = normalizeListInput({});
    const given = normalizeListInput({ unread: false, state: "all", limit: 20 });
    expect(left.options).toEqual(given.options);
    expect([...left.explicit]).toEqual([]);
    expect([...given.explicit].sort()).toEqual(["limit", "state", "unread"]);
  });
  it("reads unread as the spec says: alone it is state unread, with a state both hold, false filters nothing", () => {
    expect(normalizeListInput({ unread: true }).options).toMatchObject({ state: "unread", unread: false });
    expect(normalizeListInput({ unread: true, state: "active" }).options).toMatchObject({ state: "active", unread: true });
    expect(normalizeListInput({ unread: false, state: "failed" }).options).toMatchObject({ state: "failed", unread: false });
  });
  it("normalizes of and refuses what is not an option", () => {
    expect(normalizeListInput({ of: [" b", "a", "b", ""] }).options.of).toEqual(["a", "b"]);
    expectCode(() => normalizeListInput({ limit: 51 }), "invalid_input");
    expectCode(() => normalizeListInput({ limit: 0 }), "invalid_input");
    expectCode(() => normalizeListInput({ limit: 2.5 }), "invalid_input");
    expectCode(() => normalizeListInput({ state: "done" }), "invalid_input");
    expectCode(() => normalizeListInput({ cursor: "" }), "invalid_input");
    expectCode(() => normalizeListInput({ cursor: "x".repeat(257) }), "invalid_input");
  });
  it("names the options given again that differ from a cursor's", () => {
    const stored = normalizeListInput({ state: "active", limit: 10 }).options;
    expect(listConflicts(normalizeListInput({ cursor: "c" }), stored)).toEqual([]);
    expect(listConflicts(normalizeListInput({ cursor: "c", state: "active", limit: 10 }), stored)).toEqual([]);
    expect(listConflicts(normalizeListInput({ cursor: "c", state: "failed" }), stored)).toEqual(["state"]);
    expect(listConflicts(normalizeListInput({ cursor: "c", limit: 20, view: "full" }), stored).sort()).toEqual(["limit", "view"]);
  });
});

describe("cursors", () => {
  const binding = (owner: string, options: ListOptions = normalizeListInput({}).options) => ({
    owner,
    tool: "orchestra_list",
    options,
    key: listKey(options),
  });
  const units = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `chat-${i}`, version: `v${i}` }));

  it("mints random 128-bit tokens bound to one position", () => {
    const cursors = new PageCursors<ListOptions>();
    const lease = cursors.freeze(binding("A"), units(10));
    const t1 = lease.mint({ index: 3 });
    const t2 = lease.mint({ index: 3 });
    lease.release();
    expect(t1).toMatch(/^oc1_[0-9a-f]{32}$/);
    expect(t1).toHaveLength(CURSOR_TOKEN_LENGTH);
    expect(t1).not.toBe(t2);
    const again = cursors.resume(t1, { owner: "A", tool: "orchestra_list" });
    expect(again.position).toEqual({ index: 3 });
    expect(again.selection.units.map((u) => u.id)).toEqual(units(10).map((u) => u.id));
    again.release();
    // A replay of the same cursor gives the same page again.
    const replay = cursors.resume(t1, { owner: "A", tool: "orchestra_list" });
    expect(replay.position).toEqual({ index: 3 });
    replay.release();
  });
  it("keeps no selection a page never went on from", () => {
    const cursors = new PageCursors();
    cursors.freeze(binding("A"), units(5)).release();
    expect(cursors.diagnostics()).toMatchObject({ selections: 0, tokens: 0, bytes: 0 });
  });
  it("refuses another chat's or tool's cursor, and options that differ, as cursor_mismatch", () => {
    const cursors = new PageCursors<ListOptions>();
    const stored = normalizeListInput({ state: "active" }).options;
    const lease = cursors.freeze(binding("A", stored), units(5));
    const token = lease.mint({ index: 2 });
    lease.release();
    expectCode(() => cursors.resume(token, { owner: "B", tool: "orchestra_list" }), "cursor_mismatch");
    expectCode(() => cursors.resume(token, { owner: "A", tool: "orchestra_catalog" }), "cursor_mismatch");
    const request = normalizeListInput({ cursor: token, state: "failed" });
    const error = expectCode(
      () => cursors.resume(token, { owner: "A", tool: "orchestra_list", conflicts: (s) => listConflicts(request, s) }),
      "cursor_mismatch",
    );
    expect(error.message).toContain("state");
  });
  it("forgets a selection ten minutes after its last use: cursor_expired", () => {
    let now = 1_000_000;
    const cursors = new PageCursors({ now: () => now });
    const lease = cursors.freeze(binding("A"), units(5));
    const token = lease.mint({ index: 1 });
    lease.release();
    now += 9 * 60_000;
    cursors.resume(token, { owner: "A", tool: "orchestra_list" }).release();
    now += 9 * 60_000; // used 9 minutes ago: still kept
    cursors.resume(token, { owner: "A", tool: "orchestra_list" }).release();
    now += 10 * 60_000 + 1;
    expectCode(() => cursors.resume(token, { owner: "A", tool: "orchestra_list" }), "cursor_expired");
    expectCode(() => cursors.resume("oc1_00000000000000000000000000000000", { owner: "A", tool: "orchestra_list" }), "cursor_expired");
  });
  it("keeps four selections per chat, the least recently used let go, never one held", () => {
    let now = 0;
    const cursors = new PageCursors({ now: () => ++now });
    const tokens: string[] = [];
    // The first stays held while four more are made.
    const held = cursors.freeze(binding("A"), units(3));
    tokens.push(held.mint({ index: 1 }));
    for (let i = 0; i < 4; i++) {
      const lease = cursors.freeze(binding("A"), units(3));
      tokens.push(lease.mint({ index: 1 }));
      lease.release();
    }
    // Five kept now: the held one cannot go, so the oldest released one went.
    expectCode(() => cursors.resume(tokens[1]!, { owner: "A", tool: "orchestra_list" }), "cursor_expired");
    held.release();
    // Another chat's selections are its own.
    const b = cursors.freeze(binding("B"), units(3));
    const tb = b.mint({ index: 1 });
    b.release();
    cursors.resume(tb, { owner: "B", tool: "orchestra_list" }).release();
    expect(cursors.diagnostics().selections).toBe(5);
  });
  it("keeps all selections within their memory, and refuses one past it before any token", () => {
    let now = 0;
    const cursors = new PageCursors({ now: () => ++now, maxBytes: 32 * 1024 });
    const first = cursors.freeze(binding("A"), units(300));
    const t1 = first.mint({ index: 1 });
    first.release();
    const second = cursors.freeze(binding("B"), units(300));
    const t2 = second.mint({ index: 1 });
    second.release();
    expect(cursors.diagnostics().bytes).toBeLessThanOrEqual(32 * 1024);
    expectCode(() => cursors.resume(t1, { owner: "A", tool: "orchestra_list" }), "cursor_expired");
    cursors.resume(t2, { owner: "B", tool: "orchestra_list" }).release();
    const error = expectCode(() => cursors.freeze(binding("C"), units(5000)), "scope_too_large");
    expect(error.suggestions.length).toBeGreaterThan(0);
    expect(error.suggestions.length).toBeLessThanOrEqual(5);
  });
  it("ends a chat's selections with it", () => {
    const cursors = new PageCursors();
    const lease = cursors.freeze(binding("A"), units(3));
    const token = lease.mint({ index: 1 });
    lease.release();
    cursors.drop("A");
    expectCode(() => cursors.resume(token, { owner: "A", tool: "orchestra_list" }), "cursor_expired");
  });
});

describe("receipts", () => {
  const base = { chatId: "c", direct: true, view: "full" as const, answers: true };
  it("consumes the answer shown and the whole notes of a direct chat in full", () => {
    expect(
      planReceipts({
        ...base,
        answer: { reportKey: "r1", rendered: true },
        notes: [
          { id: "n1", whole: true },
          { id: "n2", whole: false },
        ],
      }),
    ).toEqual({ reports: [["c", "r1"]], notes: [["c", "n1"]] });
  });
  it("consumes no note in compact, where only their count is shown", () => {
    expect(planReceipts({ ...base, view: "compact", notes: [{ id: "n1", whole: true }] }).notes).toEqual([]);
    expect(planReceipts({ ...base, view: "compact", legacy: true, notes: [{ id: "n1", whole: true }] }).notes).toEqual([["c", "n1"]]);
  });
  it("never consumes a report for a tail alone, an answer not shown or not read, or without answers", () => {
    expect(planReceipts({ ...base, answers: false, answer: { reportKey: "r", rendered: true } }).reports).toEqual([]);
    expect(planReceipts({ ...base, answer: { reportKey: "r", rendered: false } }).reports).toEqual([]);
    expect(planReceipts({ ...base, answer: { reportKey: "r", rendered: true, unavailable: true } }).reports).toEqual([]);
  });
  it("never consumes anything of a grandchild, a busy or flying chat, an excluded row or a job", () => {
    const facts = { ...base, answer: { reportKey: "r", rendered: true }, notes: [{ id: "n", whole: true }] };
    for (const not of [{ direct: false }, { busy: true }, { flying: true }, { excluded: true }, { job: true }])
      expect(planReceipts({ ...facts, ...not })).toEqual({ reports: [], notes: [] });
  });
});

describe("pages", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `chat-${i}` }));
  const shape = (rows: Row[], page: PageInfo) => ({ working: 1, chats: rows, page });
  const unitOf = (id: string, extra: Row = {}, receipts?: PageUnit["receipts"]): PageUnit => ({
    id,
    row: { id, key: `k-${id}`, state: "completed", ...extra },
    ...(receipts ? { receipts } : {}),
  });

  it("fills a page by bytes, row by row, and says where the next starts", async () => {
    const big = "é🎉\"\\\n".repeat(400);
    const page = await composePage({
      units: ids(40),
      limit: 50,
      load: async (u) => unitOf(u.id, { answer: big }, { reports: [[u.id, `r-${u.id}`]] }),
      shape,
      mint: () => "oc1_" + "a".repeat(32),
      snapshotAt: 7,
    });
    expect(page.bytes).toBeLessThanOrEqual(PAGE_BYTES);
    expect(resultBytes(page.result)).toBe(page.bytes);
    const rows = (page.result as { chats: Row[] }).chats;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(40);
    expect(page.page).toMatchObject({ matched: 40, returned: rows.length, remaining: 40 - rows.length, snapshot_at: 7 });
    expect(page.page.next_cursor).toHaveLength(CURSOR_TOKEN_LENGTH);
    expect(page.next).toEqual({ index: rows.length });
    // Receipts of the rows returned, nothing else.
    expect(page.receipts.reports.map(([c]) => c)).toEqual(rows.map((r) => r.id));
  });
  it("pages through a selection whole, each unit once, with receipts only where returned", async () => {
    const all = ids(137);
    const seen: string[] = [];
    let start = { index: 0 };
    for (let n = 0; n < 50; n++) {
      const page = await composePage({
        units: all,
        start,
        limit: 20,
        load: async (u) => unitOf(u.id, { title: `Titolo ${u.id} 🧪 «prova»` }, { notes: [[u.id, `note-${u.id}`]] }),
        shape,
        snapshotAt: 0,
      });
      const rows = (page.result as { chats: Row[] }).chats.map((r) => String(r.id));
      expect(page.receipts.notes.map(([c]) => c)).toEqual(rows);
      seen.push(...rows);
      if (!page.next) break;
      start = page.next;
    }
    expect(seen).toEqual(all.map((u) => u.id));
  });
  it("loads at most two units at once, and only the page's candidates", async () => {
    let inFlight = 0;
    let most = 0;
    const loaded: string[] = [];
    await composePage({
      units: ids(30),
      limit: 5,
      load: async (u) => {
        inFlight++;
        most = Math.max(most, inFlight);
        loaded.push(u.id);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
        return unitOf(u.id);
      },
      shape,
      snapshotAt: 0,
    });
    expect(most).toBeLessThanOrEqual(2);
    expect(loaded.length).toBeLessThanOrEqual(5);
  });
  it("counts units gone since the freeze, and shows a changed one as a marker that consumes nothing", async () => {
    const page = await composePage({
      units: ids(4),
      limit: 10,
      load: async (u) =>
        u.id === "chat-1" ? undefined : u.id === "chat-2" ? { ...unitOf(u.id, {}, { reports: [[u.id, "r"]] }), changed: true } : unitOf(u.id),
      shape,
      snapshotAt: 0,
    });
    expect((page.result as { chats: Row[] }).chats).toEqual([
      expect.objectContaining({ id: "chat-0" }),
      { id: "chat-2", changed: true },
      expect.objectContaining({ id: "chat-3" }),
    ]);
    expect(page.page.changed).toBe(2);
    expect(page.receipts.reports).toEqual([]);
    expect(page.next).toBeUndefined();
  });
  it("tries a row alone without its optional metadata before cutting its text", async () => {
    const page = await composePage({
      units: ids(2),
      limit: 10,
      load: async (u) => ({
        ...unitOf(u.id, { doing: "x".repeat(30_000) }, { reports: [[u.id, "r"]] }),
        minimal: { id: u.id, key: `k-${u.id}`, state: "completed" },
      }),
      shape,
      snapshotAt: 0,
    });
    expect((page.result as { chats: Row[] }).chats[0]).toEqual({ id: "chat-0", key: "k-chat-0", state: "completed" });
    expect(page.receipts.reports).toEqual([["chat-0", "r"]]);
    expect(page.bytes).toBeLessThanOrEqual(PAGE_BYTES);
  });
  it("sends a pathological text in fragments of whole graphemes, confirmed only with the last", async () => {
    // Quotes and controls weigh up to seven bytes each once encoded twice; family emoji are long graphemes.
    const text = Array.from({ length: 6000 }, (_, i) => (i % 3 === 0 ? '"\u0001' : i % 3 === 1 ? "👨‍👩‍👧‍👦" : "è\\")).join("");
    const units = [{ id: "solo" }, { id: "after" }];
    const load = async (u: { id: string }): Promise<PageUnit> =>
      u.id === "solo"
        ? { ...unitOf("solo", { answer: text }, { reports: [["solo", "r-solo"]], notes: [["solo", "n1"]] }), text: { field: "answer", value: text, version: "v1" } }
        : unitOf("after", {}, { reports: [["after", "r-after"]] });
    let start: { index: number; offset?: number; part?: number; version?: string } = { index: 0 };
    const pieces: string[] = [];
    const receipts: Array<[string, string]> = [];
    let parts = 0;
    for (let n = 0; n < 200; n++) {
      const page = await composePage({ units, start, limit: 20, load, shape, snapshotAt: 0 });
      expect(page.bytes).toBeLessThanOrEqual(PAGE_BYTES);
      const rows = (page.result as { chats: Row[] }).chats;
      for (const row of rows)
        if (row.fragment) {
          parts++;
          const f = row.fragment as { part: number; offset: number; next_offset?: number; total: number };
          expect(f.part).toBe(parts);
          expect(f.offset).toBe(Array.from(pieces.join("")).length);
          expect(f.total).toBe(Array.from(text).length);
          pieces.push(String(row.answer));
          // Not the last: nothing consumed yet.
          if (f.next_offset !== undefined) expect(page.receipts.reports).toEqual([]);
        }
      receipts.push(...page.receipts.reports);
      if (!page.next) break;
      start = page.next;
    }
    expect(parts).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(text);
    // Every fragment ends on a grapheme: no family emoji is split.
    for (const piece of pieces) expect(piece.endsWith("‍")).toBe(false);
    expect(receipts).toEqual([
      ["solo", "r-solo"],
      ["after", "r-after"],
    ]);
  });
  it("leaves a text unread when it changed between its fragments", async () => {
    const text = '"'.repeat(20_000);
    let version = "v1";
    const load = async (): Promise<PageUnit> => ({
      ...unitOf("solo", { answer: text }, { reports: [["solo", "r"]] }),
      text: { field: "answer", value: text, version },
    });
    const first = await composePage({ units: [{ id: "solo" }], limit: 5, load, shape, snapshotAt: 0 });
    expect(first.next?.offset).toBeGreaterThan(0);
    version = "v2";
    const second = await composePage({ units: [{ id: "solo" }], start: first.next, limit: 5, load, shape, snapshotAt: 0 });
    expect((second.result as { chats: Row[] }).chats).toEqual([{ id: "solo", changed: true }]);
    expect(second.receipts.reports).toEqual([]);
    expect(second.page.changed).toBe(1);
  });
  it("refuses a row that fits no page even alone and has nothing to cut", async () => {
    await expect(
      composePage({ units: ids(1), limit: 5, load: async (u) => unitOf(u.id, { doing: "x".repeat(40_000) }), shape, snapshotAt: 0 }),
    ).rejects.toMatchObject({ code: "page_too_small" });
  });
  it("stops at an abort before anything is committed", async () => {
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(
      composePage({ units: ids(3), limit: 5, load: async (u) => unitOf(u.id), shape, snapshotAt: 0, signal: controller.signal }),
    ).rejects.toThrow("gone");
  });
});

describe("full view", () => {
  it("nests rows under their parent on the page, else under minimal context ancestors", () => {
    const rows: Row[] = [
      { id: "a", key: "a", parent_id: "root" },
      { id: "a1", key: "a1", parent_id: "a" },
      { id: "b2", key: "b2", parent_id: "b1" },
      { id: "b3", key: "b3", parent_id: "b1" },
      { id: "x", key: "x", parent_id: "zz" },
    ];
    const chain = (id: string) =>
      id === "b1"
        ? [
            { id: "b", key: "b" },
            { id: "b1", key: "b1" },
          ]
        : undefined;
    const nested = nestRows(rows, { root: "root", parentOf: (r) => r.parent_id as string, chain });
    expect(nested).toEqual([
      { id: "a", key: "a", parent_id: "root", chats: [{ id: "a1", key: "a1", parent_id: "a" }] },
      {
        id: "b",
        key: "b",
        context_only: true,
        chats: [
          {
            id: "b1",
            key: "b1",
            context_only: true,
            chats: [
              { id: "b2", key: "b2", parent_id: "b1" },
              { id: "b3", key: "b3", parent_id: "b1" },
            ],
          },
        ],
      },
      { id: "x", key: "x", parent_id: "zz" },
    ]);
  });
});

describe("failures", () => {
  it("names at most five of 500 names for an unknown one, within 2,048 bytes", () => {
    const names = Array.from({ length: 500 }, (_, i) => `ricerca-${i}-${"🧪".repeat(i % 7)}`);
    const error = unknownRef("ricerca-42", names);
    expect(error.suggestions).toHaveLength(5);
    expect(error.suggestions[0]).toBe("ricerca-42-");
    const sent = boundedError(orchestraFailure(error), ERROR_BYTES);
    expect(toolResultBytes(sent)).toBeLessThanOrEqual(ERROR_BYTES);
    const text = (sent.content[0] as { text: string }).text;
    expect(text.startsWith("unknown_ref:")).toBe(true);
    expect(text.split("·").length).toBeLessThanOrEqual(5);
  });
  it("says a validation failure by its paths, never echoing what was given", () => {
    const prompt = "SEGRETO-DEL-PROMPT ".repeat(5000);
    const schema = z.object({ prompt: z.string().max(10), role: z.number() }).strict();
    const parsed = schema.safeParse({ prompt, role: "x", extra: 1 });
    expect(parsed.success).toBe(false);
    const sent = boundedError(orchestraFailure(parsed.error), ERROR_BYTES);
    const text = (sent.content[0] as { text: string }).text;
    expect(text).not.toContain("SEGRETO");
    expect(text.startsWith("invalid_input:")).toBe(true);
    expect(toolResultBytes(sent)).toBeLessThanOrEqual(ERROR_BYTES);
  });
  it("cuts any failure to its bound, between code points", () => {
    const sent = boundedError("🎉\"".repeat(5000), ERROR_BYTES);
    expect(toolResultBytes(sent)).toBeLessThanOrEqual(ERROR_BYTES);
    const text = (sent.content[0] as { text: string }).text;
    expect(text.endsWith("…")).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(text)).toBe(false);
  });
  it("turns a result past the bound into a receipt that asks for no retry", () => {
    const sent = boundedResult({ stopped: Array.from({ length: 5000 }, (_, i) => `chat-${i}`) }, "orchestra_stop", ORCHESTRA_BOUNDS);
    expect(sent.isError).toBeUndefined();
    expect(toolResultBytes(sent)).toBeLessThanOrEqual(PAGE_BYTES);
    expect((sent.content[0] as { text: string }).text).toContain("do not call it again");
  });
});

describe("one commit at a time per owner", () => {
  it("serializes a chat's pages and lets other chats run", async () => {
    const queue = new OwnerQueue();
    const order: string[] = [];
    const slow = (tag: string, ms: number) => async () => {
      order.push(`${tag}+`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${tag}-`);
    };
    await Promise.all([queue.run("A", slow("a1", 10)), queue.run("A", slow("a2", 1)), queue.run("B", slow("b1", 1))]);
    expect(order.indexOf("a1-")).toBeLessThan(order.indexOf("a2+"));
    expect(order.indexOf("b1+")).toBeLessThan(order.indexOf("a1-"));
    await Promise.resolve();
    expect(queue.size).toBe(0);
  });
});

describe("catalog", () => {
  const model = (provider: string, id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
    provider,
    model: id,
    label: id.toUpperCase(),
    isDefault: false,
    efforts: ["low", "medium", "high"],
    ...extra,
  });
  const many = (provider: string, n: number, account?: string, instance?: string) =>
    Array.from({ length: n }, (_, i) =>
      model(provider, `${provider}-m${i}`, {
        ...(account ? { accountName: account } : {}),
        ...(instance ? { providerInstanceId: instance } : {}),
        ...(i >= 10 ? { secondary: true } : {}),
      }),
    );
  const base = {
    allowed: (p: string) => p !== "blocked",
  };

  it("filters first, then groups each id once, the default first, eight ids and three accounts at most", () => {
    const models = [
      // The same ids on two accounts: before, eight records could be four ids.
      ...many("claude", 14, "Personal"),
      ...many("claude", 14, "Work", "claude-work"),
      model("claude", "claude-m12", { isDefault: true }),
      ...many("blocked", 3),
      ...many("codex", 2),
    ];
    const selection = catalogSelection({
      ...base,
      models,
      down: { codex: "signed out" },
      accounts: (p) =>
        p === "claude"
          ? [
              { id: "a", name: "A" },
              { id: "b", name: "B", yours: true },
              { id: "c", name: "C", exhausted: true },
              { id: "d", name: "D" },
            ]
          : [],
    });
    const { result } = composeCatalog({ selection, shape: (providers, page) => ({ providers, ...(page ? { page } : {}) }) });
    const providers = (result as { providers: Array<{ provider: string; models: Array<{ model: string }> } & Record<string, unknown>> }).providers;
    expect(providers.map((p) => p.provider)).toEqual(["claude"]);
    const claude = providers[0]!;
    const shown = claude.models.map((m) => m.model);
    expect(new Set(shown).size).toBe(8);
    expect(shown[0]).toBe("claude-m12");
    expect(claude.default_model).toBe("claude-m12");
    // 14 ids, 8 shown: 6 more, the older ones among them.
    expect(claude.more_count).toBe(6);
    expect(claude.more).toBe("6 more, older ones included: pass query");
    expect((claude.accounts as Array<{ name: string }>).map((a) => a.name)).toEqual(["B", "A", "C"]);
    expect(claude.more_accounts).toBe(1);
    expect((result as { page?: unknown }).page).toBeUndefined();
  });
  it("finds a second account's model by its account's name, and an older one only by query", () => {
    const models = [model("claude", "opus-4"), model("claude", "opus-4", { accountName: "Lavoro", providerInstanceId: "w" }), model("claude", "old-1", { secondary: true })];
    const byAccount = catalogSelection({ ...base, models, query: "LAVORO" });
    expect(byAccount.records.map((r) => r.entry)).toEqual([
      expect.objectContaining({ model: "opus-4", accounts: ["Lavoro"] }),
    ]);
    expect(catalogSelection({ ...base, models }).records.map((r) => r.entry.model)).toEqual(["opus-4"]);
    expect(catalogSelection({ ...base, models, query: "old" }).records.map((r) => r.entry)).toEqual([
      expect.objectContaining({ model: "old-1", older: true }),
    ]);
  });
  it("says efforts per account when they differ, promising only what every account takes", () => {
    const models = [
      model("codex", "gpt-6", { efforts: ["low", "high", "xhigh"], accountName: "Pro" }),
      model("codex", "gpt-6", { efforts: ["low", "high"], accountName: "Plus", providerInstanceId: "plus" }),
    ];
    const [record] = catalogSelection({ ...base, models }).records;
    expect(record!.entry.efforts).toEqual(["low", "high"]);
    expect(record!.entry.efforts_by_account).toEqual([
      { account: "Pro", efforts: ["low", "high", "xhigh"] },
      { account: "Plus", efforts: ["low", "high"] },
    ]);
  });
  it("pages a query 30 entries at a time, on to the last match", () => {
    const models = [...many("claude", 45), ...many("codex", 20)];
    const selection = catalogSelection({ ...base, models, query: "m" });
    expect(selection.records).toHaveLength(65);
    const seen: string[] = [];
    let start = 0;
    for (let n = 0; n < 5; n++) {
      const out = composeCatalog({ selection, start, shape: (providers, page) => ({ providers, page }), mint: (i) => `next-${i}` });
      expect(out.returned.length).toBeLessThanOrEqual(30);
      seen.push(...out.returned.map((r) => r.key));
      if (out.next === undefined) break;
      expect(out.page?.next_cursor).toBe(`next-${out.next}`);
      start = out.next;
    }
    expect(seen).toEqual(selection.records.map((r) => r.key));
    expect(normalizeQuery("  Opus   " + "x".repeat(200))).toHaveLength(80);
  });
  it("shows every provider's first entry before any second one when the overview is cut by bytes", () => {
    const providers = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const models = providers.flatMap((p) =>
      Array.from({ length: 8 }, (_, i) => model(p, `${p}-model-${i}`, { label: `Modello ${i} 🧠 ${"·".repeat(120)}`, isDefault: i === 3 })),
    );
    const selection = catalogSelection({ ...base, models });
    const first = composeCatalog({ selection, budget: 12_000, shape: (list, page) => ({ providers: list, ...(page ? { page } : {}) }), mint: (i) => `n${i}` });
    expect(first.bytes).toBeLessThanOrEqual(12_000);
    const shown = (first.result as { providers: Array<{ provider: string; models: Array<{ model: string }> }> }).providers;
    expect(shown.map((p) => p.provider)).toEqual(providers);
    // The defaults first, never lost.
    for (const p of shown) expect(p.models[0]!.model).toBe(`${p.provider}-model-3`);
    expect(first.next).toBeDefined();
    // `page` is hoisted ahead of `providers` so tail-truncating clients keep `next_cursor`.
    expect(Object.keys(first.result as object)[0]).toBe("page");
    const serialized = JSON.stringify(first.result);
    expect(serialized.indexOf('"page"')).toBeLessThan(serialized.indexOf('"providers"'));
  });
  it("gives Antigravity a tighter page budget and hoists page metadata ahead of list/catalog arrays", async () => {
    expect(pageBudgetFor("antigravity")).toBe(ANTIGRAVITY_PAGE_BYTES);
    expect(ANTIGRAVITY_PAGE_BYTES).toBe(9_216);
    for (const other of ["codex", "claude", "grok", "opencode", "meta", undefined])
      expect(pageBudgetFor(other)).toBe(PAGE_BYTES);

    expect(Object.keys(hoistPage({ a: 1, b: 2, page: { matched: 1 } }))).toEqual(["page", "a", "b"]);
    expect(hoistPage({ a: 1, page: undefined })).toEqual({ a: 1 });

    // `composePage` hoists `page` to the first JSON key even when `shape` puts it at the end.
    const page = await composePage({
      units: [{ id: "chat-0" }, { id: "chat-1" }],
      limit: 1,
      budget: pageBudgetFor("antigravity"),
      load: async (u) => ({ id: u.id, row: { id: u.id, state: "completed" } }),
      shape: (rows, info) => ({ working: 0, chats: rows, page: info }),
      mint: () => "oc1_" + "b".repeat(32),
      snapshotAt: 1,
    });
    expect(page.bytes).toBeLessThanOrEqual(ANTIGRAVITY_PAGE_BYTES);
    expect(Object.keys(page.result as object)[0]).toBe("page");
    const text = JSON.stringify(page.result);
    expect(text.indexOf('"next_cursor"')).toBeGreaterThan(-1);
    expect(text.indexOf('"page"')).toBeLessThan(text.indexOf('"chats"'));
  });
});
