import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  agentStopAnswerSchema,
  applySidebarOp,
  childStopAnswerSchema,
  childStopSubjectOf,
  catalogRow,
  catalogRowSchema,
  commandSchema,
  markedUnread,
  readAnswerSchema,
  readStateOf,
  readThrough,
  sameLaunchSubject,
  sidebarFlagApplySchema,
  sidebarOpRefusal,
  sidebarStateSchema,
  STOP_OUTCOMES,
  stopAnswerSchema,
  SUBJECT_REFUSALS,
  SubjectRefusal,
  subjectRefusalSchema,
  type Conversation,
  type SidebarOp,
  type SidebarState,
} from "./index";

/**
 * Wire 4's fixture (fixtures/continuity.json) against the contracts: every request reads or is refused
 * as the case says, every answer and refusal reads, every outcome of the table has its case, and the
 * pure rules (the read pair, the migration, the reducer's refusals) give what the cases say.
 */
interface Case {
  name: string;
  given: string;
  door: "admitted" | "refused";
  request: Record<string, unknown>;
  before?: { outcome: number; seen: number };
  answer?: Record<string, unknown>;
  refusal?: string;
  current?: unknown;
  invalid?: true;
}
const fixture = JSON.parse(readFileSync(new URL("./fixtures/continuity.json", import.meta.url), "utf8")) as {
  wire: number;
  ids: Record<string, string>;
  cases: Case[];
  published: {
    conversation: Conversation;
    catalogRow: Record<string, unknown>;
    outboxRow: Record<string, unknown>;
    migration: Array<{ record: Partial<Conversation>; read: { outcome: number; seen: number }; why: string }>;
    refusalBody: unknown;
  };
};
const cases = fixture.cases;

it("names each case once, and gives each an outcome and a door", () => {
  expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  for (const c of cases) {
    expect(["admitted", "refused"], c.name).toContain(c.door);
    const outcomes = [c.answer !== undefined, c.refusal !== undefined, c.invalid === true].filter(Boolean).length;
    // A door-only case (refused at the door, read by the core) may say no outcome of the core.
    expect(outcomes, c.name).toBeLessThanOrEqual(1);
    if (c.door === "admitted") expect(outcomes, c.name).toBe(1);
  }
});

it("every request reads with the command schema, but those said invalid", () => {
  for (const c of cases) {
    const parsed = commandSchema.safeParse(c.request);
    expect(parsed.success, `${c.name}: ${parsed.success ? "" : parsed.error.message}`).toBe(!c.invalid);
  }
});

it("every refusal is one of the codes, and every code has its case", () => {
  const used = new Set(cases.flatMap((c) => (c.refusal ? [c.refusal] : [])));
  for (const code of used) expect(SUBJECT_REFUSALS as readonly string[]).toContain(code);
  expect([...used].sort()).toEqual([...SUBJECT_REFUSALS].sort());
  // The body a 409 carries, as the core makes it and the pages read it.
  expect(subjectRefusalSchema.parse(fixture.published.refusalBody)).toEqual(fixture.published.refusalBody);
  const thrown = new SubjectRefusal("revision", "changed", { id: "row" });
  expect(subjectRefusalSchema.parse(thrown.body())).toEqual({ error: "changed", conflict: { code: "revision", current: { id: "row" } } });
  expect(new SubjectRefusal("wrong_chat", "other").body()).toEqual({ error: "other", conflict: { code: "wrong_chat" } });
});

it("a current row travels only with a refusal of the chat it belongs to", () => {
  for (const c of cases.filter((c) => c.current !== undefined)) {
    expect(["revision", "state"], c.name).toContain(c.refusal);
    expect((c.current as { conversationId: string }).conversationId, c.name).toBe(c.request.conversationId);
  }
});

it("answers of the read and of the Stop read with their schemas, and every Stop outcome has its case", () => {
  const stops = new Set<string>();
  for (const c of cases) {
    if (!c.answer) continue;
    if (c.request.method === "conversation.read") expect(readAnswerSchema.parse(c.answer)).toEqual(c.answer);
    if (c.request.method === "run.cancel") stops.add(stopAnswerSchema.parse(c.answer).stop);
  }
  expect([...stops].sort()).toEqual([...STOP_OUTCOMES].sort());
});

it("the read cases are the formula: seen = max(seen, min(through, outcome)), unread seen = max(0, outcome - 1)", () => {
  const reads = cases.filter((c) => c.before);
  expect(reads.length).toBeGreaterThanOrEqual(7);
  for (const c of reads) {
    const after = c.request.unread ? markedUnread(c.before!) : readThrough(c.before!, c.request.through as number);
    expect(after, c.name).toEqual(c.answer);
  }
});

it("the one-time migration: no earlier outcome 0/0; one, 1/0 when the earlier rule called it unread, else 1/1", () => {
  for (const vector of fixture.published.migration) expect(readStateOf(vector.record), vector.why).toEqual(vector.read);
  // A pure function of the record: the same record reads the same, a second time too.
  for (const vector of fixture.published.migration) expect(readStateOf(structuredClone(vector.record))).toEqual(readStateOf(vector.record));
});

