/**
 * The pages' sidebar alone, on the guideline's bench (.test-data/sidebar-rami/kit/kit.ts:
 * `tree("banco")` for Projects, `activity()` for Activity), for sidebarLive.test.ts and for
 * pictures: no core, a client of Cells whose request answers only the sidebar's state. The
 * bench's Orchestra is real started chats under their starters (archived here, so they are no
 * rows of their own); its Computer is not in the pages' data, so it is not here.
 * The address chooses: #view=project|status|date|provider|none|later (Activity's chats for all but
 * project), later=1 (chats saved «Per dopo» in any view; later=0 none in its own view), closed=<group
 * ids>, selected=<chat>, filter=<filter>, under=<grouping> (the one kept under «Per dopo»), core=line
 * (a core before «Per dopo»), remote=<name> (a window on another Computer).
 * `window.sidebarPage` moves it: `select` (and reads the chat, as the core does), `set`.
 */
import { useEffect, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { Cell } from "@cadrega/client";
import { applySidebarOp, sidebarStateSchema, type Approval, type ChatPullRequest, type Conversation, type Later, type PullRequestMap, type SidebarOp } from "@cadrega/contracts";
import { Sidebar } from "../Sidebar";
import { RowMenuLayer } from "../SidebarCards";
import { LaterDialogs } from "../LaterDialog";
// The arrangement's schema as the line had it before «Per dopo» (dc86d03db): a core not updated.
import { sidebarStateSchema as lineSchema } from "../../../../packages/contracts/src/fixtures/sidebar-state-dc86d03db";
import { sidebarStore } from "../sidebarState";

const ask = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
const NOW = Date.now();
const S = 1000,
  M = 60 * S,
  H = 60 * M,
  D = 24 * H;
const CWD = "/Users/ada/work/Cadrega-3";
const other = (name: string) => `/Users/ada/work/${name}`;
const ago = (ms: number) => NOW - ms;

type Kind = "none" | "run" | "failed" | "stopped" | "done" | "ask";
/** A chat in one of the bench's states, `age` since it last changed. Read or not as a core says it:
 * wire 4's pair (`outcome` > `seen`: ended unread), read unless it is `done` (`unread` to say so). */
function chat(id: string, title: string, kind: Kind, age: number, more: Partial<Conversation> = {}): Conversation {
  const at = ago(age);
  const c: Conversation = { id, title, cwd: CWD, provider: "claude", model: "m", state: "idle", runId: null, updatedAt: at, createdAt: at - D, outcome: 1, seen: 1 };
  if (kind === "run") Object.assign(c, { runId: `run-${id}`, state: "running", turnStartedAt: at });
  if (kind === "failed") Object.assign(c, { state: "failed", turnEndedAt: at });
  if (kind === "stopped") Object.assign(c, { state: "interrupted", turnEndedAt: at });
  if (kind === "done") Object.assign(c, { turnEndedAt: at, seen: 0 });
  if (kind === "ask") Object.assign(c, { state: "approval", runId: `run-${id}`, turnStartedAt: at - 5 * M });
  return { ...c, ...more };
}
const fork = (root: string, c: Conversation, n: number): Conversation => ({ ...c, forkRoot: root, forkOf: root, createdAt: NOW - n * H });
const prs: PullRequestMap = {};
function pr(id: string, number: number, state: "open" | "merged") {
  const pullRequest = { url: `https://github.com/a/b/pull/${number}`, host: "github.com", repository: "a/b", number, title: "", state, isDraft: false, headBranch: "x", baseBranch: "main", additions: 0, deletions: 0, updatedAt: NOW, syncedAt: NOW };
  prs[id] = [{ source: "branch", pullRequest } as ChatPullRequest];
}
const ages = [3 * M, 12 * H, D, 14 * D, 120 * D, 365 * D];
/** Chats an agent started under `parent`: `working` at work, `asking` asking the person, the rest ended and read. */
function started(parent: string, n: number, { working = 0, asking = 0 } = {}): Conversation[] {
  return Array.from({ length: n }, (_, i) => {
    const id = `${parent}~${i + 1}`;
    const live = i < working + asking;
    const link = { parent, root: parent, depth: 1, key: id, context: "prompt", ...(live ? { live: { runId: `run-${id}` } } : { report: { status: "completed", at: NOW - H, read: true } }) };
    return chat(id, `${id}`, live ? (i < working ? "run" : "ask") : "none", H, { orchestra: link as unknown as Conversation["orchestra"] });
  });
}
const asksOf = (parent: string, n: number, from: number) => Array.from({ length: n }, (_, i) => ({ chat: `${parent}~${from + i + 1}`, at: ago((12 - i) * M), kind: "question" as const }));

export const bench: Conversation[] = [
  chat("b-solo", "Una chat sola, a riposo", "none", M),
  chat("b-solo-lunga", "Una chat sola che lavora, con un titolo lungo che non ci sta", "run", 2 * M),
  chat("b-solo-orch", "Chiede, con Orchestra", "ask", 3 * M),
  ...started("b-solo-orch", 4),
  chat("b-solo-pr", "Con pull request e Orchestra", "done", 4 * M),
  ...started("b-solo-pr", 108),
  chat("b-solo-tutto", "Con tutto in fine riga", "failed", 5 * M),
  ...started("b-solo-tutto", 14),
  chat("b-fam", "Famiglia aperta con tutto in fine riga", "run", 6 * M),
  ...started("b-fam", 10, { working: 1 }),
  fork("b-fam", chat("b-fam-1", "Fork a riposo, solo l'età", "none", 3 * M), 1),
  fork("b-fam", chat("b-fam-2", "Fork che lavora, con pull request", "run", 12 * H), 2),
  fork("b-fam", chat("b-fam-3", "Fork con PR, Orchestra e un titolo lungo da troncare", "ask", D), 3),
  fork("b-fam", chat("b-fam-4", "Fork su un altro Mac", "stopped", 14 * D), 4),
  fork("b-fam", chat("b-fam-5", "Fork fallito", "failed", 120 * D), 5),
  fork("b-fam", chat("b-fam-6", "Fork finito, in primo piano", "done", 365 * D), 6),
  chat("b-uguali", "A me sembra che qua sia i test, sia il resto", "none", 7 * M),
  fork("b-uguali", chat("b-uguali-1", "A me sembra che qua sia i test, sia il resto", "none", 18 * H), 1),
  fork("b-uguali", chat("b-uguali-2", "A me sembra che qua sia i test, sia il resto", "stopped", 5 * D), 2),
  fork("b-uguali", chat("b-uguali-3", "A me sembra che qua sia i test, sia il resto", "none", 12 * S), 3),
  chat("b-chiusa", "Famiglia chiusa, tutti fermi", "none", 8 * M),
  ...[0, 1, 2].map((i) => fork("b-chiusa", chat(`b-chiusa-${i + 1}`, `Famiglia chiusa (fork${i ? ` ${i + 1}` : ""})`, "none", ages[i + 2]!), i + 1)),
  chat("b-attiva", "Famiglia chiusa, un fork lavora e uno chiede", "stopped", 9 * M),
  fork("b-attiva", chat("b-attiva-1", "Lavora, e la famiglia è chiusa", "run", 3 * M), 1),
  fork("b-attiva", chat("b-attiva-2", "Chiede, e la famiglia è chiusa", "ask", 12 * H), 2),
  ...[0, 1, 2].map((i) => fork("b-attiva", chat(`b-attiva-f-${i + 1}`, `Famiglia chiusa (fork${i ? ` ${i + 1}` : ""})`, "none", ages[i + 2]!), i + 3)),
  chat("b-grande", "Famiglia grande, dodici fork", "none", 10 * M),
  ...Array.from({ length: 12 }, (_, i) => fork("b-grande", chat(`b-grande-${i + 1}`, `Famiglia grande (fork${i ? ` ${i + 1}` : ""})`, "none", ages[i % 6]!), i + 1)),
  chat("b-uno", "Un solo fork, chiusa", "none", 11 * M),
  fork("b-uno", chat("b-uno-1", "Un solo fork (fork)", "none", D), 1),
];
pr("b-solo-pr", 1024, "open");
pr("b-solo-tutto", 8, "merged");
pr("b-fam", 8, "merged");
pr("b-fam-2", 11, "open");
pr("b-fam-3", 1024, "merged");
pr("b-attiva", 37, "open");

export const activity: Conversation[] = [
  chat("a-1", "AgentChat v2 (fork 2)", "ask", 3 * M),
  chat("a-2", "Migrazione dello schema v16", "run", 12 * M, { provider: "codex", cwd: other("persistenza"), orchestraAsks: asksOf("a-2", 2, 1) }),
  ...started("a-2", 3, { working: 1, asking: 2 }),
  chat("r-1", "fammi dei widget ui separati per la chat", "run", 10 * S, { turnStartedAt: ago(48 * S) }),
  chat("r-2", "A me sembra che qua sia i test, sia il resto", "run", 20 * S, { provider: "codex", turnStartedAt: ago(135 * S) }),
  chat("r-3", "AgentChat v2 (fork)", "run", 30 * S, { turnStartedAt: ago(260 * S) }),
  // kit.ts: «AgentChat v2 (fork)» has Orchestra at work (108 chats, seven of them working).
  ...started("r-3", 108, { working: 7 }),
  chat("r-4", "Apriamo una sessione dedicata", "run", 40 * S, { provider: "grok", projectless: true, turnStartedAt: ago(3725 * S) }),
  ...started("r-4", 120, { working: 108 }),
  // The longest phrases each group can say, with a four-figure pull request and a three-figure Orchestra.
  chat("a-3", "Serve il permesso per la migrazione", "ask", 59 * M, { cwd: other("un-progetto-dal-nome-molto-lungo") }),
  ...started("a-3", 150),
  chat("d-4", "Fermata a metà del lavoro lungo", "stopped", 330 * D, { seen: 0, cwd: other("un-progetto-dal-nome-molto-lungo") }),
  ...started("d-4", 100),
  chat("d-1", "In Cadrega 2 avevo un'animazione quando", "done", 18 * M),
  chat("d-2", "Sì, io dovrei avere il codice locale", "failed", H, { provider: "codex", seen: 0 }),
  chat("d-3", "Rivedi il testo della pagina dei prezzi", "done", 3 * H, { provider: "grok", cwd: other("sito-vetrina") }),
  chat("i-1", "AgentChat v2", "stopped", 18 * H),
  ...started("i-1", 10),
  chat("i-2", "A me sembra che qua sia i test, sia il resto", "stopped", D, { provider: "codex" }),
  chat("i-3", "Appunti per il lancio", "none", 5 * D, { projectless: true }),
  chat("i-4", "Un titolo molto lungo che deve essere troncato bene anche qui", "none", 14 * D, { provider: "grok", cwd: other("un-progetto-dal-nome-molto-lungo") }),
  chat("i-5", "Confronto tra i modelli locali", "none", 120 * D, { provider: "codex", cwd: other("banco-modelli") }),
  chat("x-1", "Rifare la pagina dei prezzi in inglese", "none", 6 * D, { provider: "grok", cwd: other("sito-vetrina") }),
  // Failed long ago and read: Inattivo keeps its X.
  chat("x-2", "Indici mancanti sulle tabelle dei turni", "failed", 7 * D, { provider: "codex", cwd: other("persistenza") }),
  chat("x-3", "Nota spese di novembre", "none", 14 * D, { projectless: true }),
];
pr("a-2", 37, "open");
pr("r-3", 11, "open");
pr("d-3", 1024, "merged");
pr("i-1", 8, "merged");
pr("i-4", 204, "open");
pr("r-4", 4096, "open");
pr("a-3", 9999, "merged");
pr("d-4", 2048, "open");

/**
 * Chats saved «Per dopo» (docs/sidebar.md «Per dopo»), with `#later=1` or in its own view
 * (`#view=later`): in each of its groups, with and without a note, at every kind of time. Without
 * either, nothing is saved: the bench draws as it did before the third view.
 */
const tomorrowAt9 = new Date(NOW + D).setHours(9, 0, 0, 0);
const savedOnBench: Later[] = [
  { id: "b-solo-pr", at: ago(2 * D), until: ago(12 * M), note: "Rivedere la PR prima del rilascio" },
  { id: "b-solo", at: ago(5 * D) },
  { id: "b-fam-1", at: ago(3 * H), until: NOW + 3 * H },
  { id: "b-uno", at: ago(40 * M), note: "Un fork da riprendere" },
];
const savedInActivity: Later[] = [
  { id: "d-1", at: ago(2 * D), until: ago(12 * M), note: "Riprendere dall'animazione di Cadrega 2" },
  { id: "i-2", at: ago(5 * D), until: ago(20 * S) },
  { id: "i-3", at: ago(5 * D), note: "Spese da rivedere con calma" },
  { id: "x-1", at: ago(3 * H) },
  { id: "r-2", at: ago(40 * M) },
  { id: "x-2", at: ago(2 * D), until: NOW + 3 * H },
  { id: "i-4", at: ago(D), until: tomorrowAt9, note: "Il titolo lungo va accorciato bene" },
  { id: "i-5", at: ago(9 * D), until: new Date(NOW + 10 * D).setHours(9, 0, 0, 0) },
];

const VIEWS = ["project", "status", "date", "provider", "none"] as const;
const view = VIEWS.find((v) => v === ask.view) ?? (ask.view === "later" ? "status" : "project");
const saving = ask.later === "1" || (ask.view === "later" && ask.later !== "0");
let conversations = ask.empty === "1" ? [] : view === "project" ? bench : activity;
const state = sidebarStateSchema.parse({
  // `under=<grouping>`: the grouping kept under «Per dopo» (Activity by default).
  view: { groupBy: VIEWS.find((v) => v === ask.under) ?? view, ...(ask.view === "later" ? { later: true } : {}), ...(ask.filter ? { filter: ask.filter } : {}) },
  later: saving ? (view === "project" ? savedOnBench : savedInActivity) : [],
  // A saved chat among Pinned too, on the bench of Projects.
  pinned: saving && view === "project" ? ["b-uno"] : [],
  openFamilies: ["b-fam", "b-uguali"],
  // The started chats live under their starters, not as rows.
  archived: [...bench, ...activity].filter((c) => c.orchestra).map((c) => c.id),
  collapsedGroups: (ask.closed ?? "").split(",").filter(Boolean),
});
/** `#core=line`: the core is of the line before «Per dopo», and its document has no `later` (mixed builds). */
let served = { doc: ask.core === "line" ? (lineSchema.parse(state) as typeof state) : state, revision: 1 };
/** `#remote=<name>`: a window on another Computer (settings/workWhere.ts `remoteComputer`). */
if (ask.remote) (window as unknown as { cadregaDesktop: { computer: string } }).cadregaDesktop = { computer: ask.remote };
const approvals = new Cell<Approval[]>([
  { id: "ap-1", conversationId: "a-1", runId: "run-a-1", title: "cargo test", detail: "", createdAt: ago(3 * M) },
  { id: "ap-3", conversationId: "a-3", runId: "run-a-3", title: "migrazione", detail: "", createdAt: ago(59 * M) },
]);
const client = {
  transport: { clientId: "sidebar-page" },
  // The core's answers the sidebar needs: its arrangement, and a chat read or marked to read as
  // `conversation.read` does it (`through`: seen up to there; `unread`: the last outcome unseen).
  request: async (r: { method: string; conversationId?: string; through?: number; unread?: true; ops?: unknown[] }) => {
    // The arrangement as the core keeps it: an op applied with the same reducer, answered with its revision.
    if (r.method === "sidebar.apply") {
      for (const op of (r.ops ?? []) as SidebarOp[]) served = { doc: applySidebarOp(served.doc, op), revision: served.revision + 1 };
      page.applied.push(...(r.ops ?? []));
      return { revision: served.revision };
    }
    if (r.method === "conversation.read" && r.conversationId) {
      page.reads.push({ id: r.conversationId, ...(r.unread ? { unread: true } : { through: r.through }) });
      const c = conversations.find((x) => x.id === r.conversationId);
      if (c) page.set(c.id, { seen: r.unread ? Math.max(0, (c.outcome ?? 0) - 1) : (r.through ?? c.outcome) });
      return null;
    }
    return r.method === "sidebar.get" ? { sidebar: served.doc, revision: served.revision } : null;
  },
  refresh: async () => {},
  conversations: { get: () => conversations },
  pushes: new Set(),
  error: new Cell<string | null>(null),
  pullRequests: new Cell(prs),
  approvals,
} as never;

let selected = ask.selected ?? (view === "project" ? "b-fam-6" : "r-1");
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());
function Page() {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => void listeners.delete(bump);
  }, []);
  return (
    // The window's frame: the sidebar on its card, as App.tsx lays it (chrome.css).
    <div id="shell" className="mode-sidebar" style={{ position: "fixed", inset: 0 }}>
      <div className="cc-card">
        <Sidebar
          client={client}
          conversations={conversations}
          selected={selected}
          open
          directory=""
          connected
          onSelect={(id) => page.select(id)}
          onNewChat={() => void page.newChats++}
          onNewRecent={() => {}}
          onNewBot={() => {}}
          onBotSettings={() => {}}
          creatingBot={false}
          onToggle={() => {}}
          onAddProject={() => void page.addProjects++}
          onSettings={() => {}}
          onSearch={() => {}}
        />
      </div>
      <RowMenuLayer />
      <LaterDialogs client={client} conversations={conversations} />
    </div>
  );
}
const page = {
  /** The person answers a chat's approvals: they close, and its turn goes on. */
  answer(id: string) {
    approvals.set(approvals.get().filter((a) => a.conversationId !== id));
    page.set(id, { state: "running" });
  },
  /** Every `conversation.read` the sidebar sent. */
  reads: [] as { id: string; unread?: true; through?: number }[],
  /** How many times the sidebar asked for a new chat (Archivia on the chat in front does). */
  newChats: 0,
  addProjects: 0,
  /** The chats archived in the sidebar's arrangement, as the page applied its ops. */
  archived: () => sidebarStore(client).state.get().archived,
  /** Every op the sidebar sent with `sidebar.apply`. */
  applied: [] as unknown[],
  /** The sidebar's arrangement as the page holds it. */
  arrangement: () => sidebarStore(client).state.get(),
  /** A reminder taken, as the core takes one when its chat comes in front after its time. */
  take: (id: string) => sidebarStore(client).takeLater(id),
  /** The core pushes its document (with `#core=line`, as the line's core makes it). */
  push(patch: object) {
    const doc = { ...served.doc, ...patch };
    served = { doc: ask.core === "line" ? (lineSchema.parse(doc) as typeof doc) : doc, revision: served.revision + 1 };
    (client as unknown as { pushes: Set<(p: object) => void> }).pushes.forEach((fn) => fn({ type: "sidebar", sidebar: served.doc, revision: served.revision }));
  },
  /** Opens a chat; its core reads it in the same moment, as `conversation.read` does: `seen = outcome`. */
  select(id: string) {
    selected = id;
    conversations = conversations.map((c) => (c.id === id ? { ...c, seen: c.outcome } : c));
    changed();
  },
  set(id: string, patch: Partial<Conversation>) {
    conversations = conversations.map((c) => (c.id === id ? { ...c, ...patch } : c));
    changed();
  },
  /** The group a chat's row is in, or null when it shows in none. */
  groupOf: (id: string) => document.querySelector(`[data-flip="${id}"]`)?.closest<HTMLElement>("[data-group]")?.dataset.group ?? null,
};
(window as unknown as { sidebarPage: typeof page }).sidebarPage = page;
document.documentElement.style.setProperty("--sidebar-width", `${ask.w ?? 382}px`);
const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(<Page />);
