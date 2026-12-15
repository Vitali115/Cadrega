/**
 * The timeline window's traces: the web client's own `Client` (packages/client/src/index.ts),
 * fed by a transport whose every request waits until the trace answers it, as the core and the
 * event stream would, in any order the trace chooses. Pages are what the core's own Database
 * answers, at small sizes so that a few dozen records already cross page and window limits;
 * pushes are journal events the Database saved. After every step, what the window holds.
 *
 * Written into crates/transcript/fixtures/window.json by write-transcript-fixtures.mjs; the
 * native timeline (crates/transcript, timeline.rs) replays the same steps.
 */
import { Client } from "../../packages/client/src/index";
import { transcriptRows } from "../../packages/client/src/work-log";
import type { Item, Push, SavedEvent, Transport } from "../../packages/contracts/src/index";
import { Core, Journal, T0, denseChat, seeded } from "./transcript-journal";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const wellFormed = (text: string) => text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

type Asked = { n: number; command: Record<string, unknown>; resolve: (v: unknown) => void; reject: (e: unknown) => void; answered: boolean };

/** A push whose one event carries a text too long to write out: `unit` × `count`. */
type Big = { conversationId: string; itemId: string; seq: number; unit: string; count: number; scope?: string };

export type Step =
  | { do: "select"; id: string }
  | { do: "latest" }
  | { do: "older" }
  | { do: "newer" }
  | { do: "answer"; n: number; value?: unknown; error?: string }
  | { do: "push"; push: unknown }
  | { do: "repeat"; push: unknown; count: number }
  | { do: "big"; big: Big }
  | { do: "drain" }
  | { do: "warm"; ids: string[] }
  | { do: "lane"; scope: string }
  | { do: "closeLane"; scope: string }
  | { do: "laneOlder"; scope: string }
  | { do: "follow"; value: boolean }
  | { do: "window"; size: number }
  | { do: "clock"; now: number };

const bigPush = (big: Big): Push => ({
  type: "events",
  events: [
    {
      type: "item.delta",
      conversationId: big.conversationId,
      itemId: big.itemId,
      text: big.unit.repeat(big.count),
      seq: big.seq,
      ...(big.scope ? { context: { turnId: "t", runId: "r", scope: big.scope } } : {}),
    } as SavedEvent,
  ],
});

