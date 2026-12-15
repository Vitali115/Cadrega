// Stage 3, point 4: the page tells success, refusal and an unknown outcome apart in its own code.
// `runAttempt` over a synthetic wire, and the queue's own send.
import { expect, it } from "vitest";
import type { QueuedMessage } from "@cadrega/contracts";
import { followUp, readFailure, rowLine, runAttempt, type Attempt, type AttemptOutcome, type AttemptWire } from "../attempt";
import { wire4 } from "../attemptWire";
import { finishedOf } from "./attempts";
/** The row's words for what a run found (the arbiter keeps `finishedOf(outcome)` as its last known state). */
const line = (outcome: AttemptOutcome | undefined, sending = false) => rowLine("Studio", outcome ? (finishedOf(outcome) as never) : undefined, sending);
import { MessageQueue } from "../queue";

const status = (code: number, message = `HTTP ${code}`) => Object.assign(new Error(message), { status: code });
const row = (state: QueuedMessage["state"], extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id: "m1", conversationId: "c1", text: "t", attachments: [], selection: { provider: "codex" } as never, state, revision: 1, updatedAt: 1, ...extra,
});
const attempt = (extra: Partial<Attempt> = {}): Attempt => ({
  id: "m1", conversationId: "c1", text: "t", attachments: [], selection: { provider: "codex" } as never, mode: "next_turn", computer: "Studio", ...extra,
});
function wire(answers: { create?: () => Promise<{ id: string }>; add?: () => Promise<QueuedMessage>; send?: () => Promise<QueuedMessage> }) {
  const calls: string[] = [];
  const w: AttemptWire = {
    create: async () => (calls.push("create"), answers.create!()),
    add: async () => (calls.push("add"), answers.add!()),
    send: async () => (calls.push("send"), answers.send!()),
  };
  return { w, calls };
}

it("reads a failure: 503 not received, 4xx refused with its words, anything else unknown", () => {
  expect(readFailure(status(503))).toEqual({ kind: "notReceived" });
  expect(readFailure(status(400, "Chat non trovata."))).toEqual({ kind: "refused", reason: "Chat non trovata." });
  expect(readFailure(status(409))).toMatchObject({ kind: "refused" });
  for (const error of [status(502), status(504), status(500), new TypeError("Failed to fetch"), new SyntaxError("Unexpected end of JSON"), Object.assign(new Error("t"), { name: "TimeoutError" })])
    expect(readFailure(error)).toEqual({ kind: "unknown" });
});

it("an existing chat: add then send; sent is done; queued behind another turn is done too (its queue shows it)", async () => {
  const sent = wire({ add: async () => row("queued"), send: async () => row("sent") });
  expect(await runAttempt(attempt(), sent.w)).toMatchObject({ kind: "done", conversationId: "c1" });
  expect(sent.calls).toEqual(["add", "send"]);
  const waits = wire({ add: async () => row("queued"), send: async () => row("queued", { error: "Turno in corso" }) });
  expect(await runAttempt(attempt(), waits.w)).toMatchObject({ kind: "done" });
});

it("steers a compatible follow-up on Return and seals its run across a recovery", async () => {
  const chat = { provider: "codex", runId: "run", state: "running", canSteer: true } as const;
  const selection = attempt().selection;
  const delivery = followUp(chat, selection, false);
  expect(delivery).toEqual({ mode: "steer", expectedRunId: "run" });
  expect(followUp(undefined, selection, false)).toEqual({ mode: "next_turn" });
  expect(followUp({ ...chat, canSteer: false }, selection, false)).toEqual({ mode: "queue" });
  expect(followUp({ ...chat, state: "cancelling" }, selection, false)).toEqual({ mode: "queue" });
  expect(followUp({ ...chat, runningProviderInstanceId: "codex:other" }, selection, false)).toEqual({ mode: "queue" });
  expect(followUp({ ...chat, canSteer: false }, selection, true)).toEqual(delivery);
  const calls: unknown[] = [];
  const client = {
    request: async (cmd: { method: string }) => {
      calls.push(cmd);
      return cmd.method === "queue.add" ? row("queued") : row("sent");
    },
    mergeQueued() {},
  } as never;
  const w = wire4(client, new MessageQueue(client));
  expect(await runAttempt(attempt(delivery), w)).toMatchObject({ kind: "done" });
  expect(calls).toMatchObject([
    { method: "queue.add", id: "m1" },
    { method: "queue.send", id: "m1", mode: "steer", expectedRunId: "run" },
  ]);
});

it("a «queue» Return is done once the row is there, and never sends", async () => {
  const t = wire({ add: async () => row("queued") });
  expect(await runAttempt(attempt({ mode: "queue" }), t.w)).toMatchObject({ kind: "done" });
  expect(t.calls).toEqual(["add"]);
});

