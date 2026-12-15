// The sidebar scene's catalogue (scripts/shell/sidebar-scene.mjs): the guideline's hard cases
// (.test-data/sidebar-rami/kit/kit.ts, `tree("banco")` and `activity()`) as the core and a
// broker would say them, for a `--fixture` window (apps/shell/src/fixture.rs). Pure: no file, no
// process. A chat's id is the kit's (`b-fam-3`, `r-2`), so a picture, a measure and a film name
// the same rows the guideline does.
//
// What the app keeps differently from the kit, and how it is said here:
// - a chat «on a Computer» is a paired Computer's chat: its rows come from that Computer's
//   catalogue, in its own folders (merged.rs), so a family is wholly on one Computer, and a
//   catalogue row carries no pull request (catalog.ts lists none);
// - Orchestra's number is how many chats the agent started: that many started chats, which are
//   no rows of their own; «working» is one of them at work, «wants» that many asking the person;
// - a fork's age is how long ago it was updated; `workingFor` (how long a turn has run) and the
//   moment a chat began to wait have no field yet in the core (the sidebar's data round adds
//   them): listed in `UNSEEDABLE`.

/** The scene's clock: every age and group is read against it (fixture.rs `now`). */
export const NOW = Date.parse("2026-11-28T15:00:00+01:00");
const HOME = "/Users/persona";

/** The owner's Bots of 1 Dec 2026 (bots=sidebar|rail), with the shapes whose rest differs most
 * from size to size: pinned as tiles a group of two Bots, an Orbital (squint), a round one and
 * Claude Code; an Orbital and a wide one (wedge) as rows. Pinned last first, as the sidebar lists
 * them. And the Mac mini's: one pinned (a tile among this Mac's, its name too long for it) and
 * one row, as its catalogue says them. */
export function botSet() {
  const bot = (id, name, shape, color, ageMin, extra = {}) => ({
    id, title: name, cwd: `${HOME}/.cadrega/bots/${id}`, provider: "claude", model: "", state: "completed", runId: null,
    updatedAt: NOW - ageMin * 60000, createdAt: NOW - ageMin * 60000 - 86400000, outcome: 1, seen: 1, readAt: NOW, projectless: true,
    bot: { name, label: "", description: "", shape, color, photo: "", display: "final" }, ...extra,
  });
  const conversations = [
    bot("bot-segretario", "Segretario", "squint", "blue", 3),
    bot("bot-release", "Release", "wedge", "gray", 40),
    bot("bot-cleaner", "Cleaner", "squint", "gray", 60),
    bot("bot-memorio", "Memorio", "blob", "red", 80),
    bot("bot-claude", "Claude", "claude-code", "original", 90),
    bot("bot-gruppo", "Segretario & Memorio", "hex", "blue", 20, { group: { members: ["bot-segretario", "bot-memorio"], createdBy: "bot-segretario", budget: 10 } }),
  ];
  const remote = { "Mac mini": [bot("bot-studio", "Pumpkin mini sul Mac", "pumpkin", "orange", 30, { pinned: true }), bot("bot-segretario2", "Segretario2", "squint", "violet", 10)] };
  return { conversations, pinned: ["bot-claude", "bot-memorio", "bot-cleaner", "bot-gruppo"], remote };
}
const ROOT = `${HOME}/progetti`;
const UNIT = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000, y: 31536000 };

/** Milliseconds in one of the kit's short ages: 18m, 12h, 1d, 2w, 4mo, 1y. */
export function ageMs(age) {
  const m = /^(\d+)(mo|s|m|h|d|w|y)$/.exec(age ?? "");
  if (!m) throw new Error(`not an age: ${age}`);
  return Number(m[1]) * UNIT[m[2]] * 1000;
}

/** The paired Computers of the kit, as a broker lists them. */
export const COMPUTERS = {
  MacBook: { pin: `${"B".repeat(42)}A`, machine: "laptop" },
  "Mac mini": { pin: `${"C".repeat(42)}A`, machine: "desktop" },
};

