// The map of Orchestra's notices (docs/orchestra.md, "Dove la persona vede gli avvisi"): staged
// scenes, no core, no provider, and a picture of each notice where the person sees it.
//
//   cargo build --release -p cadrega-shell
//   node scripts/shell/avvisi.mjs [out=.test-data/avvisi] [bin=target/release/cadrega-shell] [only=riga,menu,…]
//
// Writes the scenes to <out>/scene-*.json and the pictures to <out>/*.png:
//
// - riga: the sidebar's Activity, the first chat in Richiede input with the Orchestra mark amber
//   and how many of its chats ask (fixture.rs, `--fixture`);
// - menu: the Orchestra menu on that row: «Chiedono a te», a failed and a stuck chat, notes, a
//   queued chat with a priority, a branch past its budget, what each used;
// - budget-tre-quarti, budget-finito: the menu at three quarters of the budget, and with it used
//   («Il budget di $15 è finito.», «Concedi altri $15»);
// - fork, fork-senza: the chat menu's «Crea un fork» with «Con le chat avviate» and «Senza le
//   chat avviate», then the second pressed (the menu stays open, the check moves);
// - righe: the started chats' rows in their starter's timeline (`--worklog-view … --shot`);
// - memoria: a fork's memory of a chat that stayed with the original, in the fork's timeline.
//
// The scenes answer what the core would (`staged`: `orchestra.chats`, the settings); nothing is
// asked of any core. Everything runs with the live app's variables taken away.
import { launchShellSync } from "../check-shell.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/avvisi"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "")
  .split(",")
  .filter(Boolean);
mkdirSync(out, { recursive: true });

// A Friday afternoon in Rome: the reset at 18:20 is today.
process.env.TZ = "Europe/Rome";
const now = Date.parse("2026-11-14T17:30:00+01:00");
const min = 60_000;
const id = (name) => `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`;
const cwd = "/Users/persona/progetti/cadrega";

const chat = (name, title, provider, patch = {}) => ({
  id: id(name),
  title,
  cwd,
  provider,
  model: { claude: "claude-opus-5-5", codex: "gpt-6.1-sol", grok: "grok-4.7", meta: "muse-spark-1.3" }[provider] ?? "",
  state: "idle",
  runId: null,
  updatedAt: now - 2 * min,
  createdAt: now - 40 * min,
  ...patch,
});
const started = (name, title, provider, link, patch = {}) =>
  chat(name, title, provider, {
    orchestra: { parent: id("dir"), root: id("dir"), depth: 1, key: name, context: "prompt", ...link },
    ...patch,
  });
const live = (name) => ({ live: { runId: `run-${name}`, turnId: `turn-${name}`, startedAt: now - 20 * min, by: "starter" } });

const failure = { class: "usage_limit", message: "You've hit your usage limit", resetAt: Date.parse("2026-11-14T18:20:00+01:00"), evidence: "structured", retryable: false };
const asks = [
  { chat: id("rev"), at: now - 6 * min, kind: "question", approval: id("ap1"), question: "Uso il branch main o apro codex/login?", offered: true },
  { chat: id("test"), at: now - 3 * min, kind: "permission", approval: id("ap2"), question: "Bash: pnpm test --filter core" },
];

/** The tree: a person's chat that directs, and the chats its agent started. */
function conversations({ over = false, ask = true, budget = 15 } = {}) {
  return [
    chat("dir", "Rifai il login con le passkey", "claude", {
      state: "completed",
      turnEndedAt: now - 25 * min,
      readAt: now - 20 * min,
      // The newest: the first of its group in every scene, where the pictures press it.
      updatedAt: now,
      orchestraBudget: budget,
      ...(ask ? { orchestraAsks: asks } : {}),
      ...(over ? { orchestraOver: { at: now - 2 * min } } : {}),
    }),
    started("rev", "Revisione del flusso", "codex", { role: "revisione", ...live("rev") }, { state: ask ? "approval" : "running", runId: "run-rev" }),
    started("test", "Test end-to-end", "claude", { role: "test", ...live("test") }, { state: ask ? "approval" : "running", runId: "run-test" }),
    started("doc", "Documentazione", "grok", { role: "docs", report: { turnId: "t", runId: "r", status: "failed", startedAt: now - 30 * min, at: now - 9 * min, failure } }, { state: "failed" }),
    started("bench", "Banco delle prestazioni", "claude", { role: "banco", ...live("bench") }, { state: "running", runId: "run-bench" }),
    started("trad", "Traduzioni", "meta", { role: "i18n", pending: { text: "…", at: now - 4 * min }, priority: 1 }),
    started(
      "rev2",
      "Controllo accessibilità",
      "claude",
      { parent: id("rev"), depth: 2, role: "a11y", budget: 5, overBudget: { at: now - 5 * min, spent: 5.4 }, report: { turnId: "t", runId: "r", status: "completed", startedAt: now - 30 * min, at: now - 8 * min }, notes: [{ id: "n1", at: now - 7 * min, text: "x" }, { id: "n2", at: now - 6 * min, text: "y" }] },
      { state: "completed" },
    ),
    chat("login", "Sistema il redirect dopo il login", "codex", { state: "completed", turnEndedAt: now - 3 * min, readAt: now - 90 * min, updatedAt: now - 3 * min }),
    chat("notes", "Note di rilascio 3.2", "claude", { state: "running", runId: "run-notes", updatedAt: now - 30_000 }),
    chat("old", "Idee per la Panoramica", "claude", { state: "completed", turnEndedAt: now - 3 * 86_400_000, readAt: now - 2 * 86_400_000, updatedAt: now - 3 * 86_400_000 }),
  ];
}

