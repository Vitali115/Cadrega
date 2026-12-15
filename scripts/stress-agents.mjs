// Native stress test of the agents path through the real core, one provider per
// run, two user turns: the first asks for every kind of native agent event and
// tells the parent to stand by while agents keep working; the second resumes.
// Usage: node stress-agents.mjs <claude|codex> <out.json>
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const [provider, out] = process.argv.slice(2);
const dir = await mkdtemp(join(tmpdir(), `cadrega-stress-${provider}-`));
const cwd = join(dir, "workspace");
await mkdir(cwd);
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: { ...process.env, CADREGA_DATA_DIR: join(dir, "data"), CADREGA_WORKSPACE: cwd, CADREGA_DEMO: "0", CADREGA_PORT: "0" },
});
let diagnostics = "";
child.stderr.on("data", (c) => (diagnostics = (diagnostics + c).slice(-8000)));
const ready = await new Promise((resolve, reject) => {
  child.once("message", resolve);
  child.once("error", reject);
  child.once("exit", (code) => reject(new Error(`core exited ${code}: ${diagnostics}`)));
});
const rpc = async (command) => {
  const r = await fetch(ready.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const d = await r.json();
  if (d.error) throw new Error(d.error);
  return d.result;
};
const started = Date.now();
const report = { provider, startedAt: new Date(started).toISOString(), workspace: dir, timeline: [], turns: [] };
const note = (text) => {
  report.timeline.push({ at: Date.now() - started, text });
  console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
};
const PROMPT_1 = `Stress test degli agenti, tutto in questa cartella vuota. Esegui davvero ogni passo con i tuoi strumenti nativi per gli agenti (non simulare): 1) avvia tre agenti in parallelo, ALFA, BRAVO e CHARLIE, ciascuno deve creare un file con il proprio nome e restare pronto a ricevere messaggi; 2) manda un messaggio ad ALFA chiedendogli di scrivere due righe nel suo file e di mandare un messaggio a BRAVO; 3) fai in modo che BRAVO, ricevuto il messaggio di ALFA, risponda ad ALFA e avvisi CHARLIE; 4) chiedi a CHARLIE di avviare a sua volta un sotto-agente DELTA che conti i file nella cartella e riporti il numero; 5) attendi che almeno uno degli agenti abbia finito, riprendilo e chiedigli un'altra riga; 6) chiudi esplicitamente BRAVO; 7) lascia ALFA e CHARLIE ancora al lavoro su un compito lungo (scrivere dieci righe una per volta, con una pausa di due secondi fra l'una e l'altra) e, senza aspettare che finiscano, termina il tuo turno con una breve frase in cui dici che ti metti in standby e che riprenderai quando avranno finito. Non fare domande all'utente.`;
const PROMPT_2 = `Riprendi: verifica lo stato di ALFA e CHARLIE e di DELTA, se qualcuno è ancora al lavoro attendi che finisca, poi scrivi un file RIEPILOGO.md con quello che ha fatto ogni agente e con ogni messaggio scambiato, e concludi.`;
const snapshot = async (c) => {
  const b = await rpc({ method: "bootstrap" });
  const conv = b.conversations.find((x) => x.id === c.id);
  const turns = await rpc({ method: "turns.list", conversationId: c.id });
  const executions = await rpc({ method: "executions.list", conversationId: c.id });
  return { conv, turns, executions, approvals: b.approvals };
};
const watch = async (c, label, until, maxMs) => {
  let last = "";
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    await delay(1000);
    const s = await snapshot(c);
    for (const a of s.approvals) {
      note(`approval pending: ${a.title}; allowing`);
      await rpc({ method: "approval.resolve", id: a.id, allow: true });
    }
    const sig = JSON.stringify([s.conv.state, s.conv.runId, s.turns.map((t) => t.status), s.executions.map((e) => [e.name, e.status, e.activations.length, e.items, e.pending])]);
    if (sig !== last) {
      last = sig;
      note(`${label}: state=${s.conv.state} turns=${s.turns.map((t) => t.status).join(",")} executions=${s.executions.map((e) => `${e.name}:${e.status}:a${e.activations.length}:i${e.items}`).join(" ") || "-"}`);
    }
    if (until(s)) return s;
  }
  return await snapshot(c);
};
try {
  const c = await rpc({ method: "conversation.create", cwd, provider, permissions: { [provider]: "fullAccess" } });
  const selection = provider === "claude" ? { provider: "claude", model: "default", effort: "high", fast: false } : { provider: "codex", model: "gpt-6-luna", effort: "high", fast: false };
  await rpc({ method: "run.start", conversationId: c.id, text: PROMPT_1, selection });
  note("turn 1 started");
  const t1 = await watch(c, "turn 1", (s) => !s.conv.runId, 12 * 60_000);
  const live1 = t1.executions.filter((e) => e.status === "running" || e.status === "waiting");
  note(`turn 1 over: ${t1.turns[0]?.status}; live executions ${live1.length} of ${t1.executions.length}`);
  report.turns.push({ label: "turn 1", status: t1.turns.map((t) => t.status), executions: t1.executions });
  // Anything the session does on its own (continuation turns) for a while.
  const idle = await watch(c, "standby", (s) => s.turns.length >= 2 && !s.conv.runId, 3 * 60_000);
  report.turns.push({ label: "standby", status: idle.turns.map((t) => t.status), executions: idle.executions });
  // Turn 2 from the user: the session, if kept, takes it; else a fresh process resumes natively.
  await rpc({ method: "run.start", conversationId: c.id, text: PROMPT_2, selection });
  note("turn 2 started");
  const t2 = await watch(c, "turn 2", (s) => !s.conv.runId && s.turns.every((t) => t.status !== "running"), 10 * 60_000);
  report.turns.push({ label: "turn 2", status: t2.turns.map((t) => t.status), executions: t2.executions });
  const tail = await watch(c, "after", (s) => !s.conv.runId && s.executions.every((e) => e.status !== "running" && e.status !== "waiting"), 2 * 60_000);
  report.turns.push({ label: "after", status: tail.turns.map((t) => t.status), executions: tail.executions });
  const page = await rpc({ method: "timeline.page", conversationId: c.id, scope: "root", limit: 100 });
  report.rootRows = page.items.map((i) => [i.kind, i.title.slice(0, 40), i.status, i.activity?.kind ?? "", i.activity?.agentStatus ?? "", i.activity?.collaboration?.operation ?? ""]);
  report.lanes = {};
  for (const e of tail.executions) {
    const lane = await rpc({ method: "timeline.page", conversationId: c.id, scope: e.id, limit: 100 });
    report.lanes[e.name + ":" + e.id.slice(0, 8)] = lane.items.map((i) => [i.kind, i.title.slice(0, 40), i.status, i.activity?.kind ?? "", i.agent?.activationId?.slice(0, 8) ?? ""]);
  }
  report.executions = tail.executions;
  report.turnsFinal = tail.turns.map((t) => ({ status: t.status, startedAt: t.startedAt, endedAt: t.endedAt }));
} catch (error) {
  report.error = String(error);
  note(`failed: ${error}`);
} finally {
  report.diagnostics = diagnostics.slice(-3000);
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), delay(5000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
}
