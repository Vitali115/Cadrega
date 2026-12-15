// The timeline corpus (docs/shell.md, "The timeline: the corpus and the judge"): chats that
// cover what the timeline draws, written as the core keeps them. Every row comes from the
// core's own Database, through TurnEmitter and the Claude and Codex normalizers fed the
// messages those providers send, so its shape is a real provider's. Nothing reaches a model.
//
// Deterministic: ids come from a counter, every time from a clock this file moves, so the
// same corpus is written on every run and a reference taken today matches one taken later.
// The renderer's clock is frozen at NOW by the reference script; times are written against it.
import { execFileSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { Attachment, ChatReference, Conversation, Event, Item, Provider, Questionnaire, TranscriptView, TurnFailure } from "@cadrega/contracts";
import { canvasArtifactSchema, normalizeCanvasConfig } from "@cadrega/contracts";
import { Database } from "../../../packages/persistence/src/database";
import { TurnEmitter, type ProviderContext } from "../../../packages/providers/src/types";
import { ClaudeNormalizer } from "../../../packages/providers/src/claude-normalizer";
import { CodexNormalizer } from "../../../packages/providers/src/codex-normalizer";

/** The moment the corpus is seen: Monday 2 November 2026, 14:30 in Rome. */
export const NOW = Date.UTC(2026, 10, 2, 13, 30, 0);
export const TIME_ZONE = "Europe/Rome";
export const LOCALE = "it-IT";
const MINUTE = 60_000,
  HOUR = 60 * MINUTE,
  DAY = 24 * HOUR;

// ── Time and identity under this file's control ──
let clock = NOW - 7 * DAY;
Date.now = () => clock;
let counter = 0;
const uuid = () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;
{
  const crypto = createRequire(import.meta.url)("node:crypto");
  crypto.randomUUID = uuid;
  syncBuiltinESMExports();
  Object.defineProperty(globalThis.crypto, "randomUUID", { value: uuid, configurable: true });
}
const at = (time: number) => (clock = time);
const wait = (ms: number) => (clock += ms);

const HERE = dirname(fileURLToPath(import.meta.url));
/** The corpus's files, next to this one (the bundle lives elsewhere: the runner says where). */
let source = HERE;
const read = (name: string) => readFileSync(join(source, name), "utf8");

// ── Pictures for the attachments, made here: no binary file in the repository ──
function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) raw.set(paint(x, y), row + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
/** A window's screenshot, more or less: a bar, a sidebar, rows. */
const screenshot = (w: number, h: number) =>
  png(w, h, (x, y) => {
    if (y < h * 0.06) return [38, 38, 42];
    if (x < w * 0.2) return y % 48 < 30 && y > h * 0.1 ? [52, 52, 58] : [28, 28, 31];
    const row = Math.floor((y - h * 0.1) / 64);
    if (y > h * 0.1 && (y - h * 0.1) % 64 < 40 && x > w * 0.25 && x < w * (0.6 + (row % 3) * 0.1)) return [70 + row * 9, 90, 130];
    return [18, 18, 20];
  });
const gradient = (w: number, h: number, hue: number) =>
  png(w, h, (x, y) => {
    const t = (x / w + y / h) / 2;
    const r = Math.round(127 + 127 * Math.sin(hue + t * 3)),
      g = Math.round(127 + 127 * Math.sin(hue + 2 + t * 3)),
      b = Math.round(127 + 127 * Math.sin(hue + 4 + t * 3));
    const ring = Math.hypot(x - w / 2, y - h / 2) % 80 < 6;
    return ring ? [250, 250, 250] : [r, g, b];
  });
const icon = (s: number) => png(s, s, (x, y) => (Math.hypot(x - s / 2 + 0.5, y - s / 2 + 0.5) < s * 0.38 ? [217, 119, 87] : [255, 255, 255]));
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 58>>stream
BT /F1 24 Tf 72 760 Td (Timeline nativo, specifica) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;

/** An attachment as the core's AttachmentStore keeps it: attachments/<id>/.metadata.json and content/<name>. */
function attach(dataDir: string, name: string, type: string, bytes: Buffer | string): Attachment {
  const id = `a77ac400-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;
  const dir = join(dataDir, "attachments", id);
  mkdirSync(join(dir, "content"), { recursive: true });
  const data = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
  writeFileSync(join(dir, "content", name), data);
  const attachment: Attachment = { id, name, size: data.length, type };
  writeFileSync(join(dir, ".metadata.json"), JSON.stringify(attachment));
  return attachment;
}

// ── Chats and turns, as the engine writes them ──
const CWD = "/Users/corpus/Progetti/cadrega";
type Ending = "completed" | "failed" | "interrupted" | "running";
interface UserInput {
  text: string;
  attachments?: Attachment[];
  chats?: ChatReference[];
  questionnaire?: Questionnaire;
}

class Chat {
  constructor(
    readonly db: Database,
    public conversation: Conversation,
  ) {
    this.put({});
  }
  put(patch: Partial<Conversation>) {
    this.conversation = { ...this.conversation, ...patch };
    this.db.append([{ type: "conversation", conversation: this.conversation }]);
  }
  /** One turn: its message, what the provider sent (`body`), and how it ended. */
  turn(start: number, user: UserInput | null, body: (t: Step) => void, end: Ending = "completed", failure?: { error: string; failure?: TurnFailure }, keepAgents = false) {
    at(start);
    const c = this.conversation,
      runId = uuid(),
      turnId = uuid(),
      provider = c.provider;
    const instance = c.providerInstanceId ?? `${provider}:default`;
    this.db.append([
      {
        type: "turn.started",
        conversationId: c.id,
        context: { turnId, runId },
        turn: {
          id: turnId,
          conversationId: c.id,
          runId,
          selection: { provider, providerInstanceId: instance, model: c.model, effort: c.effort ?? "", fast: false },
          effectiveModel: null,
          workspace: c.cwd,
          providerInstanceId: instance,
          sessionBindingId: null,
          sessionGeneration: null,
          status: "running",
          startedAt: clock,
          endedAt: null,
          native: {},
          checkpoint: null,
          legacy: false,
        },
      } as Event,
    ]);
    this.put({ runId, state: "running", canSteer: false, runningProvider: provider, runningProviderInstanceId: instance, resume: undefined, updatedAt: clock });
    if (user)
      this.db.append([
        {
          type: "item.start",
          item: {
            id: uuid(),
            conversationId: c.id,
            runId,
            turnId,
            kind: "user",
            title: "You",
            text: user.text,
            status: "completed",
            provider,
            createdAt: clock,
            ...(user.attachments?.length ? { attachments: user.attachments } : {}),
            ...(user.chats?.length ? { chats: user.chats } : {}),
            ...(user.questionnaire ? { questionnaire: user.questionnaire } : {}),
          },
        } as Event,
      ]);
    const db = this.db;
    const context = {
      conversationId: c.id,
      runId,
      turnId,
      provider,
      cwd: c.cwd,
      model: c.model,
      text: user?.text ?? "",
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      approve: async () => ({ allow: false }),
      emit: (event: Event) => {
        if (event.type === "item.start" && event.item.createdAt === undefined) event = { ...event, item: { ...event.item, createdAt: clock } };
        db.append([event]);
      },
    } as unknown as ProviderContext;
    const e = new TurnEmitter(context);
    wait(1200);
    body(new Step(e));
    if (end === "running") return { runId, turnId };
    wait(800);
    if (end === "failed")
      context.emit({
        type: "item.start",
        item: { id: uuid(), conversationId: c.id, runId, kind: "notice", title: failure?.failure ? "Provider busy" : "Turn failed", text: failure?.error ?? "The turn failed.", status: "failed", provider, ...(failure?.failure ? { failure: failure.failure } : {}) } as Omit<Item, "order" | "seq" | "length">,
      });
    // An agent the session keeps at work past the turn stays running (`keepAlive`).
    e.seal(end, keepAgents ? () => true : undefined);
    this.db.append([{ type: "turn.completed", conversationId: c.id, turnId, status: end, endedAt: clock, ...(failure?.failure ? { failure: failure.failure } : {}) } as Event]);
    this.put({
      state: end,
      runId: null,
      canSteer: false,
      runningProvider: undefined,
      runningProviderInstanceId: undefined,
      turnEndedAt: clock,
      readAt: clock + MINUTE,
      updatedAt: clock,
      ...(end !== "completed" ? { resume: { turnId, provider } } : {}),
    });
    return { runId, turnId };
  }
}

type ToolResult = { content: unknown; error?: boolean; result?: Record<string, unknown> };
/** What one turn's provider sends: Claude's messages, or Codex's notifications. */
class Step {
  readonly claude: ClaudeNormalizer;
  readonly codex: CodexNormalizer;
  private message = 0;
  constructor(readonly e: TurnEmitter) {
    this.claude = new ClaudeNormalizer(e);
    this.codex = new CodexNormalizer(e);
    this.codex.setRoot("thread-root");
  }
  wait(ms: number) {
    wait(ms);
    return this;
  }
  // Claude: one assistant message per block, as the SDK snapshots them.
  assistant(blocks: unknown[], parent?: string) {
    this.claude.accept({ type: "assistant", uuid: uuid(), parent_tool_use_id: parent ?? null, message: { id: `msg_${(++this.message).toString().padStart(4, "0")}${this.e.items.size}`, content: blocks } });
  }
  think(text: string, ms = 2400, parent?: string) {
    this.assistant([{ type: "thinking", thinking: text, signature: "sig" }], parent);
    return this.wait(ms);
  }
  say(text: string, ms = 1500, parent?: string) {
    this.assistant([{ type: "text", text }], parent);
    return this.wait(ms);
  }
  use(name: string, input: Record<string, unknown>, parent?: string) {
    const id = `toolu_${uuid().slice(-12)}`;
    this.assistant([{ type: "tool_use", id, name, input }], parent);
    return id;
  }
  result(id: string, r: ToolResult, parent?: string) {
    this.claude.accept({
      type: "user",
      uuid: uuid(),
      parent_tool_use_id: parent ?? null,
      message: { content: [{ type: "tool_result", tool_use_id: id, content: r.content, is_error: !!r.error }] },
      ...(r.result ? { tool_use_result: r.result } : {}),
    });
  }
  tool(name: string, input: Record<string, unknown>, r: ToolResult, ms = 1800, parent?: string) {
    const id = this.use(name, input, parent);
    this.wait(ms);
    this.result(id, r, parent);
    this.wait(300);
    return id;
  }
  bash(command: string, stdout: string, opts: { error?: boolean; stderr?: string; ms?: number; parent?: string; description?: string } = {}) {
    return this.tool(
      "Bash",
      { command, ...(opts.description ? { description: opts.description } : {}) },
      { content: opts.error ? `Exit code 1\n${opts.stderr ?? ""}${stdout}` : stdout, error: opts.error, result: { stdout, stderr: opts.stderr ?? "", interrupted: false, isImage: false } },
      opts.ms ?? 4200,
      opts.parent,
    );
  }
  readFile(path: string, lines: string[], parent?: string) {
    const content = lines.map((l, i) => `${String(i + 1).padStart(6)}\t${l}`).join("\n");
    return this.tool("Read", { file_path: `${CWD}/${path}` }, { content, result: { type: "text", file: { filePath: `${CWD}/${path}`, content: lines.join("\n"), numLines: lines.length, startLine: 1, totalLines: lines.length } } }, 700, parent);
  }
  edit(path: string, before: string[], after: string[], line = 40, parent?: string) {
    const id = this.use("Edit", { file_path: `${CWD}/${path}`, old_string: before.join("\n"), new_string: after.join("\n") }, parent);
    return { id, finish: () => this.finishEdit(id, path, before, after, line, parent) };
  }
  finishEdit(id: string, path: string, before: string[], after: string[], line: number, parent?: string) {
    this.wait(900);
    this.result(
      id,
      {
        content: `The file ${CWD}/${path} has been updated.`,
        result: {
          filePath: `${CWD}/${path}`,
          oldString: before.join("\n"),
          newString: after.join("\n"),
          originalFile: "",
          structuredPatch: [{ oldStart: line, oldLines: before.length + 2, newStart: line, newLines: after.length + 2, lines: ["   const rows: TranscriptRow[] = [];", ...before.map((l) => `-${l}`), ...after.map((l) => `+${l}`), "   return rows;"] }],
          userModified: false,
          replaceAll: false,
        },
      },
      parent,
    );
    this.wait(300);
  }
  /** A permission asked for a tool and answered: a receipt bound to it by its native id. */
  approval(toolId: string, title: string, decision: "allowed" | "denied", input: Record<string, unknown>) {
    const key = `approval:${toolId}`;
    this.e.start(key, "tool", title, "", { itemId: toolId }, { activity: { kind: "approval", decision, requestId: uuid() } });
    this.e.snapshot(key, { id: "input", kind: "input", format: "json" }, JSON.stringify(input, null, 2));
    this.e.complete(key);
    this.wait(2600);
  }
  // Codex: app-server notifications, root thread unless said.
  item(item: Record<string, unknown>, done: boolean, thread = "thread-root") {
    this.codex.accept({ method: done ? "item/completed" : "item/started", params: { threadId: thread, turnId: `turn-${thread}`, item } });
  }
  codexItem(item: Record<string, unknown>, ms = 1500, thread = "thread-root") {
    this.item({ ...item, status: "inProgress" }, false, thread);
    this.wait(ms);
    this.item({ ...item, status: item.status ?? "completed" }, true, thread);
    this.wait(250);
  }
  notify(method: string, params: Record<string, unknown>) {
    this.codex.accept({ method, params });
  }
}

const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i));
const TRANSCRIPT_TS = [
  'import { transcriptRows } from "../../../packages/client/src/work-log";',
  'import { WorkLog } from "./WorkLog";',
  "",
  "export function Transcript({ client, conversation }: Props) {",
  "  const rows = useMemo(() => transcriptRows(items, turns), [items, turns]);",
  "  const virtual = useVirtualizer({ count: rows.length, estimateSize: () => 120 });",
  "  return <div className=\"chat-scroll\">{virtual.getVirtualItems().map(render)}</div>;",
  "}",
];

/** One chat's renders: the transcript views worth drawing it in. */
export interface CorpusChat {
  id: string;
  title: string;
  covers: string;
  views: TranscriptView[];
}
const ALL_VIEWS: TranscriptView[] = ["compact", "reasoning", "detailed"];
/** Chats with no work look alike in every view: they are drawn in the live look's default, Ragionamento. */
const DEFAULT_VIEW: TranscriptView[] = ["reasoning"];

function conversation(id: string, title: string, provider: Provider, created: number, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    cwd: CWD,
    provider,
    providerInstanceId: `${provider}:default`,
    model: provider === "codex" ? "gpt-5.5" : "opus",
    effort: provider === "codex" ? "high" : "",
    fast: false,
    state: "idle",
    runId: null,
    createdAt: created,
    updatedAt: created,
    readAt: created,
    ...extra,
  } as Conversation;
}

/** Writes the corpus into `dataDir` (a core's data folder) and says what it holds. */
export function writeCorpus(dataDir: string, sourceDir = HERE): { now: number; timeZone: string; locale: string; chats: CorpusChat[] } {
  source = sourceDir;
  mkdirSync(join(dataDir, "styles"), { recursive: true });
  writeFileSync(join(dataDir, "appearance.json"), read("look/appearance.json"));
  writeFileSync(join(dataDir, "styles", "active.json"), read("look/styles/active.json"));
  writeFileSync(join(dataDir, "sidebar.json"), JSON.stringify({ pinned: [], projectOrder: [], collapsed: [], archived: [], bots: "rail", pinnedProjects: [], hiddenProjects: [], view: { groupBy: "status" } }));
  const db = new Database(join(dataDir, "cadrega.sqlite"));
  const chats: CorpusChat[] = [];
  const chat = (id: string, title: string, covers: string, views: TranscriptView[], provider: Provider, created: number, extra: Partial<Conversation> = {}) => {
    at(created);
    chats.push({ id, title, covers, views });
    return new Chat(db, conversation(id, title, provider, created, extra));
  };
  try {
    prose(chat);
    markdown(chat);
    text(chat);
    attachments(chat, dataDir);
    work(chat);
    plans(chat);
    agents(chat);
    codex(chat);
    streaming(chat);
    bot(chat);
    // Added last, so every earlier chat keeps its ids (the counter): the work log's round two.
    diffs(chat, dataDir);
    waiting(chat);
    // The native list's islands (stage 6.4b): a page an agent showed.
    widgets(chat, dataDir);
    // A command of many lines in a record's line (2026-11-03).
    heredoc(chat);
  } finally {
    db.close();
  }
  return { now: NOW, timeZone: TIME_ZONE, locale: LOCALE, chats };
}
type ChatMaker = (id: string, title: string, covers: string, views: TranscriptView[], provider: Provider, created: number, extra?: Partial<Conversation>) => Chat;

function prose(chat: ChatMaker) {
  const c = chat("corpus-prosa", "Prosa semplice", "plain prose: short and long paragraphs, a one-line answer, turns with no work", DEFAULT_VIEW, "claude", NOW - 3 * HOUR - 5 * MINUTE);
  c.turn(NOW - 3 * HOUR, { text: "Mi spieghi in due parole come nasce una riga del timeline?" }, (t) => {
    t.say(
      "Ogni messaggio che scrivi apre una riga. Tutto quello che l'agente fa dopo, fino al tuo messaggio successivo, finisce in un'altra riga sola: il registro del lavoro e, in fondo, la risposta.\n\nCosì una conversazione lunga resta una lista corta di righe alte, che il timeline misura e disegna solo quando entrano nella finestra.",
    );
  });
  c.turn(
    NOW - 2 * HOUR - 50 * MINUTE,
    { text: "E quando la risposta è molto lunga?\nIntendo: cosa succede se il testo supera l'altezza della finestra mentre l'agente sta ancora scrivendo?\nLa vista lo segue o resta dove stavo leggendo?" },
    (t) => {
      t.say(
        [
          "Dipende da dove sei. Se sei in fondo, la vista segue il testo mentre arriva: scivola verso il basso al ritmo dello stream, senza saltare di una riga intera ogni volta che arriva un pezzo nuovo. Il movimento è calcolato fotogramma per fotogramma, così anche su uno schermo a centoventi hertz il testo sale in modo continuo.",
          "Se invece hai fatto scorrere la vista verso l'alto per rileggere qualcosa, il timeline smette di seguirti. Quello che stai leggendo resta fermo, anche se sotto la risposta continua a crescere e le righe sopra cambiano altezza. Per tornare in fondo c'è il pulsante con la freccia, che compare appena ti allontani dalla fine.",
          "Le righe che non sono nella finestra non esistono davvero nella pagina: il timeline conosce solo la loro altezza stimata, e la corregge quando le misura. Per questo una chat di migliaia di messaggi si apre in pochi millisecondi.",
          "Infine, quando il turno finisce, il registro del lavoro si chiude sotto il suo orologio e resta solo la risposta: è l'ultimo movimento della riga, e anche quello avviene senza spostare quello che stai leggendo.",
        ].join("\n\n"),
      );
    },
  );
  c.turn(NOW - 21 * MINUTE, { text: "Grazie!" }, (t) => {
    t.say("Prego!");
  });
}

function markdown(chat: ChatMaker) {
  const c = chat("corpus-markdown", "Markdown lungo", "long Markdown: every heading level, nested lists, task lists, aligned tables, quotes, code fences in six languages, inline code, links, autolinks, escaped HTML, hard and soft breaks, a footnote, a rule; then a fence left open", DEFAULT_VIEW, "claude", NOW - HOUR - 5 * MINUTE);
  c.turn(NOW - HOUR, { text: "Scrivimi una risposta che usi tutto il Markdown possibile, per provare il renderer." }, (t) => {
    t.think("Devo coprire ogni forma: titoli da uno a sei, elenchi annidati, tabelle allineate, citazioni, codice in più linguaggi.", 3100);
    t.say(read("markdown.md"));
  });
  c.turn(NOW - 40 * MINUTE, { text: "E un blocco di codice lasciato aperto?" }, (t) => {
    t.say('Eccolo, senza la chiusura:\n\n```ts\nexport function aperto() {\n  return "il blocco non si chiude";\n}\n\nE questo testo resta dentro il blocco, fino alla fine del messaggio.');
  });
}