/** What `orchestra.chats` answers for the first chat: each chat's presence, and the tree. */
function told({ spent, over = false, budget = 15 } = {}) {
  const p = (name, extra) => ({ id: id(name), key: name, ...extra });
  return {
    chats: [
      p("rev", { state: "approval", asks: true, spent: { tokens: 412_000, cost: 1.84 }, branch: { tokens: 1_310_000, cost: 7.24 }, under: [p("rev2", { state: "completed", spent: { tokens: 898_000, cost: 5.4 }, budget: 5, overBudget: true, notes: 2 })] }),
      p("test", { state: "approval", asks: true, spent: { tokens: 96_000, cost: 0.41 } }),
      p("doc", { state: "failed", failure, spent: { tokens: 230_000, cost: 0.92 } }),
      p("bench", { state: "running", doing: "running: pnpm bench", stalled: now - 12 * min, spent: { tokens: 640_000, cost: 2.88 } }),
      p("trad", { state: "queued", priority: 1 }),
    ],
    scores: [],
    tree: {
      chats: { used: 6, limit: 24, more: 0 },
      atOnce: { working: 3, queued: 1, limit: 4 },
      depth: { used: 2, limit: 2 },
      spent: { tokens: 2_900_000, cost: spent },
      budget: { limit: budget, more: 0, own: true, ...(over ? { reached: { at: now - 2 * min } } : {}) },
    },
  };
}

