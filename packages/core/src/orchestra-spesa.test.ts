/**
 * Priorities, what started chats use, and budgets (docs/orchestra.md,
 * "Priorità, consumi e budget"): the real engine with fake adapters, and the
 * app's usage records on a throwaway folder (the usage worker's ledger, here
 * in-process), fed as the providers feed it: through their transcripts.
 */
import { expect, it, vi } from "vitest";
import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { orchestraSettingsSchema, type OrchestraTreeState, type Turn } from "@cadrega/contracts";
import { RESUME_WORDS } from "./orchestra";
import { ORCHESTRA_TOOL_DEFINITIONS, orchestraInstruction } from "./orchestra-mcp";
import { sessionsOf } from "./orchestra-spent";
import { Ledger, type SpentQuery } from "./usage/ledger";
import { UsageService } from "./usage/service";
import { lookup, price, type RateTable } from "./usage/pricing";
import bundledRates from "./usage/rates.json";
import { demo, demoUsage } from "../../providers/src/demo";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import {
  cleanup,
  PACE,
  open,
  setup,
  chat,
  executions,
  say,
  until,
  idle,
  children,
  held,
  task,
  type Fake,
} from "./orchestra.harness";

const RATES = bundledRates as unknown as RateTable;
/** claude-sonnet-4-5 at its list price: $3 a million tokens in, $15 out. */
const SONNET = "claude-sonnet-4-5";

/** The app's usage records on a throwaway folder: Claude's transcripts and the diagnostic provider's. */
async function usageOn() {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-spesa-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const projects = join(dir, "claude", "projects");
  const demoDir = join(dir, "usage", "demo", "sessions");
  const ledger = new Ledger(join(dir, "usage", "ledger.sqlite"));
  const reads: number[] = [];
  const usage = new UsageService({
    dataDir: dir,
    instances: () => [
      { instanceId: "claude:default", provider: "claude", transcripts: projects, enabled: false },
    ],
    read: async () => {
      throw new Error("No account is read in a test");
    },
    history: [{ instanceId: "demo:default", provider: "demo", dir: demoDir }],
    startDelay: 1e9,
    scanner: {
      scan: (sources, since, full) => ledger.scan(sources, since, { full }),
      totals: async (sources, zone, now) => ledger.totals(sources, zone, now),
      days: async (sources, zone, a, b) => ledger.days(sources, zone, a, b),
      limits: async (sources, since) => ledger.limits(sources, since),
      report: async () => {
        throw new Error("No report in a test");
      },
      close: async () => ledger.close(),
      spent: async (sources, queries) => {
        reads.push(Date.now());
        return ledger.spent(sources, queries, RATES);
      },
    },
  });
  cleanup.push(() => usage.close());
  return { usage, projects, demoDir, reads };
}

/** Responses as Claude Code writes them to a session's transcript, in its project folder. */
async function transcript(
  projects: string,
  cwd: string,
  session: string,
  responses: Array<{ id: string; input: number; output: number; model?: string; at?: number; copy?: boolean }>,
) {
  const dir = join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await mkdir(dir, { recursive: true });
  await appendFile(
    join(dir, `${session}.jsonl`),
    responses
      .map((r) =>
        JSON.stringify({
          type: "assistant",
          timestamp: new Date(r.at ?? Date.now()).toISOString(),
          sessionId: session,
          cwd,
          entrypoint: "sdk-ts",
          requestId: `req-${r.id}`,
          ...(r.copy ? { forkedFrom: { sessionId: "origin", messageUuid: r.id } } : {}),
          message: {
            id: `msg-${r.id}`,
            model: r.model ?? SONNET,
            usage: {
              input_tokens: r.input,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              output_tokens: r.output,
            },
          },
        }),
      )
      .join("\n") + "\n",
  );
}
/** A turn bound to its native session, as a provider's first event does. */
const session = (c: ProviderContext, id: string) => {
  const e = new TurnEmitter(c);
  e.session(id);
  return e;
};
const answer = (e: TurnEmitter, text: string) => {
  e.start("answer", "assistant", "Answer", text);
  e.complete("answer");
};
/** Dollars of these tokens at a model's list price, as the usage window prices them. */
const listPrice = (input: number, output: number, model = SONNET) =>
  price(lookup(RATES, model), "", { input, output, cachedInput: 0, cacheWrite: 0, reasoning: 0 })!.cost;
const tree = (e: Awaited<ReturnType<typeof setup>>["engine"], id: string) =>
  (e.request({ method: "orchestra.chats", conversationId: id }) as Promise<{ tree: OrchestraTreeState }>).then((r) => r.tree);

/* ------------------------------------------------------------- Priorities */

it("puts the chat its starter marked high before the others it waits with, and low after them", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "tiene", title: "Tiene", prompt: "tieni il posto" });
        await o.call(c.conversationId, "orchestra_start", { key: "prima", title: "Prima", prompt: "lavoro prima" });
        await o.call(c.conversationId, "orchestra_start", { key: "dopo", title: "Dopo", prompt: "lavoro dopo", priority: "low" });
        await o.call(c.conversationId, "orchestra_start", { key: "urgente", title: "Urgente", prompt: "lavoro urgente", priority: "high" });
        listed = await o.call(c.conversationId, "orchestra_list");
        say(c, "a", "Avviate.");
      } else if (t === "tieni il posto") {
        await held(c, gates, "tiene");
        say(c, "t", "Fatto.");
      } else if (t.startsWith("lavoro")) {
        order.push(t);
        say(c, "w", "Fatto.");
      } else say(c, "x", "Ricevuto.");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => listed, "the list");
  const ahead = Object.fromEntries(listed.chats.map((c: any) => [c.key, c.ahead]));
  expect(ahead).toMatchObject({ urgente: 0, prima: 1, dopo: 2 });
  expect(listed.chats.find((c: any) => c.key === "urgente").priority).toBe("high");
  expect(listed.chats.find((c: any) => c.key === "dopo").priority).toBe("low");
  expect(listed.chats.find((c: any) => c.key === "prima").priority).toBeUndefined();
  // Where the queue is explained, the rule is said once a starter has given priorities.
  expect(listed.chats.find((c: any) => c.key === "prima").note).toContain(
    "Before that, at each level, the chats a starter marked high go first and low last",
  );
  // The rows say it too.
  const rows = await executions(engine, parent.id);
  expect(rows.find((e) => e.chat?.key === "urgente")?.chat?.priority).toBe(1);
  expect(rows.find((e) => e.chat?.key === "dopo")?.chat?.priority).toBe(-1);
  await until(() => gates.get("tiene"), "the place taken");
  gates.get("tiene")!();
  await idle(engine);
  expect(order).toEqual(["lavoro urgente", "lavoro prima", "lavoro dopo"]);
});

