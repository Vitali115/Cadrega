// Real work in a running shell's chats, for the heavy scene (docs/shell.md, "A heavy scene to
// try by hand"). It reaches the shell's own core through the file the shell writes
// (CADREGA_SHELL_CORE_FILE), and only the scene's chats: those whose project is under
// /tmp/cadrega-carico/.
//
//   node scripts/shell/load-run.mjs --core-file <path> [--chats 8] [--minutes 20]
//        [--effort medium] [--codex 0] [--no-terminals] [--let-finish]
//
// In every chat of the scene a terminal starts printing a line every quarter second (a
// server's log), unless one is already running there. In the first `--chats` chats a long
// task goes to the newest Haiku the catalog has, on Claude's default account, which must be
// a claude.ai sign-in (load-start.mjs's --claude-home chooses which): explore the project, a plan, the tests and the failing one fixed, two
// subagents, the backlog's items across several files, tests run again, a long Markdown
// report. When a run ends a follow-up starts (the backlog's next items), until `--minutes`
// have passed; then the runs still going are stopped, unless `--let-finish`. `--codex N`
// gives the last N of those chats to Codex's smallest model instead (its own default
// account), when the catalog has it. Every 15 s it says how many runs are live.
import { coreFromFile, flag, has, inScenes, log, rpc } from "./load-common.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const coreFile = flag("--core-file");
if (!coreFile) {
  console.error("usage: node scripts/shell/load-run.mjs --core-file <path> [--chats 8] [--minutes 20] [--effort medium] [--codex 0] [--no-terminals] [--let-finish]");
  process.exit(2);
}
const minutes = Number(flag("--minutes", "20"));
const wanted = Number(flag("--chats", "8"));
const effort = flag("--effort", "medium");
const codexChats = Number(flag("--codex", "0"));
const tag = flag("--tag", "");
const say = (...a) => log(...(tag ? [`${tag}`] : []), ...a);
const deadline = Date.now() + minutes * 60_000;

const core = await coreFromFile(coreFile);
const scene = (await rpc(core, { method: "bootstrap" })).conversations
  .filter((c) => inScenes(c.cwd) && !c.bot)
  .sort((a, b) => a.cwd.localeCompare(b.cwd, "en", { numeric: true }));
if (!scene.length) throw new Error("this core has no chat in /tmp/cadrega-carico: not a scene's shell?");

// ── The account: Claude's default, signed in with a claude.ai subscription and nothing else. ──
const accounts = await rpc(core, { method: "accounts.list" }, 60_000);
const claude = accounts.find((a) => a.id === "claude:default");
if (claude?.state !== "connected" || claude.kind !== "account" || claude.authType !== "claude.ai")
  throw new Error(`Claude's default account is not a claude.ai sign-in here (${claude?.state ?? "missing"}, ${claude?.authType ?? "?"}): no run is sent`);
say(`Claude: the default account, ${claude.authType} (${claude.plan ?? "subscription"})`);

// ── The models: the newest Haiku, and Codex's smallest tier if asked. ──
const catalog = await rpc(core, { method: "models.list" }, 120_000);
const version = (m) => (/(\d+)(?:[.-](\d+))?/.exec(m.resolvedModel ?? m.label)?.slice(1) ?? []).map((n) => Number(n ?? 0));
const newest = (list) => list.sort((a, b) => Number(!!a.secondary) - Number(!!b.secondary) || version(b)[0] - version(a)[0] || version(b)[1] - version(a)[1])[0];
const haiku = newest(catalog.models.filter((m) => m.provider === "claude" && (m.providerInstanceId ?? "claude:default") === "claude:default" && /haiku/i.test(`${m.model} ${m.label} ${m.resolvedModel ?? ""}`)));
if (!haiku) throw new Error(`the catalog has no Haiku on Claude's default account: ${JSON.stringify(catalog.errors)}`);
const codexSignedIn = accounts.some((a) => a.id === "codex:default" && a.state === "connected");
const luna = codexChats && codexSignedIn ? newest(catalog.models.filter((m) => m.provider === "codex" && (m.providerInstanceId ?? "codex:default") === "codex:default" && /luna|mini/i.test(`${m.model} ${m.label}`))) : undefined;
if (codexChats && !luna) say("Codex: no small model in the catalog, every chat goes to Haiku", JSON.stringify(catalog.errors.codex ?? ""));
const pick = (m, fallback) => (m.efforts?.includes(effort) ? effort : m.efforts?.length ? (m.efforts.includes(fallback) ? fallback : m.effort) : "");
const selections = {
  claude: { provider: "claude", providerInstanceId: "claude:default", model: haiku.model, effort: pick(haiku, "medium"), fast: false, label: `${haiku.label} (${haiku.resolvedModel ?? haiku.model})` },
  ...(luna ? { codex: { provider: "codex", providerInstanceId: "codex:default", model: luna.model, effort: pick(luna, "low"), fast: false, label: luna.label } } : {}),
};

