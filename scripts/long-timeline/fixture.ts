// A deterministic long-chat fixture written straight into a data folder's journal,
// through the same Database the core uses. No provider, no model, no network:
// the conversations use the diagnostic provider, so a follow-up sent while
// checking never reaches a real account.
//
// · "Fixture · chat lunga": nine turns, short and very long (up to 800 records),
//   narration between tool groups, failed commands, thoughts, a failed and an
//   interrupted turn, and a subagent whose lane holds 320 records.
// · "Fixture · Bot": a Bot chat of 48 turns over twelve days.
import { join } from "node:path";
import type { Conversation, Event, Item, Turn } from "@cadrega/contracts";
import { Database } from "../../packages/persistence/src/database";

let seed = 20260928;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
let counter = 0;
const uuid = () => {
  const n = (++counter).toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${n}`;
};

const FILES = [
  "apps/renderer/src/Transcript.tsx",
  "apps/renderer/src/WorkLog.tsx",
  "packages/client/src/index.ts",
  "packages/persistence/src/database.ts",
  "apps/renderer/src/bots/BotTranscript.tsx",
  "apps/renderer/src/work-log.css",
  "docs/verification.md",
];
const SENTENCES = [
  "Leggo prima come la finestra carica le pagine, poi controllo dove si tagliano i turni.",
  "Il virtualizzatore misura le righe solo quando entrano nella vista: le altre restano stimate.",
  "Qui il turno è più lungo della finestra, quindi la risposta finale non era tra i record caricati.",
  "Provo a scorrere verso l'alto mentre il turno scrive: la riga letta deve restare ferma.",
  "Il test del client passa; ora controllo la stessa cosa nella chat fluttuante.",
  "Questo gruppo di comandi fallisce una volta, poi il secondo tentativo va a buon fine.",
  "Confronto con t3code e synara: entrambi caricano per turni interi, nessuno taglia un turno a metà.",
  "Rileggo il diff finale prima di chiudere.",
];
const paragraph = () =>
  Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(SENTENCES)).join(" ");

class Writer {
  events: Event[] = [];
  constructor(
    readonly conversation: Conversation,
    public at: number,
  ) {}
  tick(ms = 400 + random() * 4000) {
    this.at += Math.round(ms);
    return this.at;
  }
  item(
    runId: string,
    turnId: string,
    kind: Item["kind"],
    title: string,
    text: string,
    extra: Partial<Item> = {},
    status: "completed" | "failed" | "interrupted" | null = "completed",
  ) {
    const id = uuid();
    const createdAt = this.tick();
    this.events.push({
      type: "item.start",
      item: {
        id,
        conversationId: this.conversation.id,
        runId,
        turnId,
        kind,
        title,
        text,
        provider: "demo",
        status: "running",
        createdAt,
        ...extra,
      } as Item,
    } as Event);
    if (status) this.close(id, status);
    return id;
  }
  close(id: string, status: "completed" | "failed" | "interrupted" = "completed") {
    this.events.push({
      type: "item.complete",
      conversationId: this.conversation.id,
      itemId: id,
      status,
    } as Event);
  }
  tool(runId: string, turnId: string, extra: Partial<Item> = {}) {
    const kind = pick(["read", "read", "command", "command", "search", "edit"]);
    const file = pick(FILES);
    const failed = kind === "command" && random() < 0.08;
    if (kind === "read")
      return this.item(runId, turnId, "tool", "Read", "", {
        activity: { kind: "file.read", files: [{ path: file }] },
        ...extra,
      });
    if (kind === "search")
      return this.item(runId, turnId, "tool", "Grep", "", {
        activity: { kind: "search", queries: [pick(["useVirtualizer", "older()", "followTail", "laneBlocks"])] },
        ...extra,
      });
    if (kind === "edit")
      return this.item(runId, turnId, "tool", "Edit", "", {
        activity: { kind: "file.change", files: [{ path: file }] },
        ...extra,
      });
    const command = pick([
      `rg -n "window" ${file}`,
      "pnpm vitest run packages/client",
      `sed -n 1,120p ${file}`,
      "pnpm typecheck",
      "git status --short",
    ]);
    const output = Array.from({ length: 4 + Math.floor(random() * 30) }, (_, i) => `${i + 1}: ${pick(SENTENCES)}`).join("\n");
    return this.item(
      runId,
      turnId,
      "tool",
      "Bash",
      failed ? `${output}\nError: exit code 1` : output,
      { activity: { kind: "command", command }, ...extra },
      failed ? "failed" : "completed",
    );
  }
  /** One turn: the person's message, `records` of work in rounds, the reply. */
  turn(
    prompt: string,
    records: number,
    options: { status?: Turn["status"]; agent?: number; bot?: boolean } = {},
  ) {
    const runId = uuid(),
      turnId = uuid();
    const startedAt = this.tick(60_000 + random() * 3_600_000);
    const turn: Turn = {
      id: turnId,
      conversationId: this.conversation.id,
      runId,
      selection: { provider: "demo", model: "", effort: "", fast: false },
      effectiveModel: null,
      workspace: this.conversation.cwd,
      providerInstanceId: "demo:default",
      sessionBindingId: null,
      sessionGeneration: null,
      status: "running",
      startedAt,
      endedAt: null,
      native: {},
      checkpoint: null,
      legacy: false,
    } as Turn;
    this.events.push({ type: "turn.started", conversationId: this.conversation.id, turn } as Event);
    this.item(runId, turnId, "user", "You", prompt);
    let written = 0,
      round = 0;
    const status = options.status ?? "completed";
    while (written < records) {
      round++;
      const messageId = `msg-${runId}-${round}`;
      this.item(runId, turnId, "assistant", "", paragraph(), {
        native: { messageId },
        responsePhase: "commentary",
      } as Partial<Item>);
      written++;
      const tools = options.bot ? 1 : 1 + Math.floor(random() * 5);
      for (let k = 0; k < tools && written < records; k++, written++)
        this.tool(runId, turnId);
      if (random() < 0.35 && written < records) {
        this.item(runId, turnId, "reasoning", "Thinking", random() < 0.5 ? "" : paragraph());
        written++;
      }
      if (options.agent && round === 3) written += this.agent(runId, turnId, options.agent);
    }
    if (status === "completed")
      this.item(
        runId,
        turnId,
        "assistant",
        "",
        options.bot
          ? paragraph()
          : `Fatto. ${paragraph()}\n\n## Come si comporta\n\n- **Pagine per turni interi:** ${paragraph()}\n- **Finestra ampia:** ${paragraph()}\n\n| Vista | Righe | Esito |\n| --- | ---: | --- |\n| Chat | ${records} | ok |\n| Chat fluttuante | ${records} | ok |\n\n\`\`\`ts\nexport const records = ${records};\n\`\`\``,
        { native: { messageId: `final-${runId}` }, responsePhase: "final" } as Partial<Item>,
      );
    const endedAt = this.tick();
    this.events.push({
      type: "turn.completed",
      conversationId: this.conversation.id,
      turnId,
      status,
      endedAt,
    } as Event);
    return runId;
  }
  /** A subagent: its row in the parent's turn and `records` in its own lane. */
  agent(runId: string, turnId: string, records: number) {
    // The row stays open while the agent works, as a provider reports it.
    const row = this.item(
      runId,
      turnId,
      "tool",
      "Ricerca fixture lunga",
      "",
      { activity: { kind: "agent", tool: "Agent", agentStatus: "running" } },
      null,
    );
    this.events.push({
      type: "item.part",
      conversationId: this.conversation.id,
      itemId: row,
      part: { id: "prompt", kind: "input", format: "text" },
      operation: "append",
      baseRevision: 0,
      revision: 1,
      text: "Ricerca (sola lettura): come caricano le chat lunghe t3code e synara?",
    } as Event);
    const lane = { agent: { id: row, activationId: row, name: "Ricerca fixture lunga" }, parentItemId: row };
    let written = 0,
      round = 0;
    while (written < records) {
      round++;
      this.item(runId, turnId, "assistant", "", paragraph(), {
        ...lane,
        native: { messageId: `lane-${row}-${round}` },
      } as Partial<Item>);
      written++;
      for (let k = 0; k < 1 + Math.floor(random() * 4) && written < records; k++, written++)
        this.tool(runId, turnId, lane as Partial<Item>);
    }
    this.item(runId, turnId, "assistant", "", `## Esito della ricerca\n\n${paragraph()}\n\n1. ${paragraph()}\n2. ${paragraph()}`, {
      ...lane,
      native: { messageId: `lane-final-${row}` },
    } as Partial<Item>);
    this.tick();
    this.events.push({
      type: "item.update",
      conversationId: this.conversation.id,
      itemId: row,
      patch: { activity: { kind: "agent", tool: "Agent", agentStatus: "completed" } },
    } as Event);
    this.close(row);
    return 1;
  }
}

