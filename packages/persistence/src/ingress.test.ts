import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { journalEvent } from "../../contracts/src/journal";
import { Database } from "./database";
import type { Conversation, Session, Turn } from "@cadrega/contracts";

it("replays durable admission after restart and deduplicates an uncertain commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-ingress-")),
    path = join(dir, "test.sqlite");
  let db = new Database(path);
  try {
    const start = journalEvent({
      type: "item.start",
      item: {
        id: "i",
        conversationId: "c",
        runId: "r",
        kind: "assistant",
        title: "",
        text: "A",
        status: "running",
        provider: "codex",
      },
    });
    const delta = journalEvent({
      type: "item.delta",
      conversationId: "c",
      itemId: "i",
      text: "B",
    });
    db.stageIngress([start, delta]);
    db.close();
    db = new Database(path);
    const first = db.replayIngress();
    expect(db.page("c").items[0]?.text).toBe("AB");
    const second = db.ingest([start, delta]);
    expect(second.map((e) => e.seq)).toEqual(first.map((e) => e.seq));
    expect(db.page("c").items[0]?.text).toBe("AB");
    expect(db.replayIngress()).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps an admitted batch when projection fails instead of consuming it", () => {
  const db = new Database(":memory:");
  const delta = journalEvent({
    type: "item.delta",
    conversationId: "c",
    itemId: "missing",
    text: "kept",
  });
  try {
    expect(() => db.ingest([delta])).toThrow(/tabella event_ingress.*itemId deve indicare un elemento aperto/);
    expect(() => db.replayIngress()).toThrow(/tabella event_ingress.*itemId deve indicare un elemento aperto/);
    db.append([
      {
        type: "item.start",
        item: {
          id: "missing",
          conversationId: "c",
          runId: "r",
          kind: "assistant",
          title: "",
          text: "",
          status: "running",
          provider: "codex",
        },
      },
    ]);
    expect(db.replayIngress()).toHaveLength(1);
    expect(db.page("c").items[0]?.text).toBe("kept");
  } finally {
    db.close();
  }
});

