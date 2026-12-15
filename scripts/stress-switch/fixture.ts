// What a working day leaves in Cadrega, for scripts/stress-switch/run.mjs: six
// active chats with long timelines, each with its own tabs in the mix the real
// workspace holds (mostly pages and canvases, in every layout). Real journal
// records through the core's Database, the diagnostic provider only: nothing
// reaches a model.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Conversation, Event, Item, Turn } from "@cadrega/contracts";
import { Database } from "../../packages/persistence/src/database";

let seed = 20261031;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
let counter = 0;
const uuid = () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;
const tabId = () => `10000000-0000-4000-8000-${(++counter).toString(16).padStart(12, "0")}`;
const chatId = (i: number) => `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`;

const SENTENCES = [
  "Leggo prima come la finestra carica le pagine, poi controllo dove si tagliano i turni.",
  "Il virtualizzatore misura le righe solo quando entrano nella vista: le altre restano stimate.",
  "Qui il turno è più lungo della finestra, quindi la risposta finale non era tra i record caricati.",
  "Provo a scorrere verso l'alto mentre il turno scrive: la riga letta deve restare ferma.",
  "Il test del client passa; ora controllo la stessa cosa nella chat fluttuante.",
  "Questo gruppo di comandi fallisce una volta, poi il secondo tentativo va a buon fine.",
  "Rileggo il diff finale prima di chiudere, con i numeri accanto a ogni file toccato.",
];
const FILES = ["src/app.ts", "src/view.tsx", "src/store.ts", "src/motion.ts", "docs/notes.md", "src/theme.css"];
const paragraph = () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(SENTENCES)).join(" ");
const answer = (n: number) =>
  `## Turno ${n}\n\n${paragraph()}\n\n| File | Stato | Nota |\n| --- | --- | --- |\n| \`${pick(FILES)}\` | fatto | ${pick(SENTENCES)} |\n| \`${pick(FILES)}\` | da rivedere | ${pick(SENTENCES)} |\n\n- **Primo:** ${paragraph()}\n- **Secondo:** ${paragraph()}\n\n\`\`\`ts\nexport function step${n}(value: number) {\n  const next = value * ${n + 2};\n  return next > 100 ? next / 2 : next;\n}\n\`\`\`\n\n${paragraph()}`;

