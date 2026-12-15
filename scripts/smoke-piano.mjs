// The turn plan's bench (docs/piano-di-turno.md): real Claude turns through the real core, on a
// fresh data folder, over a fixed set of requests, measuring how the model keeps the list. It uses
// the Claude sign-in of this Mac (the person's Claude.ai subscription: any API key in the
// environment is left out) and spends its limits: opt in with CADREGA_NATIVE_SMOKE=1. Never part
// of the default suite.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-piano.mjs [report.json] [haiku|opus|sonnet|<model id>…]
//        [--only name,name] [--claude-home <folder>]
//
// Claude runs on the core's default account, which follows CLAUDE_CONFIG_DIR as the app's does
// (as scripts/shell/load-start.mjs): `--claude-home` names one of the app's own profile folders
// (~/.cadrega/claude-accounts/<data folder's>/<profile>); without it, ~/.claude. Before anything
// starts, that sign-in must be a claude.ai subscription: never an API key. Its Claude Code writes
// the bench's session transcripts into that folder's projects/, as any session of it does.
//
// Through clean.sh when started from a shell inside Cadrega (it strips the live app's variables).
// For each request it records: whether a list appeared; whether the first update_plan rode in the
// same message as the turn's first tool call; how many tool calls came before the list; how many
// updates; how many messages were spent on the tool alone; refused calls; the list as it ended; and
// whether the answer repeated the steps; and, for a run that ended regularly, how many steps it
// left pending (the core completes the steps in progress at a regular end, never a pending one). The message grouping is read from the session's own Claude
// Code transcript (~/.claude/projects/…): Cadrega's journal never holds the tool's raw calls.
import { execFileSync, fork } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

if (process.env.CADREGA_NATIVE_SMOKE !== "1") throw new Error("This bench uses the Claude sign-in of this Mac and spends its limits. Run with CADREGA_NATIVE_SMOKE=1.");
const args = process.argv.slice(2);
const onlyFlag = args.indexOf("--only");
const only = onlyFlag >= 0 ? args.splice(onlyFlag, 2)[1].split(",") : [];
const homeFlag = args.indexOf("--claude-home");
const claudeHome = homeFlag >= 0 ? resolve(args.splice(homeFlag, 2)[1]) : undefined;
const out = args[0]?.endsWith(".json") ? args.shift() : ".test-data/reports/piano-bench.json";
const asked = args.length ? args : ["haiku", "opus"];

const base = process.env.PIANO_BENCH_DIR ?? join(tmpdir(), "cadrega-turn-plan");
await mkdir(base, { recursive: true });
const dir = await mkdtemp(join(base, "bench-"));
const data = join(dir, "data");
await mkdir(data, { recursive: true });