function text(chat: ChatMaker) {
  const c = chat("corpus-testo", "Testo al limite", "text stress: emoji and ZWJ sequences, CJK, Arabic and Hebrew with bidi, combining marks, Devanagari and Thai, very long words and URLs, long inline code, special spaces, tabs; in user bubbles and answers", DEFAULT_VIEW, "claude", NOW - 50 * MINUTE);
  c.turn(NOW - 45 * MINUTE, { text: "Prova questi: 👩‍💻 🇮🇹 👍🏽 中文 日本語 한국어 مرحبا שלום नमस्ते สวัสดี é ạ̷̈ — e dimmi se qualcosa si rompe." }, (t) => {
    t.say(read("testo.md"));
  });
  c.turn(NOW - 30 * MINUTE, { text: "https://example.com/una/strada/molto/lunga/che/non/ha/spazi/e/deve/andare/a/capo/da/qualche/parte?parametro=valore&altro=ancora\nDonaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft\nمرحبا بالعالم שלום עולם 中文的段落没有空格换行可以发生在任何两个字之间" }, (t) => {
    t.say("Anche nel tuo messaggio: l'indirizzo e la parola lunga vanno a capo dentro la bolla, e il testo da destra a sinistra resta nel suo verso.");
  });
}

function attachments(chat: ChatMaker, dataDir: string) {
  const c = chat("corpus-allegati", "Messaggi con allegati", "user messages with attachments: one wide image, three images of different shapes with no text, files (PDF, text, zip) with a long message that clamps, a chat attached to a message", DEFAULT_VIEW, "claude", NOW - 2 * HOUR);
  const shot = attach(dataDir, "Schermata 2026-11-02 alle 12.04.31.png", "image/png", screenshot(1600, 900));
  const square = attach(dataDir, "palette.png", "image/png", gradient(800, 800, 0.4));
  const tall = attach(dataDir, "telefono.png", "image/png", gradient(600, 1200, 2.1));
  const small = attach(dataDir, "icona.png", "image/png", icon(64));
  const pdf = attach(dataDir, "Specifica timeline nativo.pdf", "application/pdf", PDF);
  const txt = attach(dataDir, "report.txt", "text/plain", lines(40, (i) => `riga ${i + 1}: misura del timeline a 760 px`).join("\n"));
  const zip = attach(dataDir, "fixture-timeline.zip", "application/zip", Buffer.from("PK\u0005\u0006" + "\u0000".repeat(18), "latin1"));
  c.turn(NOW - 115 * MINUTE, { text: "Guarda questa schermata: le righe del registro sono più alte del solito?", attachments: [shot] }, (t) => {
    t.say("Sì: la seconda e la terza riga hanno quattro pixel in più. Succede quando il titolo del gruppo va a capo.");
  });
  c.turn(NOW - 100 * MINUTE, { text: "", attachments: [square, tall, small] }, (t) => {
    t.say("Tre immagini: un quadrato, una verticale e un'icona piccola. Le anteprime le mostrano tutte alla stessa altezza.");
  });
  const long = lines(14, (i) =>
    i % 4 === 3
      ? ""
      : `Punto ${i + 1}: il messaggio è lungo apposta, perché il timeline taglia i messaggi lunghi dietro una sfumatura e li apre solo quando li modifichi. Questa è la riga ${i + 1} di quattordici.`,
  ).join("\n");
  c.turn(NOW - 80 * MINUTE, { text: long, attachments: [pdf, txt, zip] }, (t) => {
    t.say("Ho letto la specifica, il report e l'archivio. Il messaggio lungo resta tagliato nel timeline: si apre intero se lo modifichi.");
  });
  c.turn(NOW - 60 * MINUTE, { text: "Riprendi da quello che abbiamo detto in questa chat.", chats: [{ id: "corpus-prosa", title: "Prosa semplice" }] }, (t) => {
    t.say("Ho letto la chat allegata: parlava di come nasce una riga del timeline.");
  });
}