it("orders a branch's own chats by its starter's priority, never past a branch the starter above put first", async () => {
  const gates = new Map<string, () => void>();
  const order: string[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "x", title: "Ramo X", prompt: "ramo X" });
        await o.call(c.conversationId, "orchestra_start", { key: "y", title: "Ramo Y", prompt: "ramo Y", priority: "high" });
        say(c, "a", "Avviate.");
      } else if (c.text === "guarda") {
        listed = await o.call(c.conversationId, "orchestra_list");
        say(c, "g", "Visto.");
      } else if (t === "ramo X") {
        // Its own chat high: it orders X's chats, not the work's.
        await o.call(c.conversationId, "orchestra_start", { key: "x1", title: "Foglia X1", prompt: "foglia X1", priority: "high" });
        say(c, "x", "X ha avviato la sua.");
      } else if (t === "ramo Y") {
        await o.call(c.conversationId, "orchestra_start", { key: "y1", title: "Foglia Y1", prompt: "foglia Y1" });
        await held(c, gates, "y");
        say(c, "y", "Y fatto.");
      } else if (t.startsWith("foglia")) {
        order.push(t);
        say(c, "f", "Fatto.");
      } else say(c, "r", "Ricevuto.");
    },
    { parallel: 1, depth: 2 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.get("y"), "Y at work");
  const byKey = (key: string) => [...engine.conversations.values()].find((c) => c.orchestra?.key === key);
  await until(() => byKey("x1")?.orchestra?.pending, "X1 queued");
  await until(() => byKey("y1")?.orchestra?.pending, "Y1 queued");
  await until(() => !engine.runs.has(parent.id), "the person's chat's turn over");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "guarda" });
  await until(() => listed, "the list");
  const all = listed.chats.flatMap((c: any) => [c, ...(c.chats ?? [])]);
  // X's branch holds no place and Y's holds one: without priorities X1 would go first.
  // The person's chat put Y first, so its chat goes before X1, high as X1 is.
  expect(all.find((c: any) => c.key === "y1").ahead).toBe(0);
  expect(all.find((c: any) => c.key === "x1").ahead).toBe(1);
  gates.get("y")!();
  await idle(engine);
  expect(order).toEqual(["foglia Y1", "foglia X1"]);
});

it("changes a queued chat's priority, budget and time limit with orchestra_set, and a score task's before it starts", async () => {
  const gates = new Map<string, () => void>();
  const results: Record<string, any> = {};
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "tiene", title: "Tiene", prompt: "tieni il posto" });
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "lavoro a" });
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "lavoro b" });
        await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "Spartito",
          tasks: [
            { id: "primo", title: "Primo", prompt: "lavoro primo" },
            { id: "dopo", title: "Dopo", prompt: "lavoro dopo", needs: ["primo"] },
          ],
        });
        results.set = await o.call(c.conversationId, "orchestra_set", {
          of: ["b", "s:dopo"],
          priority: "high",
          budget: 2.5,
          minutes: 30,
        });
        results.removed = await o.call(c.conversationId, "orchestra_set", { of: ["s:dopo"], minutes: 0 });
        results.nothing = await o
          .call(c.conversationId, "orchestra_set", { of: ["b"] })
          .catch((e: Error) => e.message);
        say(c, "a", "Fatto.");
      } else if (t === "tieni il posto") {
        await held(c, gates, "tiene");
        say(c, "t", "Fatto.");
      } else say(c, "w", "Fatto.");
    },
    { parallel: 1 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => results.nothing, "the calls");
  const [b, dopo] = results.set.set;
  // B was behind A; high now, it is first in the queue.
  expect(b).toMatchObject({ key: "b", state: "queued", ahead: 0, priority: "high" });
  expect(b.budget).toContain("$2.50");
  expect(b.time_limit).toBe("30 minutes a turn");
  expect(dopo).toMatchObject({ key: "s:dopo", state: "not started", priority: "high", time_limit: "30 minutes a turn" });
  expect(results.removed.set[0].time_limit).toBe("none");
  expect(results.nothing).toContain("Say what to change");
  const link = [...engine.conversations.values()].find((c) => c.orchestra?.key === "b")!.orchestra!;
  expect(link).toMatchObject({ priority: 1, budget: 2.5, minutes: 30 });
  gates.get("tiene")!();
  await idle(engine);
  // The task's chat started with what was set on it.
  const task2 = children(engine, parent.id).find((c) => c.orchestra?.key === "s:dopo")!.orchestra!;
  expect(task2).toMatchObject({ priority: 1, budget: 2.5 });
  expect(task2.minutes).toBeUndefined();
});

/* ------------------------------------------------------- What chats used */