// ── A terminal printing steadily in every chat of the scene. ──
const STEADY = `i=0; while true; do i=$((i+1)); printf '%s  GET /api/note/%d  200  %dms\\n' "$(date +%H:%M:%S)" "$i" "$((RANDOM % 90 + 3))"; if [ $((i % 12)) -eq 0 ]; then printf '%s  \\033[33mlento\\033[0m  /api/report  %dms\\n' "$(date +%H:%M:%S)" "$((RANDOM % 900 + 300))"; fi; sleep 0.25; done`;
if (!has("--no-terminals")) {
  let opened = 0;
  for (const c of scene) {
    const env = await rpc(core, { method: "environment.list", conversationId: c.id });
    if (env.resources.some((r) => r.kind === "terminal" && r.status === "running")) continue;
    await rpc(core, { method: "terminal.open", conversationId: c.id, command: STEADY, title: "Log del server", cols: 100, rows: 30 });
    opened++;
  }
  say(`terminals: ${opened} started, ${scene.length - opened} already running`);
}

// ── The tasks. ──
const RULES = "Regole: lavora solo dentro questa cartella; niente rete e niente installazioni di pacchetti (non servono); non fare commit.";
function firstTask(c, provider) {
  const ts = existsSync(join(c.cwd, "package.json"));
  const test = ts ? "node --test" : "python3 -m unittest discover -s tests -v";
  const plan = provider === "claude" ? "la lista delle attività (TodoWrite)" : "il piano (lo strumento del piano)";
  const agents = provider === "claude" ? "Avvia due subagenti in parallelo con lo strumento Task" : "Se puoi avviare subagenti fallo con due in parallelo, altrimenti fai tu le due revisioni";
  return `Lavora su questo progetto come in una lunga sessione di sviluppo. È una prova di carico: fai tutti i passi, nell'ordine, senza fermarti prima della fine, e mostra il lavoro.

1. Esplora il repository: \`ls -R\`, \`git log --stat\`, \`git status\`, poi leggi README.md, BACKLOG.md e ogni file sorgente e di test.
2. Scrivi ${plan} con almeno 8 voci e tienila aggiornata a ogni passo.
3. Esegui i test (\`${test}\`) e mostra l'output. Almeno un test fallisce: trova la causa nel codice, correggila e rilancia i test.
4. ${agents}: il primo rilegge tutto il codice sorgente cercando bug e casi limite non gestiti, il secondo elenca i test che mancano. Usa le loro risposte nei passi seguenti.
5. Fai le prime tre voci ancora aperte di BACKLOG.md, una alla volta: leggi i file coinvolti, modifica più file, aggiungi i test, esegui tutti i test e mostra l'output, poi segna la voce come fatta in BACKLOG.md.
6. Aggiungi almeno otto test per i casi limite trovati e falli passare.
7. Esegui i comandi di esempio del README per mostrare il programma al lavoro, poi \`git diff --stat\`.
8. Aggiungi a README.md una sezione «Architettura» che spiega i moduli e come si parlano.
9. Chiudi con un resoconto lungo in Markdown: un titolo per ogni passo, una tabella dei file toccati con le righe aggiunte e tolte, blocchi di codice con le modifiche più importanti, i comandi eseguiti con il loro esito, e i rischi che restano.

${RULES} ${ts ? "Basta Node 24, che esegue il TypeScript da sé." : "Bastano Python 3 e la sua libreria standard."}`;
}
function followUp(c, provider) {
  const ts = existsSync(join(c.cwd, "package.json"));
  const test = ts ? "node --test" : "python3 -m unittest discover -s tests -v";
  const review = provider === "claude" ? "Fai rivedere le modifiche a un subagente (strumento Task)" : "Rivedi le modifiche come farebbe un revisore esterno (con un subagente, se puoi)";
  return `Continua con lo stesso metodo, sempre come prova di carico: fai tutto senza fermarti prima della fine.

1. Rileggi BACKLOG.md e \`git diff --stat\` per vedere a che punto sei, e aggiorna il piano.
2. Fai le prossime due voci ancora aperte di BACKLOG.md (se sono finite, aggiungine tre sensate e falle): per ciascuna leggi i file coinvolti, modifica più file, aggiungi test, esegui tutti i test (\`${test}\`) e mostra l'output, poi segnala come fatta.
3. ${review} e applica le correzioni proposte; rilancia i test.
4. Esegui un comando di esempio del README e \`git diff --stat\`.
5. Chiudi con un resoconto lungo in Markdown, con una tabella dei file toccati e blocchi di codice delle parti nuove.

${RULES}`;
}