function work(chat: ChatMaker) {
  const c = chat("corpus-lavoro", "Registro di lavoro", "the work log: thinking, commentary, groups of reads and searches, commands with output (passing and failing), file edits with diff counts, a new file, an approval allowed and one denied, web search, an MCP tool, a to-do list, a final answer; a failed turn with its notice; an interrupted turn", ALL_VIEWS, "claude", NOW - 2 * HOUR - 10 * MINUTE);
  c.turn(NOW - 2 * HOUR, { text: "Il test del timeline fallisce dopo l'ultima modifica. Trova perché e correggilo." }, (t) => {
    t.think(
      "Il test che fallisce è probabilmente quello delle righe: l'ultima modifica ha toccato transcriptRows. Prima leggo il test e la funzione, poi lancio la suite per vedere l'errore esatto. Se il problema è nell'ordine delle righe, la correzione è in work-log.ts; se è nella misura, in Transcript.tsx. Controllo anche che nessun altro chiamante dipenda dal vecchio comportamento, cercando gli usi della funzione in tutto il repository.",
      4200,
    );
    t.say("Parto dai test del client e dalla funzione che costruisce le righe.");
    t.tool("Grep", { pattern: "transcriptRows", path: CWD, output_mode: "files_with_matches" }, { content: "Found 3 files\npackages/client/src/work-log.ts\npackages/client/src/work-log.test.ts\napps/renderer/src/Transcript.tsx", result: { mode: "files_with_matches", numFiles: 3, filenames: ["packages/client/src/work-log.ts", "packages/client/src/work-log.test.ts", "apps/renderer/src/Transcript.tsx"] } }, 600);
    t.readFile("packages/client/src/work-log.ts", lines(24, (i) => `// work-log.ts riga ${i + 1}`));
    t.readFile("packages/client/src/work-log.test.ts", lines(18, (i) => `it("righe ${i + 1}", () => expect(rows).toHaveLength(${i + 2}));`));
    t.readFile("apps/renderer/src/Transcript.tsx", TRANSCRIPT_TS);
    t.tool("Glob", { pattern: "**/*.test.ts", path: `${CWD}/packages/client` }, { content: "packages/client/src/work-log.test.ts\npackages/client/src/replica.test.ts\npackages/client/src/transcript-view.test.ts" }, 400);
    t.bash(
      "pnpm vitest run packages/client/src/work-log.test.ts",
      " RUN  v4.0.8 /Users/corpus/Progetti/cadrega\n\n ❯ packages/client/src/work-log.test.ts (48 tests | 1 failed) 212ms\n   × transcriptRows > keeps a steer in its own segment 14ms\n     → expected [ 'user', 'work', 'user' ] to deeply equal [ 'user', 'work', 'user', 'work' ]\n\n Test Files  1 failed (1)\n      Tests  1 failed | 47 passed (48)\n",
      { error: true, description: "Esegue i test delle righe", ms: 6100 },
    );
    t.think("La riga dopo lo steer manca: il segmento non viene chiuso quando arriva un messaggio a metà turno.", 1900);
    const edit = t.edit("packages/client/src/work-log.ts", ["    if (item.runId === runId) segment.push(item);", "    else flush(item);"], ["    const midRun = item.runId === runId || seenRuns.has(item.runId);", "    flush(item);", "    if (midRun) segmentAnchor = `:input:${item.id}`;", "    rows.push({ type: \"user\", id: item.id });"], 526);
    t.approval(edit.id, "Edit", "allowed", { file_path: `${CWD}/packages/client/src/work-log.ts` });
    edit.finish();
    t.tool("Write", { file_path: `${CWD}/packages/client/src/work-log.steer.test.ts`, content: "import { it } from \"vitest\";\n" }, { content: `File created successfully at: ${CWD}/packages/client/src/work-log.steer.test.ts`, result: { type: "create", filePath: `${CWD}/packages/client/src/work-log.steer.test.ts`, content: lines(12, (i) => `// test ${i}`).join("\n") + "\n", structuredPatch: [], originalFile: null } }, 800);
    t.bash("pnpm vitest run packages/client", " ✓ packages/client/src/work-log.test.ts (48 tests) 198ms\n ✓ packages/client/src/work-log.steer.test.ts (3 tests) 12ms\n ✓ packages/client/src/replica.test.ts (31 tests) 88ms\n\n Test Files  3 passed (3)\n      Tests  82 passed (82)\n   Duration  1.94s\n", { description: "Esegue tutta la suite del client", ms: 5200 });
    t.tool("WebSearch", { query: "tanstack virtual measureElement scroll adjustment" }, { content: 'Web search results for query: "tanstack virtual measureElement scroll adjustment"\n\nLinks: [{"title":"Virtualizer | TanStack Virtual Docs","url":"https://tanstack.com/virtual/latest/docs/api/virtualizer"}]\n\nshouldAdjustScrollPositionOnItemSizeChange decides whether a measured size change moves the scroll offset.' }, 2400);
    t.tool("mcp__cadrega_browser__browser", { action: "screenshot", url: "http://127.0.0.1:5173/?surface=chat" }, { content: [{ type: "text", text: "Screenshot taken: 1450×950, the timeline shows 12 rows." }] }, 1600);
    t.tool("TodoWrite", { todos: [{ content: "Trovare il test che fallisce", status: "completed", activeForm: "Cerco il test che fallisce" }, { content: "Correggere la chiusura del segmento", status: "completed", activeForm: "Correggo la chiusura del segmento" }, { content: "Aggiungere un test per lo steer", status: "completed", activeForm: "Aggiungo un test per lo steer" }, { content: "Controllare il timeline nella pagina", status: "completed", activeForm: "Controllo il timeline nella pagina" }] }, { content: "Todos have been modified successfully." }, 400);
    t.say(
      "Corretto. Il segmento non si chiudeva quando arrivava un messaggio a metà turno, così la riga di lavoro dopo lo steer finiva dentro quella prima.\n\n| File | Modifica |\n| --- | --- |\n| `packages/client/src/work-log.ts` | chiude il segmento e gli dà un'ancora propria |\n| `packages/client/src/work-log.steer.test.ts` | tre test nuovi per gli steer |\n\n- La suite del client passa: **82 test**.\n- Nella pagina il timeline mostra le righe nell'ordine giusto.",
    );
  });
  c.turn(
    NOW - HOUR,
    { text: "Ora esegui la migrazione dei vecchi journal." },
    (t) => {
      t.say("Avvio la migrazione sui journal di prova.");
      t.bash("node scripts/migrate-journals.mjs --dry-run", "Lettura di 1.284 journal…\n  412 da aggiornare\n  872 già alla versione 2\n", { ms: 9000 });
      t.wait(12000);
    },
    "failed",
    { error: "API Error: 529 Overloaded. The provider is temporarily overloaded; try again in a few minutes.", failure: { class: "rate_limit", message: "Overloaded", code: "overloaded_error", evidence: "structured", retryable: true, resetAt: NOW + 25 * MINUTE } },
  );
  c.turn(
    NOW - 30 * MINUTE,
    { text: "Riprova, ma fermati prima di scrivere qualsiasi file." },
    (t) => {
      t.think("Devo solo leggere e preparare la migrazione, senza scrivere.", 1500);
      t.readFile("scripts/migrate-journals.mjs", lines(10, (i) => `// migrazione, passo ${i + 1}`));
      const write = t.use("Write", { file_path: `${CWD}/data/journal-v2.json`, content: "{}" });
      t.approval(write, "Write", "denied", { file_path: `${CWD}/data/journal-v2.json` });
      t.result(write, { content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).", error: true });
      t.wait(400);
      t.use("Bash", { command: "node scripts/migrate-journals.mjs --plan > migration-plan.txt", description: "Prepara il piano della migrazione" });
      t.wait(7000);
    },
    "interrupted",
  );
}

function plans(chat: ChatMaker) {
  const c = chat("corpus-piano", "Piani e domande", "a plan card (ExitPlanMode) with Markdown inside, an answered questionnaire and a skipped one as user rows, a to-do list in progress", ALL_VIEWS, "claude", NOW - 4 * HOUR);
  c.turn(NOW - 3 * HOUR - 40 * MINUTE, { text: "Prepara un piano per portare il timeline in GPUI, senza toccare niente." }, (t) => {
    t.think("Un piano in quattro passi: corpus, giudice, renderer, sostituzione. Leggo la documentazione della shell per non contraddirla.", 2600);
    t.readFile("docs/shell.md", lines(30, (i) => `riga ${i + 1} della documentazione della shell`));
    t.readFile("apps/renderer/src/WorkLog.tsx", lines(30, (i) => `// WorkLog.tsx riga ${i + 1}`));
    t.tool(
      "ExitPlanMode",
      {
        plan: "## Il timeline in GPUI\n\n1. **Corpus.** Chat che coprono ogni riga che il timeline disegna, scritte con lo storage del core.\n2. **Giudice.** Il web disegna ogni chat a tre larghezze; la geometria di ogni blocco e ogni riga di testo diventa un file.\n3. **Renderer.** GPUI disegna le stesse chat e scrive lo stesso file.\n4. **Sostituzione.** Quando il confronto non trova differenze, la colonna della chat smette di essere una pagina web.\n\n> Il primo passo non cambia niente nell'app.",
      },
      { content: "User has approved your plan. You can now start coding." },
      5200,
    );
  });
  const questions = [
    { id: "q1", question: "Quali larghezze devono essere confrontate?", options: ["520, 760 e 1100", "Solo 760", "Ogni 20 px da 480 a 1200"], descriptions: { "520, 760 e 1100": "Una colonna stretta, una media e una larga." } },
    { id: "q2", question: "Il tema chiaro va confrontato?", options: ["Sì", "No"] },
    { id: "q3", question: "Quali viste della trascrizione?", options: ["Compatta", "Ragionamento", "Dettagliata"], multiSelect: true },
  ];
  c.turn(NOW - 3 * HOUR - 20 * MINUTE, { text: "Procedi, ma chiedimi le scelte che contano." }, (t) => {
    t.say("Prima di cominciare mi servono tre risposte.");
  });
  c.turn(NOW - 3 * HOUR, { text: "", questionnaire: { requestId: uuid(), questions, state: "answered", answers: { q1: "520, 760 e 1100", q2: "Sì", q3: ["Compatta", "Ragionamento", "Dettagliata"] } } }, (t) => {
    t.tool("TodoWrite", { todos: [{ content: "Scrivere il corpus", status: "completed", activeForm: "Scrivo il corpus" }, { content: "Disegnare il riferimento web", status: "in_progress", activeForm: "Disegno il riferimento web" }, { content: "Scrivere il confronto", status: "pending", activeForm: "Scrivo il confronto" }] }, { content: "Todos have been modified successfully." }, 500);
    t.say("Tre larghezze, i due temi e le tre viste: comincio dal corpus e dal riferimento web.");
  });
  c.turn(NOW - 2 * HOUR - 30 * MINUTE, { text: "", questionnaire: { requestId: uuid(), questions: [questions[1]!], state: "skipped", skipped: ["q2"] } }, (t) => {
    t.say("Va bene, lascio il tema chiaro com'è e lo decidiamo dopo.");
  });
}

function agents(chat: ChatMaker) {
  const c = chat("corpus-subagenti", "Corsie dei subagenti", "subagents: three started together, their lanes, one finishing with a failure; a later agent stopped by an interrupted turn", ALL_VIEWS, "claude", NOW - 5 * HOUR);
  c.turn(NOW - 4 * HOUR - 30 * MINUTE, { text: "Porta i risvegli nella delega: fai studiare a un agente l'inbox dei Bot, implementa la tabella effects in un worktree e fai rivedere tutto." }, (t) => {
    t.say("Divido il lavoro in tre. Un ricercatore legge come l'inbox dei Bot consegna i messaggi; l'implementazione parte in un worktree suo; la revisione entra appena l'implementazione è pronta.");
    const kids = [
      { name: "Ricercatore", prompt: "Studia come l'inbox dei Bot sveglia una chat.", ok: true },
      { name: "Implementazione", prompt: "Implementa la tabella effects nella transazione del journal.", ok: true },
      { name: "Revisore", prompt: "Rivedi effects e risvegli.", ok: false },
    ].map((k, i) => ({ ...k, task: `task-${i + 1}`, tool: `toolu_agent${i + 1}` }));
    t.assistant(kids.map((k) => ({ type: "tool_use", id: k.tool, name: "Task", input: { description: k.name, prompt: k.prompt, subagent_type: "general-purpose" } })));
    for (const k of kids) t.claude.accept({ type: "system", subtype: "task_started", uuid: uuid(), task_id: k.task, tool_use_id: k.tool, description: k.name, task_type: "local_agent", prompt: k.prompt });
    t.wait(2000);
    for (const k of kids) {
      t.readFile(`packages/core/src/${k.name === "Ricercatore" ? "engine" : "effects"}.ts`, lines(12, (i) => `// ${k.name} legge la riga ${i + 1}`), k.tool);
      t.say(`${k.name}: ho trovato il punto da cambiare.`, 900, k.tool);
    }
    t.wait(30000);
    for (const k of kids) {
      t.claude.accept({ type: "system", subtype: "task_notification", uuid: uuid(), task_id: k.task, tool_use_id: k.tool, status: k.ok ? "completed" : "failed", summary: k.ok ? `${k.name}: lavoro finito.` : `${k.name}: la revisione non è riuscita.`, usage: { duration_ms: 31000 + kids.indexOf(k) * 4000, total_tokens: 18200 + kids.indexOf(k) * 3100 } });
      t.result(k.tool, { content: [{ type: "text", text: k.ok ? `${k.name}: fatto.` : `${k.name}: errore.` }], error: !k.ok });
      t.wait(1500);
    }
    t.say("Ricercatore e Implementazione hanno finito; la revisione non è riuscita e la rilancio nel prossimo turno.");
  });
  c.turn(
    NOW - 50 * MINUTE,
    { text: "Rilancia la revisione." },
    (t) => {
      t.use("Task", { description: "Revisore", prompt: "Rivedi effects e risvegli, di nuovo.", subagent_type: "general-purpose" });
      t.wait(20000);
    },
    "interrupted",
  );
}

function codex(chat: ChatMaker) {
  const c = chat("corpus-codex", "Codex: ragionamento e piano", "Codex's own rows: reasoning summaries, commentary and a final answer, commands, a file change with its diff, a web search, an MCP call, the turn's plan, two agents started together and finished together", ALL_VIEWS, "codex", NOW - 6 * HOUR);
  c.turn(NOW - 5 * HOUR - 30 * MINUTE, { text: "Controlla che lo stream dei pezzi rimpiazzi lo snapshot parziale, e sistema dove non lo fa." }, (t) => {
    t.codexItem({ id: "r1", type: "reasoning", summary: ["**Leggere lo stream**\n\nGuardo come arrivano i pezzi e dove lo snapshot finale li sostituisce."], content: [] }, 2600);
    t.codexItem({ id: "m1", type: "agentMessage", text: "Controllo i file e verifico lo streaming. Le attività restano nell'ordine in cui sono iniziate.", phase: "commentary" }, 600);
    t.notify("turn/plan/updated", { threadId: "thread-root", turnId: "turn-thread-root", explanation: "Tre passi", plan: [{ step: "Leggere gli eventi nativi", status: "completed" }, { step: "Normalizzare i pezzi in streaming", status: "inProgress" }, { step: "Verificare l'attività riaperta", status: "pending" }] });
    t.wait(500);
    t.codexItem({ id: "cmd1", type: "commandExecution", command: "rg -n \"replacePart\" packages/providers/src", cwd: CWD, aggregatedOutput: "packages/providers/src/types.ts:512:  replacePart(key, descriptor, text)\npackages/providers/src/codex-normalizer.ts:540:    this.e.final(key, item.aggregatedOutput);\n", exitCode: 0, durationMs: 140 }, 800);
    t.codexItem({ id: "cmd2", type: "commandExecution", command: "pnpm vitest run packages/providers", cwd: CWD, aggregatedOutput: "✓ Contracts\n✓ Tool streaming\n✓ Unicode snapshots\n50 tests passed\n", exitCode: 0, durationMs: 4250 }, 4300);
    t.codexItem({ id: "fc1", type: "fileChange", changes: [{ path: "packages/providers/src/stream.ts", kind: { type: "update" }, diff: "@@ -10,3 +10,4 @@\n- append(finalText)\n+ replacePart(finalText)\n+ preserveNativeIdentity()\n  return item;" }, { path: "packages/providers/src/stream.test.ts", kind: { type: "add" }, diff: "@@ -0,0 +1,3 @@\n+it(\"replaces the partial revision\", () => {\n+  expect(final).toBe(snapshot);\n+});" }] }, 1200);
    t.codexItem({ id: "ws1", type: "webSearch", query: "codex app-server item/completed aggregatedOutput", action: { type: "search", query: "codex app-server item/completed aggregatedOutput" } }, 2000);
    t.codexItem({ id: "mcp1", type: "mcpToolCall", server: "cadrega_canvas", tool: "canvas_list", arguments: { limit: 5 }, result: { content: [{ type: "text", text: "3 canvases: Timeline, Regia, Corpus" }] } }, 900);
    t.codexItem({ id: "spawn1", type: "collabAgentToolCall", tool: "spawnAgent", agentNickname: "Ispettore", prompt: "Controlla la parità del replay", receiverThreadIds: ["thread-a"] }, 300);
    t.codexItem({ id: "spawn2", type: "collabAgentToolCall", tool: "spawnAgent", agentNickname: "Misuratore", prompt: "Misura i pezzi in streaming", receiverThreadIds: ["thread-b"] }, 300);
    for (const thread of ["thread-a", "thread-b"]) {
      t.codexItem({ id: `${thread}-read`, type: "commandExecution", command: "sed -n 1,80p packages/providers/src/types.ts", cwd: CWD, aggregatedOutput: "export class TurnEmitter {\n", exitCode: 0 }, 700, thread);
      t.codexItem({ id: `${thread}-answer`, type: "agentMessage", text: "Il replay corrisponde all'attività dal vivo.", phase: "final_answer" }, 500, thread);
    }
    t.wait(9000);
    for (const thread of ["thread-a", "thread-b"]) t.notify("turn/completed", { threadId: thread, turn: { id: `turn-${thread}`, status: "completed" } });
    t.wait(600);
    t.notify("turn/plan/updated", { threadId: "thread-root", turnId: "turn-thread-root", explanation: "Tre passi", plan: [{ step: "Leggere gli eventi nativi", status: "completed" }, { step: "Normalizzare i pezzi in streaming", status: "completed" }, { step: "Verificare l'attività riaperta", status: "completed" }] });
    t.codexItem({ id: "r2", type: "reasoning", summary: ["**Chiudere**\n\nLo snapshot finale ora sostituisce il parziale; resta da dirlo."], content: [] }, 1400);
    t.codexItem({ id: "final", type: "agentMessage", text: "Fatto. Lo snapshot finale sostituisce il pezzo parziale invece di aggiungersi in coda:\n\n- `stream.ts` usa `replacePart` e conserva l'identità nativa;\n- un test nuovo lo controlla;\n- i due agenti confermano che il replay corrisponde.", phase: "final_answer" }, 1800);
  });
}

function streaming(chat: ChatMaker) {
  const history = (c: Chat, start: number) =>
    c.turn(start, { text: "Prepara la migrazione del timeline." }, (t) => {
      t.readFile("apps/renderer/src/Transcript.tsx", TRANSCRIPT_TS);
      t.say("Pronto: la migrazione tocca solo il renderer.");
    });
  // 1. Just sent: nothing has come back yet but the thought.
  const one = chat("corpus-flusso-1", "In corsa · appena partito", "a run streaming, frozen 14 s in: the user's message and the live «Thinking»", ALL_VIEWS, "claude", NOW - 30 * MINUTE);
  history(one, NOW - 25 * MINUTE);
  one.turn(NOW - 14_000, { text: "Ora disegna il timeline in GPUI, una riga alla volta." }, (t) => {
    t.claude.accept({ type: "stream_event", uuid: uuid(), parent_tool_use_id: null, event: { type: "message_start", message: { id: "msg_live_1" } } });
    t.claude.accept({ type: "stream_event", uuid: uuid(), parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } });
  }, "running");
  // 2. At work: a command running, a read just done, the to-do list half done.
  const two = chat("corpus-flusso-2", "In corsa · al lavoro", "a run streaming, frozen 1 min 40 s in: commentary, reads done, a to-do list half done, a command still running with its output so far", ALL_VIEWS, "claude", NOW - 40 * MINUTE);
  history(two, NOW - 35 * MINUTE);
  two.turn(NOW - 100_000, { text: "Ora disegna il timeline in GPUI, una riga alla volta." }, (t) => {
    t.think("Comincio dalle righe dei messaggi: sono le più semplici, una bolla a destra.", 3000);
    t.say("Parto dalle bolle dei messaggi, poi il registro.");
    t.tool("TodoWrite", { todos: [{ content: "Bolle dei messaggi", status: "completed", activeForm: "Disegno le bolle" }, { content: "Righe del registro", status: "in_progress", activeForm: "Disegno le righe del registro" }, { content: "Markdown della risposta", status: "pending", activeForm: "Disegno il Markdown" }] }, { content: "Todos have been modified successfully." }, 400);
    t.readFile("apps/renderer/src/WorkLog.tsx", lines(20, (i) => `// WorkLog.tsx riga ${i + 1}`));
    t.readFile("apps/renderer/src/work-log.css", lines(20, (i) => `.work-item { /* ${i + 1} */ }`));
    const id = t.use("Bash", { command: "cargo build --release -p cadrega-shell", description: "Compila la shell" });
    t.claude.accept({ type: "tool_progress", uuid: uuid(), tool_use_id: id, tool_name: "Bash", elapsed_time_seconds: 41, parent_tool_use_id: null });
    t.wait(41_000);
  }, "running");
  // 3. Writing the answer: Markdown half written, a fence still open.
  const three = chat("corpus-flusso-3", "In corsa · scrive la risposta", "a run streaming, frozen 3 min 5 s in: the work done and the answer half written, a list and a code fence still open", ALL_VIEWS, "claude", NOW - 50 * MINUTE);
  history(three, NOW - 45 * MINUTE);
  three.turn(NOW - 185_000, { text: "Ora disegna il timeline in GPUI, una riga alla volta." }, (t) => {
    t.think("Le righe sono pronte; scrivo il riassunto con il codice della riga.", 2000);
    t.readFile("apps/shell/src/timeline/row.rs", lines(16, (i) => `// row.rs riga ${i + 1}`));
    t.bash("cargo test -p cadrega-shell timeline", "running 12 tests\ntest timeline::rows ... ok\ntest timeline::markdown ... ok\n\ntest result: ok. 12 passed; 0 failed\n", { ms: 30000 });
    t.claude.accept({ type: "stream_event", uuid: uuid(), parent_tool_use_id: null, event: { type: "message_start", message: { id: "msg_live_3" } } });
    t.claude.accept({ type: "stream_event", uuid: uuid(), parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    t.claude.accept({ type: "stream_event", uuid: uuid(), parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Le righe del timeline sono disegnate in GPUI.\n\n## Cosa c'è\n\n- le bolle dei messaggi, con gli allegati;\n- il registro del lavoro, chiuso e aperto;\n- il Markdown della risposta, tabelle comprese.\n\nLa riga si costruisce così:\n\n```rust\nfn row(cx: &mut App, item: &Item) -> impl IntoElement {\n    div().flex().gap_2()\n        .child(bubble(item))\n" } } });
    t.wait(1500);
  }, "running");
}

function bot(chat: ChatMaker) {
  const c = chat("corpus-bot", "Nebbia", "a Bot's chat (bubbles, Markdown in the Bot's answers, a day separator, a long message)", DEFAULT_VIEW, "claude", NOW - DAY - 3 * HOUR, {
    bot: { name: "Nebbia", label: "Ricerca e note", description: "Raccoglie note e le riordina.", shape: "cloud", color: "blue", photo: "", display: "messages" },
  });
  c.turn(NOW - DAY - 2 * HOUR, { text: "Ciao Nebbia, mi tieni le note della riunione di domani?" }, (t) => {
    t.say("Certo. Mandamele quando vuoi: le riordino per argomento e ti segno le decisioni.");
  });
  c.turn(NOW - 2 * HOUR, { text: "Ecco le note: corpus del timeline, giudice dei pixel, tabella degli stili. Decidiamo le larghezze e i temi." }, (t) => {
    t.say("Riordinate:\n\n**Decisioni**\n- Larghezze: 520, 760 e 1100 px.\n- Temi: scuro (Fumé) e chiaro.\n\n**Da fare**\n1. Scrivere il corpus.\n2. Disegnare il riferimento web.\n3. Confrontare con il nativo.");
  });
  c.turn(NOW - 25 * MINUTE, { text: "Perfetto, grazie. Mi ricordi domani mattina cosa manca?" }, (t) => {
    t.say("Domani alle nove ti scrivo cosa manca. 👋");
  });
}

// ── The work log's round two: a turn's diff from a real repository, a tool's picture, a Bot's
// message inside a run, an output long enough to be cut, agents alive after the turn; and a run
// waiting for its agents. ──

/** A small repository beside the data folder, two trees apart: what the turn changed. Git's
 * objects are content hashes, so the same trees come out on every run. */
function repository(dir: string) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: "Corpus", GIT_AUTHOR_EMAIL: "corpus@cadrega.local", GIT_COMMITTER_NAME: "Corpus", GIT_COMMITTER_EMAIL: "corpus@cadrega.local", GIT_AUTHOR_DATE: "2026-11-02T10:00:00Z", GIT_COMMITTER_DATE: "2026-11-02T10:00:00Z" };
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "src", "timeline.ts"), lines(24, (i) => `export const riga${i + 1} = ${i + 1};`).join("\n") + "\n");
  writeFileSync(join(dir, "src", "worklog.ts"), lines(10, (i) => `// registro ${i + 1}`).join("\n") + "\n");
  writeFileSync(join(dir, "NOTE.md"), "# Note\n\nDa togliere.\n");
  git("add", "-A");
  const before = git("write-tree");
  const head = git("commit-tree", before, "-m", "base");
  git("update-ref", "refs/heads/main", head);
  writeFileSync(join(dir, "src", "timeline.ts"), lines(24, (i) => (i === 3 ? "export const riga4 = 40;" : `export const riga${i + 1} = ${i + 1};`)).concat(["export const nuova = 25;", "export const altra = 26;"]).join("\n") + "\n");
  writeFileSync(join(dir, "src", "rows.ts"), lines(6, (i) => `export const fila${i + 1} = "${i + 1}";`).join("\n") + "\n");
  writeFileSync(join(dir, "src", "worklog.ts"), lines(10, (i) => (i === 2 ? "// registro 3, nativo" : `// registro ${i + 1}`)).concat(["// registro 11"]).join("\n") + "\n");
  // A long folder (it gives way before the name does), and a picture (binary): six files,
  // three behind "Mostra altri 3 file".
  mkdirSync(join(dir, "docs", "timeline", "registro-di-lavoro"), { recursive: true });
  writeFileSync(join(dir, "docs", "timeline", "registro-di-lavoro", "nativo.md"), "# Nativo\n\nLe righe del registro, disegnate da GPUI.\n");
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets", "glifo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
  rmSync(join(dir, "NOTE.md"));
  git("add", "-A");
  const after = git("write-tree");
  // What the turn's diff counts: git's own numbers between the two trees.
  let additions = 0,
    deletions = 0,
    files = 0,
    binaryFiles = 0;
  for (const line of git("diff-tree", "-r", "--numstat", before, after).split("\n").filter(Boolean)) {
    const [a, d] = line.split("\t");
    files += 1;
    if (a === "-") binaryFiles += 1;
    else {
      additions += Number(a);
      deletions += Number(d);
    }
  }
  return { before, after, head, files, additions, deletions, binaryFiles };
}