/** What the kit says that no field of the app's can hold yet. */
export const UNSEEDABLE = [
  "a fork on another Computer than its original (b-fam-4 on Mac mini): a family lives on one Computer",
  "a pull request on a paired Computer's chat: catalogue rows carry none",
];

const MACBOOK = { kind: "laptop", name: "MacBook" };
const MINI = { kind: "desktop", name: "Mac mini" };
const fermi = (id, title, n, ages) =>
  Array.from({ length: n }, (_, i) => ({ id: `${id}-${i + 1}`, title: `${title} (fork${i ? ` ${i + 1}` : ""})`, status: "none", age: ages[i % ages.length] }));

/** kit.ts BENCH, the scenario «banco» (b-fam and b-attiva-1 with Orchestra at work). */
export const BENCH = [
  { id: "b-solo", title: "Una chat sola, a riposo", status: "none", age: "2m" },
  { id: "b-solo-lunga", title: "Una chat sola che lavora, con un titolo lungo che non ci sta", status: "run", age: "1m" },
  { id: "b-solo-orch", title: "Chiede, con Orchestra", status: "ask", orchestra: { count: 4 }, age: "4m" },
  { id: "b-solo-pr", title: "Con pull request e Orchestra", status: "done", pr: { number: 1024, look: "open" }, orchestra: { count: 108 }, age: "6m" },
  { id: "b-solo-tutto", title: "Con tutto in fine riga", status: "failed", pr: { number: 8, look: "merged" }, orchestra: { count: 14 }, computer: MACBOOK, age: "8m" },
  {
    id: "b-fam", title: "Famiglia aperta con tutto in fine riga", status: "run", open: true, age: "10m",
    pr: { number: 8, look: "merged" }, orchestra: { count: 10, working: true }, computer: MACBOOK,
    forks: [
      { id: "b-fam-1", title: "Fork a riposo, solo l'età", status: "none", age: "3m", computer: MACBOOK },
      { id: "b-fam-2", title: "Fork che lavora, con pull request", status: "run", age: "12h", pr: { number: 11, look: "open" }, computer: MACBOOK },
      { id: "b-fam-3", title: "Fork con PR, Orchestra e un titolo lungo da troncare", status: "ask", age: "1d", pr: { number: 1024, look: "merged" }, orchestra: { count: 108 }, computer: MACBOOK },
      { id: "b-fam-4", title: "Fork su un altro Mac", status: "stopped", age: "2w", computer: MINI },
      { id: "b-fam-5", title: "Fork fallito", status: "failed", age: "4mo", computer: MACBOOK },
      { id: "b-fam-6", title: "Fork finito, in primo piano", status: "done", age: "1y", computer: MACBOOK },
    ],
  },
  {
    id: "b-uguali", title: "A me sembra che qua sia i test, sia il resto", status: "none", open: true, age: "20m",
    forks: [
      { id: "b-uguali-1", title: "A me sembra che qua sia i test, sia il resto", status: "none", age: "18h" },
      { id: "b-uguali-2", title: "A me sembra che qua sia i test, sia il resto", status: "stopped", age: "5d" },
    ],
  },
  { id: "b-chiusa", title: "Famiglia chiusa, tutti fermi", status: "none", open: false, orchestra: { count: 14 }, age: "1h", forks: fermi("b-chiusa", "Famiglia chiusa", 3, ["1d", "2w", "4mo"]) },
  {
    id: "b-attiva", title: "Famiglia chiusa, un fork lavora e uno chiede", status: "stopped", open: false, pr: { number: 37, look: "open" }, age: "2h",
    forks: [
      { id: "b-attiva-1", title: "Lavora, e la famiglia è chiusa", status: "run", age: "3m", orchestra: { count: 4, working: true } },
      { id: "b-attiva-2", title: "Chiede, e la famiglia è chiusa", status: "ask", age: "12h" },
      ...fermi("b-attiva-f", "Famiglia chiusa", 3, ["1d", "2w", "4mo"]),
    ],
  },
  { id: "b-grande", title: "Famiglia grande, dodici fork", status: "none", open: false, computer: MINI, age: "3h", forks: fermi("b-grande", "Famiglia grande", 12, ["3m", "12h", "1d", "2w", "4mo", "1y"]) },
  { id: "b-uno", title: "Un solo fork, chiusa", status: "none", open: false, age: "5h", forks: fermi("b-uno", "Un solo fork", 1, ["1d"]) },
  { id: "b-due", title: "Due fork, chiusa", status: "none", open: false, age: "6h", forks: fermi("b-due", "Due fork", 2, ["1d", "2w"]) },
];

