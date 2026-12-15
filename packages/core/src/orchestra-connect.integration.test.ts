/**
 * One DAG, run on two Computers (research history-orchestra-v2/02-orchestra-scale-and-multidevice.md
 * §7): a score declared on the MacBook with a task on the Mac mini, local → remote → local, through
 * two REAL engines wired exactly as the engine wires itself (no host field set by hand): the plan
 * store and its reports in the archive, the remote bridge after Delegations, `readyForRemote` at the
 * end of the start, the owner's plan verbs on because its archive answers by run.
 *
 * Fake adapters; the road's in-memory wiring (peer-road.ts `wireInMemory`) between the two cores;
 * `peer.catalog` answered by the road's own verb (peer-route.ts `catalogVerb`), as wireRoad does.
 */
import { expect, it } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PEER_CATALOG, catalogRow, orchestraSettingsSchema, type Conversation, type JobOffered, type OrchestraSettings } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { Engine } from "./engine";
import { parseOrchestraCall, type OrchestraOwner, type OrchestraToolName, type OrchestraToolRunner } from "./orchestra-mcp";
import { PeerTable, wireInMemory } from "./peer-road";
import { catalogVerb } from "./peer-route";
import { MACBOOK, MINI, fakeComputers } from "./delegations.harness";
import { PACE, cleanup, until } from "./orchestra.harness";

const OFFERED: JobOffered = { providers: [{ provider: "claude", models: [{ model: "claude-test", efforts: ["low", "high"] }] }], defaultSelection: { provider: "claude", model: "claude-test", effort: null } };
const NAMES: Record<string, Record<string, string>> = { [MACBOOK]: { [MINI]: "Mini" }, [MINI]: { [MACBOOK]: "MacBook" } };

