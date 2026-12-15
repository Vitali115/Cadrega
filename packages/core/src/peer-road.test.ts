import { expect, it } from "vitest";
import { z } from "zod";
import { notPairedThereWords, PEER_ANSWER_MAX_BYTES, PEER_PUSH_QUEUE, PeerRefused, peerCatalogRequestSchema, type PeerPush, type PeerReach } from "@cadrega/contracts";
import { PeerTable, wireInMemory, type PeerAsker } from "./peer-road";

/**
 * Delivery 4, the seam of the road between two cores (peer-road.ts): the fenced table (strict
 * schemas, unknown verbs, the jobs gate, the bounds) and the in-memory wiring of two cores that the
 * road's users test against (call, refusal, push per peer, reach, a lost answer, an older peer).
 */
const MINI = "M".repeat(43);
const BOOK = "B".repeat(43);
const THIRD = "T".repeat(43);
const ME: PeerAsker = { pin: BOOK, name: "MacBook" };

function table(options: { jobs?: boolean; handlerMs?: number; callsAtOnce?: number } = {}) {
  const t = new PeerTable({ jobsAccepted: async () => options.jobs ?? false, ...(options.handlerMs ? { handlerMs: options.handlerMs } : {}), ...(options.callsAtOnce ? { callsAtOnce: options.callsAtOnce } : {}), name: async () => "Mac mini" });
  const seen: Array<{ body: unknown; asker: PeerAsker }> = [];
  t.register("peer.catalog", { schema: peerCatalogRequestSchema, handle: async (body, asker) => (seen.push({ body, asker }), { hello: asker.name }) });
  t.register("peer.job.start", { schema: z.object({ delegationId: z.string() }).strict(), gate: "jobs", handle: async (body, asker) => (seen.push({ body, asker }), { started: true }) });
  return { t, seen };
}
const call = (verb: string, body: unknown, extra: object = {}) => ({ verb, callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body, ...extra });

it("the table: an unknown verb, a field more, a wrong type, a bad envelope are refused before any effect; who asks is the pairing's", async () => {
  const { t, seen } = table({ jobs: true });
  expect(await t.call(call("peer.nothing", {}), ME)).toMatchObject({ ok: false, refusal: { code: "unknown-verb" } });
  expect(await t.call(call("peer.catalog", { as: "Mac mini" }), ME)).toMatchObject({ ok: false, refusal: { code: "fields" } });
  expect(await t.call(call("peer.job.start", { delegationId: 7 }), ME)).toMatchObject({ ok: false, refusal: { code: "fields" } });
  expect(await t.call(call("peer.catalog", {}, { asker: "someone" }), ME)).toMatchObject({ ok: false, refusal: { code: "fields" } });
  expect(await t.call({ verb: "peer.catalog", body: {} }, ME)).toMatchObject({ ok: false, refusal: { code: "fields" } });
  expect(seen).toEqual([]);
  expect(await t.call(call("peer.catalog", {}), ME)).toEqual({ ok: true, body: { hello: "MacBook" } });
  expect(seen).toEqual([{ body: {}, asker: ME }]);
  expect(() => t.register("peer.catalog", { schema: z.object({}), handle: async () => null })).toThrow(/already/);
  expect(() => t.register("rpc", { schema: z.object({}), handle: async () => null })).toThrow(/verb/);
  expect(t.served()).toEqual(["peer.catalog", "peer.job.start"]);
});

it("the jobs gate: off, a gated verb is refused `jobs-off` with where to turn it on, and nothing runs; the others pass", async () => {
  const { t, seen } = table({ jobs: false });
  const answer = await t.call(call("peer.job.start", { delegationId: "d1" }), ME);
  expect(answer).toMatchObject({ ok: false, refusal: { code: "jobs-off", words: expect.stringMatching(/^Mac mini non accetta lavori.*Impostazioni › Computer/) } });
  expect(seen).toEqual([]);
  expect((await t.call(call("peer.catalog", {}), ME)).ok).toBe(true);
});

it("the bounds: calls at once per peer (another peer unaffected), a handler's time, an answer's size, a refusal of the verb's own", async () => {
  const t = new PeerTable({ jobsAccepted: async () => true, callsAtOnce: 2, handlerMs: 50 });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  t.register("peer.slow", { schema: z.object({}).strict(), handle: async () => (await held, "done") });
  t.register("peer.forever", { schema: z.object({}).strict(), handle: () => new Promise(() => {}) });
  t.register("peer.huge", { schema: z.object({}).strict(), handle: async () => "x".repeat(PEER_ANSWER_MAX_BYTES) });
  t.register("peer.mine", { schema: z.object({}).strict(), handle: async () => { throw new PeerRefused("not-yours", "Non è tuo."); } });
  const slow = new PeerTable({ jobsAccepted: async () => true, callsAtOnce: 2, handlerMs: 5000 });
  slow.register("peer.slow", { schema: z.object({}).strict(), handle: async () => (await held, "done") });
  const first = [slow.call(call("peer.slow", {}), ME), slow.call(call("peer.slow", {}), ME)];
  expect(await slow.call(call("peer.slow", {}), ME)).toMatchObject({ ok: false, refusal: { code: "busy", bound: 2 } });
  const other = slow.call(call("peer.slow", {}), { pin: THIRD, name: "Terzo" });
  release();
  expect(await Promise.all([...first, other])).toEqual([{ ok: true, body: "done" }, { ok: true, body: "done" }, { ok: true, body: "done" }]);
  expect(await t.call(call("peer.forever", {}), ME)).toMatchObject({ ok: false, refusal: { code: "timeout" } });
  expect(await t.call(call("peer.huge", {}), ME)).toMatchObject({ ok: false, refusal: { code: "too-large" } });
  expect(await t.call(call("peer.mine", {}), ME)).toEqual({ ok: false, refusal: { code: "not-yours", words: "Non è tuo." } });
  // A verb's own reason and detail, carried as they are; a detail over its bound is not sent, never cut.
  t.register("peer.pick", {
    schema: z.object({ big: z.boolean() }).strict(),
    handle: async ({ big }) => {
      throw new PeerRefused("refused", "Quel modello non c'è.", { reason: "selection", detail: big ? { offers: "x".repeat(40_000) } : { offers: ["gpt-6.2-sol"] } });
    },
  });
  expect(await t.call(call("peer.pick", { big: false }), ME)).toEqual({ ok: false, refusal: { code: "refused", words: "Quel modello non c'è.", reason: "selection", detail: { offers: ["gpt-6.2-sol"] } } });
  expect(await t.call(call("peer.pick", { big: true }), ME)).toEqual({ ok: false, refusal: { code: "refused", words: "Quel modello non c'è.", reason: "selection" } });
  expect(await t.call(call("peer.slow", {}), ME, 300 * 1024)).toMatchObject({ ok: false, refusal: { code: "too-large" } });
});

