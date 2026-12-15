/**
 * Journals for the timeline's fixtures, written as the core writes them: events stamped as
 * the engine stamps them (`context.turnId`, `runId`, and `scope`, an agent's lane), with
 * their identity and time fixed so the same journal comes out every time, appended to the
 * core's own Database in memory, which numbers them and answers `timeline.page` from them.
 */
import type { Conversation, Event, Item, ItemDetail, Page, SavedEvent, Turn } from "../../packages/contracts/src/index";
import { Database } from "../../packages/persistence/src/database";

/** Monday 2 November 2026, 10:00 UTC: every clock of the fixtures counts from here. */
export const T0 = Date.UTC(2026, 10, 2, 10, 0);

/** Seeded randomness: the same fixtures from the same seed, wherever they are made. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Draft = Event & { context?: { turnId: string; runId: string; scope?: string } };

export class Journal {
  readonly drafts: Draft[] = [];
  at = T0;
  private ids = 0;
  private scopes = new Map<string, string>();
  private run?: { runId: string; turnId: string };
  constructor(
    readonly conversationId: string,
    readonly random: () => number,
    readonly provider: Item["provider"] = "codex",
  ) {}
  id(prefix: string) {
    return `${prefix}-${this.conversationId}-${++this.ids}`;
  }
  tick(ms = 300 + this.random() * 2500) {
    this.at += Math.round(ms);
    return this.at;
  }
  private push(event: Event, itemId?: string) {
    const run = this.run;
    const scope = itemId ? this.scopes.get(itemId) : undefined;
    this.drafts.push({ ...event, ...(run ? { context: { ...run, ...(scope ? { scope } : {}) } } : {}) } as Draft);
  }
  conversation(patch: Partial<Conversation> = {}) {
    this.push({
      type: "conversation",
      conversation: { id: this.conversationId, title: "Chat", cwd: "/w", provider: this.provider, model: "", state: "idle", runId: null, updatedAt: this.at, ...patch } as Conversation,
    });
  }
  turn(runId = this.id("run"), patch: Partial<Turn> = {}) {
    const turnId = `t-${runId}`;
    this.run = { runId, turnId };
    this.push({
      type: "turn.started",
      conversationId: this.conversationId,
      turn: {
        id: turnId,
        conversationId: this.conversationId,
        runId,
        selection: { provider: this.provider, model: "", effort: "", fast: false },
        effectiveModel: null,
        workspace: "/w",
        providerInstanceId: `${this.provider}:default`,
        sessionBindingId: null,
        sessionGeneration: null,
        status: "running",
        startedAt: this.tick(),
        endedAt: null,
        native: {},
        checkpoint: null,
        legacy: false,
        ...patch,
      } as Turn,
    });
    return runId;
  }
  start(kind: Item["kind"], title: string, text = "", detail: ItemDetail & { native?: Item["native"]; id?: string; status?: Item["status"] } = {}) {
    const { id = this.id(kind), status = "running", native = {}, ...rest } = detail;
    this.scopes.set(id, rest.agent?.id ?? "root");
    this.push(
      {
        type: "item.start",
        item: { id, conversationId: this.conversationId, runId: this.run!.runId, turnId: this.run!.turnId, kind, title, text, status, provider: this.provider, native, createdAt: this.tick(), ...rest },
      },
      id,
    );
    return id;
  }
  delta(itemId: string, text: string) {
    this.push({ type: "item.delta", conversationId: this.conversationId, itemId, text }, itemId);
  }
  part(itemId: string, part: { id: string; kind: "text" | "reasoning" | "input" | "output" | "summary" | "plan" | "progress"; format?: "text" | "json" }, operation: "append" | "replace", baseRevision: number, revision: number, text: string) {
    this.push({ type: "item.part", conversationId: this.conversationId, itemId, part: { format: "text", ...part }, operation, baseRevision, revision, text }, itemId);
  }
  update(itemId: string, patch: ItemDetail & { title?: string }) {
    if (patch.agent?.id) this.scopes.set(itemId, patch.agent.id);
    this.push({ type: "item.update", conversationId: this.conversationId, itemId, patch }, itemId);
  }
  complete(itemId: string, status: Item["status"] = "completed") {
    this.push({ type: "item.complete", conversationId: this.conversationId, itemId, status }, itemId);
  }
  phase(phase: "working" | "waiting_for_agents") {
    this.push({ type: "turn.phase", conversationId: this.conversationId, turnId: this.run!.turnId, phase });
  }
  end(status: "completed" | "failed" | "interrupted" = "completed") {
    this.push({ type: "turn.completed", conversationId: this.conversationId, turnId: this.run!.turnId, status, endedAt: this.tick() });
    this.run = undefined;
  }
  /**
   * What a provider emitted during this turn (demo-journal.json), as the engine saves it: its
   * own conversation, run and turn, `createdAt` stamped where the provider left it out, and the
   * time it came, `at` milliseconds after the turn began.
   */
  replay(captured: { at: number; event: Record<string, unknown> }[]) {
    const began = this.at;
    for (const { at, event } of captured) {
      this.at = began + at;
      const e = { ...event, conversationId: this.conversationId } as Record<string, unknown> & Event;
      if (e.type === "session") continue;
      if (e.type === "item.start") {
        const item = { ...e.item, id: `${this.conversationId}:${e.item.id}`, conversationId: this.conversationId, runId: this.run!.runId, turnId: this.run!.turnId };
        if (item.createdAt === undefined) item.createdAt = this.at;
        delete (e as { conversationId?: string }).conversationId;
        this.scopes.set(item.id, item.agent?.id ?? "root");
        this.push({ type: "item.start", item }, item.id);
      } else if ("itemId" in e) {
        const itemId = `${this.conversationId}:${e.itemId}`;
        this.push({ ...e, itemId } as Event, itemId);
      } else if (e.type === "turn.phase") this.push({ ...e, turnId: this.run!.turnId });
      else this.push(e);
    }
  }
  /** A whole record at once. */
  record(kind: Item["kind"], title: string, text = "", detail: Parameters<Journal["start"]>[3] = {}, status: Item["status"] = "completed") {
    const id = this.start(kind, title, text, detail);
    this.complete(id, status);
    return id;
  }
}