function fullStorage(db: Database): AsyncPersistence {
  return new Proxy({} as AsyncPersistence, {
    get: (_target, key) => {
      const value = (db as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? async (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(db, args) : undefined;
    },
  });
}

function issuingMcp() {
  let runner: OrchestraToolRunner | undefined;
  const owners = new Map<string, OrchestraOwner>();
  return {
    owners,
    call: (conversationId: string, name: OrchestraToolName, args: Record<string, unknown> = {}) =>
      runner!(owners.get(conversationId) ?? { conversationId }, name, parseOrchestraCall(name, args).args as never, new AbortController().signal, { raw: args }) as Promise<any>,
    mcp: {
      issue: (owner: OrchestraOwner) => {
        owners.set(owner.conversationId, owner);
        return { access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId }, revoke() {} };
      },
      bind: (run: OrchestraToolRunner) => void (runner = run),
      offer: () => {},
    },
  };
}
type Mcp = ReturnType<typeof issuingMcp>;
type Script = (c: ProviderContext, o: Mcp) => Promise<void>;

const say = (c: ProviderContext, key: string, text: string) => {
  const out = new TurnEmitter(c);
  out.session(c.session?.nativeId ?? `native-${c.conversationId.slice(0, 8)}`);
  out.start(key, "assistant", "Answer", text);
  out.complete(key);
};

/**
 * Two cores, each with every archive method the production client has, on the road's in-memory
 * wiring. A core restarts as a new process: a new table behind the same wiring, a new engine on the
 * same archive.
 */
async function pair(scripts: Record<string, Script>) {
  const pins = [MACBOOK, MINI];
  const current = new Map<string, PeerTable>();
  const proxy = (pin: string) =>
    ({
      call: (...args: Parameters<PeerTable["call"]>) => current.get(pin)!.call(...args),
      subscribe: (...args: Parameters<PeerTable["subscribe"]>) => current.get(pin)!.subscribe(...args),
    }) as unknown as PeerTable;
  const wire = wireInMemory(pins.map((pin) => ({ pin, table: proxy(pin), names: NAMES[pin]! })));
  type Side = { engine: Engine; db: Database; o: Mcp; seen: ProviderContext[]; table: PeerTable; root: string };
  const sides = new Map<string, Side>();
  const open = async (pin: string, root: string, db: Database, seen: ProviderContext[]) => {
    const table = new PeerTable({ jobsAccepted: async () => true, handlerMs: 5_000, name: async () => NAMES[pins.find((p) => p !== pin)!]![pin]! });
    current.set(pin, table);
    const o = issuingMcp();
    const run: Adapter = async (c) => {
      seen.push(c);
      await scripts[pin]!(c, o);
    };
    const settings = orchestraSettingsSchema.parse({ enabled: true });
    const engine = new Engine(fullStorage(db), { codex: run, claude: run }, {
      defaultCwd: root,
      chatsRoot: join(root, "chats"),
      orchestraMcp: o.mcp,
      orchestraPace: PACE,
      orchestraSettings: { get: async () => settings, save: async (v: OrchestraSettings) => void Object.assign(settings, v) },
      history: () => ({ instruction: "Use the scoped history CLI", env: {}, revoke() {} }),
      computersMcp: fakeComputers().mcp,
      peer: {
        asking: wire.asking(pin),
        table,
        computers: async () => Object.entries(NAMES[pin] ?? {}).map(([p, name]) => ({ pin: p, name })),
        offered: async () => OFFERED,
      },
    } as ConstructorParameters<typeof Engine>[2]);
    await engine.init();
    // As wireRoad does: the catalogue answers with the verbs this table really serves.
    table.register(PEER_CATALOG, catalogVerb({
      table, name: async () => (pin === MINI ? "Mini" : "MacBook"), wire: 4, jobsAccepted: async () => true,
      offered: async () => OFFERED, projects: () => engine.projectsNow().projects, folders: () => engine.jobFolders(),
    }));
    const side: Side = { engine, db, o, seen, table, root };
    sides.set(pin, side);
    return side;
  };
  for (const pin of pins) {
    const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-dag-"));
    await mkdir(join(root, "chats"), { recursive: true });
    const db = new Database(join(root, "test.sqlite"));
    db.recover();
    await open(pin, root, db, []);
  }
  cleanup.push(async () => {
    for (const side of sides.values()) {
      await side.engine.close().catch(() => {});
      side.db.close();
      await rm(side.root, { recursive: true, force: true });
    }
  });
  return {
    a: () => sides.get(MACBOOK)!,
    b: () => sides.get(MINI)!,
    wire,
    /** Quits a core and starts it again on the same archive. */
    async restart(pin: string) {
      const old = sides.get(pin)!;
      await old.engine.close();
      for (const other of pins) if (other !== pin) wire.drop(other, pin);
      const side = await open(pin, old.root, old.db, old.seen);
      for (const other of pins) if (other !== pin) wire.restore(other, pin);
      return side;
    },
  };
}

it("advances a score local → Mac mini → local through the engine's own wiring, keeps the binding private and tells the starter once at its end", async () => {
  let parentId = "";
  const told: string[] = [];
  const net = await pair({
    [MACBOOK]: async (c, o) => {
      if (c.conversationId === parentId) {
        if (c.text === "pianifica") {
          await o.call(c.conversationId, "orchestra_score", {
            key: "s", title: "Verifica su due Mac", tell: "end",
            tasks: [
              { id: "base", title: "Preparazione", prompt: "do-base: restituisci il numero 37" },
              { id: "mini", title: "Calcolo", prompt: "do-mini: somma 5 al numero ricevuto", computer: "Mini", model: "claude-test", needs: ["base"] },
              { id: "check", title: "Controllo", prompt: "do-check: verifica se il numero ricevuto vale 42", needs: ["mini"] },
            ],
          });
          return say(c, "r", "dichiarato");
        }
        told.push(c.text);
        return say(c, "r", "visto");
      }
      say(c, "r", c.text.includes("do-base") ? "number 37" : c.text.includes("number 42") ? "verified: 42" : "not verified");
    },
    [MINI]: async (c) => say(c, "r", c.text.includes("number 37") ? "number 42" : "no number"),
  });
  const a = net.a(), b = net.b();
  // Wired at construction, as in production: nobody set a host field by hand.
  const host = a.engine.orchestra["host"];
  expect(host.remote).toBe(a.engine.delegations);
  expect(host.plans).toBeDefined();
  expect(host.answerByRun).toBeDefined();
  // The owner serves the plan verbs because its archive answers by run (JobsHost.planAnswer).
  expect(b.table.served()).toEqual(expect.arrayContaining(["peer.job.plan.start", "peer.job.plan.send", "peer.job.plan.state"]));

  const parent = (await a.engine.request({ method: "conversation.create", title: "Coordina", cwd: a.root, provider: "codex", permissions: { codex: "fullAccess", claude: "fullAccess" } })) as Conversation;
  parentId = parent.id;
  await a.engine.request({ method: "run.start", conversationId: parent.id, text: "pianifica", attachments: [] });
  const o = a.engine.orchestra;
  await until(() => o.scoresOf(parent.id)[0]?.endedAt, "the mixed score's end", 20_000);
  expect(o.scoresShown(parent.id)[0]?.progress).toEqual({ completed: 3, ended: 3 });
  // The remote task ran once, on the Mac mini, with the local result it needed.
  const jobs = [...b.engine.conversations.values()].filter((c) => c.jobOrigin);
  expect(jobs).toHaveLength(1);
  const outgoing = a.engine.delegations.list(parent.id).rows;
  expect(outgoing).toHaveLength(1);
  expect(outgoing[0]?.orchestraKey).toBeTruthy();
  const incoming = catalogRow(jobs[0]!, { waiting: false, archived: false, pinned: false, hidden: false });
  expect(incoming?.jobOrigin?.delegationId).toBe(outgoing[0]?.delegationId);
  expect(incoming?.jobInOrchestra).toBe(true);
  expect(b.seen.find((c) => c.conversationId === jobs[0]!.id)?.text).toContain("number 37");
  // And the last local task with the remote one's.
  expect(a.seen.find((c) => c.text.includes("do-check"))?.text).toContain("number 42");
  // The plan lives in its own store; the public view names the Computer, never its pin.
  expect(a.engine.conversations.get(parent.id)?.scores ?? []).toHaveLength(0);
  expect(JSON.stringify(o.scoresOf(parent.id))).not.toContain(MINI);
  const stored = (await a.db.planScores(parent.id))[0]!.score;
  expect(stored.tasks[1]?.remote?.pin).toBe(MINI);
  expect(await a.db.planIntents(parent.id)).toHaveLength(0);
  // tell: "end": the starter is told once, when the score has ended, with the remote answer too.
  await until(() => told.find((t) => t.includes("number 42")), "the starter told at the score's end", 20_000);
  expect(told.filter((t) => t.includes("Verifica su due Mac") || t.includes("number 42"))).toHaveLength(1);
  await until(() => a.engine.delegations.inspect(parent.id)[0]?.deliveredSeq === 1, "the remote report committed as delivered");
});

it("after a restart of the asking core, the plan's identities come back before anything moves, and a send to the remote task stays on the same job", { timeout: 40_000 }, async () => {
  let parentId = "";
  let gate: (() => void) | undefined;
  const net = await pair({
    [MACBOOK]: async (c, o) => {
      if (c.conversationId === parentId && c.text === "pianifica") {
        await o.call(c.conversationId, "orchestra_score", {
          key: "r", title: "Remoto", tell: "each",
          tasks: [{ id: "solo", title: "Solo remoto", prompt: "do-solo", computer: "Mini", model: "claude-test" }],
        });
        return say(c, "r", "dichiarato");
      }
      // Its words may come after an answer told with them: the person's own are at the end.
      if (c.conversationId === parentId && c.text.endsWith("manda di nuovo")) {
        await o.call(c.conversationId, "orchestra_send", { to: "r:solo", text: "ancora una volta" });
        return say(c, "r", "mandato");
      }
      say(c, "r", "visto");
    },
    [MINI]: async (c) => {
      if (c.text.includes("ancora una volta")) return say(c, "r", "seconda risposta");
      await new Promise<void>((resolve) => (gate = resolve));
      say(c, "r", "prima risposta");
    },
  });
  const a = net.a(), b = net.b();
  const parent = (await a.engine.request({ method: "conversation.create", title: "Coordina", cwd: a.root, provider: "codex", permissions: { codex: "fullAccess", claude: "fullAccess" } })) as Conversation;
  parentId = parent.id;
  await a.engine.request({ method: "run.start", conversationId: parent.id, text: "pianifica", attachments: [] });
  await until(() => gate, "the remote job at work", 20_000);
  const delegation = await until(() => a.engine.delegations.inspect(parent.id)[0], "the bound delegation");

  // The asking core quits while the remote task works, and starts again on the same archive.
  const restarted = (await net.restart(MACBOOK)).engine;
  // Its plan came back from the store, bound to the same delegation.
  const stored = (await a.db.planScores(parent.id))[0]!.score;
  expect(stored.tasks[0]?.remote?.delegationId).toBe(delegation.id);
  expect(restarted.orchestra.scoresOf(parent.id)[0]?.tasks).toHaveLength(1);

  gate!();
  await until(() => restarted.orchestra.scoresOf(parent.id)[0]?.endedAt, "the remote-only score's end", 20_000);
  await until(() => restarted.delegations.inspect(parent.id)[0]?.lastSeq === 1, "the first report");
  await restarted.request({ method: "run.start", conversationId: parent.id, text: "manda di nuovo", attachments: [] });
  await until(() => restarted.delegations.inspect(parent.id)[0]?.lastSeq === 2, "the second report on the same job", 20_000);
  expect(restarted.delegations.inspect(parent.id)).toHaveLength(1);
  expect([...b.engine.conversations.values()].filter((c) => c.jobOrigin)).toHaveLength(1);
});