function diffs(chat: ChatMaker, dataDir: string) {
  const repo = join(dataDir, "..", "repo");
  const trees = repository(repo);
  const c = chat("corpus-diff", "Diff, immagini, attese", "after a turn: the files it changed (a real repository's trees), a tool's picture, a Bot's message inside the run, an output cut to its latest portion, agents still at work after the turn", ALL_VIEWS, "claude", NOW - 3 * HOUR, { cwd: repo });
  const shot = attach(dataDir, "screenshot.png", "image/png", screenshot(640, 400));
  const ids = c.turn(NOW - 2 * HOUR - 50 * MINUTE, { text: "Sistema il timeline, guarda la pagina e dimmi cosa è cambiato." }, (t) => {
    t.say("Guardo prima la pagina, poi cambio le righe.");
    const browser = t.tool("mcp__cadrega_browser__browser", { action: "screenshot", url: "http://127.0.0.1:5173/?surface=chat" }, { content: [{ type: "text", text: "Screenshot taken: 640×400." }] }, 1400);
    // The picture the tool returned, kept as the core keeps a tool's images.
    const item = [...t.e.items.values()].find((i) => i.native?.itemId === browser || i.native?.toolUseId === browser || Object.values(i.native ?? {}).includes(browser));
    if (item?.id) (t.e as unknown as { context: ProviderContext }).context.emit({ type: "item.update", conversationId: c.conversation.id, itemId: item.id, patch: { media: [{ ...shot, width: 640, height: 400, origin: "agent", action: "created" }] } } as Event);
    // A Bot writes into the run.
    (t.e as unknown as { context: ProviderContext }).context.emit({ type: "item.start", item: { id: uuid(), conversationId: c.conversation.id, runId: (t.e as unknown as { context: ProviderContext }).context.runId, kind: "notice", title: "Nebbia", text: "", status: "completed", provider: "claude", botMessage: { direction: "in", peers: ["corpus-bot"], text: "Ricordati di provare anche il tema chiaro prima di chiudere." } } as unknown as Item } as Event);
    t.wait(800);
    t.bash("pnpm vitest run --reporter verbose", lines(900, (i) => `  ✓ timeline riga ${String(i + 1).padStart(4, "0")} conserva l'ordine dei record e la loro ancora nella finestra`).join("\n"), { ms: 5200 });
    t.tool("Edit", { file_path: `${repo}/src/timeline.ts`, old_string: "export const riga4 = 4;", new_string: "export const riga4 = 40;" }, { content: `The file ${repo}/src/timeline.ts has been updated.` }, 900);
    t.tool("Write", { file_path: `${repo}/src/rows.ts`, content: lines(6, (i) => `export const fila${i + 1} = "${i + 1}";`).join("\n") + "\n" }, { content: `File created successfully at: ${repo}/src/rows.ts` }, 800);
    t.say("Fatto: la riga 4 vale 40, due righe nuove in fondo, `rows.ts` nuovo e `NOTE.md` tolto.");
  });
  const environment = { id: "env-corpus", repository: repo, commonDirectory: join(repo, ".git"), worktree: repo, relativeCwd: "", branch: "main", head: trees.head };
  const checkpoint = (tree: string, id: string) => ({ id, environment, tree, indexTree: tree, head: trees.head, capturedAt: clock, forkable: false, limitations: [] });
  c.db.append([
    {
      type: "workspace.diff",
      conversationId: c.conversation.id,
      diff: { conversationId: c.conversation.id, runId: ids.runId, turnId: ids.turnId, revision: 1, state: "complete", attribution: "workspace-observed", environment, before: checkpoint(trees.before, "cp-before"), after: checkpoint(trees.after, "cp-after"), files: trees.files, additions: trees.additions, deletions: trees.deletions, binaryFiles: trees.binaryFiles, updatedAt: clock },
    } as unknown as Event,
  ]);
  // Agents that the turn started and that are still at work when it ends.
  c.turn(NOW - 40 * MINUTE, { text: "Fai controllare i due temi a due agenti, io intanto guardo il resto." }, (t) => {
    const kids = [
      { name: "Tema scuro", task: "task-dark", tool: "toolu_agentdark" },
      { name: "Tema chiaro", task: "task-light", tool: "toolu_agentlight" },
    ];
    t.assistant(kids.map((k) => ({ type: "tool_use", id: k.tool, name: "Task", input: { description: k.name, prompt: `Controlla il ${k.name.toLowerCase()}.`, subagent_type: "general-purpose" } })));
    for (const k of kids) t.claude.accept({ type: "system", subtype: "task_started", uuid: uuid(), task_id: k.task, tool_use_id: k.tool, description: k.name, task_type: "local_agent", prompt: `Controlla il ${k.name.toLowerCase()}.` });
    t.wait(1500);
    t.say("Ho avviato i due agenti: lavorano in fondo, ti dico quando hanno finito.");
  }, "completed", undefined, true);
}

