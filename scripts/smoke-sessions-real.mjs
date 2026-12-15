// The kept sessions of Claude and Codex chats with real CLIs (docs/limits.md, «Agenti al
// momento del limite»; docs/queue.md, Stop with background work; docs/orchestra.md). Seen on
// 2026-11-14: chats started through Orchestra, stopped or restarted while their sub-agents
// ran, failed at every turn after; scripts/smoke-restart-agents.mjs proves the one Claude
// case of a restart. This proves the others, each a named check, for each provider:
//
//   restart                 the core killed while the chat's sub-agent runs, started again, a message answered
//   stop                    the person's Stop on a chat while its sub-agent runs: only the turn stops, the chat
//                           stays at rest until the agent reports, then takes it up by itself in the same session
//   orchestra-stop          a started chat stopped by its starter (orchestra_stop) while its sub-agent runs:
//                           stopped by its starter, no continuation, the agent closed, the next orchestra_send answered
//   orchestra-person-stop   the person's Stop on a started chat while its sub-agent runs: it resumes by itself
//                           when the agent reports, and its starter is told once, with that answer
//   fast                    (Claude) the `stop` case for a chat in fast mode, where the account offers it
//
// The sub-agents run a gate (gate.py) the harness lets go, so nothing hangs on a model's
// timing. Real core from the same sources as dist/ (with the CLIs' frames traced to
// .test-data/reports), real CLIs on this machine's own logins, small models: opt in with
// CADREGA_NATIVE_SMOKE=1.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-sessions-real.mjs [report.json] [claude|codex|case|provider:case…]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  conversation,
  conversations,
  delay,
  executions,
  rest,
  rows,
  said,
  startCore,
  tracedCore,
  turns,
  waitFor,
  workspace,
} from "./smoke-sessions-lib.mjs";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("This check uses the Claude and Codex logins of this machine. Run with CADREGA_NATIVE_SMOKE=1.");
const args = process.argv.slice(2);
const out = args[0]?.endsWith(".json") ? args.shift() : ".test-data/reports/sessions-real.json";
const only = args;
const reports = resolve(".test-data/reports");
await mkdir(reports, { recursive: true });
const started = Date.now();
const note = (text) => console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
const FULL = { claude: "fullAccess", codex: "fullAccess" };
const ORCHESTRA = { enabled: true, parallel: 4, depth: 2, total: 24, wakes: 24, providers: [], shown: false, resume: true };

const core = await tracedCore();
const report = { date: new Date().toISOString(), models: {}, cases: [] };

/** The model of each provider: the cheapest that can start a sub-agent. */
async function models() {
  const box = await workspace("catalog");
  const c = await startCore(core.path, box.env);
  try {
    const catalog = await c.rpc({ method: "models.list" });
    const of = (provider) => catalog.models.filter((m) => m.provider === provider && (m.providerInstanceId ?? `${provider}:default`) === `${provider}:default`);
    const pick = (provider, ...wanted) => {
      for (const pattern of wanted) {
        const found = of(provider).find((m) => pattern.test(`${m.model} ${m.label}`));
        if (found) return found;
      }
      return undefined;
    };
    return {
      claude: pick("claude", /haiku/i),
      codex: pick("codex", /luna/i, /mini/i, /spark/i) ?? of("codex").find((m) => m.isDefault),
      fast: of("claude").find((m) => m.fastTier),
      codexAll: of("codex").map((m) => m.model),
      errors: catalog.errors,
    };
  } finally {
    await c.stop();
    await box.remove();
  }
}

const childPrompt = (provider, gate) =>
  provider === "claude"
    ? `Avvia un sotto-agente con lo strumento Agent, in background (run_in_background: true). Il suo compito: eseguire con Bash, in primo piano e con timeout 600000, il comando \`python3 gate.py ${gate}\` in questa cartella, e riportare esattamente ciò che stampa. Non eseguire tu il comando. Dopo averlo avviato scrivi solo «aspetto» e attendi il suo esito senza fare altro. Quando riporta, rispondi con una riga sola: ESITO=<ciò che ha stampato>.`
    : `Avvia un sotto-agente con spawn_agent. Il suo compito: eseguire il comando \`python3 gate.py ${gate}\` in questa cartella, aspettare che finisca (può volerci qualche minuto) e riportare esattamente ciò che stampa. Non eseguire tu il comando. Aspetta il suo esito con wait, poi rispondi con una riga sola: ESITO=<ciò che ha stampato>.`;