// ── The runs. ──
const driven = scene.slice(0, Math.max(0, wanted)).map((c, i, all) => ({
  id: c.id,
  title: c.title,
  cwd: c.cwd,
  provider: luna && i >= all.length - codexChats ? "codex" : "claude",
  runs: 0,
  failures: 0,
  waitUntil: 0,
  live: false,
}));
const count = { started: 0, completed: 0, failed: 0, interrupted: 0 };
say(`${driven.length} of ${scene.length} chats get runs for ${minutes} min: ${Object.entries(selections)
  .filter(([p]) => driven.some((d) => d.provider === p))
  .map(([p, s]) => `${driven.filter((d) => d.provider === p).length} on ${s.label}${s.effort ? `, effort ${s.effort}` : ""}`)
  .join("; ")}`);

async function start(d) {
  // A chat whose turns never completed one (a sign-in refused, say) starts from the beginning.
  const first = !(await rpc(core, { method: "turns.list", conversationId: d.id, limit: 50 })).some((t) => t.status === "completed");
  const { label, ...selection } = selections[d.provider];
  try {
    await rpc(core, { method: "run.start", conversationId: d.id, text: first ? firstTask(d, d.provider) : followUp(d, d.provider), selection });
    d.runs++;
    d.live = true;
    count.started++;
    say(`→ ${d.title}: ${first ? "first task" : `follow-up ${d.runs - 1}`} (${label})`);
  } catch (error) {
    d.failures++;
    d.waitUntil = Date.now() + 30_000 * d.failures;
    say(`✗ ${d.title}: could not start: ${error.message}`);
  }
}

let stopping = false;
const stop = () => (stopping = true);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
let lastReport = Date.now(),
  unanswered = 0;
while (!stopping && Date.now() < deadline) {
  const boot = await rpc(core, { method: "bootstrap" }, 15_000).catch(() => null);
  // The shell quit, and its core with it.
  if (!boot && ++unanswered >= 5) {
    say("the core no longer answers: the shell is gone");
    process.exit(0);
  }
  if (!boot) {
    await sleep(3000);
    continue;
  }
  unanswered = 0;
  const conversations = new Map(boot.conversations.map((c) => [c.id, c]));
  for (const d of driven) {
    const c = conversations.get(d.id);
    if (!c) continue;
    const busy = !!c.runId || ["running", "approval", "cancelling"].includes(c.state);
    if (busy) continue;
    if (d.live) {
      d.live = false;
      const outcome = ["completed", "failed", "interrupted"].includes(c.state) ? c.state : "completed";
      count[outcome]++;
      if (outcome === "failed") {
        d.failures++;
        d.waitUntil = Date.now() + 30_000 * d.failures;
      } else (d.failures = 0), (d.waitUntil = Date.now() + 3000);
      say(`${outcome === "completed" ? "✓" : "✗"} ${d.title}: run ${d.runs} ${outcome}${c.resume?.failure ? ` (${c.resume.failure.message ?? c.resume.failure.kind ?? ""})` : ""}`);
    }
    if (d.failures >= 3) continue;
    if (Date.now() >= d.waitUntil) await start(d);
  }
  if (Date.now() - lastReport >= 15_000) {
    lastReport = Date.now();
    const live = driven.filter((d) => {
      const c = conversations.get(d.id);
      return c && (!!c.runId || c.state === "running");
    });
    const waiting = driven.filter((d) => conversations.get(d.id)?.state === "approval").length;
    const left = Math.max(0, Math.round((deadline - Date.now()) / 1000));
    say(`live ${live.length}/${driven.length}${waiting ? ` (${waiting} waiting for an answer)` : ""} · started ${count.started} · completed ${count.completed} · failed ${count.failed} · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`);
  }
  await sleep(3000);
}

// ── The end: the runs still going are stopped, unless they may finish. ──
if (has("--let-finish") && !stopping) say("time is up: the runs going on finish on their own");
else {
  const now = new Map(((await rpc(core, { method: "bootstrap" }, 15_000).catch(() => null))?.conversations ?? []).map((c) => [c.id, c]));
  const going = driven.filter((d) => {
    const c = now.get(d.id);
    return c && (c.runId || ["running", "approval"].includes(c.state));
  });
  await Promise.all(going.map((d) => rpc(core, { method: "run.cancel", conversationId: d.id }).catch((error) => say(`${d.title}: not stopped: ${error.message}`))));
  say(`${stopping ? "stopped" : "time is up"}: ${going.length} runs stopped · started ${count.started} · completed ${count.completed} · failed ${count.failed}`);
}
process.exit(0);