/** The open family with everything at its row's end once more on this Mac, where a pull request
 * can be said (`l-` before the kit's ids): the bench's chat in front is its finished fork. */
const strip = ({ computer, ...k }) => k;
export const LOCAL_FAMILY = {
  ...strip(BENCH.find((k) => k.id === "b-fam")),
  id: "l-b-fam", title: "Qui: famiglia aperta con tutto in fine riga", age: "9m",
  forks: BENCH.find((k) => k.id === "b-fam").forks.map((f) => ({ ...strip(f), id: `l-${f.id}`, ...(f.id === "b-fam-6" ? { selected: true } : {}) })),
};

/** More projects than the kit's one, so Projects has several folders (kit.ts EXTRA_IDLE and its
 * project names). */
export const OTHER_PROJECTS = [
  { id: "x-1", title: "Rifare la pagina dei prezzi in inglese", status: "none", project: "sito-vetrina", provider: "grok", age: "6d" },
  { id: "x-2", title: "Indici mancanti sulle tabelle dei turni", status: "failed", project: "persistenza", provider: "codex", age: "1w", read: true },
  { id: "x-4", title: "Confronto tra i modelli locali", status: "none", project: "banco-modelli", provider: "codex", age: "4mo" },
  { id: "x-3", title: "Nota spese di novembre", status: "none", project: "Chat", provider: "claude", age: "2w" },
];

/** kit.ts ACTIVITY (and main.ts EXTRA_IDLE), in the app's groups: Richiede input, In corso,
 * Completate, Inattivo. `read`: the person has seen how it ended (it is no longer Completate). */
