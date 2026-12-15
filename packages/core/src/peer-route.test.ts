import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { loadoutSchema, peerCatalogChangedSchema, peerCatalogSchema, PEER_CATALOG_CHANGED_TOPIC, PEER_HEADER, providerSchema, PEER_NAME_HEADER, type CatalogProjects, type ModelCatalog } from "@cadrega/contracts";
import { PeerTable } from "./peer-road";
import { catalogVerb, jobsSwitched, peerAskerOf, peerOffer, servePeerPushes, servePeerRoute } from "./peer-route";

/**
 * Delivery 4, the owning core's side of the road (peer-route.ts): who asks only from the host's two
 * stamps; the push stream holding nothing past its request (t4-base.md §1); `peer.catalog` as this
 * Computer decides to show itself.
 */
afterEach(() => void vi.useRealTimers());
const PIN = "B".repeat(43);

it("who asks: the pin and the name exactly as the host stamped them; missing or malformed, nobody", () => {
  expect(peerAskerOf({ [PEER_HEADER]: PIN, [PEER_NAME_HEADER]: encodeURIComponent("Portatile di casa") })).toEqual({ pin: PIN, name: "Portatile di casa" });
  expect(peerAskerOf({ [PEER_HEADER]: PIN })).toBeNull();
  expect(peerAskerOf({ [PEER_NAME_HEADER]: "x" })).toBeNull();
  expect(peerAskerOf({ [PEER_HEADER]: "Mac mini", [PEER_NAME_HEADER]: "x" })).toBeNull();
  expect(peerAskerOf({ [PEER_HEADER]: PIN, [PEER_NAME_HEADER]: "%E0%A4%A" })).toBeNull();
});

it("the push stream: its listener and its heartbeat end with the request, nothing kept", () => {
  vi.useFakeTimers();
  const table = new PeerTable({ jobsAccepted: async () => false });
  const req = new EventEmitter();
  const written: string[] = [];
  const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false, writeHead: vi.fn(), write: (line: string) => void written.push(line) });
  servePeerPushes(req as never, res as never, table, { pin: PIN, name: "x" }, 1000);
  vi.advanceTimersByTime(2500);
  table.push(PIN, "peer.job.state", { n: 1 });
  expect(written.map((l) => JSON.parse(l).topic)).toEqual(["peer.heartbeat", "peer.heartbeat", "peer.job.state"]);
  req.emit("close");
  vi.advanceTimersByTime(5000);
  table.push(PIN, "peer.job.state", { n: 2 });
  expect(written).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("peer.catalog: the name given, me, the verbs served, the jobs switch, the offer and default, the folders as shown from afar", async () => {
  const table = new PeerTable({ jobsAccepted: async () => true });
  const models: ModelCatalog = {
    errors: {},
    models: [
      { provider: "codex", model: "gpt-6.2-sol", label: "GPT-6.2 Sol", description: "", efforts: ["low", "high"], isDefault: true },
      { provider: "codex", model: "gpt-6.2-sol", label: "dup", description: "", efforts: [], isDefault: false },
      { provider: "claude", model: "claude-opus-5-5", label: "Opus 5.5", description: "", efforts: ["xhigh"], isDefault: false },
      { provider: "claude", model: "ghost", label: "x", description: "", efforts: [], isDefault: false, unverified: true },
    ] as ModelCatalog["models"],
  };
  const projects: CatalogProjects = {
    items: [
      { cwd: "/Users/someone/progetti/app", pinned: false, hidden: false, chats: 2, origin: null, upstream: null, branch: null },
      { cwd: "/Users/someone/segreto", pinned: false, hidden: true, chats: 1, origin: null, upstream: null, branch: null },
    ],
    total: 2,
    defaultCwd: "/Users/someone/progetti/app",
  };
  table.register(
    "peer.catalog",
    catalogVerb({
      table,
      name: async () => "Mac mini",
      release: "28 nov",
      wire: 4,
      jobsAccepted: async () => true,
      offered: peerOffer({ models: async () => models, loadout: async () => ({ slots: [null, { provider: "claude", model: "claude-opus-5-5", effort: "xhigh", fast: false } as never, null, null, null], defaultSlot: 1 }) }),
      projects: () => projects,
    }),
  );
  table.register("peer.job.start", { schema: (await import("zod")).z.object({}).strict(), gate: "jobs", handle: async () => null });
  const answer = await table.call({ verb: "peer.catalog", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: {} }, { pin: PIN, name: "MacBook" });
  expect(answer.ok).toBe(true);
  const catalog = peerCatalogSchema.parse((answer as { body: unknown }).body);
  expect(catalog).toEqual({
    you: { name: "MacBook" },
    me: { name: "Mac mini", release: "28 nov", wire: 4 },
    verbs: ["peer.catalog", "peer.job.start"],
    jobs: { accepted: true, setOn: "Su Mac mini: Impostazioni › Computer › Lavori da altri Computer" },
    providers: [
      { provider: "codex", models: [{ model: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["low", "high"] }] },
      { provider: "claude", models: [{ model: "claude-opus-5-5", label: "Opus 5.5", efforts: ["xhigh"] }] },
    ],
    defaultSelection: { provider: "claude", model: "claude-opus-5-5", effort: "xhigh" },
    folders: { defaultCwd: "/Users/someone/progetti/app", projects: [{ cwd: "/Users/someone/progetti/app", name: "app" }] },
  });
});