function conversation(id: string, title: string, cwd: string, bot?: Conversation["bot"]): Conversation {
  return {
    id,
    cwd,
    title,
    provider: "demo",
    model: "",
    effort: "",
    fast: false,
    state: "completed",
    runId: null,
    updatedAt: Date.UTC(2026, 8, 20),
    ...(bot ? { bot } : {}),
  } as Conversation;
}

export function writeFixture(dataDir: string, workspace: string) {
  const db = new Database(join(dataDir, "cadrega.sqlite"));
  try {
    const chat = new Writer(
      conversation(uuid(), "Fixture · chat lunga", workspace),
      Date.UTC(2026, 8, 20, 9),
    );
    chat.events.push({ type: "conversation", conversation: chat.conversation } as Event);
    chat.turn("Carica la chat lunga e dimmi dove si rompe la vista.", 12);
    chat.turn("Analizza a fondo come la finestra carica i record.", 420);
    chat.turn("Ok, e la chat fluttuante?", 18);
    chat.turn("Ricerca con un subagente e poi correggi.", 800, { agent: 320 });
    chat.turn("Rilancia i test.", 60, { status: "failed" });
    chat.turn("Riassumi in una tabella.", 8);
    chat.turn("Rifai la verifica completa.", 300);
    chat.turn("Fermati pure.", 40, { status: "interrupted" });
    chat.turn("Ultimo giro: controlla tutto e chiudi.", 250);
    const bot = new Writer(
      conversation(uuid(), "Fixture · Bot", workspace, {
        name: "Fixture",
        label: "",
        description: "",
        shape: "hexagone",
        color: "rouge",
        display: "messages",
      } as Conversation["bot"]),
      Date.UTC(2026, 8, 16, 9),
    );
    bot.events.push({ type: "conversation", conversation: bot.conversation } as Event);
    for (let i = 0; i < 48; i++) {
      if (i % 4 === 0) bot.tick(86_400_000 / 2);
      bot.turn(`Messaggio ${i + 1}: ${pick(SENTENCES)}`, 3 + Math.floor(random() * 6), { bot: true });
    }
    for (const w of [chat, bot]) {
      w.events.push({
        type: "conversation",
        conversation: { ...w.conversation, updatedAt: w.at },
      } as Event);
      // The journal takes events in batches, as the core writes them.
      for (let i = 0; i < w.events.length; i += 500) db.append(w.events.slice(i, i + 500));
    }
    return {
      chat: chat.conversation.id,
      bot: bot.conversation.id,
      records: chat.events.length + bot.events.length,
    };
  } finally {
    db.close();
  }
}