function waiting(chat: ChatMaker) {
  const c = chat("corpus-attesa", "In attesa degli agenti", "a run waiting for its agents: the live row's box of marks, how many are at work and, in Dettagliata, since when and their names", ALL_VIEWS, "claude", NOW - 20 * MINUTE);
  const ids = c.turn(
    NOW - 6 * MINUTE,
    { text: "Avvia tre agenti sulle tre larghezze e aspetta che finiscano." },
    (t) => {
      const kids = ["Larghezza 520", "Larghezza 760", "Larghezza 1100"].map((name, i) => ({ name, task: `task-w${i}`, tool: `toolu_agentw${i}` }));
      t.assistant(kids.map((k) => ({ type: "tool_use", id: k.tool, name: "Task", input: { description: k.name, prompt: `Controlla il timeline a ${k.name.toLowerCase()}.`, subagent_type: "general-purpose" } })));
      for (const k of kids) t.claude.accept({ type: "system", subtype: "task_started", uuid: uuid(), task_id: k.task, tool_use_id: k.tool, description: k.name, task_type: "local_agent", prompt: k.name });
      t.wait(1500);
      t.say("Aspetto i tre agenti.");
    },
    "running",
  );
  c.db.append([{ type: "turn.phase", conversationId: c.conversation.id, turnId: ids.turnId, phase: "waiting_for_agents" } as Event]);
}