it("the jobs switch's notice: every peer streaming now is told what peer.catalog's jobs piece says; one not streaming has nothing queued, it asks", async () => {
  const table = new PeerTable({ jobsAccepted: async () => true });
  const heard: unknown[] = [];
  const stop = table.subscribe(PIN, (push) => heard.push(push));
  let accepted = false;
  await jobsSwitched(table, async () => "Mac mini", async () => accepted);
  accepted = true;
  await jobsSwitched(table, async () => "Mac mini", async () => accepted);
  expect(heard).toEqual([
    { topic: PEER_CATALOG_CHANGED_TOPIC, seq: 1, body: { jobs: { accepted: false, setOn: "Su Mac mini: Impostazioni › Computer › Lavori da altri Computer" } } },
    { topic: PEER_CATALOG_CHANGED_TOPIC, seq: 2, body: { jobs: { accepted: true, setOn: "Su Mac mini: Impostazioni › Computer › Lavori da altri Computer" } } },
  ]);
  for (const push of heard) peerCatalogChangedSchema.parse((push as { body: unknown }).body);
  stop();
  await jobsSwitched(table, async () => "Mac mini", async () => false);
  const later: unknown[] = [];
  table.subscribe(PIN, (push) => later.push(push));
  table.subscribe("C".repeat(43), (push) => later.push(push));
  expect(later).toEqual([]);
});