export const ACTIVITY = [
  { id: "a-1", title: "AgentChat v2 (fork 2)", status: "ask", project: "Cadrega-3", provider: "claude", age: "3m", forkOf: "i-1", pending: true },
  { id: "a-2", title: "Migrazione dello schema v16", status: "run", project: "persistenza", provider: "codex", age: "12m", workingFor: 720, pr: { number: 37, look: "open" }, orchestra: { count: 3, working: true, wants: 2 } },
  { id: "r-1", title: "fammi dei widget ui separati per la chat", status: "run", project: "Cadrega-3", provider: "claude", age: "1m", workingFor: 48, selected: true },
  { id: "r-2", title: "A me sembra che qua sia i test, sia il resto", status: "run", project: "Cadrega-3", provider: "codex", age: "2m", workingFor: 135, computer: MACBOOK },
  { id: "r-3", title: "AgentChat v2 (fork)", status: "run", project: "Cadrega-3", provider: "claude", age: "4m", workingFor: 260, forkOf: "i-1", pr: { number: 11, look: "open" }, orchestra: { count: 108, working: true } },
  { id: "r-4", title: "Apriamo una sessione dedicata", status: "run", project: "Chat", provider: "grok", age: "9m", workingFor: 3725, orchestra: { count: 14, working: true } },
  { id: "d-1", title: "In Cadrega 2 avevo un'animazione quando", status: "done", project: "Cadrega-3", provider: "claude", age: "18m" },
  { id: "d-2", title: "Sì, io dovrei avere il codice locale", status: "failed", project: "Cadrega-3", provider: "codex", age: "1h", forkOf: "i-1" },
  { id: "d-3", title: "Rivedi il testo della pagina dei prezzi", status: "done", project: "sito-vetrina", provider: "grok", age: "3h", pr: { number: 1024, look: "merged" }, computer: MINI },
  { id: "i-1", title: "AgentChat v2", status: "stopped", project: "Cadrega-3", provider: "claude", age: "18h", pr: { number: 8, look: "merged" }, orchestra: { count: 10 }, read: true },
  { id: "i-2", title: "A me sembra che qua sia i test, sia il resto", status: "stopped", project: "Cadrega-3", provider: "codex", age: "1d", computer: MACBOOK, read: true },
  { id: "i-3", title: "Appunti per il lancio", status: "none", project: "Chat", provider: "claude", age: "5d" },
  { id: "i-4", title: "Un titolo molto lungo che deve essere troncato bene anche qui", status: "none", project: "un-progetto-dal-nome-molto-lungo", provider: "grok", age: "2w", pr: { number: 204, look: "open" } },
  { id: "i-5", title: "Confronto tra i modelli locali", status: "none", project: "banco-modelli", provider: "codex", age: "4mo" },
  { id: "x-1", title: "Rifare la pagina dei prezzi in inglese", status: "none", project: "sito-vetrina", provider: "grok", age: "6d" },
  { id: "x-2", title: "Indici mancanti sulle tabelle dei turni", status: "failed", project: "persistenza", provider: "codex", age: "1w", read: true },
  { id: "x-3", title: "Nota spese di novembre", status: "none", project: "Chat", provider: "claude", age: "2w" },
];

/** Older chats at rest, so Inattivo has the kit's 118 and «Show more». */
const FILLER = Array.from({ length: 110 }, (_, i) => ({
  id: `f-${i + 1}`, title: `Una chat più vecchia, la numero ${i + 1}`, status: "none",
  project: ["Cadrega-3", "sito-vetrina", "persistenza", "banco-modelli"][i % 4], provider: ["claude", "codex", "grok"][i % 3], age: `${5 + i}w`,
}));

/** Activity's second line at its longest (the narrow sidebar's give-way): the longest phrases
 * the logic says, each with a four-figure pull request and a three-figure Orchestra. */
const LONG_PROJECT = "un-progetto-dal-nome-molto-lungo";
const big = { pr: { number: 1024, look: "open" }, project: LONG_PROJECT, provider: "codex" };
export const STRETTA = [
  { id: "s-1", title: "Aspetta un'approvazione da mesi", status: "ask", age: "11mo", ...big, orchestra: { count: 108 } },
  { id: "s-2", title: "Dodici risposte attese", status: "run", age: "11mo", workingFor: 30, ...big, orchestra: { count: 108, working: true, wants: 12 } },
  { id: "s-3", title: "Un turno lunghissimo", status: "run", age: "1m", workingFor: 359999, ...big, orchestra: { count: 108, working: true } },
  { id: "s-4", title: "Interrotta mesi fa", status: "stopped", age: "11mo", ...big, orchestra: { count: 108 } },
  { id: "s-5", title: "Fallita mesi fa", status: "failed", age: "11mo", ...big, orchestra: { count: 108 } },
  { id: "s-6", title: "Finita mesi fa", status: "done", age: "11mo", ...big, orchestra: { count: 108 } },
  { id: "s-7", title: "A riposo da mesi", status: "none", age: "11mo", ...big, orchestra: { count: 108 } },
];

/** The rest scene's catalogue: nothing at work and nothing moving, in both views. */
export const REST = [
  { id: "q-1", title: "Una chat a riposo", status: "none", age: "1h" },
  { id: "q-2", title: "Finita e non ancora letta", status: "done", age: "20m" },
  { id: "q-3", title: "Fallita, letta", status: "failed", age: "2h", read: true },
  { id: "q-4", title: "Interrotta, letta", status: "stopped", age: "3h", read: true },
  { id: "q-5", title: "Con pull request", status: "none", age: "1d", pr: { number: 42, look: "open" } },
  { id: "q-6", title: "Un'altra chat a riposo", status: "none", project: "sito-vetrina", age: "2d" },
];

