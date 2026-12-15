import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { HelperToShell } from "@cadrega/contracts";
import { DelegationObservation, type DelegationDoor, type DelegationDoorAnswer } from "./delegation-observe";

const fixture = JSON.parse(readFileSync(new URL("../../packages/contracts/src/fixtures/delegation.json", import.meta.url), "utf8"));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function fakeDoor() {
  const order: string[] = [];
  const pending: Array<{ command: Record<string, unknown>; answer: ReturnType<typeof deferred<DelegationDoorAnswer>> }> = [];
  let listeners: { push: (push: Record<string, unknown>) => void; open: () => void; close?: () => void } | null = null;
  let unsubscribed = 0;

  const door: DelegationDoor = {
    request(command) {
      order.push(`req:${String(command.method)}:${String(command.conversationId ?? "")}`);
      const answer = deferred<DelegationDoorAnswer>();
      pending.push({ command, answer });
      return answer.promise;
    },
    events(on) {
      order.push("events:subscribe");
      listeners = on;
      return () => {
        order.push("events:unsubscribe");
        unsubscribed++;
        listeners = null;
      };
    },
  };
  return {
    door,
    order,
    pending,
    push: (msg: Record<string, unknown>) => listeners?.push(msg),
    open: () => listeners?.open(),
    unsubscribed: () => unsubscribed,
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("DelegationObservation (delegation.observe -> delegation.rows)", () => {
  it("subscribes to events BEFORE the first delegation.list snapshot and publishes every phase and reach", async () => {
    const fake = fakeDoor();
    const sent: HelperToShell[] = [];
    const obs = new DelegationObservation(fake.door, (m) => sent.push(m));

    obs.observe("chat-asker-1", 1);
    expect(fake.order).toEqual(["events:subscribe", "req:delegation.list:chat-asker-1"]);

    const rowsWithReachSince = fixture.rows.map((r: Record<string, unknown>, i: number) =>
      i === 0 ? { ...r, reachSince: 1764340000000 } : r,
    );
    fake.pending[0]!.answer.resolve({ ok: true, result: { revision: 3, rows: rowsWithReachSince } });
    await flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: "delegation.rows",
      owner: "chat-asker-1",
      watch: 1,
      revision: 3,
      rows: rowsWithReachSince,
    });
  });

  it("handles both orders of push and read: a push arriving before an older snapshot resolves triggers a re-read", async () => {
    const fake = fakeDoor();
    const sent: HelperToShell[] = [];
    const obs = new DelegationObservation(fake.door, (m) => sent.push(m));

    obs.observe("chat-asker-1", 2);
    // Push arrives BEFORE the initial snapshot returns, announcing revision 5.
    fake.push({ type: "delegation.changed", conversationId: "chat-asker-1", revision: 5 });
    // Initial snapshot returns with revision 4 (older than the push).
    fake.pending[0]!.answer.resolve({ ok: true, result: { revision: 4, rows: [fixture.rows[0]] } });
    await flush();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "delegation.rows", owner: "chat-asker-1", watch: 2, revision: 4 });
    expect(fake.pending).toHaveLength(2);

    // Re-read resolves with revision 5.
    fake.pending[1]!.answer.resolve({ ok: true, result: { revision: 5, rows: [fixture.rows[1]] } });
    await flush();

    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ type: "delegation.rows", owner: "chat-asker-1", watch: 2, revision: 5 });
  });

  it("reads again on a revision jump and ignores stale or other-chat pushes", async () => {
    const fake = fakeDoor();
    const sent: HelperToShell[] = [];
    const obs = new DelegationObservation(fake.door, (m) => sent.push(m));

    obs.observe("chat-asker-1", 7);
    fake.pending[0]!.answer.resolve({ ok: true, result: { revision: 2, rows: [] } });
    await flush();

    // Stale revision and another conversation: ignored.
    fake.push({ type: "delegation.changed", conversationId: "chat-asker-1", revision: 2 });
    fake.push({ type: "delegation.changed", conversationId: "chat-asker-1", revision: 1 });
    fake.push({ type: "delegation.changed", conversationId: "other-chat", revision: 9 });
    await flush();
    expect(fake.pending).toHaveLength(1);

    // Revision jump 2 -> 7 triggers a new read.
    fake.push({ type: "delegation.changed", conversationId: "chat-asker-1", revision: 7 });
    expect(fake.pending).toHaveLength(2);
    fake.pending[1]!.answer.resolve({ ok: true, result: { revision: 7, rows: [fixture.rows[2]] } });
    await flush();

    expect(sent.map((m) => (m.type === "delegation.rows" ? m.revision : -1))).toEqual([2, 7]);
  });

  it("drops late answers from an earlier visit or after owner becomes null", async () => {
    const fake = fakeDoor();
    const sent: HelperToShell[] = [];
    const obs = new DelegationObservation(fake.door, (m) => sent.push(m));

    obs.observe("chat-a", 1);
    const first = fake.pending[0]!;

    // Switch to chat-b under watch 2 before chat-a's snapshot resolves.
    obs.observe("chat-b", 2);
    const second = fake.pending[1]!;

    first.answer.resolve({ ok: true, result: { revision: 10, rows: [fixture.rows[0]] } });
    await flush();
    expect(sent).toEqual([]);

    second.answer.resolve({ ok: true, result: { revision: 1, rows: [fixture.rows[1]] } });
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ owner: "chat-b", watch: 2, revision: 1 });

    // Re-observe same chat with new watch, then clear to null before answer resolves.
    obs.observe("chat-b", 3);
    const third = fake.pending[2]!;
    obs.observe(null, 4);
    expect(fake.unsubscribed()).toBe(1);
    third.answer.resolve({ ok: true, result: { revision: 2, rows: [] } });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it("handles an older core refusing delegation.list cleanly without emitting rows or spinning", async () => {
    const fake = fakeDoor();
    const sent: HelperToShell[] = [];
    const obs = new DelegationObservation(fake.door, (m) => sent.push(m));

    obs.observe("chat-old", 1);
    fake.pending[0]!.answer.resolve({ ok: false, status: 404, code: "unknown_method" });
    await flush();

    expect(sent).toEqual([]);
    expect(fake.pending).toHaveLength(1);
  });
});
