/**
 * Delivery 4, two cores on one test: the REAL engines on throwaway archives, the road's in-memory
 * wiring (peer-road.ts `wireInMemory`) between them, fake adapters, and a stand-in for the
 * cadrega_computers MCP server (calls go straight to the engine's runner). A core restarts by
 * closing and opening again on the same archive; the owning side's table is reached through a
 * proxy so a restarted owner answers on the same wiring.
 */
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orchestraSettingsSchema, type Conversation, type JobOffered, type OrchestraSettings, type Push } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { PeerTable, wireInMemory, type PeerAsking } from "./peer-road";
import { PACE, STORAGE, fakeMcp, cleanup } from "./orchestra.harness";

export { cleanup };
export const MACBOOK = "M".repeat(43);
export const MINI = "N".repeat(43);
export const STUDIO = "S".repeat(43);

type Runner = (owner: { conversationId: string }, name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;

/** The stand-in of the cadrega_computers server: the token is the conversation id. */
export function fakeComputers() {
  let runner: Runner | undefined;
  let offer: ((owner: { conversationId: string }) => readonly string[]) | undefined;
  return {
    offered: (conversationId: string) => offer?.({ conversationId }) ?? [],
    call: (conversationId: string, name: string, args: Record<string, unknown> = {}) => runner!({ conversationId }, name, args, new AbortController().signal) as Promise<any>,
    mcp: {
      issue: (owner: { conversationId: string }) => ({ access: { url: "http://127.0.0.1:1/mcp", token: owner.conversationId }, revoke() {} }),
      bind: (run: Runner) => void (runner = run),
      offer: (tools: (owner: { conversationId: string }) => readonly string[]) => void (offer = tools),
    },
  };
}

export type Script = (c: ProviderContext, tools: { computers: ReturnType<typeof fakeComputers>; orchestra: ReturnType<typeof fakeMcp> }) => Promise<void>;

export const say = (c: ProviderContext, key: string, text: string) => {
  const e = new TurnEmitter(c);
  e.start(key, "assistant", "Answer", text);
  e.complete(key);
};
/** Works until `ms` pass or the turn is stopped. */
export const work = (c: ProviderContext, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    c.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

export interface Side {
  pin: string;
  root: string;
  engine: Engine;
  db: Database;
  pushes: Push[];
  computers: ReturnType<typeof fakeComputers>;
  orchestra: ReturnType<typeof fakeMcp>;
  seen: ProviderContext[];
  /** This Computer's «Lavori da altri Computer». */
  jobsOn: { value: boolean };
  /** Each batch its archive wrote, one transaction each. */
  batches: unknown[][];
}

// The owning side's offer: a provider that runs jobs (jobs.ts `jobRunner`; Codex does not, point 1 of 29 Nov).
// The asking chats stay on Codex: where a job is ENTRUSTED from is untouched.
const OFFERED: JobOffered = { providers: [{ provider: "claude", models: [{ model: "claude-test", efforts: ["low", "high"] }] }], defaultSelection: { provider: "claude", model: "claude-test", effort: null } };

/** Two (or three) Computers, each paired as `pairs` says ({from: {to: name}}), on the road's in-memory wiring. */
export async function computers(scripts: Record<string, Script>, pairs: Record<string, Record<string, string>>, settings: Partial<OrchestraSettings> = {}, offered: JobOffered = OFFERED, extra: Record<string, unknown> = {}) {
  const pins = Object.keys(scripts);
  const current = new Map<string, PeerTable>();
  const jobsOn = new Map(pins.map((pin) => [pin, { value: true }]));
  const proxy = (pin: string) =>
    ({
      call: (...args: Parameters<PeerTable["call"]>) => current.get(pin)!.call(...args),
      subscribe: (...args: Parameters<PeerTable["subscribe"]>) => current.get(pin)!.subscribe(...args),
    }) as unknown as PeerTable;
  const table = (pin: string) => {
    const t = new PeerTable({ jobsAccepted: async () => jobsOn.get(pin)!.value, handlerMs: 5_000, name: async () => pairs[pins.find((p) => p !== pin) ?? pin]?.[pin] ?? pin });
    current.set(pin, t);
    return t;
  };
  for (const pin of pins) table(pin);
  const wire = wireInMemory(pins.map((pin) => ({ pin, table: proxy(pin), names: pairs[pin] ?? {} })));
  const sides = new Map<string, Side>();
  const roots = new Map<string, string>();
  for (const pin of pins) roots.set(pin, await mkdtemp(join(realpathSync(tmpdir()), "cadrega-affida-")));
  const asking = new Map<string, PeerAsking>(pins.map((pin) => [pin, wire.asking(pin)]));

  async function open(pin: string) {
    const root = roots.get(pin)!;
    await mkdir(join(root, "chats"), { recursive: true });
    const db = new Database(join(root, "test.sqlite"));
    db.recover();
    const batches: unknown[][] = [];
    const storage = Object.fromEntries(
      [...STORAGE, "launchIndexed"].map((method) => [
        method,
        async (...args: any[]) => {
          // Every batch the archive writes in one transaction, as it was asked.
          if (method === "append") batches.push(structuredClone(args[0]));
          return (db as any)[method](...args);
        },
      ]),
    ) as AsyncPersistence;
    const tools = { computers: fakeComputers(), orchestra: fakeMcp() };
    const seen: ProviderContext[] = [];
    const run: Adapter = async (c) => {
      seen.push(c);
      await scripts[pin]!(c, tools);
    };
    const orchestraSettings = orchestraSettingsSchema.parse({ enabled: true, ...settings });
    const t = current.get(pin)!;
    const engine = new Engine(storage, { codex: run, claude: run, demo: run }, {
      defaultCwd: root,
      chatsRoot: join(root, "chats"),
      orchestraMcp: tools.orchestra.mcp,
      orchestraPace: PACE,
      orchestraSettings: { get: async () => orchestraSettings, save: async (value: OrchestraSettings) => void Object.assign(orchestraSettings, value) },
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      computersMcp: tools.computers.mcp,
      peer: {
        asking: asking.get(pin)!,
        table: t,
        computers: async () => Object.entries(pairs[pin] ?? {}).map(([p, name]) => ({ pin: p, name })),
        offered: async () => offered,
      },
      ...extra,
    } as never);
    await engine.init();
    const pushes: Push[] = [];
    engine.listeners.add((push) => void pushes.push(push));
    const side: Side = { pin, root, engine, db, pushes, computers: tools.computers, orchestra: tools.orchestra, seen, jobsOn: jobsOn.get(pin)!, batches };
    sides.set(pin, side);
    return side;
  }
  async function close(pin: string) {
    const side = sides.get(pin)!;
    await side.engine.close();
    side.db.close();
  }
  for (const pin of pins) await open(pin);
  cleanup.push(async () => {
    for (const pin of pins) await close(pin).catch(() => {});
    for (const root of roots.values()) await rm(root, { recursive: true, force: true });
  });
  return {
    side: (pin: string) => sides.get(pin)!,
    wire,
    asking: (pin: string) => asking.get(pin)!,
    /** Wraps a Computer's asking side (to watch its calls). */
    watch(pin: string, wrap: (inner: PeerAsking) => PeerAsking) {
      asking.set(pin, wrap(asking.get(pin)!));
    },
    /** Quits a Computer's core and opens it again on the same archive (its table anew: a new process). */
    async restart(pin: string, between?: () => Promise<void> | void) {
      await close(pin);
      // Its sessions went with it: the others see it unreachable until it is back.
      for (const other of pins) if (other !== pin) wire.drop(other, pin);
      table(pin);
      await between?.();
      const side = await open(pin);
      for (const other of pins) if (other !== pin) wire.restore(other, pin);
      return side;
    },
  };
}

/** A chat of this Computer, made as the person makes one. */
export const chatOn = (side: Side, title = "Chiede") =>
  side.engine.request({ method: "conversation.create", title, cwd: side.root, provider: "codex", permissions: { codex: "fullAccess", claude: "fullAccess" } }) as Promise<Conversation>;

export const send = (side: Side, id: string, text: string) => side.engine.request({ method: "run.start", conversationId: id, text, attachments: [] });

export async function until<T>(read: () => T | Promise<T>, what = "condition", ms = 6000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The job chats on a Computer. */
export const jobsOn = (side: Side) => [...side.engine.conversations.values()].filter((c) => c.jobOrigin);
/** The rows of a chat's timeline. */
export async function rows(side: Side, id: string) {
  const page = (await side.engine.request({ method: "timeline.page", conversationId: id })) as { items: Array<{ kind: string; text: string; title: string; botMessage?: { peers: string[] } }> };
  return page.items;
}
/** The messages of reports delivered in a chat. */
export const delivered = async (side: Side, id: string) => (await rows(side, id)).filter((r) => r.kind === "user" && r.botMessage?.peers.some((p) => p.startsWith("job:")));
/** What each turn of a chat's agent read. */
export const texts = (side: Side, id: string) => side.seen.filter((c) => c.conversationId === id).map((c) => c.text);