it("counts a chat's turn from the app's usage records as it ends, and says it in the message, the list, the catalog and its row", async () => {
  const { usage, projects, reads } = await usageOn();
  const woken: string[] = [];
  let listed: any, catalog: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "lettore", title: "Lettore", prompt: "leggi il modulo", provider: "claude" });
        say(c, "a", "Avviata.");
      } else if (c.text === "guarda") {
        listed = await o.call(c.conversationId, "orchestra_list");
        catalog = await o.call(c.conversationId, "orchestra_catalog");
        say(c, "g", "Visto.");
      } else if (c.text.startsWith("[Orchestra:")) {
        woken.push(c.text);
        say(c, "w", "Letto.");
      } else if (task(c) === "leggi il modulo") {
        const e = session(c, "sess-lettore");
        await transcript(projects, c.cwd, "sess-lettore", [
          { id: "1", input: 60_000, output: 4_000 },
          { id: "2", input: 40_000, output: 6_000 },
        ]);
        answer(e, "Letto: nessun problema.");
      } else say(c, "x", "Ricevuto.");
    },
    {},
    { usage },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => woken.length, "the starter woken");
  await idle(engine);
  const cost = listPrice(100_000, 10_000);
  expect(cost).toBeCloseTo(0.45, 10);
  // Counted from the records as the turn ended: the message that wakes its starter says it.
  expect(woken[0]).toContain("used 110k tokens, $0.45");
  const child = children(engine, parent.id)[0]!;
  const row = (await executions(engine, parent.id)).find((e) => e.chat?.id === child.id)!;
  expect(row.chat!.spent).toEqual({ tokens: 110_000, cost });
  expect((await tree(engine, parent.id)).spent).toEqual({ tokens: 110_000, cost });
  await engine.request({ method: "run.start", conversationId: parent.id, text: "guarda" });
  await until(() => catalog, "the list and the catalogue");
  expect(listed.spent).toBe("110k tokens, $0.45");
  expect(listed.chats[0].spent).toBe("110k tokens, $0.45");
  // No budget, nothing in the catalogue about one.
  expect(catalog.limits.budget).toBeUndefined();
  expect(reads.length).toBeGreaterThan(0);
});

it("reads a turn at work again on the tree's minute, and reads nothing while nothing works", async () => {
  const { usage, projects, reads } = await usageOn();
  const gates = new Map<string, () => void>();
  let cwd = "";
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "lungo", title: "Lungo", prompt: "lavoro lungo", provider: "claude" });
        say(c, "a", "Avviata.");
      } else if (task(c) === "lavoro lungo") {
        const e = session(c, "sess-lungo");
        cwd = c.cwd;
        await transcript(projects, c.cwd, "sess-lungo", [{ id: "1", input: 10_000, output: 0 }]);
        await held(c, gates, "lungo");
        answer(e, "Finito.");
      } else say(c, "x", "Ricevuto.");
    },
    {},
    { usage, orchestraPace: { ...PACE, stall: 30 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.get("lungo"), "the chat at work");
  const spentOf = async () =>
    (await executions(engine, parent.id)).find((e) => e.chat?.key === "lungo")?.chat?.spent?.tokens;
  await until(async () => (await spentOf()) === 10_000, "the first response counted while it works");
  // It writes more while it works: the next minute of the tree reads it.
  await transcript(projects, cwd, "sess-lungo", [{ id: "2", input: 5_000, output: 0 }]);
  await until(async () => (await spentOf()) === 15_000, "the second response counted while it works");
  gates.get("lungo")!();
  await idle(engine);
  await new Promise((r) => setTimeout(r, 120));
  const before = reads.length;
  // Nothing works: no timer, no read.
  await new Promise((r) => setTimeout(r, 300));
  expect(reads.length).toBe(before);
});

it("counts tokens alone for a model whose price is not known, and says not known where the records say nothing", async () => {
  const { usage, projects } = await usageOn();
  const woken: string[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "ignoto", title: "Ignoto", prompt: "modello ignoto", provider: "claude" });
        // Codex has no transcripts in these records: what it used is not known, not 0.
        await o.call(c.conversationId, "orchestra_start", { key: "altrove", title: "Altrove", prompt: "su codex", provider: "codex" });
        say(c, "a", "Avviate.");
      } else if (c.text === "guarda") {
        listed = await o.call(c.conversationId, "orchestra_list");
        say(c, "g", "Visto.");
      } else if (c.text.startsWith("[Orchestra:")) {
        woken.push(c.text);
        say(c, "w", "Letto.");
      } else if (task(c) === "modello ignoto") {
        const e = session(c, "sess-ignoto");
        await transcript(projects, c.cwd, "sess-ignoto", [{ id: "1", input: 30_000, output: 2_000, model: "modello-sconosciuto-9" }]);
        answer(e, "Fatto.");
      } else if (task(c) === "su codex") {
        const e = session(c, "thread-codex");
        answer(e, "Fatto su Codex.");
      } else say(c, "x", "Ricevuto.");
    },
    {},
    { usage },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => woken.join("").includes("Altrove") && woken.join("").includes("Ignoto"), "both answers");
  await idle(engine);
  const rows = await executions(engine, parent.id);
  expect(rows.find((e) => e.chat?.key === "ignoto")!.chat!.spent).toEqual({ tokens: 32_000, cost: 0, unpriced: 32_000 });
  expect(rows.find((e) => e.chat?.key === "altrove")!.chat!.spent).toBeUndefined();
  const all = woken.join("\n");
  expect(all).toContain("used 32k tokens (of models without a known price: no dollars)");
  expect(all).toContain("what it used is not known");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "guarda" });
  await until(() => listed, "the list");
  expect(listed.chats.find((c: any) => c.key === "altrove").spent).toContain("not known");
  expect(listed.chats.find((c: any) => c.key === "ignoto").spent).toContain("without a known price");
});

it("says what chats used is not known when the app's usage records are off, never 0", async () => {
  let listed: any;
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "lavoro a" });
      listed = await o.call(c.conversationId, "orchestra_list");
      say(c, "a", "Avviata.");
    } else say(c, "x", "Fatto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => listed, "the list");
  await idle(engine);
  expect(listed.spent).toBe("not known: the app's usage records are off");
  expect(listed.chats[0].spent).toBeUndefined();
  expect((await tree(engine, parent.id)).spent).toBeUndefined();
});