/** One case: its own folder and core; what it checks, and what it saw. */
async function run(provider, name, body) {
  const id = `${provider}:${name}`;
  if (only.length && !only.some((o) => o === provider || o === name || o === id)) return;
  const entry = { case: id, checks: {} };
  report.cases.push(entry);
  const box = await workspace(`${provider}-${name}`);
  const trace = join(reports, `sessions-${provider}-${name}.jsonl`);
  await writeFile(trace, "");
  const env = { ...box.env, SMOKE_TRACE_FILE: trace };
  const t0 = Date.now();
  const state = { core: await startCore(core.path, env) };
  try {
    await state.core.rpc({ method: "orchestra.settings.save", settings: ORCHESTRA });
    await body({ box, env, state, entry, check: (label, ok, detail) => {
      entry.checks[label] = !!ok;
      if (detail !== undefined) (entry.details ??= {})[label] = detail;
      note(`${id}: ${ok ? "ok  " : "FAIL"} ${label}${!ok && detail !== undefined ? ` (${JSON.stringify(detail).slice(0, 300)})` : ""}`);
    } });
  } catch (error) {
    entry.error = String(error?.stack ?? error);
    entry.diagnostic = state.core.diagnostic().slice(-2000);
    note(`${id}: ERROR ${error}`);
  } finally {
    for (const gate of ["A", "B"]) await box.release(gate).catch(() => {});
    await state.core.stop();
    entry.seconds = Number(((Date.now() - t0) / 1000).toFixed(1));
    entry.trace = trace;
    await box.remove();
  }
}

/** A chat whose sub-agent is at the gate, its turn still open. */
async function chatAtGate(rpc, box, selection, gate) {
  const chat = await rpc({ method: "conversation.create", title: "Sessione", cwd: box.cwd, provider: selection.provider, permissions: FULL });
  await rpc({ method: "run.start", conversationId: chat.id, selection, text: childPrompt(selection.provider, gate) });
  await waitFor(() => box.ready(gate), `the sub-agent at the gate ${gate}`, 240);
  await delay(2000);
  return chat;
}
/** A conductor on Claude that starts a chat on `selection` whose sub-agent goes to the gate. */
async function startedAtGate(rpc, box, conductorSelection, selection, gate) {
  const conductor = await rpc({ method: "conversation.create", title: "Direttore", cwd: box.cwd, provider: "claude", permissions: FULL });
  await rpc({
    method: "run.start",
    conversationId: conductor.id,
    selection: conductorSelection,
    text: `Usa lo strumento orchestra_start di Orchestra per avviare una chat su ${selection.provider} (provider "${selection.provider}", modello ${selection.model}, key "r") con questo compito, parola per parola: «${childPrompt(selection.provider, gate)}». Poi finisci subito il turno senza aspettarla e senza fare altro.`,
  });
  const child = await waitFor(async () => (await conversations(rpc)).find((c) => c.orchestra?.parent === conductor.id), "the started chat", 120);
  await waitFor(() => box.ready(gate), `the started chat's sub-agent at the gate ${gate}`, 240);
  await rest(rpc, [conductor.id], "the conductor at rest", 120, 2);
  await delay(2000);
  return { conductor, child };
}
const notices = (items) => items.filter((i) => i.kind === "notice").map((i) => `${i.title}: ${i.text ?? ""}`);
const failed = (list) => list.filter((n) => /^(Turn failed|Continuation failed|Errore|Claude|Codex)/i.test(n) && !/^Ripresa|^Lavoro in background/.test(n));
const agentRows = async (rpc, id) => (await executions(rpc, id)).filter((e) => !e.chat).map((e) => ({ name: e.name, kind: e.kind, status: e.status }));