class Trace {
  readonly core = new Core();
  readonly asked: Asked[] = [];
  readonly steps: { step: Step; after: unknown }[] = [];
  private listener: (push: Push) => void = () => {};
  readonly client: Client;
  private seen = 0;
  private items = new Map<string, string>();
  private laneItems = new Map<string, Map<string, string>>();
  private thrown: string[] = [];
  clock = T0 + 100_000;
  constructor(
    readonly name: string,
    /** What the core reads per page: the client asks for 100 records, whole runs. */
    readonly sizes: { limit: number; wholeRuns: number },
  ) {
    const ask = (command: Record<string, unknown>) =>
      new Promise((resolve, reject) => this.asked.push({ n: this.asked.length + 1, command: copy(command), resolve, reject, answered: false }));
    const transport: Transport = {
      clientId: "client-1",
      watch: (id: string) => ask({ method: "watch", conversationId: id }) as Promise<void>,
      request: <T>(command: unknown) => ask(command as Record<string, unknown>) as Promise<T>,
      subscribe: (listener) => {
        this.listener = listener;
        return () => {};
      },
    } as Transport;
    this.client = new Client(transport, () => {});
  }
  /** What the core answers to a request, as it stands now. */
  answerFor(n: number): unknown {
    const command = this.asked[n - 1]!.command as { method: string; conversationId: string; before?: number; after?: number; scope?: string };
    if (command.method === "timeline.page")
      return this.core.page(command.conversationId, { before: command.before, after: command.after, scope: command.scope, ...this.sizes });
    if (command.method === "executions.list") return copy(this.core.db.executions(command.conversationId));
    return null;
  }
  private async settle() {
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  }
  async run(step: Step) {
    const realNow = Date.now;
    Date.now = () => this.clock;
    try {
      const client = this.client;
      const caught = (p: Promise<unknown>) => void p.catch((error) => this.thrown.push(String(error instanceof Error ? error.message : error)));
      switch (step.do) {
        case "select":
          caught(client.select(step.id));
          break;
        case "latest":
          caught(client.latest());
          break;
        case "older":
          caught(client.older());
          break;
        case "newer":
          caught(client.newer());
          break;
        case "answer": {
          const asked = this.asked[step.n - 1]!;
          asked.answered = true;
          if (step.error !== undefined) asked.reject(new Error(step.error));
          else asked.resolve(copy(step.value));
          break;
        }
        case "push":
          this.listener(copy(step.push) as Push);
          break;
        case "repeat":
          for (let i = 0; i < step.count; i++) this.listener(copy(step.push) as Push);
          break;
        case "big":
          this.listener(bigPush(step.big));
          break;
        case "drain":
          client.drain();
          break;
        case "warm":
          void client.warm(step.ids);
          break;
        case "lane":
          client.lane(step.scope);
          break;
        case "closeLane":
          client.closeLane(step.scope);
          break;
        case "laneOlder":
          caught(client.lanes.get(step.scope)?.older() ?? Promise.resolve());
          break;
        case "follow":
          client.followTail = step.value;
          break;
        case "window":
          client.window = step.size;
          break;
        case "clock":
          this.clock = step.now;
          break;
      }
      await this.settle();
    } finally {
      Date.now = realNow;
    }
    this.steps.push({ step, after: this.snapshot() });
  }
  /** Answers request `n` with what the core says now (or `value`, or an error). */
  async answer(n: number, options: { value?: unknown; error?: string } = {}) {
    if (options.error !== undefined) return this.run({ do: "answer", n, error: options.error });
    return this.run({ do: "answer", n, value: "value" in options ? options.value : this.answerFor(n) });
  }
  /** The oldest request not answered yet. */
  next() {
    return this.asked.find((a) => !a.answered)!.n;
  }
  /** Saves a journal's new drafts in the core and pushes what it saved. */
  async append(journal: Journal, from: number) {
    const saved = this.core.append(journal.drafts.slice(from));
    await this.run({ do: "push", push: { type: "events", events: saved } });
    return saved;
  }
  private changes(items: Map<string, { get(): Item }>, previous: Map<string, string>) {
    const changed: Record<string, Item> = {};
    const next = new Map<string, string>();
    for (const [id, cell] of items) {
      // A pair cut in half (a text's visible tail) is written as it is drawn: U+FFFD.
      const json = JSON.stringify(cell.get(), (_, v) => (typeof v === "string" ? wellFormed(v) : v));
      next.set(id, json);
      if (previous.get(id) !== json) changed[id] = JSON.parse(json);
    }
    return { keys: [...items.keys()], changed, next };
  }
  private snapshot() {
    const c = this.client;
    const requests = this.asked.slice(this.seen).map((a) => ({ n: a.n, ...a.command }));
    this.seen = this.asked.length;
    const root = this.changes(c.items, this.items);
    this.items = root.next;
    const lanes = [...c.lanes].map(([scope, lane]) => {
      const own = this.changes(lane.items, this.laneItems.get(scope) ?? new Map());
      this.laneItems.set(scope, own.next);
      return { scope, ids: lane.ids.get(), keys: own.keys, changed: own.changed, before: lane.before.get(), after: lane.after.get(), live: lane.live.get(), cut: [...lane.cut.get()], layout: lane.layout.get(), error: lane.error.get() };
    });
    const ids = c.ids.get();
    const turns = new Map([...c.turns].map(([run, cell]) => [run, cell.get()]));
    const records = ids.map((id) => c.items.get(id)?.get()).filter((i): i is Item => !!i);
    const thrown = this.thrown;
    this.thrown = [];
    return {
      requests,
      ids,
      keys: root.keys,
      changed: root.changed,
      turns: [...turns],
      diffs: [...c.diffs].map(([run, cell]) => [run, cell.get()]),
      before: c.before.get(),
      after: c.after.get(),
      live: c.live.get(),
      cut: [...c.cut.get()],
      executions: c.executions.get(),
      layout: c.layout.get(),
      mediaRevision: c.mediaRevision.get(),
      followTail: c.followTail,
      error: c.error.get(),
      thrown,
      lanes,
      rows: transcriptRows(records, turns, this.clock),
    };
  }
  done() {
    this.core.close();
    return { name: this.name, steps: this.steps };
  }
}