it("counts for a fork's copy only what its own turns used after it was made", async () => {
  const { usage, projects } = await usageOn();
  let releaseCount!: () => void;
  const countAllowed = new Promise<void>((resolve) => (releaseCount = resolve));
  let countingCopy = false;
  const spent = usage.spent.bind(usage);
  const count = vi.spyOn(usage, "spent").mockImplementation(async (queries) => {
    if (queries.some((q) => q.sessions.some((s) => s.session === "sess-copia"))) {
      countingCopy = true;
      await countAllowed;
    }
    return spent(queries);
  });
  let made = 0;
  let cwd = "";
  const woken: string[] = [];
  let listed: any;
  const { engine, root, pushes } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "originale", title: "Originale", prompt: "lavoro originale", provider: "claude" });
        say(c, "a", "Avviata.");
      } else if (!task(c) && c.text.endsWith("fai la copia")) {
        await o.call(c.conversationId, "orchestra_start", { key: "copia", title: "Copia", prompt: "lavoro della copia", provider: "claude" });
        say(c, "a", "Avviata.");
      } else if (task(c) === "lavoro originale") {
        const e = session(c, "sess-originale");
        cwd = c.cwd;
        made = Date.now();
        await transcript(projects, c.cwd, "sess-originale", [{ id: "o1", input: 50_000, output: 5_000, at: made }]);
        answer(e, "Fatto.");
      } else if (task(c) === "lavoro della copia") {
        // A fork's transcript opens with its original's responses, marked as copied, then its own.
        const e = session(c, "sess-copia");
        await transcript(projects, c.cwd, "sess-copia", [
          { id: "o1", input: 50_000, output: 5_000, at: made, copy: true },
          { id: "c1", input: 20_000, output: 1_000 },
        ]);
        answer(e, "Fatto.");
      } else {
        if (c.text.startsWith("[Orchestra:")) {
          woken.push(c.text);
          if (c.text.includes("key copia,")) listed = await o.call(c.conversationId, "orchestra_list");
        }
        say(c, "x", "Ricevuto.");
      }
    },
    {},
    { usage },
  );
  // Observe composition without changing it: its message must wait for the delayed count.
  const compose = vi.spyOn(engine.orchestra as unknown as { compose(...args: any[]): Promise<unknown> }, "compose");
  cleanup.push(async () => {
    releaseCount();
    await until(() => count.mock.settledResults.every((r) => r.type !== "incomplete"), "accounting to settle");
    count.mockRestore();
    compose.mockRestore();
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id)[0]?.orchestra?.report, "the original's answer");
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "fai la copia" });
  await until(() => children(engine, parent.id)[1]?.orchestra?.report, "the copy's answer");
  await idle(engine);
  await until(() => countingCopy, "the copy's accounting read");
  await until(() => compose.mock.calls.some(([, chats]) => chats.some((c: any) => c.orchestra?.key === "copia")), "the copy's completion message waiting for accounting");
  expect(woken.some((text) => text.includes('key copia,'))).toBe(false);
  expect((await executions(engine, parent.id)).find((e) => e.chat?.key === "copia")!.chat!.spent).toBeUndefined();
  releaseCount();
  // 2026-11-15: idle waits for turns, not the asynchronous usage read that decorates their rows.
  const rows = await until(async () => {
    const rows = await executions(engine, parent.id);
    return rows.find((e) => e.chat?.key === "copia")?.chat?.spent?.tokens === 21_000 ? rows : undefined;
  }, "the copy's spending counted");
  await until(() => woken.some((text) => text.includes("used 21k tokens")), "the completion message with spending");
  await until(() => listed, "the starter's list with spending");
  expect(listed.chats.find((c: any) => c.key === "copia").spent).toContain("21k tokens");
  await until(() => pushes.some((p) => p.type === "executions" && p.conversationId === parent.id && p.executions.some((e) => e.chat?.key === "copia" && e.chat.spent?.tokens === 21_000)), "the corrected app row pushed after accounting");
  expect(rows.find((e) => e.chat?.key === "originale")!.chat!.spent!.tokens).toBe(55_000);
  expect(rows.find((e) => e.chat?.key === "copia")!.chat!.spent!.tokens).toBe(21_000);
  expect(cwd).toBeTruthy();
  // A fork's journal repeats its source's turns, begun before it was made: they are not its own.
  const turn = (id: string, conversationId: string, startedAt: number, sessionId: string): Turn =>
    ({
      id,
      conversationId,
      runId: id,
      selection: { provider: "claude", model: SONNET },
      effectiveModel: SONNET,
      workspace: "/w",
      providerInstanceId: "claude:default",
      sessionBindingId: null,
      sessionGeneration: null,
      status: "completed",
      startedAt,
      endedAt: startedAt + 1,
      startSeq: startedAt,
      endSeq: startedAt + 1,
      native: { sessionId },
      checkpoint: null,
      legacy: false,
    }) as unknown as Turn;
  const sessions = await sessionsOf(
    {
      turns: async () => [
        turn("base", "originale", 100, "sess-base"),
        turn("a".repeat(64), "copia", 200, "sess-originale"),
        turn("own", "copia", 1_000, "sess-copia"),
      ],
    },
    { id: "copia", since: 500 },
  );
  expect(sessions.map((s) => s.session)).toEqual(["sess-copia"]);
});

it("records what a diagnostic turn costs through the same records: 'spesa 0.40'", async () => {
  const { usage, demoDir } = await usageOn();
  demoUsage(demoDir);
  cleanup.push(async () => demoUsage(undefined));
  const woken: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.provider === "demo") return demo(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "prova", title: "Prova", prompt: "lavora 1 spesa 0.40", provider: "demo" });
        await o.call(c.conversationId, "orchestra_start", { key: "gettoni", title: "Gettoni", prompt: "lavora 1 token 30000", provider: "demo" });
        say(c, "a", "Avviate.");
      } else if (c.text.startsWith("[Orchestra:")) {
        woken.push(c.text);
        say(c, "w", "Letto.");
      } else say(c, "x", "Ricevuto.");
    },
    { providers: ["demo", "codex", "claude"] },
    { usage },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).every((c) => c.orchestra!.report?.read) && children(engine, parent.id).length === 2, "both answers read", 8000);
  await idle(engine);
  const rows = await executions(engine, parent.id);
  expect(rows.find((e) => e.chat?.key === "prova")!.chat!.spent).toEqual({ tokens: 40_000, cost: 0.4 });
  expect(rows.find((e) => e.chat?.key === "gettoni")!.chat!.spent).toEqual({ tokens: 30_000, cost: 0, unpriced: 30_000 });
  expect(woken.join("\n")).toContain("used 40k tokens, $0.40");
  // The record is the line Grok writes when a turn completes.
  const prova = children(engine, parent.id).find((c) => c.orchestra!.key === "prova")!;
  const line = JSON.parse(
    (await readFile(join(demoDir, encodeURIComponent(prova.cwd), `demo-${prova.id}`, "updates.jsonl"), "utf8")).trim(),
  );
  expect(line.params.update).toMatchObject({ sessionUpdate: "turn_completed", usage: { modelUsage: { demo: { costUsdTicks: 4e9 } } } });
});