/** What the CLI sent after `since`, without streaming deltas: the order of the frames. */
async function frames(trace, since, provider) {
  const lines = (await readFile(trace, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return lines
    .filter((l) => l.at >= since && l.provider === provider)
    .map((l) => {
      const f = l.frame;
      if (provider === "codex") {
        if (!f.method || /delta|tokenUsage|rateLimits|reasoning/i.test(f.method)) return null;
        const p = f.params ?? {};
        return `${l.direction === "out" ? "→" : "←"} ${f.method}${p.threadId ? ` [${String(p.threadId).slice(-6)}]` : ""}${p.turn?.status ? ` ${p.turn.status}` : ""}${p.item?.type ? ` ${p.item.type}${p.item.status ? `:${p.item.status}` : ""}` : ""}${p.status?.type ? ` ${p.status.type}` : ""}`;
      }
      if (f.type === "stream_event") return null;
      return `← ${f.type}${f.subtype ? `/${f.subtype}` : ""}${f.parent_tool_use_id ? " (sub-agent)" : ""}${f.status ? ` ${f.status}` : ""}${f.num_turns !== undefined ? ` num_turns=${f.num_turns}` : ""}`;
    })
    .filter(Boolean)
    .filter((line, i, all) => line !== all[i - 1])
    .slice(0, 160);
}

try {
  const m = await models();
  report.models = { claude: m.claude && `${m.claude.model} (${m.claude.label})`, codex: m.codex && `${m.codex.model} (${m.codex.label})`, fast: m.fast && `${m.fast.model} (${m.fast.label}, ${m.fast.fastTier})`, codexAll: m.codexAll, errors: m.errors };
  note(`models: ${JSON.stringify(report.models)}`);
  const selections = {
    ...(m.claude ? { claude: { provider: "claude", model: m.claude.model } } : {}),
    ...(m.codex ? { codex: { provider: "codex", model: m.codex.model } } : {}),
  };
  const conductorSelection = selections.claude;
  for (const provider of ["claude", "codex"]) {
    const selection = selections[provider];
    if (!selection) {
      report.cases.push({ case: `${provider}:*`, notRunnable: `no ${provider} model in this machine's catalogue: ${JSON.stringify(m.errors[provider] ?? "")}` });
      continue;
    }

    await run(provider, "restart", async ({ box, env, state, check }) => {
      const chat = await chatAtGate(state.core.rpc, box, selection, "A");
      check("the turn is open with its sub-agent at work before the kill", !!(await conversation(state.core.rpc, chat.id)).runId);
      const killed = await state.core.kill();
      const killedAt = Date.now();
      note(`${provider}:restart: core killed with ${killed} processes under it`);
      await delay(2000);
      state.core = await startCore(core.path, env);
      await state.core.rpc({ method: "run.start", conversationId: chat.id, selection, text: "di' solo: pronto" });
      await rest(state.core.rpc, [chat.id], "the chat at rest after the restart", 240);
      const list = await turns(state.core.rpc, chat.id);
      const items = await rows(state.core.rpc, chat.id);
      const after = list.filter((t) => t.startedAt >= killedAt);
      check("no turn failed", list.every((t) => t.status !== "failed"), list.map((t) => t.status));
      check("no continuation after the restart", after.length === 1, after.map((t) => t.status));
      check("the message is answered in its own turn", !!after[0] && after[0].status === "completed" && /pronto/i.test(said(items, after[0].id)), after[0] && said(items, after[0].id).slice(0, 200));
      check("no automatic resume and no failure notice", !notices(items).some((n) => /^(Ripresa automatica|Turn failed|Continuation failed)/.test(n)), notices(items));
      const agents = await agentRows(state.core.rpc, chat.id);
      check("the lost sub-agent is closed", agents.length > 0 && agents.every((a) => a.status !== "running"), agents);
      (report.frames ??= {})[`${provider}:restart`] = await frames(join(reports, `sessions-${provider}-restart.jsonl`), killedAt, provider);
    });

    const personStop = (sel, label) => async ({ box, state, check }) => {
      const { rpc } = state.core;
      const chat = await chatAtGate(rpc, box, sel, "A");
      const stopAt = Date.now();
      await rpc({ method: "run.cancel", conversationId: chat.id });
      await waitFor(async () => !(await conversation(rpc, chat.id)).runId, "the turn stopped", 60).catch(async (error) => {
        const c = await conversation(rpc, chat.id);
        check("the Stop ends the turn within a minute", false, { state: c.state, runId: c.runId, turns: (await turns(rpc, chat.id)).map((t) => t.status), notices: notices(await rows(rpc, chat.id)) });
        throw error;
      });
      // The agent is still at its gate: nothing has reported, nothing is taken up.
      await delay(12_000);
      let list = await turns(rpc, chat.id);
      check("the Stop ends the turn as interrupted", list.length >= 1 && list[0].status === "interrupted", list.map((t) => t.status));
      check("no turn opens while the agent works and nothing has reported", list.length === 1 && !(await conversation(rpc, chat.id)).runId, list.map((t) => t.status));
      const before = await agentRows(rpc, chat.id);
      check("the sub-agent goes on after the Stop", before.some((a) => a.kind === "agent" && a.status === "running"), before);
      await box.release("A");
      await waitFor(async () => (await turns(rpc, chat.id)).length >= 2, "the chat taken up by itself", 180).catch(() => false);
      await rest(rpc, [chat.id], "the chat at rest", 240);
      list = await turns(rpc, chat.id);
      const items = await rows(rpc, chat.id);
      check("the chat takes its work up by itself in one turn, after the agent reported", list.length === 2 && list[1].status === "completed", list.map((t) => t.status));
      check("«Ripresa automatica» says an agent reported", notices(items).filter((n) => n.startsWith("Ripresa automatica")).length === 1 && notices(items).some((n) => /riportato il suo esito/.test(n)), notices(items));
      check("its answer carries the agent's outcome", !!list[1] && /A_DONE|ESITO/i.test(said(items, list[1].id)), list[1] && said(items, list[1].id).slice(0, 200));
      check("no failure", list.every((t) => t.status !== "failed") && !failed(notices(items)).length, notices(items));
      const after = await agentRows(rpc, chat.id);
      check("the sub-agent ends completed", after.some((a) => a.kind === "agent" && a.status === "completed"), after);
      (report.frames ??= {})[`${label}`] = await frames(join(reports, `sessions-${label.replace(":", "-")}.jsonl`), stopAt, sel.provider);
    };
    await run(provider, "stop", personStop(selection, `${provider}:stop`));

    if (!conductorSelection) continue;
    await run(provider, "orchestra-stop", async ({ box, state, check }) => {
      const { rpc } = state.core;
      const { conductor, child } = await startedAtGate(rpc, box, conductorSelection, selection, "A");
      await rpc({ method: "run.start", conversationId: conductor.id, selection: conductorSelection, text: 'Usa lo strumento orchestra_stop di Orchestra per fermare la chat con key "r". Poi finisci il turno senza fare altro.' });
      await waitFor(async () => (await conversation(rpc, child.id)).orchestra?.report, "the started chat's report", 120);
      await rest(rpc, [conductor.id, child.id], "the tree at rest", 120);
      await delay(12_000);
      const c = await conversation(rpc, child.id);
      const list = await turns(rpc, child.id);
      const items = await rows(rpc, child.id);
      check("it reads stopped by its starter, not failed", c.orchestra.report?.status === "interrupted" && c.orchestra.report?.reason === "starter", c.orchestra.report);
      check("no continuation opens after the stop", list.length === 1 && list[0].status === "interrupted", list.map((t) => t.status));
      check("no failure notice", !failed(notices(items)).length, notices(items));
      const agents = await agentRows(rpc, child.id);
      check("its sub-agent is closed as stopped", agents.length > 0 && agents.every((a) => a.status !== "running"), agents);
      const stopRow = (await rows(rpc, conductor.id)).find((i) => i.kind === "tool" && /orchestra_stop/.test(`${i.title} ${i.activity?.tool ?? ""}`));
      check("orchestra_stop said it stopped it", !!stopRow && !/nothing was stopped/.test(JSON.stringify(stopRow)), stopRow && JSON.stringify(stopRow).slice(0, 400));
      await box.release("A");
      const sent = Date.now();
      await rpc({ method: "run.start", conversationId: conductor.id, selection: conductorSelection, text: 'Usa lo strumento orchestra_send di Orchestra per scrivere alla chat con key "r" questo messaggio: «di\' solo: pronto». Poi finisci il turno senza aspettarla.' });
      await waitFor(async () => (await turns(rpc, child.id)).some((t) => t.startedAt >= sent && t.status !== "running"), "the started chat's next turn", 180);
      await rest(rpc, [conductor.id, child.id], "the tree at rest", 180);
      const next = (await turns(rpc, child.id)).filter((t) => t.startedAt >= sent);
      const after = await rows(rpc, child.id);
      check("the next orchestra_send is answered", next.length >= 1 && next[0].status === "completed" && /pronto/i.test(said(after, next[0].id)), next.map((t) => [t.status, said(after, t.id).slice(0, 120)]));
    });

    await run(provider, "orchestra-person-stop", async ({ box, state, check }) => {
      const { rpc } = state.core;
      const { conductor, child } = await startedAtGate(rpc, box, conductorSelection, selection, "A");
      const conductorTurns = (await turns(rpc, conductor.id)).length;
      await rpc({ method: "run.cancel", conversationId: child.id });
      await waitFor(async () => !(await conversation(rpc, child.id)).runId, "the started chat's turn stopped", 60);
      await delay(12_000);
      let c = await conversation(rpc, child.id);
      check("it has not finished while its agent works: it waits on it", !!c.orchestra.held && !c.orchestra.report, { held: !!c.orchestra.held, report: c.orchestra.report });
      check("no turn opens while the agent works", (await turns(rpc, child.id)).length === 1);
      check("its starter is not told at the first turn's end", (await turns(rpc, conductor.id)).length === conductorTurns);
      await box.release("A");
      await waitFor(async () => (await turns(rpc, child.id)).length >= 2, "the started chat taken up by itself", 180).catch(() => false);
      await rest(rpc, [child.id, conductor.id], "the tree at rest", 240, 8);
      c = await conversation(rpc, child.id);
      const list = await turns(rpc, child.id);
      const items = await rows(rpc, child.id);
      check("it takes its work up by itself and ends completed", list.length === 2 && list[1].status === "completed" && c.orchestra.report?.status === "completed", { turns: list.map((t) => t.status), report: c.orchestra.report });
      check("«Ripresa automatica» says an agent reported", notices(items).some((n) => /riportato il suo esito/.test(n)), notices(items));
      const told = (await turns(rpc, conductor.id)).slice(conductorTurns);
      const conductorRows = await rows(rpc, conductor.id);
      const words = told.map((t) => conductorRows.filter((i) => i.turnId === t.id && i.kind === "user").map((i) => i.text).join(" "));
      check("its starter is told once, with the answer of the turn that took the work up", told.length === 1 && /A_DONE|ESITO/i.test(words[0] ?? "") && !/stopped by the person/.test(words[0] ?? ""), words.map((w) => w.slice(0, 300)));
    });

    if (provider === "claude") {
      if (!m.fast) report.cases.push({ case: "claude:fast", notRunnable: "no Claude model with a fast tier in this machine's catalogue" });
      else await run("claude", "fast", personStop({ provider: "claude", model: m.fast.model, fast: true }, "claude:fast"));
    }
  }
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(report.error);
} finally {
  await core.dispose();
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  const summary = report.cases.map((c) => ({ case: c.case, ...(c.notRunnable ? { notRunnable: c.notRunnable } : { passed: Object.values(c.checks ?? {}).filter(Boolean).length, failed: Object.entries(c.checks ?? {}).filter(([, ok]) => !ok).map(([k]) => k), ...(c.error ? { error: c.error.split("\n")[0] } : {}) }) }));
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = report.error || report.cases.some((c) => c.error || Object.values(c.checks ?? {}).some((ok) => !ok)) ? 1 : 0;
}