/** A journal on its own seed, for one chat. */
const journalFor = (id: string, seed: number, provider: Item["provider"] = "codex") => new Journal(id, seeded(seed), provider);

/** Subscribe, the snapshot, events held back while it loads, a switch while loading. */
async function loading() {
  const t = new Trace("subscribe, snapshot, events held back while loading, a switch while loading", { limit: 40, wholeRuns: 200 });
  const a = journalFor("a", 11);
  denseChat(a, 3, 8);
  const b = journalFor("b", 12);
  denseChat(b, 2, 6);
  t.core.append(a.drafts);
  t.core.append(b.drafts);
  let mark = a.drafts.length;
  await t.run({ do: "select", id: "a" });
  // A new turn begins while the stream is not yet following the chat.
  a.turn("run-live");
  a.start("user", "You", "Ancora una cosa", { id: "u-live", status: "completed" });
  await t.append(a, mark);
  mark = a.drafts.length;
  await t.run({ do: "drain" });
  await t.answer(t.next()); // watched: the page is asked
  // The core reads the page now; its answer arrives after what is saved next.
  const read = t.answerFor(t.next());
  const say = a.start("assistant", "", "Leggo", { id: "say-live" });
  a.delta(say, " il file");
  await t.append(a, mark);
  mark = a.drafts.length;
  await t.run({ do: "drain" });
  // More comes, and no frame drains it before the page lands: what was held back is applied
  // first (it was once applied after, and then dropped as stale).
  a.delta(say, ", poi ");
  a.delta(say, "rispondo.");
  await t.append(a, mark);
  mark = a.drafts.length;
  await t.answer(t.next(), { value: read }); // the page; then executions are asked
  await t.answer(t.next());
  a.delta(say, " Fatto.");
  a.complete(say);
  await t.append(a, mark);
  mark = a.drafts.length;
  await t.run({ do: "drain" });
  // Another chat, and back before its stream follows it.
  await t.run({ do: "select", id: "b" });
  await t.run({ do: "push", push: { type: "events", events: [{ type: "item.delta", conversationId: "a", itemId: say, text: "!", seq: 9999 }] } });
  await t.run({ do: "drain" });
  await t.run({ do: "select", id: "a" });
  await t.answer(t.next()); // b's watch: too late
  await t.answer(t.next()); // a's watch
  a.end();
  await t.append(a, mark);
  mark = a.drafts.length;
  await t.run({ do: "drain" });
  await t.answer(t.next()); // a's page
  await t.answer(t.next());
  await t.run({ do: "select", id: "" });
  await t.answer(t.next());
  return t.done();
}

