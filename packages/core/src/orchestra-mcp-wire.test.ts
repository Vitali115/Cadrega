/**
 * Orchestra's pages measured on the wire: the real Streamable HTTP endpoint of mcp-authority, the
 * JSON-RPC frame as it leaves, its bytes counted (the in-process fake skips this encoding).
 */
import { afterEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { z } from "zod";
import { serveMcpAuthority, type McpCall, type McpTool } from "./mcp-authority";
import {
  ERROR_BYTES,
  FRAME_RESERVE,
  ORCHESTRA_BOUNDS,
  PAGE_BYTES,
  PageCursors,
  composePage,
  listConflicts,
  listKey,
  nestRows,
  normalizeListInput,
  planReceipts,
  unknownRef,
  type ListOptions,
  type PageUnit,
  type Receipts,
  type Row,
} from "./orchestra-pages";

/* ------------------------------------------------------------ A tree */

interface Chat {
  id: string;
  key: string;
  parent: string;
  title: string;
  state: "running" | "completed" | "failed";
  report?: { key: string; answer: string };
  notes: Array<{ id: string; text: string }>;
}
const ROOT = "root-chat";
const SAMPLES = [
  "Risultato: tutto verde ✅ — «virgolette», \"doppi apici\", \\backslash\\ e tab\t.",
  "絵文字と日本語のテキスト 🧪🔬 混在。",
  "Famiglia 👨‍👩‍👧‍👦 e bandiere 🇮🇹🇯🇵, combinanti é́ a̐.",
  "Controlli \u0001\u0002\u001f e righe\nnuove\r\n.",
];
/** A tree of `n` chats: wide at the top, deep below, Unicode everywhere. */
function tree(n: number, answerChars = 600): Chat[] {
  const chats: Chat[] = [];
  for (let i = 0; i < n; i++) {
    const parent = i < Math.min(12, n) ? ROOT : chats[Math.floor((i - 1) / 3)]!.id;
    const sample = SAMPLES[i % SAMPLES.length]!;
    const answer = Array.from({ length: Math.ceil(answerChars / sample.length) }, () => sample).join(" ").slice(0, answerChars);
    chats.push({
      id: `c-${String(i).padStart(4, "0")}`,
      key: `ricerca-${i}-${i % 5 === 0 ? "🧭" : "k"}`,
      parent,
      title: `Chat ${i}: ${sample.slice(0, 40)}`,
      state: i % 7 === 0 ? "running" : i % 11 === 0 ? "failed" : "completed",
      ...(i % 7 === 0 ? {} : { report: { key: `rep-${i}`, answer } }),
      notes: Array.from({ length: i % 4 }, (_, k) => ({ id: `n-${i}-${k}`, text: `Nota ${k} di ${i} 📝 ${sample}` })),
    });
  }
  return chats;
}
/** Pre-order, with a stack: the order a list freezes. */
function preorder(chats: readonly Chat[]) {
  const below = new Map<string, Chat[]>();
  for (const c of chats) below.set(c.parent, [...(below.get(c.parent) ?? []), c]);
  const out: Chat[] = [];
  const stack = [...(below.get(ROOT) ?? [])].reverse();
  while (stack.length) {
    const c = stack.pop()!;
    out.push(c);
    stack.push(...[...(below.get(c.id) ?? [])].reverse());
  }
  return out;
}

/* ------------------------------------------------- A list on the wire */

const listInput = z.object({
  of: z.array(z.string()).optional(),
  answers: z.boolean().optional(),
  tail: z.boolean().optional(),
  state: z.enum(["active", "unread", "failed", "all"]).optional(),
  unread: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().min(1).max(256).optional(),
  view: z.enum(["compact", "full"]).optional(),
});
const TOOLS: Record<string, McpTool> = {
  orchestra_list: { description: "List the chats you started, a page at a time.", input: listInput },
  orchestra_stop: { description: "Stop chats.", input: z.object({ of: z.array(z.string()) }) },
  orchestra_send: { description: "Send.", input: z.object({ to: z.string(), prompt: z.string().max(60_000) }) },
};
type Owner = { chat: string };

async function serve(chats: Chat[], clock: { now: number }) {
  const cursors = new PageCursors<ListOptions>({ now: () => clock.now });
  const byId = new Map(chats.map((c) => [c.id, c]));
  const commits: Array<{ rows: string[]; receipts: Receipts }> = [];
  const raws: unknown[] = [];
  const server = await serveMcpAuthority<Owner>({ name: "cadrega_orchestra_wire", tools: TOOLS, bounds: ORCHESTRA_BOUNDS });
  server.bind(async (owner, name, args, signal, call: McpCall) => {
    raws.push(call.raw);
    if (name === "orchestra_stop") return { stopped: chats.map((c) => ({ key: c.key, was: "working", title: c.title })) };
    if (name === "orchestra_send") throw unknownRef((args as { to: string }).to, chats.map((c) => c.key));
    const req = normalizeListInput(call.raw, { listVersion: 2 });
    const lease = req.cursor
      ? cursors.resume(req.cursor, { owner: owner.chat, tool: name, conflicts: (stored) => listConflicts(req, stored) })
      : cursors.freeze(
          { owner: owner.chat, tool: name, options: req.options, key: listKey(req.options) },
          preorder(chats)
            .filter((c) => req.options.state !== "failed" || c.state === "failed")
            .map((c) => ({ id: c.id, ...(c.report ? { version: c.report.key } : {}) })),
        );
    try {
      const options = lease.selection.binding.options;
      const load = async (unit: { id: string }): Promise<PageUnit | undefined> => {
        const c = byId.get(unit.id);
        if (!c) return undefined;
        const direct = c.parent === ROOT;
        const busy = c.state === "running";
        const answer = options.answers && direct && !busy && c.report ? c.report.answer : undefined;
        const full = options.view === "full";
        const notes = full && direct ? c.notes : [];
        const row: Row = {
          id: c.id,
          key: c.key,
          parent_id: c.parent,
          state: c.state,
          provider: "claude",
          ...(full ? { title: c.title, model: "opus", working_for: "3m 2s" } : { unread: !!c.report, notes_count: c.notes.length }),
          ...(answer !== undefined ? { answer } : {}),
          ...(notes.length ? { notes: notes.map((n) => n.text) } : {}),
        };
        return {
          id: c.id,
          row,
          minimal: { id: c.id, key: c.key, parent_id: c.parent, state: c.state, ...(answer !== undefined ? { answer } : {}) },
          receipts: planReceipts({
            chatId: c.id,
            direct,
            busy,
            view: options.view,
            answers: options.answers,
            ...(c.report ? { answer: { reportKey: c.report.key, rendered: answer !== undefined } } : {}),
            notes: notes.map((n) => ({ id: n.id, whole: true })),
          }),
          ...(answer !== undefined ? { text: { field: "answer", value: answer, version: c.report!.key } } : {}),
        };
      };
      const chain = (id: string) => {
        const out: Array<{ id: string; key: string }> = [];
        for (let c = byId.get(id); c; c = byId.get(c.parent)) out.unshift({ id: c.id, key: c.key });
        return out;
      };
      const page = await composePage({
        units: lease.selection.units,
        start: lease.position,
        limit: options.limit,
        load,
        shape: (rows, info) => ({
          working: chats.filter((c) => c.state === "running").length,
          chats: options.view === "full" ? nestRows(rows, { root: ROOT, parentOf: (r) => r.parent_id as string, chain }) : rows,
          page: info,
        }),
        mint: (next) => lease.mint(next),
        snapshotAt: lease.selection.at,
        signal,
      });
      // The caller's commit: what the page returned, and only that, is consumed.
      commits.push({ rows: page.completed, receipts: page.receipts });
      return page.result;
    } finally {
      lease.release();
    }
  });
  return { server, commits, raws, cursors };
}

/** One tools/call over HTTP: the frame's bytes as received, and the JSON-RPC result. */
function call(access: { url: string; token: string }, name: string, args: Record<string, unknown>, id = 1) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }));
  return new Promise<{ frame: number; result: { isError?: boolean; content: Array<{ type: string; text: string }> } }>(
    (resolve, reject) => {
      const req = request(
        access.url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${access.token}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const raw = Buffer.concat(chunks);
            if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
            const rpc = JSON.parse(raw.toString("utf8")) as { result: never };
            resolve({ frame: raw.length, result: rpc.result });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(body);
    },
  );
}
type Page = { chats: Row[]; page: { matched: number; returned: number; remaining: number; next_cursor?: string; changed?: number } };
const flatten = (rows: Row[]): Row[] => rows.flatMap((r) => [r, ...flatten((r.chats as Row[] | undefined) ?? [])]);

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});
async function setup(chats: Chat[], clock = { now: 1_000_000 }) {
  const served = await serve(chats, clock);
  const run = served.server.issue({ chat: ROOT });
  open.push(async () => {
    run.revoke();
    await served.server.close();
  });
  return { ...served, access: run.access, clock };
}
/** Every page of a list, measured on the wire. */
async function pages(access: { url: string; token: string }, args: Record<string, unknown>) {
  const out: Array<{ frame: number; resultBytes: number; page: Page }> = [];
  let cursor: string | undefined;
  for (let n = 0; n < 500; n++) {
    const { frame, result } = await call(access, "orchestra_list", cursor ? { cursor } : args, n + 1);
    expect(result.isError).toBeUndefined();
    const page = JSON.parse(result.content[0]!.text) as Page;
    out.push({ frame, resultBytes: Buffer.byteLength(JSON.stringify(result)), page });
    cursor = page.page.next_cursor;
    if (!cursor) break;
  }
  return out;
}