/**
 * Pages an agent showed in the chat, as the core keeps them. First show_widget: its document in
 * the data folder's `widgets` by its hash, the call's result naming it (`visual`), with a still
 * as the desktop would have measured it. Then canvas_show: a board of the chat's canvas (an
 * artifact in `artifacts`, written as the core's CanvasStore writes one: `canvas.json`, the
 * board's source by its hash, the stills in `posters`). Both small, self-contained (no
 * network), on no background, each with state of its own (a count, boxes ticked), the chat
 * taller than a short window so a page can be scrolled away and back.
 */
function widgets(chat: ChatMaker, dataDir: string) {
  const c = chat("corpus-widget", "Un widget nella chat", "pages an agent showed: show_widget (a small chart and a button that counts) and canvas_show (a board of the chat's canvas, boxes to tick), live in the chat between the work and the answer", DEFAULT_VIEW, "claude", NOW - 15 * MINUTE);
  const hours = [3, 5, 2, 6, 4];
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    "body{margin:0;background:transparent;color:var(--cadrega-text,#dedede);font:14px/20px -apple-system,system-ui,sans-serif}" +
    ".bars{display:flex;gap:10px;align-items:flex-end;height:120px;padding:0 2px}" +
    ".bar{flex:1;border-radius:6px 6px 0 0;background:#339cff}" +
    ".days{display:flex;gap:10px;padding:6px 2px 0}.days span{flex:1;text-align:center;opacity:.7}" +
    "button{margin-top:12px;font:inherit;padding:4px 12px;border-radius:8px;border:1px solid #444;background:#222;color:inherit}" +
    "</style></head><body>" +
    '<div class="bars">' + hours.map((h) => `<div class="bar" style="height:${h * 20}px"></div>`).join("") + "</div>" +
    '<div class="days"><span>lun</span><span>mar</span><span>mer</span><span>gio</span><span>ven</span></div>' +
    '<button id="count">Cliccato 0 volte</button>' +
    '<script>let n=0;const b=document.getElementById("count");b.onclick=()=>{b.textContent="Cliccato "+(++n)+" volte"};</script>' +
    "</body></html>";
  const data = Buffer.from(html);
  const sha256 = createHash("sha256").update(data).digest("hex");
  mkdirSync(join(dataDir, "widgets"), { recursive: true });
  writeFileSync(join(dataDir, "widgets", `${sha256}.html`), data);
  // Its height as the desktop measures the page (the bars 120, the days 26, the button 42),
  // and its stills at 2×: the bars on nothing (the
  // corpus paints them; the labels and the button are the live page's). Named as the core
  // names stills (`<hash 20>.<w>x<h>.<theme>.jpg`), PNG inside: browsers and the shell read either.
  const still = png(1376, 376, (x, y) => {
    const bar = Math.floor((x / 2 - 2) / ((684 - 40) / 5 + 10));
    const inBar = bar >= 0 && bar < 5 && (x / 2 - 2) % ((684 - 40) / 5 + 10) < (684 - 40) / 5;
    return inBar && y / 2 >= 120 - hours[bar] * 20 && y / 2 < 120 ? [0x33, 0x9c, 0xff] : [0x0d, 0x0d, 0x0d];
  });
  mkdirSync(join(dataDir, "widgets", "posters"), { recursive: true });
  writeFileSync(join(dataDir, "widgets", "posters", `${sha256.slice(0, 20)}.688x188.dark.jpg`), still);
  const visual = { kind: "widget", sha256, width: 688, height: 188, posters: { dark: `${sha256.slice(0, 20)}.688x188.dark.jpg` }, title: "Ore per giorno" };
  c.turn(NOW - 10 * MINUTE, { text: "Mostrami le ore di questa settimana in un grafico." }, (t) => {
    t.tool("mcp__cadrega_canvas__show_widget", { title: "Ore per giorno", html }, { content: [{ type: "text", text: JSON.stringify({ shown: true, visual, note: "Shown in the chat above your final answer, 688 px wide and 188 px tall as it loads." }) }] }, 1200);
    t.say("Ecco le ore per giorno: mercoledì è il giorno più leggero, giovedì il più pieno.");
  });
  board(c, dataDir);
}