class Writer {
  events: Event[] = [];
  constructor(
    readonly conversation: Conversation,
    public at: number,
  ) {
    this.events.push({ type: "conversation", conversation } as Event);
  }
  tick(ms = 400 + random() * 3000) {
    this.at += Math.round(ms);
    return this.at;
  }
  item(runId: string, turnId: string, kind: Item["kind"], title: string, text: string, extra: Partial<Item> = {}) {
    const id = uuid();
    this.events.push({ type: "item.start", item: { id, conversationId: this.conversation.id, runId, turnId, kind, title, text, provider: "demo", status: "running", createdAt: this.tick(), ...extra } as Item } as Event);
    this.events.push({ type: "item.complete", conversationId: this.conversation.id, itemId: id, status: "completed" } as Event);
    return id;
  }
  turn(n: number, length: number, agents = 0) {
    const runId = uuid(),
      turnId = uuid(),
      id = this.conversation.id;
    this.events.push({ type: "turn.started", conversationId: id, turn: { id: turnId, conversationId: id, runId, selection: { provider: "demo", model: "", effort: "", fast: false }, effectiveModel: null, workspace: this.conversation.cwd, providerInstanceId: "demo:default", sessionBindingId: null, sessionGeneration: null, status: "running", startedAt: this.tick(90_000), endedAt: null, native: {}, checkpoint: null, legacy: false } as Turn } as Event);
    this.item(runId, turnId, "user", "You", `${paragraph()} (${n})`);
    for (let k = 0; k < length; k++) {
      const roll = random();
      if (roll < 0.25) this.item(runId, turnId, "assistant", "", paragraph(), { native: { messageId: `m-${runId}-${k}` }, responsePhase: "commentary" } as Partial<Item>);
      else if (roll < 0.5) this.item(runId, turnId, "tool", "Read", "", { activity: { kind: "file.read", files: [{ path: pick(FILES) }] } } as Partial<Item>);
      else if (roll < 0.62) this.item(runId, turnId, "tool", "Edit", "", { activity: { kind: "file.change", files: [{ path: pick(FILES), diff: { additions: 4 + k, deletions: k % 5 } }] } } as Partial<Item>);
      else if (roll < 0.9) this.item(runId, turnId, "tool", "Bash", `line 1 of the output of ${k}\nline 2\nline 3`, { activity: { kind: "command", command: `pnpm vitest run packages/suite-${k}`, exitCode: 0 } } as Partial<Item>);
      else this.item(runId, turnId, "reasoning", "Thinking", paragraph());
    }
    for (let a = 0; a < agents; a++) {
      const agentId = `agent-${id.slice(-2)}-${n}-${a}`,
        row = this.item(runId, turnId, "tool", `Subagente ${a + 1} del turno ${n}`, `Lavora sulla parte ${a + 1}`, { activity: { kind: "agent", agentId, agentStatus: "completed" } } as Partial<Item>);
      for (let k = 0; k < 6; k++) this.item(runId, turnId, k % 2 ? "assistant" : "tool", k % 2 ? "" : "Bash", paragraph(), { agent: { id: agentId, activationId: row }, parentItemId: row, ...(k % 2 ? { native: { messageId: `m-${agentId}-${k}` }, responsePhase: k === 5 ? "final" : "commentary" } : { activity: { kind: "command", command: `step ${k}` } }) } as Partial<Item>);
    }
    this.item(runId, turnId, "assistant", "", answer(n), { native: { messageId: `f-${runId}` }, responsePhase: "final" } as Partial<Item>);
    this.events.push({ type: "turn.completed", conversationId: id, turnId, status: "completed", endedAt: this.tick() } as Event);
  }
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=stress@cadrega.test", "-c", "user.name=stress", ...args], { cwd, stdio: "ignore" });
/** A project with work in progress: Revisione has a real diff to show. */
function project(workspace: string, name: string) {
  const cwd = join(workspace, name);
  mkdirSync(join(cwd, "src"), { recursive: true });
  mkdirSync(join(cwd, "docs"), { recursive: true });
  for (const file of FILES)
    writeFileSync(join(cwd, file), Array.from({ length: 220 }, (_, i) => `// ${name} ${file} line ${i}: ${pick(SENTENCES)}`).join("\n") + "\n");
  git(cwd, "init", "-q");
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "start");
  for (const file of FILES.slice(0, 3))
    writeFileSync(join(cwd, file), Array.from({ length: 220 }, (_, i) => `// ${name} ${file} line ${i}${i % 9 ? "" : " changed"}: ${SENTENCES[i % SENTENCES.length]}`).join("\n") + "\n");
  return cwd;
}
/** An artifact as the core keeps it: canvas.json and its boards' sources. */
function canvas(dataDir: string, title: string, boards: number) {
  const id = tabId().replace("10000000", "20000000");
  const dir = join(dataDir, "artifacts", id);
  mkdirSync(join(dir, "assets"), { recursive: true });
  const config: Record<string, unknown> = { v: 3, title, launch: { view: "canvas", page: "page-1" }, pages: [{ id: "page-1", name: "Page 1" }], boards: {} };
  for (let b = 0; b < boards; b++) {
    const board = `Board-${b + 1}.dc.html`;
    (config.boards as Record<string, unknown>)[board] = { title: `Board ${b + 1}`, x: b * 900, y: 0, w: 820, h: 620, page: "page-1" };
    writeFileSync(
      join(dir, "assets", board),
      `<!doctype html><meta charset=utf-8><style>body{margin:0;font:14px system-ui;background:#fafafa;color:#222}.c{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;padding:16px}.t{height:90px;border-radius:10px;background:linear-gradient(135deg,hsl(${b * 60},70%,70%),hsl(${b * 60 + 40},70%,60%));box-shadow:0 4px 14px rgba(0,0,0,.2);padding:8px}</style><h2 style="padding:16px 16px 0">${title} ${b + 1}</h2><div class=c>${Array.from({ length: 48 }, (_, i) => `<div class=t>Card ${i}</div>`).join("")}</div>${b === 0 ? `<canvas id=live width=320 height=120 style="margin:16px;border-radius:8px"></canvas><script>const g=document.getElementById("live").getContext("2d");let f=0;(function draw(){f++;g.fillStyle="#123";g.fillRect(0,0,320,120);g.fillStyle="#6cf";g.fillRect(160+Math.sin(f/20)*140,50,20,20);requestAnimationFrame(draw)})()</script>` : ""}`,
    );
  }
  const now = Date.now();
  writeFileSync(join(dir, "canvas.json"), JSON.stringify({ id, config, ui: { pageId: "page-1", views: {} }, pinned: false, origin: "created", createdAt: now, updatedAt: now, revision: 1 }, null, 2));
  return id;
}

export interface FixtureChat {
  id: string;
  title: string;
  /** The tabs of its panel, in the strip's order. */
  tabs: { id: string; type: string; title: string; canvas?: { artifactId: string } }[];
  layout: string;
}
/**
 * `page(n)` is the address of a local page. `size` scales the timelines:
 * 1 is about 1,500 records a chat, with a last turn of 300.
 */