describe("Orchestra pages on the wire", () => {
  for (const n of [20, 67, 150, 500])
    it(`pages a tree of ${n} chats within 24,576 bytes a result and the frame's reserve, each chat once`, async () => {
      const chats = tree(n);
      const { access, commits } = await setup(chats);
      for (const view of ["compact", "full"] as const) {
        commits.length = 0;
        const got = await pages(access, { view, limit: 50 });
        const ids = got.flatMap((p) => flatten(p.page.chats).filter((r) => !r.context_only).map((r) => String(r.id)));
        expect(ids).toEqual(preorder(chats).map((c) => c.id));
        for (const p of got) {
          expect(p.resultBytes).toBeLessThanOrEqual(PAGE_BYTES);
          expect(p.frame).toBeLessThanOrEqual(PAGE_BYTES + FRAME_RESERVE);
          expect(p.page.page.matched).toBe(n);
        }
        // Compact counts consume no note; neither view consumes an answer nobody asked for.
        const receipts = commits.flatMap((c) => [...c.receipts.reports, ...c.receipts.notes]);
        if (view === "compact") expect(receipts).toEqual([]);
        else expect(commits.flatMap((c) => c.receipts.reports)).toEqual([]);
      }
    });

  it("returns answers in pages, a pathological one in fragments, and consumes only what each page returned", async () => {
    const chats = tree(150, 2_500);
    // One answer no page holds: quotes and controls weigh up to seven bytes each once encoded twice.
    const giant = Array.from({ length: 9_000 }, (_, i) => (i % 2 ? '"' : "\u0007")).join("") + " FINE🏁";
    chats[3]!.report = { key: "rep-giant", answer: giant };
    const { access, commits } = await setup(chats);
    const got = await pages(access, { answers: true, limit: 20 });
    let fragments = 0;
    let rebuilt = "";
    for (const [i, p] of got.entries()) {
      expect(p.resultBytes).toBeLessThanOrEqual(PAGE_BYTES);
      expect(p.frame).toBeLessThanOrEqual(PAGE_BYTES + FRAME_RESERVE);
      const rows = flatten(p.page.chats).filter((r) => !r.context_only);
      const shown = new Set(rows.map((r) => String(r.id)));
      // Zero receipts off the page: every receipt is of a row this page returned.
      for (const [chat] of [...commits[i]!.receipts.reports, ...commits[i]!.receipts.notes]) expect(shown.has(chat)).toBe(true);
      for (const row of rows)
        if (row.fragment) {
          fragments++;
          rebuilt += String(row.answer);
          const last = (row.fragment as { next_offset?: number }).next_offset === undefined;
          expect(commits[i]!.receipts.reports.some(([c]) => c === row.id)).toBe(last);
        }
    }
    expect(fragments).toBeGreaterThan(1);
    expect(rebuilt).toBe(giant);
    // Every direct chat at rest with a report was read once, and no grandchild ever.
    const read = commits.flatMap((c) => c.receipts.reports.map(([chat]) => chat));
    const expected = preorder(chats)
      .filter((c) => c.parent === ROOT && c.state !== "running" && c.report)
      .map((c) => c.id);
    expect(read).toEqual(expected);
    // Notes: whole, of direct chats, once.
    const notes = commits.flatMap((c) => c.receipts.notes.map(([, id]) => id));
    expect(new Set(notes).size).toBe(notes.length);
    expect(notes.every((id) => chats.find((c) => c.notes.some((n) => n.id === id))!.parent === ROOT)).toBe(true);
  });

  it("refuses a cursor given with other options (cursor_mismatch), another chat's, and one past its time (cursor_expired)", async () => {
    const chats = tree(67);
    const { access, server, clock, raws } = await setup(chats);
    const first = await call(access, "orchestra_list", { state: "all", limit: 10 });
    const cursor = (JSON.parse(first.result.content[0]!.text) as Page).page.next_cursor!;
    // What the agent gave, before any default: the authority hands it over.
    expect(raws[0]).toEqual({ state: "all", limit: 10 });

    const same = await call(access, "orchestra_list", { cursor, limit: 10 });
    expect(same.result.isError).toBeUndefined();

    const other = await call(access, "orchestra_list", { cursor, state: "failed" });
    expect(other.result.isError).toBe(true);
    expect(other.result.content[0]!.text).toMatch(/^cursor_mismatch: .*state/);
    expect(Buffer.byteLength(JSON.stringify(other.result))).toBeLessThanOrEqual(ERROR_BYTES);

    const stranger = server.issue({ chat: "another-chat" });
    try {
      const theirs = await call(stranger.access, "orchestra_list", { cursor });
      expect(theirs.result.content[0]!.text).toMatch(/^cursor_mismatch:/);
    } finally {
      stranger.revoke();
    }

    clock.now += 10 * 60_000 + 1;
    const late = await call(access, "orchestra_list", { cursor });
    expect(late.result.isError).toBe(true);
    expect(late.result.content[0]!.text).toMatch(/^cursor_expired:/);
  });

  it("keeps failures within 2,048 bytes: at most five suggestions, never the prompt nor the inventory", async () => {
    const chats = tree(500);
    const { access } = await setup(chats);
    const prompt = "PROMPT-RISERVATO ".repeat(3_000);
    const wrong = await call(access, "orchestra_send", { to: "ricerca-42-k", prompt: "breve" });
    expect(wrong.result.isError).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(wrong.result))).toBeLessThanOrEqual(ERROR_BYTES);
    expect(wrong.frame).toBeLessThanOrEqual(ERROR_BYTES + FRAME_RESERVE);
    const text = wrong.result.content[0]!.text;
    expect(text).toMatch(/^unknown_ref:/);
    expect(text.split("\nTry: ")[1]!.split(" · ")).toHaveLength(5);
    const invalid = await call(access, "orchestra_send", { to: "x", prompt: prompt + prompt });
    expect(invalid.result.isError).toBe(true);
    expect(invalid.result.content[0]!.text).not.toContain("PROMPT-RISERVATO");
    expect(Buffer.byteLength(JSON.stringify(invalid.result))).toBeLessThanOrEqual(ERROR_BYTES);
    const limit = await call(access, "orchestra_list", { limit: 51 });
    expect(limit.result.content[0]!.text).toMatch(/^invalid_input: limit/);
  });

  it("turns a done operation's oversize result into a receipt within the bound, not a failure to retry", async () => {
    const { access } = await setup(tree(500));
    const stop = await call(access, "orchestra_stop", { of: ["all"] });
    expect(stop.result.isError).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(stop.result))).toBeLessThanOrEqual(PAGE_BYTES);
    expect(JSON.parse(stop.result.content[0]!.text)).toMatchObject({ done: true, result_too_large: { limit: PAGE_BYTES } });
  });

  it("serves every other MCP server as before: no bound, no raw arguments", async () => {
    let seen: McpCall | undefined;
    const server = await serveMcpAuthority<Owner>({
      name: "other",
      tools: { big: { description: "Big.", input: z.object({ n: z.number().default(3) }) } },
    });
    server.bind(async (_owner, _name, args, _signal, c) => {
      seen = c;
      return { n: (args as { n: number }).n, text: "é".repeat(40_000) };
    });
    const run = server.issue({ chat: "x" });
    open.push(async () => {
      run.revoke();
      await server.close();
    });
    const got = await call(run.access, "big", {});
    expect(got.result.isError).toBeUndefined();
    expect(JSON.parse(got.result.content[0]!.text)).toEqual({ n: 3, text: "é".repeat(40_000) });
    expect(got.result.content[0]!.text).toBe(JSON.stringify({ n: 3, text: "é".repeat(40_000) }, null, 2));
    expect(seen && "raw" in seen).toBe(false);
  });
});