/* ---------------------------------------------------------------- Budgets */

it("tells a chat at four fifths of its branch's budget, and its starter once past it, stopping nothing; raising it clears it", async () => {
  const { usage, projects } = await usageOn();
  const gates = new Map<string, () => void>();
  const steered: string[] = [];
  const woken: string[] = [];
  let frame = "";
  let catalog: any, raised: any;
  let cwd = "";
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "x", title: "Ramo X", prompt: "lavoro con budget", provider: "claude", budget: 1 });
        say(c, "a", "Avviata.");
      } else if (c.text.startsWith("[Orchestra:")) {
        woken.push(c.text);
        if (c.text.includes("past the $1.00 budget you gave its branch"))
          raised = await o.call(c.conversationId, "orchestra_set", { of: ["x"], budget: 3 });
        say(c, "w", "Letto.");
      } else if (task(c) === "lavoro con budget") {
        frame = c.text;
        cwd = c.cwd;
        c.registerSteer!(async (input) => {
          steered.push(input.text);
          return { delivery: "provider" as const };
        });
        const e = session(c, "sess-x");
        catalog = await o.call(c.conversationId, "orchestra_catalog");
        // 80k in at $3 a million: $0.24.
        await transcript(projects, c.cwd, "sess-x", [{ id: "1", input: 80_000, output: 0 }]);
        await held(c, gates, "x");
        answer(e, "Finito con il budget.");
      } else say(c, "r", "Ricevuto.");
    },
    {},
    { usage, orchestraPace: { ...PACE, stall: 25 } },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.get("x"), "the chat at work");
  // Its frame said its budget, and the catalogue its branch's.
  expect(frame).toContain("Your branch (you and the chats you start) has a budget of $1.00: orchestra_catalog says what it has used");
  expect(catalog.limits.budget).toMatchObject({ of: "your branch: you and the chats you start", limit: 1 });
  // 40k out at $15 a million: $0.84 in all, past four fifths.
  await transcript(projects, cwd, "sess-x", [{ id: "2", input: 0, output: 40_000 }]);
  await until(() => steered.some((t) => t.includes("of the $1.00 budget your starter gave it")), "the four fifths told in its turn");
  expect(steered.filter((t) => t.includes("of the $1.00 budget")).length).toBe(1);
  // Past it: the starter is told once, with a message that may wake it; the chat too; nothing stops.
  // $1.14 in all.
  await transcript(projects, cwd, "sess-x", [{ id: "3", input: 0, output: 20_000 }]);
  await until(() => woken.some((t) => t.includes("past the $1.00 budget you gave its branch")), "the starter told");
  await until(() => steered.some((t) => t.includes("past the $1.00 budget your starter gave it")), "the chat told");
  const x = children(engine, parent.id)[0]!;
  expect(x.orchestra!.live).toBeTruthy();
  expect(woken.filter((t) => t.includes("past the $1.00 budget")).length).toBe(1);
  expect(woken[0]).toContain("orchestra_send writes to it, orchestra_stop stops it, orchestra_set raises its budget");
  await until(() => raised, "the budget raised");
  // Raised: what was said past the old one is said no more.
  expect(engine.conversations.get(x.id)!.orchestra).toMatchObject({ budget: 3 });
  expect(engine.conversations.get(x.id)!.orchestra!.overBudget).toBeUndefined();
  const row = (await executions(engine, parent.id)).find((e) => e.chat?.id === x.id)!;
  expect(row.chat).toMatchObject({ budget: 3 });
  expect(row.chat!.overBudget).toBeUndefined();
  gates.get("x")!();
  await idle(engine);
});