it("the core says why it answered 403 on the road (at most once a minute for each reason), and never runs the table", async () => {
  const table = new PeerTable({ jobsAccepted: async () => true });
  let ran = 0;
  table.register("peer.catalog", { schema: (await import("zod")).z.object({}).strict(), handle: async () => (ran++, {}) });
  const lines: string[] = [];
  const answer = () => {
    const res = { status: 0, body: "", writeHead(status: number) { this.status = status; return this; }, end(body: string) { this.body = body; } };
    return res;
  };
  const local = answer();
  await servePeerRoute("peer.call", "local", { headers: {} } as never, local as never, table, (line) => void lines.push(line));
  const unstamped = answer();
  await servePeerRoute("peer.call", "remote", { headers: {} } as never, unstamped as never, table, (line) => void lines.push(line));
  await servePeerRoute("peer.call", "remote", { headers: {} } as never, answer() as never, table, (line) => void lines.push(line));
  expect([local.status, unstamped.status]).toEqual([403, 403]);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/peer.call refused with 403 \(not the remote credential/);
  expect(lines[1]).toMatch(/peer.call refused with 403 \(no stamp of who asks/);
  expect(ran).toBe(0);
});

it("EVERY loadout the core accepts, with odd model lists and folders, yields a catalogue that reads: the owner never sends what its contract refuses", async () => {
  // A small deterministic generator: the same cases each run.
  let seed = 7;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed);
  const pick = <T,>(values: readonly T[]) => values[next() % values.length]!;
  const models = ["", "m", "x".repeat(160)];
  const efforts = ["", "low", "e".repeat(32)];
  for (let n = 0; n < 300; n++) {
    // What the core's own schema accepts (loadoutSchema, the saved default's slot, a null slot too).
    const slots = Array.from({ length: 5 }, () =>
      next() % 4 === 0 ? null : { provider: pick(providerSchema.options), model: pick(models), effort: pick(efforts), ...(next() % 2 ? { fast: true } : {}) },
    );
    const loadout = loadoutSchema.parse({ slots, defaultSlot: next() % 5 });
    const catalog: ModelCatalog = {
      errors: {},
      models: [
        { provider: "codex", model: pick(["", "gpt", "g".repeat(300)]), label: pick(["", "L", "l".repeat(500)]), description: "", efforts: [pick(["", "high", "h".repeat(50)]), "low"], isDefault: true },
        { provider: "claude", model: "opus", label: "Opus", description: "", efforts: [], isDefault: false, ...(next() % 2 ? { unverified: true } : {}) },
      ] as ModelCatalog["models"],
    };
    const long = `/Users/someone/${"n".repeat(300)}`;
    const projects: CatalogProjects = {
      items: [
        { cwd: pick(["/a", long, "/"]), pinned: false, hidden: false, chats: 0, origin: null, upstream: null, branch: null },
        { cwd: "/hidden", pinned: false, hidden: true, chats: 0, origin: null, upstream: null, branch: null },
      ],
      total: 2,
      defaultCwd: pick([null, "/a", long]),
    };
    const table = new PeerTable({ jobsAccepted: async () => true });
    table.register("peer.catalog", catalogVerb({ table, name: async () => pick(["", "Mac mini", "M".repeat(500)]), wire: 4, jobsAccepted: async () => next() % 2 === 0, offered: peerOffer({ models: async () => catalog, loadout: async () => loadout }), projects: () => projects }));
    const answer = await table.call({ verb: "peer.catalog", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: {} }, { pin: PIN, name: pick(["", "MacBook", "B".repeat(500)]) });
    expect(answer.ok, `case ${n}: ${JSON.stringify(answer)}`).toBe(true);
    const read = peerCatalogSchema.safeParse((answer as { body: unknown }).body);
    expect(read.success, `case ${n}: ${JSON.stringify(read.error?.issues)}`).toBe(true);
    // The saved default as the core means it: no model named, the key absent; no effort named, null.
    const slot = loadout.slots[loadout.defaultSlot];
    const said = read.data!.defaultSelection;
    if (!slot) expect(said).toBeNull();
    else expect(said).toEqual({ provider: slot.provider, ...(slot.model ? { model: slot.model } : {}), effort: slot.effort || null });
  }
});

it("a verb whose answer does not read as its contract: refused (`answer-invalid`), never sent, said in the owner's log by path and code, no values", async () => {
  const lines: string[] = [];
  const table = new PeerTable({ jobsAccepted: async () => true, log: (line) => void lines.push(line) });
  const { z } = await import("zod");
  table.register("peer.wrong", { schema: z.object({}).strict(), answer: z.object({ model: z.string().min(1) }).strict(), handle: async () => ({ model: "" }) });
  table.register("peer.fails", { schema: z.object({}).strict(), handle: async () => Promise.reject(new Error("the disk said no")) });
  const wrong = await table.call({ verb: "peer.wrong", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5b", body: {} }, { pin: PIN, name: "x" });
  expect(wrong).toMatchObject({ ok: false, refusal: { code: "refused", reason: "answer-invalid" } });
  const failed = await table.call({ verb: "peer.fails", callId: "0b7e2f1a-3c4d-4e5f-8a9b-0c1d2e3f4a5c", body: {} }, { pin: PIN, name: "x" });
  expect(failed).toMatchObject({ ok: false, refusal: { code: "refused" } });
  expect(lines).toEqual([
    "peer table: peer.wrong's answer does not read as its contract (model: too_small): refused, not sent",
    // Said by its code alone (said.ts): an error's own words may name a host, a path, an address.
    "peer table: peer.fails failed (Error)",
  ]);
});