/** The core's Database in memory, with what journals append to it. */
export class Core {
  readonly db = new Database(":memory:");
  private events = 0;
  /** Stamps the drafts (identity and time fixed) and saves them, as the engine does. */
  append(drafts: readonly Draft[]): SavedEvent[] {
    const stamped = drafts.map((d) => ({ ...d, schemaVersion: 2 as const, eventId: `ev-${++this.events}`, occurredAt: T0 + this.events }));
    return JSON.parse(JSON.stringify(this.db.append(stamped as Event[])));
  }
  /** `timeline.page`, as the core answers it, at the sizes a fixture asks for. */
  page(conversationId: string, options: { before?: number; after?: number; limit: number; wholeRuns: number; scope?: string }): Page {
    return JSON.parse(
      JSON.stringify(this.db.page(conversationId, options.before ?? Number.MAX_SAFE_INTEGER, options.limit, options.after, options.scope ?? "root", options.wholeRuns)),
    );
  }
  close() {
    this.db.close();
  }
}

const SENTENCES = [
  "Leggo prima come la finestra carica le pagine, poi controllo dove si tagliano i turni.",
  "Il virtualizzatore misura le righe solo quando entrano nella vista: le altre restano stimate.",
  "Qui il turno è più lungo della finestra, quindi la risposta finale non era tra i record caricati.",
  "Provo a scorrere verso l'alto mentre il turno scrive: la riga letta deve restare ferma.",
  "Il test del client passa; ora controllo la stessa cosa nella chat fluttuante. ✅",
  "Questo gruppo di comandi fallisce una volta, poi il secondo tentativo va a buon fine.",
  "日本語のメモ: 𝑥² の値を確認する。",
];
const FILES = ["src/app.ts", "src/view.tsx", "src/store.ts", "src/motion.ts", "docs/notes.md", "src/theme.css"];

/**
 * A working day's chat, as scripts/stress-switch/fixture.ts writes them for the bench: turns
 * of commentary, reads, edits, commands and thoughts, now and then agents with their lanes, and
 * a final answer of Markdown. `turns` long ones of about `length` records each.
 */
export function denseChat(journal: Journal, turns: number, length: number) {
  const random = journal.random;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const paragraph = () => Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(SENTENCES)).join(" ");
  journal.conversation();
  for (let n = 1; n <= turns; n++) {
    journal.turn();
    journal.record("user", "You", `${paragraph()} (${n})`);
    const records = Math.floor(length / 2 + random() * length);
    for (let k = 0; k < records; k++) {
      const roll = random();
      if (roll < 0.22) journal.record("assistant", "", paragraph(), { native: { messageId: journal.id("m") }, responsePhase: "commentary" });
      else if (roll < 0.45) journal.record("tool", "Read", "", { activity: { kind: "file.read", files: [{ path: pick(FILES) }] } });
      else if (roll < 0.57) journal.record("tool", "Edit", "", { activity: { kind: "file.change", files: [{ path: pick(FILES), diff: { additions: 4 + k, deletions: k % 5 } }] } });
      else if (roll < 0.85) journal.record("tool", "Bash", `line 1 of ${k}\nline 2`, { activity: { kind: "command", command: `pnpm vitest run packages/suite-${k}` } }, random() < 0.08 ? "failed" : "completed");
      else if (roll < 0.95) journal.record("reasoning", "Thinking", random() < 0.3 ? "" : paragraph());
      else {
        const agentId = journal.id("agent");
        const spawn = journal.record("tool", `Subagente del turno ${n}`, "Lavora su una parte", { activity: { kind: "agent", agentId, agentStatus: "completed" } });
        for (let a = 0; a < 4; a++)
          journal.record(a % 2 ? "assistant" : "tool", a % 2 ? "" : "Bash", paragraph(), {
            agent: { id: agentId, activationId: spawn },
            parentItemId: spawn,
            ...(a % 2 ? { native: { messageId: journal.id("m") }, responsePhase: a === 3 ? "final" : "commentary" } : { activity: { kind: "command", command: `step ${a}` } }),
          });
      }
    }
    journal.record("assistant", "", `## Turno ${n}\n\n${paragraph()}\n\n- ${paragraph()}\n\n\`\`\`ts\nexport const x${n} = ${n};\n\`\`\``, { native: { messageId: journal.id("f") }, responsePhase: "final" });
    journal.end(random() < 0.1 ? "failed" : "completed");
  }
}