it("drops admitted events whose turn ended while another core owned the run, instead of failing every start", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-ingress-")),
    path = join(dir, "test.sqlite");
  let db = new Database(path);
  const conversation: Conversation = {
    id: "c",
    title: "t",
    cwd: "/tmp",
    provider: "codex",
    model: "m",
    state: "running",
    runId: "r",
    updatedAt: 1,
  };
  const turn: Omit<Turn, "startSeq" | "endSeq"> = {
    id: "t",
    conversationId: "c",
    runId: "r",
    selection: { provider: "codex", model: "m", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/tmp",
    providerInstanceId: "codex:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  const session: Session = {
    bindingId: "s",
    conversationId: "c",
    provider: "codex",
    providerInstanceId: "codex:default",
    workspace: "/tmp",
    generation: 1,
    nativeId: "n",
    runtimeSignature: "codex:app-server",
    model: "m",
    lastTurnEndSeq: 0,
    legacy: false,
  };
  const context = {
    turnId: "t",
    runId: "r",
    sessionBindingId: "s",
    sessionGeneration: 1,
  };
  try {
    db.append([
      { type: "conversation", conversation },
      { type: "turn.started", conversationId: "c", turn },
      { type: "session.bound", conversationId: "c", session, context },
    ]);
    // The other core staged a message, then this journal closed the turn.
    db.stageIngress([
      journalEvent({
        type: "item.start",
        context,
        item: {
          id: "late",
          conversationId: "c",
          runId: "r",
          turnId: "t",
          provider: "codex",
          kind: "assistant",
          title: "",
          text: "",
          status: "running",
        },
      }),
      journalEvent({
        type: "item.part",
        context,
        conversationId: "c",
        itemId: "late",
        part: { id: "body", kind: "text", format: "text" },
        operation: "append",
        baseRevision: 0,
        revision: 1,
        text: "Ho",
      }),
    ]);
    db.append([
      {
        type: "turn.completed",
        conversationId: "c",
        turnId: "t",
        status: "interrupted",
        endedAt: 2,
        context,
      },
    ]);
    db.close();
    db = new Database(path);
    const warnings: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args);
    try {
      expect(db.replayIngress()).toEqual([]);
    } finally {
      console.warn = warn;
    }
    expect(warnings.length).toBe(2);
    // The installed decision (drop), fixed words: the admitted row's address, no turn status.
    expect(String(warnings[0]?.[0])).toMatch(/^Dropping an admitted event: its turn has ended \(tabella event_ingress, riga "\d+"\)$/);
    expect(warnings.flat().map(String).join()).not.toMatch(/interrupted|failed|completed/);
    expect(db.replayIngress()).toEqual([]);
    expect(db.page("c").items.some((i) => i.id === "late")).toBe(false);
    // A live run still rejects a foreign event and keeps its batch.
    expect(() =>
      db.ingest([
        journalEvent({
          type: "item.delta",
          conversationId: "c",
          itemId: "missing",
          text: "x",
        }),
      ]),
    ).toThrow(/tabella event_ingress.*itemId deve indicare un elemento aperto/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("applies a late activity update to a row of an ended turn, also when admitted before a restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-ingress-")),
    path = join(dir, "test.sqlite");
  let db = new Database(path);
  const conversation: Conversation = {
    id: "c",
    title: "t",
    cwd: "/tmp",
    provider: "claude",
    model: "m",
    state: "running",
    runId: "r1",
    updatedAt: 1,
  };
  const turn = (id: string, runId: string): Omit<Turn, "startSeq" | "endSeq"> => ({
    id,
    conversationId: "c",
    runId,
    selection: { provider: "claude", model: "m", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/tmp",
    providerInstanceId: "claude:default",
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  });
  const first = { turnId: "t1", runId: "r1" },
    resumed = { turnId: "t2", runId: "r2", sessionBindingId: "s", sessionGeneration: 1 };
  const warn = console.warn;
  console.warn = () => {};
  try {
    db.append([
      { type: "conversation", conversation },
      { type: "turn.started", conversationId: "c", context: first, turn: turn("t1", "r1") },
      {
        type: "item.start",
        context: first,
        item: {
          id: "shell",
          conversationId: "c",
          runId: "r1",
          turnId: "t1",
          provider: "claude",
          kind: "tool",
          title: "Retry",
          text: "",
          status: "running",
          activity: { kind: "command", taskId: "b1", background: true },
        },
      },
      { type: "item.complete", context: first, conversationId: "c", itemId: "shell", status: "failed" },
      { type: "turn.completed", context: first, conversationId: "c", turnId: "t1", status: "failed", endedAt: 2 },
      { type: "turn.started", conversationId: "c", context: { turnId: "t2", runId: "r2" }, turn: turn("t2", "r2") },
    ]);
    // The resumed process reports the task of the turn before, stamped with the
    // running turn: an older engine admitted this and then failed at every start.
    db.stageIngress([
      journalEvent({
        type: "item.update",
        context: resumed,
        conversationId: "c",
        itemId: "shell",
        patch: {
          activity: { kind: "command", taskId: "b1", agentId: "shell", agentStatus: "stopped", resolution: "provider" },
          native: {},
          title: "Retry",
        },
      }),
    ]);
    db.close();
    db = new Database(path);
    const [saved] = db.replayIngress();
    expect(saved).toMatchObject({ type: "item.update", itemId: "shell" });
    expect(saved?.context).toBeUndefined();
    expect(db.replayIngress()).toEqual([]);
    const row = db.page("c").items.find((i) => i.id === "shell");
    expect(row?.status).toBe("failed");
    expect(row?.activity).toMatchObject({ agentStatus: "stopped", resolution: "provider" });
    // Output is not metadata: it still has to belong to the running turn.
    expect(() =>
      db.ingest([
        journalEvent({ type: "item.delta", context: resumed, conversationId: "c", itemId: "shell", text: "x" }),
      ]),
    ).toThrow(/tabella event_ingress.*itemId deve appartenere al turno/);
  } finally {
    console.warn = warn;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
