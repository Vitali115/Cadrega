import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Database } from "./database";
import type {
  Conversation,
  Event,
  ForkOperation,
  Provider,
  Session,
  Turn,
  WorkspaceCheckpoint,
  WorkspaceDiff,
} from "@cadrega/contracts";
const databases: Database[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));
const c: Conversation = {
  id: "parent",
  cwd: "/source",
  title: "Parent",
  provider: "codex",
  model: "",
  state: "idle",
  runId: null,
  updatedAt: 1,
};
const checkpoint = (id: string): WorkspaceCheckpoint => ({
  id,
  environment: {
    id: "environment",
    repository: "/source",
    commonDirectory: "/source/.git",
    worktree: "/source",
    relativeCwd: "",
    branch: "main",
    head: "base",
  },
  tree: id + "-tree",
  indexTree: "index-tree",
  head: "base",
  capturedAt: 1,
  forkable: true,
  limitations: [],
});
function setup() {
  const db = new Database(":memory:");
  databases.push(db);
  db.append([{ type: "conversation", conversation: c }]);
  return db;
}
function turn(db: Database, id: string, provider: Provider, cid = c.id, providerInstanceId = provider + ":default", stream: string[] = []) {
  const session: Session = db.session(cid, provider, "/source", providerInstanceId) ?? {
    bindingId: cid + providerInstanceId,
    conversationId: cid,
    provider,
    providerInstanceId,
    workspace: "/source",
    generation: 1,
    nativeId: providerInstanceId + "-native",
    model: null,
    runtimeSignature: "test",
    lastTurnEndSeq: 0,
    legacy: false,
  };
  const context = {
    turnId: id,
    runId: id,
    sessionBindingId: session.bindingId,
    sessionGeneration: 1,
  };
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id,
    conversationId: cid,
    runId: id,
    selection: { provider, providerInstanceId, model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/source",
    providerInstanceId,
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  const cp = {
    kind:
      provider === "codex"
        ? ("codex-turn" as const)
        : ("claude-assistant" as const),
    id: id + "-native-point",
  };
  const diff: WorkspaceDiff = {
    conversationId: cid,
    runId: id,
    turnId: id,
    revision: 1,
    state: "complete",
    attribution: "workspace-observed",
    before: checkpoint(id + "before"),
    after: checkpoint(id),
    currentTree: id + "-tree",
    files: 1,
    additions: 1,
    deletions: 0,
    binaryFiles: 0,
    updatedAt: 1,
  };
  const events: Event[] = [
    { type: "turn.started", conversationId: cid, turn: t },
    { type: "session.bound", conversationId: cid, session, context },
    {
      type: "turn.native",
      conversationId: cid,
      turnId: id,
      native: { sessionId: session.nativeId },
      checkpoint: cp,
      context,
    },
    {
      type: "item.start",
      item: {
        id: id + "-item",
        conversationId: cid,
        runId: id,
        turnId: id,
        provider,
        kind: "assistant",
        status: "running",
        title: id,
        text: "",
      },
      context,
    },
    // A tool's input streamed a token at a time, when asked for (the journal's fold).
    ...stream.map((text, i): Event => ({
      type: "item.part",
      conversationId: cid,
      itemId: id + "-item",
      part: { id: "input", kind: "input", format: "json" },
      operation: "append",
      baseRevision: i,
      revision: i + 1,
      text,
      context,
    })),
    {
      type: "item.part",
      conversationId: cid,
      itemId: id + "-item",
      part: { id: "body", kind: "summary", format: "text" },
      operation: "replace",
      baseRevision: 0,
      revision: 1,
      text: id + " SECRET",
      context,
    },
    {
      type: "item.complete",
      conversationId: cid,
      itemId: id + "-item",
      status: "completed",
      context,
    },
    { type: "workspace.diff", conversationId: cid, diff },
    {
      type: "turn.completed",
      conversationId: cid,
      turnId: id,
      status: "completed",
      endedAt: 2,
      context,
    },
  ];
  db.append(events);
}
function fork(db: Database, cid: string, turnId: string) {
  return db.forkHistory(prepare(db, cid, turnId));
}
function prepare(db: Database, cid: string, turnId: string) {
  const point = db.forkPoint(cid, turnId),
    id = randomUUID();
  const op: ForkOperation = {
    id,
    sourceConversationId: cid,
    sourceTurnId: turnId,
    cutoff: point.turn.endSeq!,
    conversation: {
      ...c,
      id: id + "-child",
      forkOperationId: id,
      cwd: "/child",
    },
    checkpoint: point.checkpoint,
    branch: "codex/fork-" + id,
    worktree: "/child",
    phase: "preparing",
    seeds: point.seeds,
    updatedAt: 3,
  };
  db.append([
    { type: "fork.updated", conversationId: op.conversation.id, operation: op },
  ]);
  return op;
}
/** A row changed after the cut before versions were kept: its fork must copy the journal. */
function unversioned(db: Database, itemId: string, revision: number) {
  db.append([
    {
      type: "item.part",
      conversationId: c.id,
      itemId,
      part: { id: "body", kind: "summary", format: "text" },
      operation: "replace",
      baseRevision: revision - 1,
      revision,
      text: "LATER " + revision,
    },
  ]);
  (db as any).db.exec("DELETE FROM item_versions");
}
it("copies a history in steps that commit their cursor, survives a restart midway and matches a copy made at once", () => {
  const db = setup();
  turn(db, "A1", "codex");
  turn(db, "B1", "claude");
  turn(db, "A2", "codex");
  const whole = db.forkHistory(prepare(db, c.id, "A2"), Infinity, false);
  expect(whole.history).toMatchObject({ copied: 25, total: 25 });
  // A budget of 0 copies one event per step.
  let op = db.forkHistory(prepare(db, c.id, "A2"), 0, false);
  const child = op.conversation.id;
  expect(op).toMatchObject({ phase: "preparing", history: { copied: 1, total: 25 } });
  // The fork is listed from the first step on, and is not ready.
  expect(db.list().some((x) => x.id === child)).toBe(true);
  while ((op.history?.copied ?? 0) < 4) op = db.forkHistory(op, 0, false);
  // A1 is open at this point of the copy: a restart leaves it to the copy.
  expect(db.turns(child).map((t) => t.status)).toEqual(["running"]);
  db.recover();
  expect(db.turns(child).map((t) => t.status)).toEqual(["running"]);
  // The core's own phases carry no cursor, so one written from a stale copy
  // of the operation cannot roll the copy back.
  db.append([{ type: "fork.updated", conversationId: child, operation: { ...op, history: undefined, phase: "failed", error: "lost" } }]);
  expect(db.forkOperation(op.id)).toMatchObject({ phase: "failed", history: op.history });
  const steps = [op.history!.copied];
  while (op.phase !== "history_ready") {
    op = db.forkHistory({ ...op, history: undefined }, 0, false);
    steps.push(op.history!.copied);
  }
  expect(steps.at(-1)).toBe(25);
  expect(new Set(steps).size).toBe(steps.length);
  const view = (id: string) =>
    db.page(id).items.map((i) => [i.kind, i.status, i.parts?.[0]?.text]);
  expect(view(child)).toEqual(view(whole.conversation.id));
  expect(db.turns(child).map((t) => t.status)).toEqual(["completed", "completed", "completed"]);
  expect(db.forkHistory(op).phase).toBe("history_ready");
  db.rebuild();
  expect(view(child)).toEqual(view(whole.conversation.id));
  expect(db.forkOperation(op.id)?.history).toEqual({ through: op.history!.through, copied: 25, total: 25 });
});
it("freezes A1 → B1 → A2, excluding B2 and later revisions from pages, parts, search and direct IDs; survives rebuild and forks again", () => {
  const db = setup();
  turn(db, "A1", "codex");
  turn(db, "B1", "claude");
  turn(db, "A2", "codex");
  turn(db, "B2", "claude");
  db.append([
    {
      type: "item.part",
      conversationId: c.id,
      itemId: "A1-item",
      part: { id: "body", kind: "summary", format: "text" },
      operation: "replace",
      baseRevision: 1,
      revision: 2,
      text: "FUTURE REVISION",
    },
  ]);
  const op = fork(db, c.id, "A2"),
    child = op.conversation.id;
  expect(op.seeds.map((s) => [s.provider, s.checkpoint.id])).toEqual([
    ["codex", "A2-native-point"],
    ["claude", "B1-native-point"],
  ]);
  const page = db.page(child);
  expect(page.items.map((i) => i.parts?.[0]?.text)).toEqual([
    "A1 SECRET",
    "B1 SECRET",
    "A2 SECRET",
  ]);
  // Nothing was copied: the fork reads the source's rows, by their ids, as its own.
  expect(page.items.map((i) => [i.id, i.conversationId])).toEqual([
    ["A1-item", child],
    ["B1-item", child],
    ["A2-item", child],
  ]);
  expect(db.journal(child).map((e) => e.type)).toEqual(["fork.updated", "conversation", "fork.updated"]);
  expect(db.history(child, "search", "FUTURE")).toEqual([]);
  expect(db.history(child, "search", "B2")).toEqual([]);
  expect((db.history(child, "search", "SECRET") as any[]).map((r: any) => r.id)).toEqual(["A2-item", "B1-item", "A1-item"]);
  expect(() => db.history(child, "show", "", "B2-item")).toThrow();
  // A1 changed after the cut: the fork reads it as it was there.
  expect(db.history(child, "show", "", "A1-item")).toMatchObject({ text: "A1 SECRET" });
  expect(
    db.history(
      child,
      "show",
      "",
      page.items[0]!.id,
      0,
      100,
      0,
      undefined,
      "body",
    ),
  ).toMatchObject({ text: "A1 SECRET", revision: 1 });
  expect(page.context?.sessions).toEqual([]);
  expect(db.outbox()).toEqual([]);
  expect(db.questions()).toEqual([]);
  const again = fork(
    db,
    child,
    page.turns!.find((t) => t.selection.provider === "claude")!.id,
  );
  expect(
    db.page(again.conversation.id).items.map((i) => i.parts?.[0]?.text),
  ).toEqual(["A1 SECRET", "B1 SECRET"]);
  expect(again.seeds.find((s) => s.provider === "codex")?.checkpoint.id).toBe(
    "A1-native-point",
  );
  turn(db, "A3", "codex");
  db.rebuild();
  expect(db.page(child).items).toEqual(page.items);
  expect(db.forkHistory(op).phase).toBe("history_ready");
  expect(db.page(child).items).toHaveLength(3);
  expect(db.page(again.conversation.id).items).toHaveLength(2);
});
it("marks a live summary incomplete after a crash and never invents an after checkpoint", () => {
  const db = setup();
  const diff: WorkspaceDiff = {
    conversationId: c.id,
    runId: "r",
    turnId: "t",
    revision: 1,
    state: "live",
    attribution: "workspace-observed",
    before: checkpoint("before"),
    files: 9,
    additions: 44,
    deletions: 3,
    binaryFiles: 0,
    updatedAt: 1,
  };
  db.append([{ type: "workspace.diff", conversationId: c.id, diff }]);
  db.recover();
  expect(db.workspaceDiff(c.id, "r")).toMatchObject({
    state: "incomplete",
    files: 9,
    revision: 2,
  });
  expect(db.workspaceDiff(c.id, "r")?.after).toBeUndefined();
  db.rebuild();
  expect(db.workspaceDiff(c.id, "r")?.state).toBe("incomplete");
});

it("forks both Codex account bindings at their own historical boundaries", () => {
  const db = setup();
  turn(db, "A1", "codex", c.id, "codex:A");
  turn(db, "B1", "codex", c.id, "codex:B");
  turn(db, "A2", "codex", c.id, "codex:A");
  const point = db.forkPoint(c.id, "A2", "current");
  expect(point.seeds.map(seed => [seed.providerInstanceId, seed.sourceSessionId, seed.checkpoint.id])).toEqual([
    ["codex:A", "codex:A-native", "A2-native-point"], ["codex:B", "codex:B-native", "B1-native-point"],
  ]);
  db.rebuild();
  expect(db.forkPoint(c.id, "A2", "current").seeds).toEqual(point.seeds);
});
it("shares its source's rows through the cut: the source goes on, the fork's own changes stay its own, chains read through", () => {
  const db = setup();
  const raw = (db as any).db;
  const base = (id: string) => raw.prepare("SELECT base_id,cutoff FROM lineage WHERE conversation_id=?").get(id);
  turn(db, "A1", "codex");
  turn(db, "B1", "claude");
  const op = fork(db, c.id, "B1"),
    child = op.conversation.id;
  expect(op).toMatchObject({ phase: "history_ready", history: { copied: 0, total: 0 } });
  expect(base(child)).toEqual({ base_id: c.id, cutoff: op.cutoff });
  // The source goes on: a late revision of a row the fork shows, and new turns.
  db.append([{ type: "item.part", conversationId: c.id, itemId: "A1-item", part: { id: "body", kind: "summary", format: "text" }, operation: "replace", baseRevision: 1, revision: 2, text: "SOURCE LATER" }]);
  turn(db, "A2", "codex");
  const texts = (id: string) => db.page(id).items.map((i) => i.parts?.[0]?.text);
  expect(texts(c.id)).toEqual(["SOURCE LATER", "B1 SECRET", "A2 SECRET"]);
  expect(texts(child)).toEqual(["A1 SECRET", "B1 SECRET"]);
  expect(db.history(child, "search", "LATER")).toEqual([]);
  expect(db.history(child, "show", "", "A1-item", 0, 10, 0, undefined, "body")).toMatchObject({ text: "A1 SECRET", revision: 1 });
  expect(db.history(child, "stats")).toMatchObject({ items: 2 });
  expect(db.turns(child).map((t) => [t.id, t.conversationId, t.sessionBindingId])).toEqual([
    ["A1", child, null],
    ["B1", child, null],
  ]);
  // The fork reacts to an inherited message: the reaction is the fork's alone.
  const reactions = [{ emoji: "👍", by: "person", at: 1 }];
  db.append([{ type: "item.update", conversationId: child, itemId: "A1-item", patch: { reactions } }]);
  expect(db.page(child).items[0]).toMatchObject({ id: "A1-item", reactions, parts: [expect.objectContaining({ text: "A1 SECRET" })] });
  expect(db.page(c.id).items[0]!.reactions).toBeUndefined();
  // The fork works on, then is forked: from its own turn the chain grows by
  // one; from an inherited turn the new fork reads the turn's owner directly.
  turn(db, "C1", "codex", child);
  const deeper = fork(db, child, "C1"),
    owned = fork(db, child, "A1");
  expect(base(deeper.conversation.id)).toEqual({ base_id: child, cutoff: deeper.cutoff });
  expect(base(owned.conversation.id)).toEqual({ base_id: c.id, cutoff: owned.cutoff });
  expect(texts(deeper.conversation.id)).toEqual(["A1 SECRET", "B1 SECRET", "C1 SECRET"]);
  expect(db.page(deeper.conversation.id).items[0]!.reactions).toBeUndefined();
  expect(texts(owned.conversation.id)).toEqual(["A1 SECRET"]);
  expect(deeper.seeds.map((s) => [s.provider, s.checkpoint.id])).toEqual([
    ["codex", "C1-native-point"],
    ["claude", "B1-native-point"],
  ]);
  // A long chain of forks of forks reads every link through its cut.
  let tip = deeper.conversation.id;
  for (let i = 0; i < 20; i++) {
    turn(db, `L${i}`, "codex", tip);
    tip = fork(db, tip, `L${i}`).conversation.id;
  }
  expect(texts(tip)).toEqual(["A1 SECRET", "B1 SECRET", "C1 SECRET", ...Array.from({ length: 20 }, (_, i) => `L${i} SECRET`)]);
  expect((db.history(tip, "search", "L7") as any[]).map((r: any) => r.id)).toEqual(["L7-item"]);
  // All of it is the journal's: a rebuild reads the same.
  const pages = [c.id, child, deeper.conversation.id, owned.conversation.id, tip].map((id) => db.page(id));
  db.rebuild();
  expect([c.id, child, deeper.conversation.id, owned.conversation.id, tip].map((id) => db.page(id))).toEqual(pages);
});
it("folds a source's journal before a fork's cut: the fork and the source read the same, and the guard stays", () => {
  const db = setup();
  const raw = (db as any).db;
  turn(db, "A1", "codex", c.id, "codex:default", ["{", '"a"', ":", " 1", "}"]);
  turn(db, "B1", "claude", c.id, "claude:default", ["x", "y", "z", "w"]);
  const child = fork(db, c.id, "B1").conversation.id;
  turn(db, "C1", "codex", child, "codex:default", ["1", "2", "3", "4"]);
  const ids = [c.id, child];
  const pages = ids.map((id) => db.page(id));
  const result = db.foldJournal(1000);
  expect(result.more).toBe(false);
  expect(result.removed).toBe(3 + 2 + 2);
  expect(ids.map((id) => db.page(id))).toEqual(pages);
  db.rebuild();
  expect(ids.map((id) => db.page(id))).toEqual(pages);
  expect(() => raw.exec(`DELETE FROM events WHERE conversation_id='${c.id}' AND seq=1`)).toThrow(/source of a fork/);
});
it("relinks old forks that copied their source: each reads its first owner through the cut and shows the same", () => {
  const db = setup();
  const raw = (db as any).db;
  const lineage = (id: string) => raw.prepare("SELECT base_id,cutoff FROM lineage WHERE conversation_id=?").get(id);
  const events = (id: string) => Number(raw.prepare("SELECT count(*) AS n FROM events WHERE conversation_id=?").get(id).n);
  // What a person sees: every row's kind, title, status and parts, without ids.
  const seen = (id: string) =>
    db.page(id, Number.MAX_SAFE_INTEGER, 100_000).items.map((i) => [i.kind, i.title, i.status, i.reactions ?? null, (i.parts ?? []).map((p) => [p.kind, p.text])]);
  turn(db, "A1", "codex", c.id, "codex:default", ["{", '"a"', "}"]);
  turn(db, "B1", "claude");
  // An old fork: a copy of the journal under new ids, then its own turn and a reaction on a copied row.
  const old = db.forkHistory(prepare(db, c.id, "B1"), Infinity, false).conversation.id;
  expect(lineage(old)).toBeUndefined();
  turn(db, "C1", "codex", old);
  const copiedA1 = db.page(old).items.find((i) => i.title === "A1")!.id;
  expect(copiedA1).toHaveLength(64);
  db.append([{ type: "item.update", conversationId: old, itemId: copiedA1, patch: { reactions: [{ emoji: "👍", by: "person", at: 1 }] } }]);
  // Copies of the copy, cut at a turn it copied and at its own; a fork of today cut inside the copy.
  const copiedB1 = db.turns(old).find((t) => t.id.length === 64 && db.page(old).items.some((i) => i.turnId === t.id && i.title === "B1"))!.id;
  const copyOfCopy = db.forkHistory(prepare(db, old, copiedB1), Infinity, false).conversation.id;
  const copyOfOwn = db.forkHistory(prepare(db, old, "C1"), Infinity, false).conversation.id;
  const today = fork(db, old, copiedB1).conversation.id;
  expect(lineage(today)).toMatchObject({ base_id: old });
  turn(db, "S2", "codex"); // the source goes on past every cut
  const ids = [c.id, old, copyOfCopy, copyOfOwn, today];
  const before = ids.map(seen);
  const result = db.relinkCopyForks();
  expect(result.left).toEqual([]);
  expect(result.relinked.map((r) => r.id).sort()).toEqual([old, copyOfCopy, copyOfOwn].sort());
  expect(result.relinked.find((r) => r.id === old)!.remapped).toBe(1);
  db.rebuild();
  expect(ids.map(seen)).toEqual(before);
  // Each reads its first owner: the copy of a copied turn reads the source itself.
  const cutB1 = db.turns(c.id).find((t) => t.id === "B1")!.endSeq;
  expect(lineage(old)).toEqual({ base_id: c.id, cutoff: cutB1 });
  expect(lineage(copyOfCopy)).toEqual({ base_id: c.id, cutoff: cutB1 });
  expect(lineage(copyOfOwn)).toMatchObject({ base_id: old });
  expect(lineage(today)).toEqual({ base_id: c.id, cutoff: cutB1 });
  // The copies are gone from the journal and the rows: the old fork keeps only its own.
  expect(events(copyOfCopy)).toBeLessThan(6);
  expect(db.page(old).items.map((i) => i.id)).toContain("A1-item");
  expect(db.page(c.id).items.find((i) => i.id === "A1-item")!.reactions).toBeUndefined();
  // Done once: nothing is left to relink.
  expect(db.relinkCopyForks()).toEqual({ relinked: [], left: [] });
});
it("replays the state at the cut of a row changed before versions were kept, then shares", () => {
  const db = setup();
  turn(db, "A1", "codex");
  turn(db, "B1", "claude");
  turn(db, "A2", "codex");
  unversioned(db, "A1-item", 2);
  const raw = (db as any).db;
  const op = fork(db, c.id, "B1");
  expect(op.history).toMatchObject({ copied: 0, total: 0 });
  expect(db.page(op.conversation.id).items.map((i) => i.parts?.[0]?.text)).toEqual(["A1 SECRET", "B1 SECRET"]);
  expect(db.page(c.id).items[0]!.parts?.[0]?.text).toBe("LATER 2");
  const later = Number(raw.prepare("SELECT max(seq) AS s FROM events WHERE conversation_id=?").get(c.id).s);
  expect(raw.prepare("SELECT id,seq_to FROM item_versions").all()).toEqual([{ id: "A1-item", seq_to: later }]);
  // Nothing of the replay stays behind but the version.
  expect(raw.prepare("SELECT count(*) AS n FROM items WHERE conversation_id LIKE 'scratch:%'").get().n).toBe(0);
  expect(raw.prepare("SELECT count(*) AS n FROM executions WHERE conversation_id LIKE 'scratch:%'").get().n).toBe(0);
  const page = db.page(op.conversation.id);
  db.rebuild();
  expect(db.page(op.conversation.id)).toEqual(page);
  expect(raw.prepare("SELECT id,seq_to FROM item_versions").all()).toEqual([{ id: "A1-item", seq_to: later }]);
});
it("keeps a fork's source from being deleted: its chat, journal, rows and versions, and the lineage itself", () => {
  const db = setup();
  const raw = (db as any).db;
  turn(db, "A1", "codex");
  turn(db, "B1", "claude");
  const op = fork(db, c.id, "B1"),
    child = op.conversation.id;
  db.append([{ type: "item.part", conversationId: c.id, itemId: "A1-item", part: { id: "body", kind: "summary", format: "text" }, operation: "replace", baseRevision: 1, revision: 2, text: "LATER" }]);
  for (const sql of [
    `DELETE FROM conversations WHERE id='${c.id}'`,
    `DELETE FROM events WHERE conversation_id='${c.id}'`,
    `DELETE FROM items WHERE conversation_id='${c.id}'`,
    "DELETE FROM item_parts WHERE item_id='B1-item'",
    "DELETE FROM item_versions",
    `UPDATE lineage SET cutoff=0 WHERE conversation_id='${child}'`,
    `DELETE FROM lineage WHERE conversation_id='${child}'`,
  ])
    expect(() => raw.exec(sql), sql).toThrow(/fork/);
  expect(db.page(child).items.map((i) => i.parts?.[0]?.text)).toEqual(["A1 SECRET", "B1 SECRET"]);
  // What the fork does not read stays the source's to change: past the cut,
  // and any chat without forks.
  turn(db, "A2", "codex");
  expect(() => raw.exec(`DELETE FROM item_parts WHERE item_id='A2-item'`)).not.toThrow();
  // A rebuild replays all of it with the guard in place again.
  db.rebuild();
  expect(() => raw.exec(`DELETE FROM conversations WHERE id='${c.id}'`)).toThrow(/fork/);
  expect(db.page(child).items.map((i) => i.parts?.[0]?.text)).toEqual(["A1 SECRET", "B1 SECRET"]);
});
it.runIf(["linux", "darwin"].includes(process.platform))("clones the database beside itself before it moves to the version older engines cannot read", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-snapshot-"));
  try {
    const path = join(dir, "cadrega.sqlite");
    const first = new Database(path);
    first.append([{ type: "conversation", conversation: c }]);
    first.close();
    const older = new DatabaseSync(path);
    older.exec("PRAGMA user_version=14");
    older.close();
    new Database(path).close();
    if (process.platform === "linux" && !existsSync(join(dir, "cadrega.v14.sqlite"))) {
      // On ext4 a forced clone is unsupported. A migration must still finish.
      expect(() => copyFileSync(path, join(dir, "probe"), constants.COPYFILE_FICLONE_FORCE)).toThrow();
      const migrated = new Database(path);
      expect(migrated.page(c.id)).toBeDefined();
      migrated.close();
      return;
    }
    const kept = new DatabaseSync(join(dir, "cadrega.v14.sqlite"), { readOnly: true });
    expect(kept.prepare("PRAGMA user_version").get()?.user_version).toBe(14);
    expect(kept.prepare("SELECT id FROM conversations").all()).toEqual([{ id: c.id }]);
    kept.close();
    // Once at version 15 no other snapshot is made.
    new Database(path).close();
    expect(readdirSync(dir).filter((f) => /\.v\d+\.sqlite$/.test(f))).toEqual(["cadrega.v14.sqlite"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