/** The clock's scene: one chat that has waited for the person 20 s (its phrase says so every
 * second until its first minute), nothing at work, nothing else that moves. */
export const CLOCK = [
  { id: "w-1", title: "Aspetta una risposta da 20 secondi", status: "ask", age: "20s" },
  { id: "w-2", title: "Una chat a riposo", status: "none", age: "1h" },
  { id: "w-3", title: "Un'altra chat a riposo", status: "none", project: "sito-vetrina", age: "2d" },
];

/** «Per dopo»: the chats each data set saves (`later=1`, and always in the third view), as the
 * arrangement keeps them (sidebar-state.ts `Later`): how long ago saved, the reminder's moment,
 * the note. Activity's set fills the three groups: «Ora» (reminders come, one with a note), «Per
 * dopo» (no time: saved just now, a note, a long title with a pull request), «In arrivo» (today,
 * tomorrow, Monday, a later day). Projects' set: a quiet row, a row whose end gives way (a pull
 * request and Orchestra), a reminder come (the amber bookmark), a fork in an open family. */
export const SAVED = {
  activity: [
    { id: "i-3", saved: "2d", until: "2026-11-28T14:48:00+01:00", note: "Rileggere prima del lancio" },
    { id: "x-1", saved: "1w", until: "2026-11-28T13:00:00+01:00" },
    { id: "d-1", saved: "20s" },
    { id: "i-5", saved: "2h", note: "Confrontare con il nuovo modello appena esce" },
    { id: "i-4", saved: "5d" },
    { id: "x-3", saved: "1d", until: "2026-11-28T18:00:00+01:00" },
    { id: "x-2", saved: "3d", until: "2026-11-29T09:00:00+01:00" },
    { id: "i-1", saved: "6d", until: "2026-11-30T09:00:00+01:00" },
    { id: "f-1", saved: "2w", until: "2026-12-12T09:00:00+01:00" },
  ],
  // Nothing at work and nothing moving: a reminder still to come and one come (rest with saves).
  riposo: [
    { id: "q-1", saved: "1h", until: "2026-11-30T09:00:00+01:00" },
    { id: "q-6", saved: "2d", until: "2026-11-28T14:00:00+01:00" },
  ],
  banco: [
    { id: "b-solo", saved: "1h" },
    { id: "b-solo-pr", saved: "2d", until: "2026-11-28T14:00:00+01:00" },
    { id: "l-b-fam-2", saved: "3d", until: "2026-11-30T09:00:00+01:00" },
    { id: "x-1", saved: "1w", note: "Per la versione inglese" },
  ],
};

/** The saved chats of a data set (`<set>-locale` the same) as the fixture's `sidebar.later`, the
 * most recently saved first (as the reducer keeps them). */
export function savedOf(set) {
  const [name] = set.split("-");
  return (SAVED[name] ?? [])
    .map((s) => ({ id: s.id, at: NOW - ageMs(s.saved), ...(s.until ? { until: Date.parse(s.until) } : {}), ...(s.note ? { note: s.note } : {}) }))
    .sort((a, b) => b.at - a.at);
}

const folder = (project) => (project && project !== "Chat" ? `${ROOT}/${project}` : HOME);

/** A chat of the kit as the core keeps it, and what goes with it: its approval, its pull
 * request, the chats its agent started. `at`: its last moment; `created`: when it was made. */