it("pushes go to ONE peer's stream: a second peer sees nothing of the first's; a full queue says how many were dropped", () => {
  const { t } = table();
  const book: PeerPush[] = [];
  const third: PeerPush[] = [];
  t.push(BOOK, "peer.job.state", { n: 1 });
  t.subscribe(BOOK, (p) => book.push(p));
  t.subscribe(THIRD, (p) => third.push(p));
  t.push(BOOK, "peer.job.state", { n: 2 });
  expect(book.map((p) => [p.seq, p.body])).toEqual([[1, { n: 1 }], [2, { n: 2 }]]);
  expect(third).toEqual([]);
  for (let i = 0; i < PEER_PUSH_QUEUE + 3; i++) t.push(MINI, "peer.job.state", { i });
  const late: PeerPush[] = [];
  t.subscribe(MINI, (p) => late.push(p));
  expect(late).toHaveLength(PEER_PUSH_QUEUE);
  expect(late[0]).toMatchObject({ dropped: 3, seq: 4, body: { i: 3 } });
  expect(late.slice(1).every((p) => p.dropped === undefined)).toBe(true);
  expect(() => t.push(BOOK, "peer.job.state", "x".repeat(70 * 1024))).toThrow(/bytes/);
});

it("the in-memory wiring of two cores: call with who asks as the OTHER names it, refusals, pushes, reach, a lost answer, an older peer, each direction its own pairing", async () => {
  const mini = table({ jobs: true });
  const book = table({ jobs: true });
  const wire = wireInMemory([
    { pin: MINI, table: mini.t, names: { [BOOK]: "MacBook di casa" } },
    { pin: BOOK, table: book.t, names: {} },
  ]);
  const fromBook = wire.asking(BOOK);
  const reaches: Array<[string, PeerReach["state"]]> = [];
  fromBook.onReach((pin, reach) => reaches.push([pin === MINI ? "mini" : pin, reach.state]));
  expect(fromBook.reach(MINI).state).toBe("unknown");
  expect(await fromBook.call(MINI, "peer.catalog", {})).toEqual({ ok: true, body: { hello: "MacBook di casa" } });
  expect(fromBook.reach(MINI)).toMatchObject({ state: "reachable", heard: expect.any(Number) });
  // A one-way pairing (the mini names the MacBook, the MacBook not the mini): the mini cannot ask
  // it, told as the real link says it (`not-paired-there`, the one sentence), its reach unreachable.
  expect(await wire.asking(MINI).call(BOOK, "peer.catalog", {})).toEqual({ ok: false, refusal: { code: "not-paired-there", words: notPairedThereWords("MacBook di casa") } });
  expect(wire.asking(MINI).reach(BOOK).state).toBe("unreachable");
  // Not paired at all (named on neither side): `unreachable`.
  expect(await wire.asking(MINI).call(THIRD, "peer.catalog", {})).toMatchObject({ ok: false, refusal: { code: "unreachable" } });
  // Pushes from the mini to the MacBook's stream only.
  const pushes: Array<[string, unknown]> = [];
  fromBook.onPush((pin, push) => pushes.push([pin === MINI ? "mini" : pin, push.body]));
  mini.t.push(BOOK, "peer.job.state", { phase: "working" });
  mini.t.push(THIRD, "peer.job.state", { phase: "secret" });
  expect(pushes).toEqual([["mini", { phase: "working" }]]);
  // A lost answer: the call RAN there, the asker is told `unknown`, nothing is sent again.
  wire.lose(BOOK, MINI);
  expect(await fromBook.call(MINI, "peer.job.start", { delegationId: "d1" })).toMatchObject({ ok: false, refusal: { code: "unknown" } });
  expect(mini.seen.filter((s) => (s.body as { delegationId?: string }).delegationId === "d1")).toHaveLength(1);
  // A drop: unreachable since then, published once; restore with the Computer kept: reachable again.
  fromBook.keep([MINI]);
  wire.drop(BOOK, MINI);
  expect(await fromBook.call(MINI, "peer.catalog", {})).toMatchObject({ ok: false, refusal: { code: "unreachable", since: expect.any(Number) } });
  wire.restore(BOOK, MINI);
  expect(fromBook.reach(MINI).state).toBe("reachable");
  expect(reaches).toEqual([["mini", "reachable"], ["mini", "unreachable"], ["mini", "reachable"]]);
  // An older peer: `old`.
  wire.old(MINI);
  expect(await fromBook.call(MINI, "peer.catalog", {})).toMatchObject({ ok: false, refusal: { code: "old" } });
});