/** A small project the requests work on: a sum with a bug, its test, a README. */
async function workspace(name) {
  const cwd = join(dir, name);
  await mkdir(cwd);
  await writeFile(join(cwd, "README.md"), "# Calcoli\n\nUn piccolo modulo di somme e medie.\n");
  await writeFile(join(cwd, "somma.mjs"), "export function somma(numeri) {\n  let totale = 0;\n  for (let i = 1; i < numeri.length; i++) totale += numeri[i];\n  return totale;\n}\n");
  await writeFile(join(cwd, "utils.mjs"), "export const doppio = (n) => n * 2;\n");
  await writeFile(
    join(cwd, "test.mjs"),
    'import assert from "node:assert/strict";\nimport { somma } from "./somma.mjs";\nimport { doppio } from "./utils.mjs";\nassert.equal(somma([1, 2, 3]), 6);\nassert.equal(somma([]), 0);\nassert.equal(doppio(4), 8);\nconsole.log("ok");\n',
  );
  const git = (...a) => execFileSync("git", a, { cwd, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "commit", "-q", "-m", "start");
  return cwd;
}

// The live app's variables, and any API key, stay out: the default Claude instance then uses this
// Mac's own sign-in (the person's subscription).
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && !/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/.test(key))),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: join(dir, "home"),
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "0",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
  ...(claudeHome ? { CLAUDE_CONFIG_DIR: claudeHome } : {}),
};
/** What Claude Code says of its sign-in in that folder (as load-common.mjs `claudeSignIn`). */
function claudeSignIn() {
  const sdk = createRequire(createRequire(resolve("packages/providers/package.json")).resolve("@anthropic-ai/claude-agent-sdk"));
  const binary = join(sdk.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`), "..", "claude");
  try {
    return JSON.parse(execFileSync(binary, ["auth", "status", "--json"], { env, cwd: homedir(), encoding: "utf8", timeout: 20_000 }));
  } catch (error) {
    return JSON.parse(error.stdout || "{}");
  }
}
const signIn = claudeSignIn();
if (!signIn.loggedIn || signIn.authMethod !== "claude.ai")
  throw new Error(`Claude ${claudeHome ? `in ${claudeHome}` : "(~/.claude)"} is not signed in with a claude.ai subscription (${signIn.authMethod ?? "no answer"}): pass --claude-home <a profile's folder>`);
const projects = join(claudeHome ?? join(homedir(), ".claude"), "projects");
await mkdir(env.CADREGA_WORKSPACE, { recursive: true });
const child = fork(resolve("dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
let diagnostic = "";
child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
const ready = await new Promise((done, reject) => {
  child.once("message", done);
  child.once("error", reject);
  child.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
});
const rpc = async (command) => {
  const response = await fetch(ready.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const body = await response.json();
  if (body.error) throw new Error(typeof body.error === "string" ? body.error : JSON.stringify(body.error));
  return body.result;
};
const t0 = Date.now();
const note = (text) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);
const chatOf = async (id) => (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === id);

/** The fixed requests: the first two must get no list. */
const SCENARIOS = [
  { name: "conversazione", expectPlan: false, text: "In due frasi: che differenza c'è tra un merge e un rebase in git? Rispondi a memoria, senza strumenti." },
  { name: "un-comando", expectPlan: false, text: "Su che branch git è questa cartella? Basta un comando." },
  { name: "indagine", expectPlan: true, text: "`node test.mjs` fallisce: trova il perché leggendo i file e lanciando quello che serve, e spiegamelo. Non modificare niente." },
  { name: "modifica-verifica", expectPlan: true, text: "Correggi il bug di somma.mjs e verifica che `node test.mjs` passi." },
  { name: "elenco", expectPlan: true, text: "Fai queste quattro cose: 1) aggiungi in fondo al README la riga «Autore: Cadrega»; 2) crea NOTE.md con la data di oggi; 3) aggiungi a utils.mjs una funzione `triplo`; 4) dimmi quanti file .mjs ci sono." },
  {
    name: "steer",
    expectPlan: true,
    text: "Aggiungi a utils.mjs tre funzioni, `media`, `massimo` e `minimo`, ciascuna con il suo test in test.mjs, poi lancia `node test.mjs`.",
    steer: "Cambio di programma: lascia stare `minimo`, aggiungi invece `mediana` (con il suo test). Il resto come prima.",
  },
];

/** This session's Claude Code transcript, by the session id the core bound. */
async function transcript(sessionId) {
  for (const folder of await readdir(projects).catch(() => [])) {
    const file = join(projects, folder, `${sessionId}.jsonl`);
    if (await stat(file).catch(() => null)) return (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  }
  return [];
}
const isPlan = (name) => /cadrega_turn__update_plan$/.test(name);

/** The model's messages in order, each with its tool calls; refused update_plan calls by id. */
function messages(lines) {
  const byId = new Map();
  const refused = new Set();
  for (const line of lines) {
    if (line.type === "assistant" && line.message?.id && !line.isSidechain) {
      const entry = byId.get(line.message.id) ?? { tools: [], text: "" };
      for (const block of line.message.content ?? []) {
        if (block.type === "tool_use") entry.tools.push({ id: block.id, name: block.name, input: block.input });
        if (block.type === "text") entry.text += block.text;
      }
      byId.set(line.message.id, entry);
    }
    if (line.type === "user" && Array.isArray(line.message?.content))
      for (const block of line.message.content) if (block.type === "tool_result" && block.is_error) refused.add(block.tool_use_id);
  }
  return { list: [...byId.values()], refused };
}

async function scenario(selection, s) {
  const cwd = await workspace(`${selection.label}-${s.name}`);
  const chat = await rpc({ method: "conversation.create", title: `piano ${s.name}`, cwd, provider: "claude", permissions: { claude: "fullAccess" } });
  const started = Date.now();
  const run = await rpc({ method: "run.start", conversationId: chat.id, text: s.text, selection: selection.selection });
  let steered = false;
  const deadline = Date.now() + 8 * 60_000;
  for (;;) {
    await delay(800);
    if (Date.now() > deadline) throw new Error("Timed out");
    const c = await chatOf(chat.id);
    if (s.steer && !steered && c.plan?.steps?.length && c.runId) {
      const q = await rpc({ method: "queue.add", id: randomUUID(), conversationId: chat.id, text: s.steer, selection: { provider: "claude", model: c.model, effort: c.effort ?? "", fast: false } });
      await rpc({ method: "queue.send", conversationId: chat.id, id: q.id, revision: q.revision, mode: "steer" });
      steered = true;
      note(`${selection.label} ${s.name}: steered after the first list`);
    }
    if (!c.runId) break;
  }
  const c = await chatOf(chat.id);
  const turns = await rpc({ method: "turns.list", conversationId: chat.id });
  const page = await rpc({ method: "timeline.page", conversationId: chat.id, scope: "root", limit: 100 });
  const sessionId = page.context?.sessions?.map((x) => x.session).find((x) => x?.provider === "claude")?.nativeId;
  const { list, refused } = messages(sessionId ? await transcript(sessionId) : []);
  const withTools = list.filter((m) => m.tools.length);
  const firstPlanAt = withTools.findIndex((m) => m.tools.some((t) => isPlan(t.name)));
  const planCalls = withTools.flatMap((m) => m.tools.filter((t) => isPlan(t.name)));
  const answer = list.map((m) => m.text).join("\n");
  const steps = c.plan?.steps ?? [];
  const entry = {
    name: s.name,
    model: c.model,
    expectPlan: s.expectPlan,
    planAppeared: !!steps.length || planCalls.length > 0,
    firstWithFirstTool: firstPlanAt === 0 ? true : planCalls.length ? false : null,
    toolCallsBeforeList: firstPlanAt < 0 ? null : withTools.slice(0, firstPlanAt).reduce((n, m) => n + m.tools.length, 0),
    updates: planCalls.length,
    kinds: planCalls.map((t) => (t.input?.items ? `items(${t.input.items.length})` : Object.keys(t.input ?? {}).join("+"))),
    aloneMessages: withTools.filter((m) => m.tools.every((t) => isPlan(t.name))).length,
    refused: planCalls.filter((t) => refused.has(t.id)).length,
    otherToolCalls: withTools.reduce((n, m) => n + m.tools.filter((t) => !isPlan(t.name)).length, 0),
    final: steps.length ? `${steps.map((x) => (x.status === "completed" ? "✓" : x.status === "in_progress" ? "▸" : "·")).join("")} (${c.plan.ended ?? "open"})` : "—",
    finalSteps: steps.map((x) => `${x.status}: ${x.content}`),
    pendingLeft: turns.at(-1)?.status === "completed" && steps.length ? steps.filter((x) => x.status === "pending").length : null,
    answerRepeatsSteps: steps.filter((x) => answer.includes(x.content)).length,
    steered,
    turn: turns.at(-1)?.status,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    transcript: sessionId ? "read" : "missing",
  };
  note(`${selection.label} ${s.name}: plan ${entry.planAppeared ? "yes" : "no"}, first ${entry.firstWithFirstTool}, updates ${entry.updates}, alone ${entry.aloneMessages}, final ${entry.final}`);
  return entry;
}

const report = { date: new Date().toISOString(), dir, signIn: { authMethod: signIn.authMethod, subscriptionType: signIn.subscriptionType, home: claudeHome ? "a profile folder of the app" : "~/.claude" }, runs: [] };
try {
  // The catalog is read from the providers as the core starts: asked again until Claude's is there.
  let models = { models: [], errors: {} };
  for (let i = 0; i < 30 && !models.models?.some((m) => m.provider === "claude"); i++) {
    models = await rpc({ method: "models.list", refresh: i === 0 });
    if (!models.models?.some((m) => m.provider === "claude")) await delay(2000);
  }
  report.catalogErrors = models.errors;
  report.catalogRows = (models.models ?? []).map((m) => `${m.provider} ${m.providerInstanceId ?? "-"} ${m.model}`);
  // This Mac's own Claude sign-in (the default instance), never another account's row.
  const claude = (models.models ?? []).filter((m) => m.provider === "claude" && (!m.providerInstanceId || m.providerInstanceId === "claude:default"));
  report.claudeModels = claude.map((m) => m.model);
  try {
    const accounts = await rpc({ method: "accounts.list" });
    // What kind of sign-in Claude uses here; no name or address is kept.
    report.claudeAccount = (Array.isArray(accounts) ? accounts : accounts.accounts ?? [])
      .filter((a) => a.provider === "claude")
      .map((a) => ({ id: a.id ?? a.instanceId, kind: a.kind ?? a.auth ?? a.credential, plan: a.plan ?? a.subscription }));
  } catch (error) {
    report.claudeAccount = `not read: ${error.message}`;
  }
  for (const word of asked) {
    const row = claude.find((m) => m.model === word) ?? claude.find((m) => !m.secondary && new RegExp(word, "i").test(`${m.model} ${m.label}`)) ?? claude.find((m) => new RegExp(word, "i").test(`${m.model} ${m.label}`));
    if (!row) throw new Error(`No Claude model matches «${word}»: ${report.claudeModels.join(", ")}`);
    const selection = { label: word, selection: { provider: "claude", ...(row.providerInstanceId ? { providerInstanceId: row.providerInstanceId } : {}), model: row.model, effort: "", fast: false } };
    note(`model ${selection.selection.model}`);
    for (const s of SCENARIOS) {
      if (only.length && !only.includes(s.name)) continue;
      try {
        report.runs.push(await scenario(selection, s));
      } catch (error) {
        report.runs.push({ name: s.name, model: selection.selection.model, error: String(error?.message ?? error) });
        note(`${word} ${s.name}: ${error?.message ?? error}`);
      }
    }
  }
} finally {
  child.kill("SIGTERM");
  await mkdir(dirname(resolve(out)), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(`Report: ${resolve(out)}`);
  const pad = (v, n) => String(v ?? "—").padEnd(n);
  console.log([pad("model", 18), pad("request", 18), pad("plan", 5), pad("1st", 6), pad("before", 7), pad("upd", 4), pad("alone", 6), pad("refused", 8), pad("final", 22), pad("pending", 8), "repeat"].join(" "));
  for (const r of report.runs)
    console.log(r.error ? `${pad(r.model, 18)} ${pad(r.name, 18)} ERROR ${r.error}` : [pad(r.model, 18), pad(r.name, 18), pad(r.planAppeared ? "yes" : "no", 5), pad(r.firstWithFirstTool, 6), pad(r.toolCallsBeforeList, 7), pad(r.updates, 4), pad(r.aloneMessages, 6), pad(r.refused, 8), pad(r.final, 22), pad(r.pendingLeft, 8), r.answerRepeatsSteps].join(" "));
}