it("stops starting chats and opening turns past the work's budget, tells the person's chat once, and goes on when the person allows more", async () => {
  const { usage, projects } = await usageOn();
  const woken: string[] = [];
  const refused: string[] = [];
  const turns: string[] = [];
  let listed: any;
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "primo giro", provider: "claude" });
        say(c, "a", "Avviata.");
      } else if (c.text.startsWith("[Orchestra:")) {
        woken.push(c.text);
        if (c.text.includes("past its $1.00 budget, which is the person's")) {
          refused.push(
            await o
              .call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "altro", provider: "claude" })
              .then(() => "started", (e: Error) => e.message),
          );
          await o.call(c.conversationId, "orchestra_send", { to: "a", text: "terzo giro" });
          listed = await o.call(c.conversationId, "orchestra_list");
        } else if (c.text.includes("of its $1.00 budget: $0.25 left"))
          await o.call(c.conversationId, "orchestra_send", { to: "a", text: "secondo giro" });
        say(c, "w", "Letto.");
      } else if (c.text.includes("giro")) {
        const t = task(c) || c.text;
        turns.push(t);
        const e = session(c, "sess-a");
        // $0.75, then $0.45 more: past $1.
        if (t.includes("primo")) await transcript(projects, c.cwd, "sess-a", [{ id: "1", input: 0, output: 50_000 }]);
        if (t.includes("secondo")) await transcript(projects, c.cwd, "sess-a", [{ id: "2", input: 0, output: 30_000 }]);
        answer(e, `Fatto: ${t}`);
      } else say(c, "x", "Ricevuto.");
    },
    { budget: 1 },
    { usage },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  // From three quarters, the message that tells the person's chat how a chat ended says where the budget stands.
  await until(() => woken.some((t) => t.includes("of its $1.00 budget: $0.25 left")), "three quarters said");
  await until(() => listed, "the work past its budget");
  await idle(engine);
  expect(refused[0]).toContain("past the $1.00 budget the person set for the whole work");
  expect(refused[0]).toContain("end your turn rather than retry");
  // The turn given to a started chat waits, and the list says why.
  const a = children(engine, parent.id)[0]!;
  expect(engine.conversations.get(a.id)!.orchestra!.pending).toBeTruthy();
  expect(listed.chats[0].note).toContain("It waits for the work's budget");
  expect(listed.budget).toContain("for the whole work");
  expect(engine.conversations.get(parent.id)!.orchestraOver).toBeTruthy();
  const over = await tree(engine, parent.id);
  expect(over.budget).toMatchObject({ limit: 1, more: 0 });
  expect(over.budget!.reached).toBeTruthy();
  expect(over.spent!.cost).toBeCloseTo(1.2, 6);
  // Told once.
  expect(woken.filter((t) => t.includes("past its $1.00 budget, which is the person's")).length).toBe(1);
  expect(turns).toEqual(["primo giro", "secondo giro"]);
  // The person allows a dollar more: the work goes on, and the agent is told.
  const more = (await engine.request({ method: "orchestra.more", conversationId: parent.id, budget: 1 })) as { budget: number };
  expect(more.budget).toBe(2);
  await until(() => turns.length === 3, "the turn that waited");
  await until(() => woken.some((t) => t.includes("the person allows this work $1.00 more: a budget of $2.00 in all now")), "the agent told");
  await idle(engine);
  expect(engine.conversations.get(parent.id)!.orchestraOver).toBeUndefined();
  // The tree's own budget, from any chat of it: what was allowed past the old one goes with it.
  await engine.request({ method: "orchestra.budget", conversationId: a.id, budget: 5 });
  expect((await tree(engine, parent.id)).budget).toEqual({ limit: 5, more: 0, own: true });
  // 0: no budget for this work, whatever the setting says; told apart from following the setting.
  await engine.request({ method: "orchestra.budget", conversationId: parent.id, budget: 0 });
  expect((await tree(engine, parent.id)).budget).toEqual({ limit: 0, more: 0, own: true });
  expect(engine.conversations.get(parent.id)!.orchestraOver).toBeUndefined();
  // null: the setting's again, which this work is past.
  await engine.request({ method: "orchestra.budget", conversationId: parent.id, budget: null });
  const back = await tree(engine, parent.id);
  expect(back.budget).toMatchObject({ limit: 1, more: 0 });
  expect(back.budget!.own).toBeUndefined();
  expect(back.budget!.reached).toBeTruthy();
  await idle(engine);
});

it("lets the person's chat's agent set the work's budget where there is none or lower it, never raise it", async () => {
  const results: unknown[] = [];
  const { engine, root } = await setup(async (c, o) => {
    if (c.text === "delega") {
      const set = (budget: number) =>
        o.call(c.conversationId, "orchestra_set", { budget }).then(
          (r: any) => r.budget.limit,
          (e: Error) => e.message,
        );
      results.push(await set(16.2), await set(20), await set(10), await set(0));
      await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "prova a impostarlo" });
      say(c, "a", "Fatto.");
    } else if (task(c) === "prova a impostarlo") {
      results.push(
        await o
          .call(c.conversationId, "orchestra_set", { budget: 1 })
          .then(() => "set", (e: Error) => e.message),
      );
      say(c, "x", "Fatto.");
    } else say(c, "r", "Ricevuto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => results.length === 5, "the calls");
  await idle(engine);
  expect(results[0]).toBe(16.2);
  expect(results[1]).toContain("raising it is the person's");
  expect(results[2]).toBe(10);
  expect(results[3]).toContain("Only the person removes the work's budget");
  expect(results[4]).toContain("only the person's chat sets it");
  expect(engine.conversations.get(parent.id)!.orchestraBudget).toBe(10);
});

it("pushes spending that arrives after the completion message's accounting deadline", async () => {
  const totals = new Map<string, number>();
  const usage = totalsUsage(totals);
  let releaseCount!: () => void;
  const countAllowed = new Promise<void>((resolve) => (releaseCount = resolve));
  let countStarted = 0;
  const spent = usage.spent.bind(usage);
  const count = vi.spyOn(usage, "spent").mockImplementation(async (queries) => {
    countStarted ||= Date.now();
    await countAllowed;
    return spent(queries);
  });
  let message = "";
  let listed: any;
  const { engine, root, pushes } = await setup(async (c, o) => {
    if (c.text === "delega") {
      await o.call(c.conversationId, "orchestra_start", { key: "lento", title: "Lento", prompt: "lavoro" });
    } else if (task(c) === "lavoro") {
      new TurnEmitter(c).session("sess-lento");
      totals.set(c.conversationId, 0.42);
    } else if (c.text === "guarda") {
      listed = await o.call(c.conversationId, "orchestra_list");
    } else if (c.text.startsWith("[Orchestra:")) message = c.text;
    say(c, "a", "Fatto.");
  }, {}, { usage });
  cleanup.push(async () => {
    releaseCount();
    await until(() => count.mock.settledResults.every((r) => r.type !== "incomplete"), "accounting to settle");
    count.mockRestore();
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  // 2026-11-15: a stalled usage worker may hold the message for 2.5 seconds, then the row must still update.
  await until(() => message, "the completion message after its accounting deadline", 8_000);
  expect(Date.now() - countStarted).toBeGreaterThanOrEqual(2_490);
  expect(message).not.toContain("used 42k tokens");
  await idle(engine);
  releaseCount();
  await until(() => pushes.some((p) => p.type === "executions" && p.conversationId === parent.id && p.executions.some((e) => e.chat?.key === "lento" && e.chat.spent?.tokens === 42_000)), "spending pushed after the deadline");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "guarda" });
  await until(() => listed, "spending available to the starter");
  expect(listed.chats[0].spent).toBe("42k tokens, $0.42");
  await idle(engine);
});

/* ------------------------------------------------------------- The texts */

it("says priorities, what chats use and budgets to the agents that start chats, and the fields in the tools", () => {
  const conductor = orchestraInstruction(false);
  expect(conductor).toContain("orchestra_start takes a priority (high or low)");
  expect(conductor).toContain(`sets the budget of the whole work when the person names one ("you have 15 euros"`);
  expect(orchestraInstruction(true)).not.toContain("sets the budget of the whole work");
  const schema = Object.fromEntries(ORCHESTRA_TOOL_DEFINITIONS.map((t) => [t.name, t.inputSchema])) as Record<string, any>;
  expect(schema.orchestra_start.properties.priority.enum).toEqual(["high", "low"]);
  expect(schema.orchestra_start.properties.budget.description).toContain("convert it to dollars, and say so");
  expect(schema.orchestra_score.properties.tasks.items.properties.budget.description).toBeTruthy();
  expect(schema.orchestra_set.required ?? []).toEqual([]);
  expect(schema.orchestra_set.properties.priority.enum).toEqual(["high", "normal", "low"]);
});

/* --------------------------------- The review of 14 November 2026 (Codex) */

/** What the usage records say each chat used, in dollars, as the usage service answers: no file, no account. */
function totalsUsage(totals: Map<string, number>) {
  return {
    snapshot: () => ({ accounts: [], scannedAt: null, scanning: false, timeZone: "UTC" }),
    listeners: new Set(),
    turnEnded() {},
    observe() {},
    spent: async (queries: SpentQuery[]) =>
      Object.fromEntries(
        queries.map((q) => [
          q.id,
          { tokens: Math.round((totals.get(q.id) ?? 0) * 100_000), cost: totals.get(q.id) ?? 0, unpriced: 0 },
        ]),
      ),
  };
}

it("starts nothing in a tree with a budget until the turn that just ended is counted", async () => {
  const totals = new Map<string, number>();
  const gates = new Map<string, () => void>();
  const ran: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "primo" });
        await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "secondo" });
      } else if (task(c) === "primo") {
        new TurnEmitter(c).session("sess-a");
        await held(c, gates, "a");
      } else if (task(c) === "secondo") ran.push("b");
      say(c, "fine", "Fatto.");
    },
    { parallel: 1, budget: 1 },
    { usage: totalsUsage(totals) },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => children(engine, parent.id).length === 2 && gates.has("a"), "A at work, B queued");
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  // A's last turn takes the work past its $1: B must not take the place A leaves.
  totals.set(a.id, 2);
  gates.get("a")!();
  await until(() => engine.conversations.get(parent.id)!.orchestraOver, "the work past its budget");
  await idle(engine);
  expect(ran).toEqual([]);
  const b = children(engine, parent.id).find((c) => c.orchestra!.key === "b")!;
  expect(engine.conversations.get(b.id)!.orchestra!.pending).toBeTruthy();
});