const sidebar = { view: { groupBy: "status", sortBy: "updated", direction: "desc", filter: "all", metadata: false, emptyGroups: false } };
const settings = { enabled: true, budget: 0, forkChats: "copy", stallMinutes: 10 };
function scene(name, options) {
  const file = join(out, `scene-${name}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        now,
        bootstrap: { conversations: conversations(options), approvals: [], defaultCwd: cwd, providers: [] },
        sidebar,
        selected: id("dir"),
        staged: { [`orchestra.chats:${id("dir")}`]: told(options), "orchestra.settings.get": settings },
      },
      null,
      1,
    ),
  );
  return file;
}

/** The starter's timeline: its turn, which started the chats, each a row of it. */
function timeline({ fork = false } = {}) {
  const run = "run-dir";
  const at = now - 40 * min;
  const row = (name, title, provider, status, extra = {}) => ({
    id: `row-${name}`,
    conversationId: id(fork ? "fork" : "dir"),
    runId: run,
    turnId: "turn-dir",
    kind: "tool",
    title,
    text: "",
    status: "completed",
    provider,
    activity: { kind: "agent", agentId: id(name), agentStatus: status, resolution: "session", chat: { id: id(name), key: name, ...extra } },
  });
  // Each started chat on a line of its own: the agent says a word between them, as it does.
  const said = (n, text) => ({ id: `c${n}`, conversationId: id("dir"), runId: run, turnId: "turn-dir", kind: "assistant", title: "", text, status: "completed", provider: "claude", responsePhase: "commentary" });
  const items = [
    { id: "u1", conversationId: id("dir"), runId: run, turnId: "turn-dir", kind: "user", title: "", text: "Rifai il login con le passkey: dividi il lavoro tra più chat, con un budget di 15 dollari.", status: "completed", provider: "claude", createdAt: at },
    said(1, "Una chat rivede il flusso."),
    row("rev", "Revisione del flusso", "codex", "running", { role: "revisione" }),
    said(2, "Una scrive la documentazione."),
    row("doc", "Documentazione", "grok", "failed", { role: "docs" }),
    said(3, "Una misura le prestazioni."),
    row("bench", "Banco delle prestazioni", "claude", "running", { role: "banco" }),
    said(4, "Le traduzioni passano prima delle altre in coda."),
    row("trad", "Traduzioni", "meta", "waiting", { role: "i18n" }),
    said(5, "La revisione ha avviato un controllo dell'accessibilità."),
    row("rev2", "Controllo accessibilità", "claude", "completed", { role: "a11y" }),
    { id: "a1", conversationId: id("dir"), runId: run, turnId: "turn-dir", kind: "assistant", title: "", text: "Ho avviato cinque chat: ti avviso quando rispondono.", status: "completed", provider: "claude", responsePhase: "final" },
  ].map((item, order) => ({ order: order + 1, seq: order + 1, createdAt: at + order * 1000, ...item }));
  const presence = (name, title, provider, extra) => ({
    id: id(name),
    kind: "agent",
    name: title,
    status: extra.state === "running" || extra.state === "queued" ? "running" : "completed",
    provider,
    chat: { id: id(name), key: name, title, provider, ...extra },
  });
  const executions = [
    presence("rev", "Revisione del flusso", "codex", { role: "revisione", state: "approval", asks: true, notes: 1, ...(fork ? { elsewhere: id("rev"), state: "running", asks: false, doing: "reading login.ts" } : {}) }),
    presence("doc", "Documentazione", "grok", { role: "docs", state: "failed", failure, ...(fork ? { elsewhere: id("doc") } : {}) }),
    presence("bench", "Banco delle prestazioni", "claude", { role: "banco", state: "running", doing: "running: pnpm bench", stalled: now - 12 * min, ...(fork ? { elsewhere: id("bench") } : {}) }),
    presence("trad", "Traduzioni", "meta", { role: "i18n", state: "queued", priority: 1, ...(fork ? { elsewhere: id("trad") } : {}) }),
    presence("rev2", "Controllo accessibilità", "claude", { role: "a11y", state: "completed", budget: 5, overBudget: true, notes: 2, ...(fork ? { elsewhere: id("rev2") } : {}) }),
  ];
  const turns = [{ id: "turn-dir", conversationId: id("dir"), runId: run, status: "completed", startedAt: at, endedAt: at + 90_000, startSeq: 1, endSeq: 14 }];
  return { chat: id(fork ? "fork" : "dir"), now, timeZone: "Europe/Rome", items, turns, executions, diffs: {}, history: {}, conversations: [], attachments: null };
}

const env = { ...process.env, CADREGA_DATA_DIR: join(out, "data"), CADREGA_SHELL_SIZE: "1450x950" };
for (const key of Object.keys(env)) if (key.startsWith("CADREGA_") && !["CADREGA_DATA_DIR", "CADREGA_SHELL_SIZE"].includes(key)) delete env[key];
delete env.CLAUDE_CONFIG_DIR;
const run = (name, args) => {
  if (only.length && !only.includes(name)) return;
  const picture = join(out, `${name}.png`);
  const r = launchShellSync(bin, [...args, "--shot", picture, ...(args.includes("--worklog-view") ? ["3"] : ["4"])], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, encoding: "utf8", timeout: 60_000 });
  console.log(`${name}: ${r.status === 0 ? picture : `failed (${r.status}) ${r.stderr.slice(-400)}`}`);
};

const asked = scene("chiedono", { spent: 6.2 });
const three = scene("tre-quarti", { ask: false, spent: 11.5 });
const used = scene("finito", { ask: false, over: true, spent: 15.2 });
// Where the controls are in a 1450 × 950 window, as the pictures show them.
const marker = option("mark", "352 199");
run("riga", ["--fixture", asked]);
run("menu", ["--fixture", asked, "--input", `wait 1500; click ${marker}; wait 800`]);
run("budget-tre-quarti", ["--fixture", three, "--input", `wait 1500; click ${marker}; wait 800`]);
run("budget-finito", ["--fixture", used, "--input", `wait 1500; click ${marker}; wait 800`]);
const header = option("header", "1334 25");
const forkRow = option("forkrow", "1247 326");
run("fork", ["--fixture", asked, "--input", `wait 1500; click ${header}; wait 600; move ${forkRow}; wait 600`]);
// «Senza le chat avviate» pressed: the menu stays, the check moves to it.
const without = option("without", "1052 360");
run("fork-senza", ["--fixture", asked, "--input", `wait 1500; click ${header}; wait 600; move ${forkRow}; wait 600; move ${without}; wait 200; down ${without}; up ${without}; wait 500`]);
for (const [name, fork] of [
  ["righe", false],
  ["memoria", true],
]) {
  const file = join(out, `scene-${name}.json`);
  writeFileSync(file, JSON.stringify(timeline({ fork }), null, 1));
  run(name, ["--timeline-proto", "--worklog-view", file, "--width", "760"]);
}