export function writeFixture(dataDir: string, workspace: string, page: (n: number) => string, size = 1) {
  const db = new Database(join(dataDir, "cadrega.sqlite"));
  const now = Date.now(),
    tabs: Record<string, unknown>[] = [],
    layouts: Record<string, unknown> = {},
    chats: FixtureChat[] = [];
  let pages = 0;
  // In the mix of the real workspace.json on 2026-10-31: pages and canvases lead,
  // the full view is the most common layout, one chat has its tabs hidden.
  const plans: { title: string; layout: "side" | "full" | "chat" | "hidden"; front: number; tabs: string[] }[] = [
    { title: "Pagine e subagenti", layout: "side", front: 0, tabs: ["browser", "browser", "browser", "canvas", "agents", "terminal", "review"] },
    { title: "Molte pagine in vista piena", layout: "full", front: 0, tabs: ["browser", "browser", "browser", "browser", "canvas", "media", "agents"] },
    { title: "Canvas in vista piena", layout: "full", front: 0, tabs: ["canvas", "canvas", "canvas", "review", "terminal", "browser", "agents"] },
    { title: "Canvas affiancato e file", layout: "side", front: 0, tabs: ["canvas", "browser", "browser", "canvas", "files", "files", "agents"] },
    { title: "Chat sola, schede nascoste", layout: "hidden", front: 0, tabs: ["browser", "browser", "canvas", "files", "terminal", "agents", "media"] },
    { title: "Vista piena sulla chat", layout: "full", front: -1, tabs: ["browser", "browser", "browser", "canvas", "review", "files"] },
  ];
  try {
    plans.forEach((plan, i) => {
      const id = chatId(i + 1),
        cwd = project(workspace, `progetto-${i + 1}`),
        at = now - (i + 1) * 3_600_000;
      const w = new Writer({ id, cwd, title: plan.title, provider: "demo", model: "", effort: "", fast: false, state: "completed", runId: null, createdAt: at - 7_200_000, updatedAt: now - (i + 1) * 60_000, turnEndedAt: now + 86_400_000, readAt: now - 7_200_000 } as Conversation, at - 7_000_000);
      for (let n = 1; n <= Math.round(26 * size); n++) w.turn(n, 30 + Math.floor(random() * 50), n % 9 === 0 ? 2 : 0);
      w.turn(99, Math.round(300 * size), 3);
      for (let k = 0; k < w.events.length; k += 500) db.append(w.events.slice(k, k + 500));
      const own = plan.tabs.map((type, t) => {
        const tab: Record<string, unknown> = { id: tabId(), owner: id, type, title: type };
        if (type === "browser") {
          const url = page(++pages);
          tab.title = `Pagina ${pages}`;
          tab.browser = { conversationId: id, url };
        } else if (type === "canvas") {
          tab.title = `Canvas ${i + 1}.${t + 1}`;
          tab.canvas = { artifactId: canvas(dataDir, `Canvas ${i + 1}.${t + 1}`, 3) };
        } else if (type === "files") {
          const path = FILES[t % FILES.length]!;
          tab.title = path.split("/").at(-1);
          tab.file = { cwd, path };
        } else if (type === "review") {
          tab.title = "Revisione";
          tab.review = { scope: "uncommitted" };
        } else if (type === "terminal") tab.title = "Terminale";
        else if (type === "agents") tab.title = "Subagenti";
        else if (type === "media") tab.title = "Media";
        return tab;
      });
      tabs.push(...own);
      const active = plan.front >= 0 ? (own[plan.front]!.id as string) : "chat";
      layouts[id] = { open: plan.layout !== "hidden", view: plan.layout === "full" ? "full" : "side", active: plan.layout === "hidden" ? (own[0]!.id as string) : active };
      chats.push({ id, title: plan.title, layout: plan.layout === "full" ? (plan.front >= 0 ? `full:${plan.tabs[plan.front]}` : "full:chat") : plan.layout === "side" ? `side:${plan.tabs[plan.front]}` : "hidden", tabs: own.map((t) => ({ id: t.id as string, type: t.type as string, title: t.title as string, canvas: t.canvas as { artifactId: string } | undefined })) });
    });
  } finally {
    db.close();
  }
  writeFileSync(join(dataDir, "workspace.json"), JSON.stringify({ open: false, view: "side", swapped: false, width: 684, active: null, layouts, tabs }));
  writeFileSync(join(dataDir, "sidebar.json"), JSON.stringify({ pinned: [], projectOrder: [], collapsed: [], archived: [], bots: "rail", pinnedProjects: [], hiddenProjects: [], view: { groupBy: "status" } }));
  return { chats };
}