/** canvas_show: a board of the chat's canvas, three columns of cards to tick. */
function board(c: Chat, dataDir: string) {
  // Its geometry in CSS px, fixed, so the height the core would have measured is known: three
  // columns 12 apart, a 24 px head, cards 40 tall 8 apart from 30, the count under them.
  const W = 688,
    H = 196,
    GAP = 12,
    COL = (W - 2 * GAP) / 3;
  const columns: [string, string[]][] = [
    ["Da fare", ["Rivedere il corpus", "Misurare i frame", "Scrivere la pagina"]],
    ["In corso", ["Isole nella lista", "Anteprima del diff"]],
    ["Fatto", ["Stills dei widget"]],
  ];
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    `body{margin:0;background:transparent;color:var(--cadrega-text,#dedede);font:13px/20px -apple-system,system-ui,sans-serif}` +
    `.board{position:relative;height:${H}px}.col{position:absolute;top:0;width:${COL}px}` +
    ".head{height:24px;font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.04em}" +
    ".card{position:absolute;left:0;right:0;height:40px;box-sizing:border-box;padding:10px;border-radius:8px;background:#1c1c1c;display:flex;gap:8px;align-items:center}" +
    ".card input{margin:0}.count{position:absolute;left:0;top:176px;height:20px;opacity:.7}" +
    "</style></head><body><div class=\"board\">" +
    columns
      .map(([head, cards], i) => `<div class="col" style="left:${i * (COL + GAP)}px"><div class="head">${head}</div>` + cards.map((card, j) => `<label class="card" style="top:${30 + j * 48}px"><input type="checkbox"${i === 2 ? " checked" : ""}>${card}</label>`).join("") + "</div>")
      .join("") +
    '<div class="count" id="count"></div></div>' +
    '<script>const boxes=[...document.querySelectorAll("input")],n=document.getElementById("count");' +
    'const tell=()=>{n.textContent=boxes.filter(b=>b.checked).length+" di "+boxes.length+" fatti"};boxes.forEach(b=>b.onchange=tell);tell();</script>' +
    "</body></html>";
  const data = Buffer.from(html);
  const sha256 = createHash("sha256").update(data).digest("hex");
  const id = "piano.dc.html";
  const artifactId = uuid();
  const folder = join(dataDir, "artifacts", artifactId);
  mkdirSync(join(folder, "sources", sha256), { recursive: true });
  writeFileSync(join(folder, "sources", sha256, id), data);
  const config = normalizeCanvasConfig({
    v: 3,
    title: "Un widget nella chat",
    launch: { view: "canvas", page: "page-1" },
    pages: [{ id: "page-1", name: "Page 1" }],
    boards: { [id]: { title: "Piano della settimana", x: 0, y: 0, w: W, h: H, page: "page-1" } },
    notes: {},
    shapes: {},
    order: [id],
  });
  const artifact = canvasArtifactSchema.parse({ id: artifactId, config, ui: { pageId: "page-1", views: {} }, pinned: false, origin: "agent", createdAt: Date.now(), updatedAt: Date.now(), revision: 1, assetFiles: { [id]: sha256 }, assetRevision: 1 });
  writeFileSync(join(folder, "canvas.json"), JSON.stringify(artifact, null, 2));
  // Its still at 2×: the cards on nothing (their words, boxes and the count are the live page's).
  const still = png(2 * W, 2 * H, (x, y) => {
    const [cx, cy] = [x / 2, y / 2];
    const i = Math.floor(cx / (COL + GAP));
    const inCol = i < 3 && cx - i * (COL + GAP) < COL;
    const j = Math.floor((cy - 30) / 48);
    const inCard = inCol && cy >= 30 && j >= 0 && j < columns[i]![1].length && cy - 30 - j * 48 < 40;
    return inCard ? [0x1c, 0x1c, 0x1c] : [0x0d, 0x0d, 0x0d];
  });
  const poster = `${sha256.slice(0, 20)}.${W}x${H}.dark.jpg`;
  mkdirSync(join(folder, "posters"), { recursive: true });
  writeFileSync(join(folder, "posters", poster), still);
  const visual = { kind: "board", artifactId, board: id, sha256, width: W, height: H, posters: { dark: poster }, title: "Piano della settimana" };
  c.turn(NOW - 6 * MINUTE, { text: "Mettilo in un canvas, con il piano della settimana accanto." }, (t) => {
    t.tool("mcp__cadrega_canvas__canvas_show", { title: "Piano della settimana", html }, { content: [{ type: "text", text: JSON.stringify({ shown: true, visual, note: `Shown in the chat above your final answer, ${W} px wide and ${H} px tall.` }) }] }, 1400);
    t.say("Fatto: il piano è nel canvas della chat, tre colonne da spuntare. Il conteggio si aggiorna da solo.");
  });
}