it("the chat, its catalog row and an Outbox row as wire 4 publishes them", () => {
  const { conversation, catalogRow: row, outboxRow } = fixture.published;
  expect(catalogRowSchema.parse(row)).toEqual(row);
  const made = catalogRow(conversation, { waiting: false, archived: false, pinned: true, hidden: false })!;
  expect(made).toMatchObject({ outcome: 3, seen: 2, backgroundTurnId: fixture.ids.turnA });
  // A page of the timeline carries the pair of its own snapshot.
  expect(readAnswerSchema.parse((fixture.published as unknown as { page: { state: unknown } }).page.state)).toEqual({ outcome: 3, seen: 2 });
  // What the row may not carry stays on the Computer.
  expect(made).not.toHaveProperty("launch");
  expect(outboxRow).toMatchObject({ state: "sending", sendingRevision: outboxRow.revision });
  // A record of before wire 4 gets its pair in its row too.
  const { outcome: _o, seen: _s, ...legacy } = conversation;
  expect(catalogRow({ ...legacy, readAt: 1500, turnEndedAt: 2000 }, { waiting: false, archived: false, pinned: false, hidden: false })).toMatchObject({ outcome: 1, seen: 0 });
});

it("the launch's subject is compared whole, its keys in any order", () => {
  const a = (fixture.cases.find((c) => c.name === "create.first")!.answer as { launch: { subject: Parameters<typeof sameLaunchSubject>[0] } }).launch.subject;
  const reordered = Object.fromEntries(Object.entries(a).reverse()) as typeof a;
  expect(sameLaunchSubject(a, reordered)).toBe(true);
  expect(sameLaunchSubject(a, { ...a, cwd: "/work/other" })).toBe(false);
  expect(sameLaunchSubject(a, { ...a, selection: { ...a.selection!, model: "other" } })).toBe(false);
});

function sidebarFor(name: string, chat: string): SidebarState {
  const others = (n: number) => Array.from({ length: n }, (_, i) => `other-${i}`);
  const given: Record<string, Partial<SidebarState>> = {
    "pin.ok": {},
    "pin.already": { pinned: [chat] },
    "pin.archived": { archived: [chat] },
    "pin.full": { pinned: others(500) },
    "archive.ok": { pinned: [chat] },
    "archive.full": { pinned: [chat], archived: others(5000) },
    "archive.restore": { archived: [chat] },
  };
  return sidebarStateSchema.parse(given[name] ?? {});
}

it("pin and archive: the reducer every page and the core run refuses what the cases refuse, and changes nothing then", () => {
  for (const c of cases.filter((c) => c.request.method === "sidebar.apply" && c.door === "admitted")) {
    const op = (c.request.ops as SidebarOp[])[0] as Extract<SidebarOp, { type: "chat.pin" | "chat.archive" }>;
    const before = sidebarFor(c.name, op.id);
    expect(sidebarOpRefusal(before, op), c.name).toBe(c.refusal);
    const after = applySidebarOp(before, op);
    if (c.refusal) expect(after, c.name).toBe(before);
    if (c.name === "pin.already") expect(after).toBe(before);
    if (c.name === "archive.ok") expect([after.archived, after.pinned]).toEqual([[op.id], []]);
    if (c.name === "archive.restore") expect([after.archived, after.pinned]).toEqual([[], []]);
  }
});

it("a late pin does not survive while the chat is archived, nor after its restore; local entries alike", () => {
  const archived = sidebarStateSchema.parse({ archived: ["chat"] });
  const afterPin = applySidebarOp(archived, { type: "chat.pin", id: "chat", pinned: true });
  const restored = applySidebarOp(afterPin, { type: "chat.archive", id: "chat", archived: false });
  expect([afterPin.pinned, restored.pinned]).toEqual([[], []]);
  // Unpinning, unarchiving, a value already there: never refused.
  expect(sidebarOpRefusal(archived, { type: "chat.pin", id: "chat", pinned: false })).toBeUndefined();
  expect(sidebarOpRefusal(archived, { type: "chat.archive", id: "chat", archived: true })).toBeUndefined();
});

it("the embedded page's sidebar.apply: exactly one pin or one archive, no other field", () => {
  for (const c of cases.filter((c) => c.request.method === "sidebar.apply"))
    expect(sidebarFlagApplySchema.safeParse(c.request).success, c.name).toBe(c.door === "admitted");
});

it("delivery 1's two stops of one job: every answer reads, every outcome has its case, and a child's subject is derived from its link", () => {
  const seen = { child: new Set<string>(), agent: new Set<string>() };
  for (const c of cases) {
    if (!c.answer) continue;
    if (c.request.method === "orchestra.stop") seen.child.add(childStopAnswerSchema.parse(c.answer).stop);
    if (c.request.method === "execution.stop") seen.agent.add(agentStopAnswerSchema.parse(c.answer).stop);
  }
  expect([...seen.child].sort()).toEqual(["already", "gone", "requested"]);
  expect([...seen.agent].sort()).toEqual([...STOP_OUTCOMES].sort());
  // The subject on a row, from the chat's own link: at work, waiting for a place, held by its own chats; none at rest.
  const link = { parent: "p", root: "p", depth: 1, key: "k", context: "prompt" as const };
  // The links as the core holds them (OrchestraLink), every field of each state.
  const live = { ...link, live: { runId: "r", turnId: "t", startedAt: 1, by: "starter" as const } };
  const pending = { ...link, pending: { text: "x", at: 7 } };
  const held = { ...link, held: { turnId: "t", runId: "r", status: "completed" as const, startedAt: 1, at: 2 } };
  expect(childStopSubjectOf({ orchestra: live })).toEqual({ kind: "run", parent: "p", runId: "r" });
  expect(childStopSubjectOf({ orchestra: pending })).toEqual({ kind: "queued", parent: "p", since: 7 });
  expect(childStopSubjectOf({ orchestra: held })).toEqual({ kind: "held", parent: "p", turnId: "t" });
  expect(childStopSubjectOf({ orchestra: link })).toBeUndefined();
  expect(childStopSubjectOf({})).toBeUndefined();
});