/** A started chat at work, the work put past its budget, and Cadrega restarted: the second engine. */
async function cutPastBudget() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-spesa-restart-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true, budget: 1 });
  const totals = new Map<string, number>();
  const usage = totalsUsage(totals);
  const gates = new Map<string, () => void>();
  const reopened: string[] = [];
  const adapter = async (c: ProviderContext, o: Fake) => {
    if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "lavoro" });
    else if (task(c) === "lavoro") {
      new TurnEmitter(c).session("sess-a");
      await held(c, gates, "a");
    } else if (c.text.includes(RESUME_WORDS)) {
      reopened.push(c.text);
      new TurnEmitter(c).session("sess-a");
    }
    say(c, "fine", "Fatto.");
  };
  const engines: Array<Awaited<ReturnType<typeof open>>> = [];
  cleanup.push(async () => {
    for (const each of engines.splice(0)) {
      await each.engine.close();
      each.db.close();
    }
    await rm(root, { recursive: true, force: true });
  });
  const restart = async () => {
    const last = engines.pop();
    if (last) {
      await last.engine.close();
      last.db.close();
    }
    const next = await open(root, adapter, settings, { usage });
    engines.push(next);
    return next.engine;
  };
  const first = await restart();
  const parent = await chat(first, root);
  await first.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("a"), "the chat at work");
  const a = children(first, parent.id)[0]!;
  totals.set(a.id, 2);
  await first.request({ method: "orchestra.budget", conversationId: parent.id, budget: 1 });
  expect(first.conversations.get(parent.id)!.orchestraOver).toBeTruthy();
  const engine = await restart();
  await idle(engine);
  return { engine, restart, parent, a, reopened };
}

it("keeps a turn a restart cut past the work's budget queued, through another restart, and goes on with a resume's words when the person allows more", async () => {
  const { engine: second, restart, parent, a, reopened } = await cutPastBudget();
  expect(reopened).toEqual([]);
  const waiting = second.conversations.get(a.id)!.orchestra!;
  // Queued as that same turn, not reported cut for the budget alone.
  expect(waiting.live).toBeUndefined();
  expect(waiting.report).toBeUndefined();
  expect(waiting.pending!.resume).toMatchObject({ by: "starter" });
  // Another restart keeps it waiting.
  const third = await restart();
  await idle(third);
  expect(reopened).toEqual([]);
  expect(third.conversations.get(a.id)!.orchestra!.pending!.resume).toBeTruthy();
  // The person allows more: it goes on, with the words a resume uses, as the turn it was.
  await third.request({ method: "orchestra.more", conversationId: parent.id, budget: 5 });
  await until(() => reopened.length, "the turn going on");
  await idle(third);
  expect(reopened[0]).toContain(RESUME_WORDS);
  const link = third.conversations.get(a.id)!.orchestra!;
  expect(link.pending).toBeUndefined();
  expect(link.report).toMatchObject({ status: "completed", turnId: expect.any(String) });
  expect(link.report!.startedAt).toBe(waiting.pending!.resume!.startedAt);
});