/**
 * Commands of many lines, as an agent writes a script inline: a heredoc of Python, a shell
 * loop over lines, one whose first line is a `cd`. A record's line shows each as one line
 * (`white-space: nowrap` collapses the line breaks), cut with "…" at the width; the open
 * card shows every line.
 */
function heredoc(chat: ChatMaker) {
  const c = chat("corpus-comando", "Comandi su più righe", "commands of many lines (a heredoc, a loop, a cd first): one line in the record's line, cut at the width; every line in the open card", ALL_VIEWS, "claude", NOW - 12 * MINUTE);
  c.turn(NOW - 8 * MINUTE, { text: "Controlla quante righe ha ogni journal e dimmi quali superano il limite." }, (t) => {
    t.say("Conto le righe con uno script al volo.");
    t.bash(
      [
        "python3 - <<'EOF'",
        "import json, pathlib",
        "",
        "limit = 5000",
        "for path in sorted(pathlib.Path('data/journals').glob('*.json')):",
        "    rows = json.loads(path.read_text())['rows']",
        "    if len(rows) > limit:",
        "        print(f'{path.name}: {len(rows)} righe')",
        "EOF",
      ].join("\n"),
      "journal-0412.json: 6210 righe\njournal-0977.json: 5034 righe\n",
      { ms: 2600, description: "Conta le righe dei journal" },
    );
    t.bash(
      ["for f in data/journals/*.json; do", "  wc -l \"$f\"", "done | sort -n | tail -3"].join("\n"),
      "  4980 data/journals/journal-0101.json\n  5034 data/journals/journal-0977.json\n  6210 data/journals/journal-0412.json\n",
      { ms: 1800 },
    );
    t.bash(["cd packages/providers && pnpm vitest run \\", "  --reporter=dot \\", "  src/journal.test.ts"].join("\n"), "....\n4 passed\n", { ms: 3100 });
    t.say("Due journal superano le 5.000 righe: `journal-0412.json` (6.210) e `journal-0977.json` (5.034).");
  });
}