function chat(k, { at, created, forkOf, fallbackProject }) {
  const project = k.project ?? fallbackProject;
  const id = k.id;
  const c = {
    id, title: k.title, cwd: folder(project), provider: k.provider ?? "claude", model: "",
    state: "completed", runId: null, updatedAt: at, createdAt: created, outcome: 1, seen: 1,
    ...(project === "Chat" ? { projectless: true } : {}),
    ...(forkOf ? { forkOf, forkRoot: forkOf } : {}),
  };
  const out = { chat: c, approvals: [], started: [], pr: null };
  switch (k.status) {
    case "run":
      // A turn under way since `workingFor` seconds (the core's `turnStartedAt`).
      Object.assign(c, { state: "running", runId: `run-${id}`, ...(k.workingFor != null ? { turnStartedAt: NOW - k.workingFor * 1000 } : {}) });
      break;
    case "ask":
      Object.assign(c, { state: "approval", runId: `run-${id}` });
      out.approvals.push({ id: `ap-${id}`, conversationId: id, runId: `run-${id}`, title: "Bash: cargo test --workspace", createdAt: at });
      break;
    case "done":
      Object.assign(c, { state: "completed", turnEndedAt: at, outcome: k.read ? 1 : 2, readAt: k.read ? at + 1000 : at - 60000 });
      break;
    case "failed":
      Object.assign(c, { state: "failed", turnEndedAt: at, outcome: k.read ? 1 : 2, readAt: k.read ? at + 1000 : at - 60000 });
      break;
    case "stopped":
      Object.assign(c, { state: "interrupted", turnEndedAt: at, readAt: at + 1000 });
      break;
    default:
      Object.assign(c, { readAt: at + 1000 });
  }
  if (k.pr) out.pr = { source: "created", pullRequest: { url: `https://github.com/persona/cadrega/pull/${k.pr.number}`, repository: "persona/cadrega", number: k.pr.number, title: k.title, state: k.pr.look, syncedAt: NOW } };
  if (k.orchestra) {
    const { count, working, wants = 0 } = k.orchestra;
    const asks = [];
    for (let i = 0; i < count; i++) {
      const childId = `${id}-o${i + 1}`;
      const busy = (working && i === 0) || i < (working ? 1 : 0) + wants;
      const asking = i >= (working ? 1 : 0) && i < (working ? 1 : 0) + wants;
      const child = {
        id: childId, title: `Avviata ${i + 1}`, cwd: c.cwd, provider: c.provider, model: "", updatedAt: at - (i + 1) * 1000, createdAt: at - (i + 1) * 1000, outcome: 1, seen: 1,
        state: asking ? "approval" : busy ? "running" : "completed", runId: busy ? `run-${childId}` : null,
        orchestra: { parent: id, root: id, depth: 1, key: `k${i + 1}`, context: "new", shown: false, ...(busy ? { live: { runId: `run-${childId}`, turnId: `turn-${childId}`, startedAt: at - 60000, by: "starter" } } : { report: { status: "completed", read: true, at: at - 120000, startedAt: at - 180000, runId: `r-${childId}`, turnId: `t-${childId}` } }) },
      };
      out.started.push(child);
      // The oldest ask as old as the chat's own moment (the kit's age).
      if (asking) asks.push({ chat: childId, at: at + 1000 * (i - (working ? 1 : 0)), kind: "question" });
    }
    if (asks.length) c.orchestraAsks = asks;
  }
  return out;
}