it("ends a turn that waits for the budget after a restart as stopped when it is stopped, not as one that never worked", async () => {
  const { engine, parent, a, reopened } = await cutPastBudget();
  const back = engine.conversations.get(a.id)!.orchestra!.pending!.resume!;
  await engine.request({ method: "orchestra.stop", conversationId: a.id });
  await idle(engine);
  const report = engine.conversations.get(a.id)!.orchestra!.report!;
  expect(report).toMatchObject({ status: "interrupted", reason: "person", runId: back.runId, startedAt: back.startedAt });
  expect(report.unstarted).toBeUndefined();
  expect(reopened).toEqual([]);
  expect(engine.conversations.get(parent.id)!.orchestraOver).toBeTruthy();
});

it("passes a started chat's question on to a starter that ended its turn only within the work's budget, and once the person allows more", async () => {
  const totals = new Map<string, number>();
  const gates = new Map<string, () => void>();
  const asked: string[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") await o.call(c.conversationId, "orchestra_start", { key: "a", title: "A", prompt: "in mezzo" });
      else if (task(c) === "in mezzo") await o.call(c.conversationId, "orchestra_start", { key: "b", title: "B", prompt: "chiedi" });
      else if (task(c) === "chiedi") {
        await held(c, gates, "chiedi");
        await c.approve({ title: "Question", detail: "", questions: [{ id: "q", question: "Quale ramo?", options: ["main", "dev"] }] });
      } else if (c.text.includes("is asking a question")) asked.push(c.conversationId);
      say(c, "fine", "Fatto.");
    },
    { budget: 1, answers: "starter" },
    { usage: totalsUsage(totals) },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => gates.has("chiedi") && children(engine, parent.id)[0]?.orchestra?.held, "A waiting for B");
  const a = children(engine, parent.id)[0]!;
  totals.set(a.id, 2);
  await engine.request({ method: "orchestra.budget", conversationId: parent.id, budget: 1 });
  gates.get("chiedi")!();
  // The person sees the question at once; A's agent is not woken for it past the budget.
  await until(() => engine.conversations.get(parent.id)!.orchestraAsks?.length, "the question shown");
  await new Promise((r) => setTimeout(r, 100));
  expect(asked).toEqual([]);
  // Allowed more, still open: it is passed on.
  await engine.request({ method: "orchestra.more", conversationId: parent.id, budget: 5 });
  await until(() => asked.length, "the question passed on");
  expect(asked).toEqual([a.id]);
});

/** A Claude response line, as its transcripts hold one. */
async function claudeResponse(path: string, session: string, id: string, output: number) {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(
    path,
    JSON.stringify({
      type: "assistant",
      sessionId: session,
      timestamp: new Date().toISOString(),
      requestId: `req-${id}`,
      message: { id: `msg-${id}`, model: SONNET, usage: { input_tokens: 0, output_tokens: output } },
    }) + "\n",
  );
}

it("counts a Claude sub-agent started after its session was first read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-spesa-ledger-"));
  const ledger = new Ledger(join(dir, "ledger.sqlite"));
  cleanup.push(async () => {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  });
  const projects = join(dir, "projects");
  const source = { instanceId: "claude:default", provider: "claude" as const, dir: projects };
  const query: SpentQuery = {
    id: "chat",
    since: Date.now() - 1000,
    sessions: [{ session: "padre", provider: "claude", instance: source.instanceId, cwd: "/prova", at: Date.now() }],
  };
  await claudeResponse(join(projects, "-prova", "padre.jsonl"), "padre", "p1", 100);
  expect((await ledger.spent([source], [query], RATES)).chat!.tokens).toBe(100);
  // A sub-agent it starts later writes a file of its own beside the session's.
  await claudeResponse(join(projects, "-prova", "padre", "subagents", "agent-figlio.jsonl"), "padre", "f1", 1000);
  expect((await ledger.spent([source], [query], RATES)).chat!.tokens).toBe(1100);
});

it("counts a Codex sub-agent thread started after its session was first read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-spesa-ledger-"));
  const ledger = new Ledger(join(dir, "ledger.sqlite"));
  cleanup.push(async () => {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  });
  const sessions = join(dir, "sessions");
  const source = { instanceId: "codex:default", provider: "codex" as const, dir: sessions };
  const today = (() => {
    const d = new Date();
    return join(sessions, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  })();
  const t0 = Date.now() - 60_000;
  const line = (at: number, type: string, payload: object) => JSON.stringify({ timestamp: new Date(at).toISOString(), type, payload });
  const count = (at: number, input: number) =>
    line(at, "event_msg", { type: "token_count", info: { last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 } } });
  await mkdir(today, { recursive: true });
  await appendFile(
    join(today, "rollout-2026-11-14T10-00-00-thread-padre.jsonl"),
    [line(t0, "session_meta", { id: "thread-padre", cwd: "/prova" }), line(t0, "turn_context", { model: "gpt-5" }), count(t0 + 10, 100)].join("\n") + "\n",
  );
  const query: SpentQuery = {
    id: "chat",
    since: t0 - 1000,
    sessions: [{ session: "thread-padre", provider: "codex", instance: source.instanceId, cwd: "/prova", at: t0 }],
  };
  expect((await ledger.spent([source], [query], RATES)).chat!.tokens).toBe(100);
  // The thread it spawns later is a rollout of its own, in the folder of its day, naming its parent.
  const t1 = t0 + 20_000;
  await appendFile(
    join(today, "rollout-2026-11-14T10-00-20-thread-figlio.jsonl"),
    [
      line(t1, "session_meta", { id: "thread-figlio", cwd: "/prova", source: { subagent: { thread_spawn: { parent_thread_id: "thread-padre" } } } }),
      line(t1 + 1, "turn_context", { model: "gpt-5" }),
      count(t1 + 5_000, 1000),
    ].join("\n") + "\n",
  );
  expect((await ledger.spent([source], [query], RATES)).chat!.tokens).toBe(1100);
});