/** Repeated and stale events, parts in and out of order, a part that no longer chains. */
async function revisions() {
  const t = new Trace("duplicate and stale revisions, a part that no longer chains", { limit: 100, wholeRuns: 200 });
  const c = journalFor("c", 21);
  c.conversation();
  c.turn("run-c");
  c.record("user", "You", "Mostra le parti");
  t.core.append(c.drafts);
  let mark = c.drafts.length;
  await t.run({ do: "select", id: "c" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  const tool = c.start("tool", "Bash", "", { id: "tool-c", activity: { kind: "command", command: "pnpm test" } });
  c.part(tool, { id: "input", kind: "input" }, "replace", 0, 1, "pnpm test");
  c.part(tool, { id: "out", kind: "output" }, "append", 0, 1, "line 1\n");
  c.part(tool, { id: "out", kind: "output" }, "append", 1, 2, "line 2 😀\n");
  const saved = await t.append(c, mark);
  mark = c.drafts.length;
  // The same events again, and an older one alone: nothing moves.
  await t.run({ do: "push", push: { type: "events", events: saved } });
  await t.run({ do: "push", push: { type: "events", events: [saved[1]] } });
  await t.run({ do: "drain" });
  c.part(tool, { id: "out", kind: "output" }, "append", 2, 3, "line 3\n");
  c.update(tool, { title: "Bash · test", activity: { kind: "command", exitCode: 0 } as never });
  await t.append(c, mark);
  mark = c.drafts.length;
  await t.run({ do: "drain" });
  // A part whose base this window never saw: it reads the chat again.
  const last = saved.at(-1)!;
  await t.run({ do: "push", push: { type: "events", events: [{ ...last, seq: 5000, baseRevision: 7, revision: 8, text: "missed" }] } });
  await t.run({ do: "drain" });
  await t.answer(t.next());
  c.complete(tool);
  await t.append(c, mark);
  mark = c.drafts.length;
  await t.run({ do: "drain" });
  await t.answer(t.next());
  await t.answer(t.next());
  return t.done();
}

/** A connection lost and found again, and too many pushes for one frame. */
async function reconnect() {
  const t = new Trace("reconnect and reset", { limit: 100, wholeRuns: 200 });
  const d = journalFor("d", 31);
  denseChat(d, 2, 6);
  d.turn("run-d");
  d.record("user", "You", "E ora?");
  t.core.append(d.drafts);
  let mark = d.drafts.length;
  await t.run({ do: "select", id: "d" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  await t.run({ do: "push", push: { type: "reset" } });
  // The chat changes while the bootstrap is on its way: the pushed copy is newer.
  d.conversation({ runId: "run-d", state: "running" });
  const say = d.start("assistant", "", "Ripartito", { id: "say-d" });
  await t.append(d, mark);
  mark = d.drafts.length;
  await t.run({ do: "drain" });
  await t.answer(t.next(), { value: { conversations: [{ id: "d", runId: null }, { id: "other", runId: "x" }] } });
  await t.answer(t.next());
  d.delta(say, " dopo il reset");
  await t.append(d, mark);
  mark = d.drafts.length;
  await t.answer(t.next());
  await t.answer(t.next());
  // More than two hundred pushes before a frame: read everything again.
  await t.run({ do: "repeat", push: { type: "approvals", approvals: [] }, count: 201 });
  await t.answer(t.next(), { error: "core restarting" });
  await t.run({ do: "push", push: { type: "reset" } });
  await t.answer(t.next(), { value: { conversations: [{ id: "d", runId: "run-d" }] } });
  await t.answer(t.next(), { error: "Live event connection replaced" });
  return t.done();
}

/** Pages before and after, runs read whole or cut, a window that trims, the live run kept. */
async function paging() {
  const t = new Trace("older and newer pages, whole runs, a cut run, the live run outside the window", { limit: 6, wholeRuns: 14 });
  const e = journalFor("e", 41);
  e.conversation();
  for (let n = 0; n < 7; n++) {
    e.turn(`run-e${n}`);
    e.record("user", "You", `Turno ${n}`);
    for (let k = 0; k < 4; k++) e.record("tool", "Read", "", { activity: { kind: "file.read", files: [{ path: `f${k}.ts` }] } });
    e.record("assistant", "", `Risposta ${n}`, { responsePhase: "final" });
    e.end();
  }
  // A run too long for a page: it is cut.
  e.turn("run-long");
  e.record("user", "You", "Il lungo");
  for (let k = 0; k < 22; k++) e.record("tool", "Bash", `${k}`, { activity: { kind: "command", command: `step ${k}` } });
  e.end();
  e.turn("run-live");
  e.conversation({ runId: "run-live", state: "running" });
  e.record("user", "You", "In corso");
  const work = e.start("tool", "Bash", "", { id: "live-tool", activity: { kind: "command", command: "pnpm build" } });
  const saved = t.core.append(e.drafts);
  let mark = e.drafts.length;
  // The chat list says which run is live: the window never lets it go.
  await t.run({ do: "push", push: { type: "events", events: saved.filter((s) => s.type === "conversation").slice(-1) } });
  await t.run({ do: "drain" });
  await t.run({ do: "window", size: 30 });
  await t.run({ do: "select", id: "e" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  for (let i = 0; i < 4; i++) {
    await t.run({ do: "older" });
    if (t.asked.some((a) => !a.answered)) await t.answer(t.next());
  }
  // The reader is far up: live work still arrives, new records wait.
  await t.run({ do: "follow", value: false });
  e.delta(work, "building…\n");
  const more = e.start("tool", "Bash", "", { id: "live-2", activity: { kind: "command", command: "pnpm test" } });
  await t.append(e, mark);
  mark = e.drafts.length;
  await t.run({ do: "drain" });
  for (let i = 0; i < 4; i++) {
    await t.run({ do: "newer" });
    if (t.asked.some((a) => !a.answered)) {
      e.delta(more, `${i} `);
      await t.append(e, mark);
      mark = e.drafts.length;
      await t.run({ do: "drain" });
      await t.answer(t.next());
    }
  }
  await t.run({ do: "follow", value: true });
  for (let k = 0; k < 6; k++) e.record("tool", "Read", "", { activity: { kind: "file.read", files: [{ path: `g${k}.ts` }] } });
  await t.append(e, mark);
  mark = e.drafts.length;
  await t.run({ do: "drain" });
  await t.run({ do: "latest" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  return t.done();
}

/** A window slid away from the tail of a chat with no live run, and brought back. */
async function sliding() {
  const t = new Trace("a window slid away from the tail and back", { limit: 5, wholeRuns: 12 });
  const e = journalFor("s", 45);
  e.conversation();
  for (let n = 0; n < 9; n++) {
    e.turn(`run-s${n}`);
    e.record("user", "You", `Turno ${n}`);
    for (let k = 0; k < 3 + (n % 3); k++) e.record("tool", "Read", "", { activity: { kind: "file.read", files: [{ path: `f${k}.ts` }] } });
    e.record("assistant", "", `Risposta ${n}`, { responsePhase: "final" });
    e.end();
  }
  t.core.append(e.drafts);
  let mark = e.drafts.length;
  await t.run({ do: "window", size: 20 });
  await t.run({ do: "select", id: "s" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  await t.run({ do: "follow", value: false });
  for (let i = 0; i < 5; i++) {
    await t.run({ do: "older" });
    if (t.asked.some((a) => !a.answered)) await t.answer(t.next());
  }
  // Away from the tail: a new turn's records do not come in, its clock does.
  e.turn("run-s9");
  e.record("user", "You", "Nuovo");
  await t.append(e, mark);
  mark = e.drafts.length;
  await t.run({ do: "drain" });
  await t.run({ do: "older" });
  for (let i = 0; i < 6; i++) {
    await t.run({ do: "newer" });
    if (t.asked.some((a) => !a.answered)) {
      e.record("tool", "Bash", `${i}`, { activity: { kind: "command", command: `step ${i}` } });
      await t.append(e, mark);
      mark = e.drafts.length;
      await t.run({ do: "drain" });
      await t.answer(t.next(), i === 1 ? { error: "timeout" } : {});
    }
  }
  await t.run({ do: "follow", value: true });
  await t.run({ do: "latest" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  return t.done();
}

/** A page that fails to load: the loading ends, live events come in, the next read recovers. */
async function failing() {
  const t = new Trace("a page that fails to load", { limit: 100, wholeRuns: 200 });
  const k = journalFor("k", 91);
  denseChat(k, 2, 5);
  k.turn("run-k");
  k.record("user", "You", "Continua");
  t.core.append(k.drafts);
  let mark = k.drafts.length;
  await t.run({ do: "select", id: "k" });
  await t.answer(t.next());
  // Held back while the page loads; the page then fails.
  const say = k.start("assistant", "", "Sto", { id: "say-k" });
  k.delta(say, " lavorando");
  await t.append(k, mark);
  mark = k.drafts.length;
  await t.run({ do: "drain" });
  await t.answer(t.next(), { error: "core restarting" });
  // Not loading any more: live events come in, the older page is not refused for loading.
  k.delta(say, " ancora");
  await t.append(k, mark);
  mark = k.drafts.length;
  await t.run({ do: "drain" });
  await t.run({ do: "older" });
  // The next read brings the page.
  await t.run({ do: "latest" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  // A read after a reconnection that fails likewise ends its loading.
  await t.run({ do: "push", push: { type: "reset" } });
  await t.answer(t.next(), { value: { conversations: [{ id: "k", runId: "run-k" }] } });
  await t.answer(t.next(), { error: "Live event connection replaced" });
  k.delta(say, ", fatto.");
  k.complete(say);
  await t.append(k, mark);
  mark = k.drafts.length;
  await t.run({ do: "drain" });
  return t.done();
}

/** An agent's lane: its own window, its events routed to it, held while it loads, shared. */
async function lanes() {
  const t = new Trace("lanes: start, events, holds, close", { limit: 100, wholeRuns: 200 });
  const f = journalFor("f", 51);
  f.conversation();
  f.turn("run-f");
  f.record("user", "You", "Delega");
  const spawn = f.record("tool", "Agente uno", "Lavora", { id: "spawn-f", activity: { kind: "agent", agentId: "agent-f", agentStatus: "running" } });
  const lane = { agent: { id: "agent-f", activationId: spawn }, parentItemId: spawn };
  f.record("tool", "Read", "", { ...lane, activity: { kind: "file.read", files: [{ path: "a.ts" }] } });
  t.core.append(f.drafts);
  let mark = f.drafts.length;
  await t.run({ do: "select", id: "f" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  await t.run({ do: "lane", scope: "agent-f" });
  await t.answer(t.next()); // scopes; then the lane's page is asked
  const say = f.start("assistant", "", "Trovato", { ...lane, id: "lane-say" });
  f.delta(say, " il punto.");
  f.record("tool", "Bash", "", { id: "root-tool", activity: { kind: "command", command: "ls" } });
  await t.append(f, mark);
  mark = f.drafts.length;
  await t.run({ do: "drain" }); // the lane is loading: held back
  await t.answer(t.next());
  f.delta(say, " Ecco.");
  f.complete(say);
  await t.append(f, mark);
  mark = f.drafts.length;
  await t.run({ do: "drain" });
  await t.run({ do: "lane", scope: "agent-f" });
  await t.run({ do: "closeLane", scope: "agent-f" });
  await t.run({ do: "laneOlder", scope: "agent-f" });
  await t.run({ do: "closeLane", scope: "agent-f" });
  await t.answer(t.next());
  // A lane let go before the core heard of it: the TypeScript still reads it.
  await t.run({ do: "lane", scope: "agent-g" });
  await t.run({ do: "closeLane", scope: "agent-g" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  // Lanes go with the chat.
  await t.run({ do: "lane", scope: "agent-f" });
  await t.run({ do: "select", id: "c-none" });
  await t.answer(t.next());
  await t.answer(t.next());
  return t.done();
}

/** Turns in every state through events, approvals, a voice call, images, diffs. */
async function turns() {
  const t = new Trace("turns, approvals, voice, images and diffs through events", { limit: 100, wholeRuns: 200 });
  const g = journalFor("g", 61);
  g.conversation();
  t.core.append(g.drafts);
  let mark = g.drafts.length;
  await t.run({ do: "select", id: "g" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  g.turn("run-g1");
  g.record("user", "You", "Parliamo", { voice: true, saidAt: g.at + 400 });
  const said = g.start("assistant", "", "Certo,", { voice: true, id: "said-1" });
  g.record("tool", "Read", "", { native: { turnId: "job-1" }, activity: { kind: "file.read", files: [{ path: "x.ts" }] } });
  g.delta(said, " ci penso io.");
  g.update(said, { saidAt: g.at + 100 });
  g.complete(said);
  const tool = g.record("tool", "Edit", "", { native: { itemId: "native-1", threadId: "th" }, activity: { kind: "file.change", files: [{ path: "x.ts" }] } });
  g.record("tool", "Edit", "", { native: { itemId: "native-1", threadId: "th" }, activity: { kind: "approval", decision: "allowed" } });
  g.record("tool", "Screenshot", "", { media: [{ id: "img-1", name: "shot.png", type: "image/png", size: 10, origin: "agent", action: "created" }] as never });
  g.phase("waiting_for_agents");
  g.record("assistant", "", "Aspetto gli agenti", { native: { turnId: "job-1" }, responsePhase: "final" });
  await t.append(g, mark);
  mark = g.drafts.length;
  await t.run({ do: "clock", now: g.at + 2000 });
  await t.run({ do: "drain" });
  g.phase("working");
  g.update(tool, { media: [{ id: "img-2", name: "after.png", type: "image/png", size: 10, origin: "agent", action: "created" }] as never });
  g.end("interrupted");
  await t.append(g, mark);
  mark = g.drafts.length;
  await t.run({
    do: "push",
    push: {
      type: "events",
      events: [
        { type: "workspace.diff", conversationId: "g", diff: { runId: "run-g1", revision: 2, files: [] }, seq: 900 },
        { type: "workspace.diff", conversationId: "g", diff: { runId: "run-g1", revision: 1, files: [] }, seq: 901 },
        { type: "turn.native", conversationId: "g", turnId: "t-run-g1", native: { threadId: "th" }, checkpoint: { kind: "codex-turn", id: "cp" }, seq: 902 },
        { type: "context.updated", conversationId: "g", observation: {}, seq: 903 },
        { type: "outbox.updated", conversationId: "g", message: { id: "m", revision: 1, state: "sent" }, seq: 904 },
      ],
    },
  });
  await t.run({ do: "push", push: { type: "executions", conversationId: "g", executions: [{ id: "x1", status: "running" }] } });
  await t.run({ do: "push", push: { type: "executions", conversationId: "other", executions: [] } });
  await t.run({ do: "drain" });
  g.turn("run-g2");
  g.record("user", "You", "Con un'immagine", { attachments: [{ id: "att", name: "a.jpg", type: "image/jpeg", size: 3 }] } as never);
  g.record("reasoning", "Thinking", "");
  await t.append(g, mark);
  mark = g.drafts.length;
  await t.run({ do: "drain" });
  return t.done();
}

/** Pages read ahead for the chats that may come next, and time. */
async function warm() {
  const t = new Trace("warm pages and time", { limit: 100, wholeRuns: 200 });
  const ids = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9"];
  ids.forEach((id, n) => {
    const j = journalFor(id, 70 + n);
    denseChat(j, 1, 3);
    t.core.append(j.drafts);
  });
  await t.run({ do: "select", id: "w1" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  await t.run({ do: "warm", ids: ["w1", "w2", "", "w3"] });
  await t.answer(t.next());
  await t.run({ do: "clock", now: t.clock + 1000 });
  await t.answer(t.next());
  await t.run({ do: "warm", ids: ["w2", "w3"] });
  await t.run({ do: "clock", now: t.clock + 2500 });
  await t.run({ do: "warm", ids: ["w2", "w4"] });
  await t.answer(t.next());
  await t.answer(t.next(), { error: "unreadable" });
  await t.run({ do: "warm", ids: ids.slice(3) });
  for (let i = 0; i < 6; i++) await t.answer(t.next());
  // A warmed chat shows at once; then its fresh page.
  await t.run({ do: "select", id: "w9" });
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  // Its page had gone (nine read, eight kept): nothing to show until it is read.
  await t.run({ do: "select", id: "w1" });
  return t.done();
}

/** What is held back while a page loads is bounded, in UTF-16 units of JSON. */
async function bytes() {
  const t = new Trace("2,000,000 units held back while loading", { limit: 100, wholeRuns: 200 });
  const h = journalFor("h", 81);
  h.conversation();
  h.turn("run-h");
  const say = h.record("assistant", "", "x", { id: "say-h" }, "running");
  t.core.append(h.drafts);
  await t.run({ do: "select", id: "h" });
  // Two million bytes, a million units: not past the bound.
  await t.run({ do: "big", big: { conversationId: "h", itemId: say, seq: 100, unit: "é", count: 1_000_000 } });
  await t.run({ do: "drain" });
  // Now past it: the chat is read again, and what was held back is dropped.
  await t.run({ do: "big", big: { conversationId: "h", itemId: say, seq: 101, unit: "😀", count: 520_000 } });
  await t.run({ do: "drain" });
  await t.answer(1);
  await t.answer(t.next());
  await t.answer(t.next());
  await t.answer(t.next());
  // Live: a delta past the record's 32,768 visible units keeps its tail, a pair cut in half.
  await t.run({ do: "big", big: { conversationId: "h", itemId: say, seq: 102, unit: "😀", count: 16_400 } });
  await t.run({ do: "drain" });
  await t.run({ do: "big", big: { conversationId: "h", itemId: say, seq: 103, unit: "a", count: 3 } });
  await t.run({ do: "drain" });
  return t.done();
}

export async function windowFixtures() {
  const traces = [];
  for (const trace of [loading, revisions, reconnect, paging, sliding, failing, lanes, turns, warm, bytes]) traces.push(await trace());
  return { traces };
}
