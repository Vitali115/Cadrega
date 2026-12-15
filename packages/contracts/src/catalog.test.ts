import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { askedChats, catalogOrder, catalogRow, catalogRowSchema, isWaiting, type CatalogFacts } from "./catalog";
import type { Approval, Conversation } from "./index";

/**
 * The catalog's rows (catalog.ts): the shared cases in fixtures/catalog-rows.json are what
 * `catalogRow` makes, read back the same by the schema both sides read them with; the shell's
 * rendering test draws the same rows.
 */
const doc = JSON.parse(readFileSync(new URL("./fixtures/catalog-rows.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; from: Conversation; facts: CatalogFacts; row: Record<string, unknown> | null }>;
  invalid: Array<{ why: string; row: unknown }>;
};

it("every case is what catalogRow makes, and reads back the same", () => {
  for (const c of doc.cases) {
    expect(catalogRow(c.from, c.facts), c.name).toEqual(c.row);
    if (c.row) expect(catalogRowSchema.parse(c.row), c.name).toEqual(c.row);
  }
});

it("every invalid row is refused", () => {
  for (const c of doc.invalid) expect(catalogRowSchema.safeParse(c.row).success, c.why).toBe(false);
});

it("the cases cover what the rendering test needs", () => {
  const rows = doc.cases.map((c) => c.row).filter((r): r is Record<string, unknown> => !!r);
  expect(rows.some((r) => r.archived)).toBe(true);
  expect(rows.some((r) => r.pinned)).toBe(true);
  expect(rows.some((r) => r.forkRoot)).toBe(true);
  expect(rows.some((r) => r.bot)).toBe(true);
  expect(rows.some((r) => r.group)).toBe(true);
  expect(rows.some((r) => r.projectless && !r.bot && !r.group)).toBe(true);
  expect(rows.some((r) => r.waiting)).toBe(true);
  expect(rows.some((r) => r.waiting && (r.asked as { since?: number } | undefined)?.since)).toBe(true);
  expect(rows.some((r) => r.runId && r.turnStartedAt)).toBe(true);
  expect(rows.some((r) => r.hidden)).toBe(true);
  expect(rows.some((r) => (r.turnEndedAt as number) > ((r.readAt as number) ?? 0))).toBe(true);
  expect(rows.some((r) => r.bot && (r.preview as { at: number }).at > ((r.readAt as number) ?? 0))).toBe(true);
  expect(doc.cases.some((c) => c.row === null)).toBe(true);
});

it("a row is an allow-list: nothing the sidebar does not read leaves the Computer", () => {
  const listed = new Set(Object.keys(catalogRowSchema.shape));
  for (const c of doc.cases) {
    if (!c.row) continue;
    for (const key of Object.keys(c.row)) expect(listed.has(key), `${c.name}: ${key}`).toBe(true);
    const text = JSON.stringify(c.row);
    // The content the records carry beside what the sidebar reads.
    for (const secret of ["segreto", "Quale branch?", "Rileggi il diff", "mario@example.com", "gpt-6.2-sol", "nota", "auto"]) expect(text, c.name).not.toContain(secret);
  }
  // The reader strips what it does not list, whatever a writer sends.
  const parsed = catalogRowSchema.parse({ ...doc.cases[0]!.row, model: "x", permissions: { codex: "fullAccess" }, inbox: [] });
  expect(Object.keys(parsed)).not.toContain("model");
  expect(Object.keys(parsed)).not.toContain("permissions");
  expect(Object.keys(parsed)).not.toContain("inbox");
});

it("a row decodes with the fields the Rust Conversation requires", () => {
  for (const c of doc.cases) if (c.row) for (const key of ["id", "title", "cwd", "provider", "state", "updatedAt"]) expect(c.row, `${c.name}: ${key}`).toHaveProperty(key);
});

it("waiting is the sidebar's Richiede input: an approval of its own, the approval state, or its tree's asks", () => {
  const chat = (over: Partial<Conversation>) => ({ id: "c", state: "idle", ...over }) as Conversation;
  expect(isWaiting(chat({}), new Set())).toBe(false);
  expect(isWaiting(chat({}), new Set(["c"]))).toBe(true);
  expect(isWaiting(chat({ state: "approval" }), new Set())).toBe(true);
  expect(isWaiting(chat({ orchestraAsks: [{ chat: "k", at: 1, kind: "question" }] }), new Set())).toBe(true);
});

it("a chat's own approvals are said by the oldest: since when, and whether it is leave or an answer", () => {
  const approval = (over: Partial<Approval>) => ({ id: "a", conversationId: "c", runId: "r", title: "T", detail: "", ...over }) as Approval;
  const asked = askedChats([
    approval({ id: "1", createdAt: 300, questions: [{ id: "q", question: "Quale branch?", options: [] }] }),
    approval({ id: "2", createdAt: 100 }),
    approval({ id: "3", conversationId: "d", createdAt: 200 }),
    // A core before `createdAt`, or a question checkpointed before it: no time to say.
    approval({ id: "4", conversationId: "e" }),
  ] as Approval[]);
  // The first listed is the oldest (a core lists them as it opened them): a question here.
  expect(asked.get("c")).toEqual({ since: 300, permission: false });
  expect(asked.get("d")).toEqual({ since: 200, permission: true });
  expect(asked.get("e")).toEqual({ permission: true });
  expect(asked.has("x")).toBe(false);
  // The row carries what the facts say, and nothing without them (a Computer before it).
  const chat = { id: "c", title: "T", cwd: "/w", provider: "codex", model: "", state: "approval", runId: "r", updatedAt: 1 } as Conversation;
  const facts = { waiting: true, archived: false, pinned: false, hidden: false };
  expect(catalogRow(chat, { ...facts, asked: asked.get("c") })).toMatchObject({ asked: { since: 300 } });
  expect(catalogRow(chat, { ...facts, asked: asked.get("c") })?.asked).not.toHaveProperty("permission");
  expect(catalogRow(chat, { ...facts, asked: asked.get("e") })?.asked).toEqual({ permission: true });
  expect(catalogRow(chat, facts)).not.toHaveProperty("asked");
  expect(catalogRow(chat, facts)).not.toHaveProperty("turnStartedAt");
  expect(catalogRow(chat, { ...facts, turnStartedAt: 5 })?.turnStartedAt).toBe(5);
});

it("the order is the most recent first, ties by id", () => {
  const list = [
    { id: "b", updatedAt: 1 },
    { id: "a", updatedAt: 1 },
    { id: "c", updatedAt: 2 },
  ].sort(catalogOrder);
  expect(list.map((r) => r.id)).toEqual(["c", "a", "b"]);
});

it("silent rides a row exactly while it holds, only beside a run, and an older Computer's row reads without it", () => {
  const chat = { id: "c-quiet", title: "Quiet", cwd: "/w", provider: "claude", model: "m", state: "running", runId: "r-1", updatedAt: 5 } as Conversation;
  const facts: CatalogFacts = { waiting: false, archived: false, pinned: false, hidden: false };
  // While it holds: on the row, read back the same by the schema both sides read it with.
  const quiet = catalogRow(chat, { ...facts, silent: true });
  expect(quiet).toMatchObject({ runId: "r-1", silent: true });
  expect(catalogRowSchema.parse(quiet)).toEqual(quiet);
  // Not holding, or never said (an older core's facts): no key at all.
  expect(catalogRow(chat, { ...facts, silent: false })).not.toHaveProperty("silent");
  expect(catalogRow(chat, facts)).not.toHaveProperty("silent");
  // A record whose run has ended is never said silent, whatever the fact says.
  expect(catalogRow({ ...chat, state: "completed", runId: null }, { ...facts, silent: true })).not.toHaveProperty("silent");
  // An older peer's row (no key) parses; a row saying silent anything but true is refused.
  const older = { ...quiet } as Record<string, unknown>;
  delete older.silent;
  expect(catalogRowSchema.safeParse(older).success).toBe(true);
  expect(catalogRowSchema.safeParse({ ...quiet, silent: false }).success).toBe(false);
  expect(catalogRowSchema.safeParse({ ...quiet, silent: "yes" }).success).toBe(false);
});