it("the launcher: create, add, send; its first row still queued after the send is open, with the reason", async () => {
  const t = wire({ create: async () => ({ id: "c9" }), add: async () => row("queued"), send: async () => row("queued", { error: "Turno in corso" }) });
  const outcome = await runAttempt(attempt({ conversationId: undefined, launchId: "l1", cwd: "/p" }), t.w);
  expect(t.calls).toEqual(["create", "add", "send"]);
  expect(outcome).toMatchObject({ kind: "open", conversationId: "c9" });
  expect(line(outcome)).toBe("Primo messaggio in coda su Studio. Turno in corso.");
});

it("sending and uncertain rows are open and nothing is sent; removed is refused", async () => {
  for (const [state, kind, words] of [
    ["sending", "open", "Studio sta verificando l'invio."],
    ["uncertain", "open", "Consegna da verificare su Studio."],
    ["removed", "refused", "Il messaggio è stato tolto dalla coda di Studio da un'altra finestra."],
  ] as const) {
    const t = wire({ add: async () => row(state) });
    const outcome = await runAttempt(attempt(), t.w);
    expect(outcome.kind).toBe(kind);
    expect(t.calls).toEqual(["add"]);
    expect(line(outcome)).toBe(words);
  }
});

it("each step's failure: unknown or not received keep the chat known so far; a refusal says why", async () => {
  const created = wire({ create: async () => ({ id: "c9" }), add: async () => Promise.reject(status(502)) });
  expect(await runAttempt(attempt({ conversationId: undefined, launchId: "l1" }), created.w)).toEqual({ kind: "unknown", conversationId: "c9", received: "unknown" });
  const notReceived = wire({ create: async () => Promise.reject(status(503)) });
  const outcome = await runAttempt(attempt({ conversationId: undefined, launchId: "l1" }), notReceived.w);
  expect(outcome).toEqual({ kind: "unknown", conversationId: undefined, received: "no" });
  expect(line(outcome)).toBe("Studio non è raggiungibile ora: non l'ha ricevuto.");
  const refused = wire({ add: async () => Promise.reject(status(400, "La coda è piena")) });
  const no = await runAttempt(attempt(), refused.w);
  expect(no).toMatchObject({ kind: "refused", reason: "La coda è piena" });
  expect(line(no)).toBe("Studio non l'ha accettato: La coda è piena.");
});

it("a refused send is never the outcome by itself: the row is read again by the same add", async () => {
  let adds = 0;
  const t = wire({ add: async () => (++adds === 1 ? row("queued") : row("sent")), send: async () => Promise.reject(status(400, "Queued message changed.")) });
  expect(await runAttempt(attempt(), t.w)).toMatchObject({ kind: "done" });
  expect(t.calls).toEqual(["add", "send", "add"]);
  const lost = wire({ add: async () => row("queued"), send: async () => Promise.reject(status(502)) });
  expect(await runAttempt(attempt(), lost.w), "lost: not read again, unknown").toMatchObject({ kind: "unknown" });
});

it("the row's words before any answer: found at a reopening, and with a sender", () => {
  expect(line(undefined)).toBe("Da verificare su Studio.");
  expect(line(undefined, true)).toBe("In invio su Studio…");
});

it("the queue's own send tells its outcome apart (no longer only the error shown)", async () => {
  const errors: unknown[] = [];
  const client = (answer: () => Promise<unknown>) => ({ error: { set: (x: unknown) => errors.push(x) }, mergeQueued() {}, request: answer, outbox: { get: () => [], subscribe: () => () => {} } });
  const message = row("queued");
  expect(await new MessageQueue(client(async () => row("sent")) as never).send(message, "next_turn")).toEqual({ kind: "answered", row: row("sent") });
  expect(await new MessageQueue(client(async () => Promise.reject(status(400, "no"))) as never).send(message, "next_turn")).toEqual({ kind: "refused" });
  expect(await new MessageQueue(client(async () => Promise.reject(status(502))) as never).send(message, "next_turn")).toEqual({ kind: "unknown" });
  expect(await new MessageQueue(client(async () => Promise.reject(status(503))) as never).send(message, "next_turn")).toEqual({ kind: "notReceived" });
  expect(errors).toHaveLength(3);
});

it("«Ricomincia da vuoto…» and its warning, as the conductor approved them", async () => {
  const { START_AGAIN, startAgainWarning, unopenableLine } = await import("../attempt");
  expect(START_AGAIN).toBe("Ricomincia da vuoto…");
  expect(startAgainWarning("Studio")).toBe("I messaggi da verificare su questo Mac andranno persi: quello che Studio ha già ricevuto resta lì.");
  expect(unopenableLine("Studio")).toBe("Le bozze salvate per «Studio» su questo Mac non si possono aprire: da qui non si invia niente a «Studio».");
});