/** A broker's frames for the paired Computers that have rows. */
function brokerFrames(rowsByComputer) {
  const named = Object.keys(rowsByComputer);
  if (!named.length) return [];
  const status = { reach: { state: "reachable" }, access: { state: "ok" }, version: { state: "same", here: "1" } };
  const list = named.map((name) => ({ computer: COMPUTERS[name].pin, name, incarnation: "1:2:3", status, seenAt: NOW, machine: COMPUTERS[name].machine }));
  const catalogs = named.map((name) => {
    const rows = rowsByComputer[name].map((c) => {
      const row = { ...c, waiting: c.state === "approval" };
      for (const k of ["model", "forkOf", "permissions"]) delete row[k];
      if (row.runId == null) delete row.runId;
      // A catalogue row says a started chat's place by presence (catalog.ts `catalogRowSchema`).
      if (c.orchestra) {
        const { parent, root, depth, live, report } = c.orchestra;
        row.orchestra = { parent, root, depth, ...(live ? { live: true } : {}), ...(report ? { report: { status: report.status, at: report.at, read: true } } : {}) };
      }
      return row;
    });
    // Its projects, as its core lists them (catalog.ts `projects`): every folder with a row, so
    // that a new chat can be started in one from here (a folder's «Nuova chat»).
    const cwds = [...new Set(rows.map((r) => r.cwd))];
    const projects = { items: cwds.map((cwd) => ({ cwd, pinned: false, hidden: false, chats: rows.filter((r) => r.cwd === cwd).length, origin: null, upstream: null, branch: null })), total: cwds.length, defaultCwd: null };
    return { type: "catalog", computer: COMPUTERS[name].pin, incarnation: "1:2:3", generation: { start: "00112233aabbccdd", n: 1 }, live: true, seenAt: NOW, total: rows.length, rows, projects };
  });
  return [{ type: "computers", list }, ...catalogs];
}

/** The catalogue of one of the scene's data sets: `banco` (Projects: kit.ts BENCH and three
 * more projects), `activity` (kit.ts ACTIVITY with Inattivo's 118), `riposo` (nothing moving) or
 * `orologio` (one phrase alive, nothing else moving); `<set>-locale` the same with every chat
 * on this Mac (no paired Computer: the moveset's walk passes every row).
 * Answers the fixture's `bootstrap` and `broker`, the families shown open, the chat in front. */
export function catalogue(set, { remote: extra = {} } = {}) {
  const [name, only] = set.split("-");
  const kits = { banco: [...BENCH, LOCAL_FAMILY, ...OTHER_PROJECTS], activity: [...ACTIVITY, ...FILLER], riposo: REST, orologio: CLOCK, stretta: STRETTA }[name];
  if (!kits || (only && only !== "locale")) throw new Error(`no data set ${set} (banco, activity, riposo, orologio, stretta, each with -locale)`);
  const local = [], approvals = [], pullRequests = {}, remote = {}, open = [];
  let selected = null;
  // A family's chats were made in its order of creation: the original first, its forks after,
  // the kit's first fork last (the app lists forks newest first).
  const add = (k, { forkOf, computer, created }) => {
    const at = NOW - ageMs(k.age);
    const made = chat(k, { at, created: created ?? at, forkOf, fallbackProject: "Cadrega-3" });
    if (k.selected) selected = computer ? `${COMPUTERS[computer.name].pin}/chat/${k.id}` : k.id;
    if (computer) {
      // A paired Computer's catalogue says neither approvals nor pull requests.
      (remote[computer.name] ??= []).push(made.chat, ...made.started);
      return;
    }
    local.push(made.chat, ...made.started);
    approvals.push(...made.approvals);
    if (made.pr) pullRequests[k.id] = [made.pr];
  };
  for (const k of kits) {
    // A family on a Computer lives there whole (the original's Computer).
    const computer = only ? undefined : k.computer;
    const forks = k.forks ?? [];
    const born = NOW - ageMs("1y") - ageMs("1d");
    add(k, { computer, created: forks.length ? born : undefined });
    forks.forEach((f, i) => add(f, { forkOf: k.id, computer, created: born + (forks.length - i) * 60000 }));
    if (forks.length && k.open) open.push(k.id);
  }
  // Rows a scene adds to a paired Computer's catalogue (the Bots of bots=…).
  for (const [name, rows] of Object.entries(extra)) (remote[name] ??= []).push(...rows);
  return {
    bootstrap: { conversations: local.sort((a, b) => b.updatedAt - a.updatedAt), approvals, defaultCwd: `${ROOT}/Cadrega-3`, providers: [], pullRequests },
    broker: brokerFrames(remote),
    openFamilies: open,
    selected,
  };
}
