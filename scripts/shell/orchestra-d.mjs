// Design D on the native shell: the twelve states of the design's data (data.mjs) staged in the
// sidebar's Orchestra menu, and the ten cases of its wait line (waitline.mjs) in a timeline,
// each pictured by the shell itself (`--shot`). No core, no provider: the scenes answer what the
// core would (`staged`), and the window is the checks' own (unfocused, the mouse through it).
//
//   cargo build --release -p cadrega-shell
//   node scripts/shell/orchestra-d.mjs design=<folder with data.mjs, waitline.mjs> [out=.test-data/d]
//        [bin=target/release/cadrega-shell] [only=s1,w3,…] [mark="x y"]
//
// Writes <out>/scene-*.json and <out>/menu-s1.png … menu-s12.png, wait-w1.png … wait-w10.png.
import { launchShellSync, launchShell } from "../check-shell.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const design = option("design", "");
if (!design) throw new Error("design=<folder of the design's sources> is needed");
const out = resolve(option("out", ".test-data/d"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "").split(",").filter(Boolean);
mkdirSync(out, { recursive: true });
const { STATES } = await import(pathToFileURL(join(resolve(design), "data.mjs")).href);
const { CASES } = await import(pathToFileURL(join(resolve(design), "waitline.mjs")).href);

process.env.TZ = "Europe/Rome";
const now = Date.parse("2026-11-14T17:30:00+01:00");
const min = 60_000;
const id = (name) => `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`;
const cwd = "/Users/persona/progetti/cadrega";
const models = { claude: "claude-opus-5-5", codex: "gpt-6.1-sol", grok: "grok-4.7", meta: "muse-spark-1.3" };
/** "18m 4s", "25 min", "48s" in ms. */
const ms = (t) => {
  if (!t) return 0;
  let total = 0;
  for (const [, n, u] of t.matchAll(/(\d+)\s*(h|min|m|s)/g)) total += Number(n) * (u === "h" ? 3_600_000 : u === "s" ? 1000 : min);
  return total;
};
/** "1.3M", "898K" in tokens. */
const tokens = (t) => (t ? Number.parseFloat(t) * (t.endsWith("M") ? 1e6 : t.endsWith("K") ? 1e3 : 1) : 0);
const failure = (f) =>
  f.cls === "usage"
    ? { class: "usage_limit", message: "You've hit your usage limit", resetAt: Date.parse(`2026-11-14T${f.at}:00+01:00`), evidence: "structured", retryable: false }
    : { class: f.cls === "rate" ? "rate_limit" : f.cls, message: "x", evidence: "structured", retryable: true };

const sidebar = { view: { groupBy: "status", sortBy: "updated", direction: "desc", filter: "all", metadata: false, emptyGroups: false } };
const settings = { enabled: true, budget: 0, forkChats: "copy", stallMinutes: 10 };

/** A state of data.mjs as the window would have it: the chats, the links, and what the core tells. */
function menuScene(S) {
  const own = S.chats.filter((c) => !c.mem);
  const mems = S.chats.filter((c) => c.mem);
  const asks = own.filter((c) => c.st === "ask").map((c, i) => ({ chat: id(c.id), at: now - (6 - i) * min, kind: c.ask.perm ? "permission" : "question", approval: id(`ap${i}`), question: c.ask.q, ...(c.ask.offered ? { offered: true } : {}) }));
  const live = (c) => ({ live: { runId: `run-${c.id}`, turnId: `turn-${c.id}`, startedAt: now - (ms(c.el) || 5 * min), by: "starter" } });
  const report = (c, status, extra = {}) => ({ report: { turnId: `turn-${c.id}`, runId: `run-${c.id}`, status, startedAt: now - 30 * min, at: now - 5 * min, ...extra } });
  const link = (c) => {
    const base = { parent: c.parent ? id(c.parent) : id("dir"), root: id("dir"), depth: c.depth + 1, key: c.id, context: "prompt", role: c.role };
    const extra =
      c.st === "run" || c.st === "ask"
        ? { ...live(c), ...(c.stalled ? { stalled: { at: now - c.stalled * min, turnId: `turn-${c.id}` } } : {}) }
        : c.st === "queue"
          ? { pending: { text: "…", at: now - 4 * min }, ...(c.prio === "prima" ? { priority: 1 } : {}) }
          : c.st === "wait"
            ? { held: { status: "completed" } }
            : c.st === "done"
              ? report(c, "completed")
              : c.st === "fail"
                ? report(c, "failed", { failure: failure(c.fail) })
                : c.st === "stop"
                  ? report(c, "interrupted", c.cut ? { reason: "fork", ...(c.cut === "unstarted" ? { unstarted: true } : {}) } : {})
                  : {};
    return { ...base, ...extra, ...(c.over ? { budget: c.over, overBudget: { at: now - 5 * min, spent: c.cost } } : {}) };
  };
  const state = (c) => ({ run: "running", ask: "approval", wait: "completed", done: "completed", fail: "failed", stop: "interrupted", queue: "idle" })[c.st];
  const conversations = [
    {
      id: id("dir"),
      title: S.starter,
      cwd,
      provider: "claude",
      model: models.claude,
      state: "completed",
      runId: null,
      turnEndedAt: now - 25 * min,
      readAt: now - 20 * min,
      updatedAt: now,
      createdAt: now - 40 * min,
      orchestraBudget: S.budget ?? 0,
      ...(asks.length ? { orchestraAsks: asks } : {}),
      ...(S.reached ? { orchestraOver: { at: now - 2 * min } } : {}),
      ...(mems.length
        ? { orchestraForked: { mode: "leave", chats: mems.map((c) => ({ id: id(c.id), key: c.id, title: c.title, provider: c.p, state: { run: "running", fail: "failed", queue: "queued" }[c.st] ?? "completed" })) } }
        : {}),
      ...(S.scores
        ? {
            scores: S.scores.map((s) => ({
              id: s.id,
              title: s.title,
              tasks: s.tasks.map((t, i) => ({
                id: `t${i}`,
                title: t.title,
                needs: (t.needs ?? []).map((n) => `t${s.tasks.findIndex((x) => x.title === n)}`),
                state: t.st === "waiting" ? "blocked" : t.st,
                ...(t.chat ? { chat: id(t.chat) } : {}),
                ...(t.skippedFor ? { skippedFor: `t${s.tasks.findIndex((x) => x.title === t.skippedFor)}` } : {}),
              })),
            })),
          }
        : {}),
    },
    ...own.map((c, i) => ({
      id: id(c.id),
      title: c.title,
      cwd,
      provider: c.p,
      model: models[c.p],
      state: state(c),
      runId: c.st === "run" || c.st === "ask" ? `run-${c.id}` : null,
      updatedAt: now - (10 - (c.t ?? 0)) * min,
      createdAt: now - 40 * min + i * min,
      orchestra: link(c),
    })),
  ];
  const presence = (c) => ({
    id: id(c.id),
    key: c.id,
    title: c.title,
    provider: c.p,
    role: c.role,
    state: c.st === "ask" ? "approval" : state(c) === "idle" ? "queued" : c.st === "wait" ? "waiting" : state(c),
    ...(c.ask ? { asks: true } : {}),
    ...(c.doing && !c.lingers ? { doing: c.doing } : {}),
    ...(c.lingers ? { lingers: true, doing: c.doing } : {}),
    ...(c.agents ? { agents: c.agents } : {}),
    ...(c.agentsTotal ? { agentsTotal: c.agentsTotal } : {}),
    ...(c.jobs ? { jobs: c.jobs } : {}),
    ...(c.jobsTotal ? { jobsTotal: c.jobsTotal } : {}),
    ...(c.chatsOwn ? { chats: c.chatsOwn } : {}),
    ...(c.st === "run" || c.st === "ask" || c.st === "wait" || c.st === "queue" || c.agents || c.jobs ? { settled: false } : {}),
    ...(c.stalled ? { stalled: now - c.stalled * min } : {}),
    // A failure its starter has not read yet: news, kept in sight.
    ...(c.fail ? { failure: failure(c.fail), unread: true, settled: true, ...(c.fail.acct ? { account: c.fail.acct } : {}) } : {}),
    ...(c.over ? { budget: c.over, overBudget: true } : {}),
    ...(c.notes ? { notes: c.notes } : {}),
    ...(c.prio === "prima" ? { priority: 1 } : {}),
    ...(c.cost != null ? { spent: { tokens: tokens(c.tok), cost: c.cost } } : {}),
    ...(c.took ? { startedAt: now - 30 * min, endedAt: now - 30 * min + ms(c.took) } : {}),
  });
  const working = own.filter((c) => c.st !== "done" && c.st !== "fail" && c.st !== "stop").length;
  const told = {
    chats: own.map(presence),
    scores: [],
    tree: {
      chats: { used: own.length, limit: 24, more: 0 },
      atOnce: { working: own.filter((c) => c.st === "run").length, queued: own.filter((c) => c.st === "queue").length, limit: 4 },
      depth: { used: Math.max(...own.map((c) => c.depth + 1)), limit: 3 },
      ...(S.spent != null ? { spent: { tokens: tokens(S.tok), cost: S.spent } } : {}),
      budget: { limit: S.budget ?? 0, more: 0, own: true, ...(S.reached ? { reached: { at: now - 2 * min } } : {}) },
      work: { startedAt: now - 40 * min, chats: own.length, atWork: working, ...(working === 0 ? { endedAt: now - 40 * min + ms(S.took ?? "25 min") } : {}) },
    },
  };
  return {
    now,
    bootstrap: { conversations, approvals: [], defaultCwd: cwd, providers: [] },
    sidebar,
    selected: id("dir"),
    staged: { [`orchestra.chats:${id("dir")}`]: told, "orchestra.settings.get": settings },
  };
}

/** A case of waitline.mjs: the chat at rest after its turn (or in it), and what still works. */
function waitScene(cs, n) {
  const run = "run-dir";
  const at = now - 40 * min;
  const running = !cs.rest;
  const items = [
    { id: "u1", kind: "user", text: "Rifai il login con le passkey: dividi il lavoro tra più chat." },
    { id: "a1", kind: "assistant", text: running ? "Intanto modifico il codice di registrazione." : "Ho avviato le chat: ti avviso quando rispondono.", responsePhase: running ? "commentary" : "final" },
    ...(running ? [{ id: "t1", kind: "tool", title: "Modifica src/auth/passkey.ts", status: "running", activity: { kind: "edit", path: "src/auth/passkey.ts" } }] : []),
  ].map((item, order) => ({ conversationId: id("dir"), runId: run, turnId: "turn-dir", title: "", status: "completed", provider: "claude", order: order + 1, seq: order + 1, createdAt: at + order * 1000, ...item }));
  const titles = ["Revisione del flusso", "Test end-to-end", "Documentazione", "Traduzioni", "Banco delle prestazioni", "Sicurezza dei token", "Controllo accessibilità", "Esempi di codice", "Schema del database"];
  let k = 0;
  const executions = cs.live.map((x, i) => {
    if (x.kind === "agent") return { id: `ag${i}`, kind: "agent", name: "Cerca gli usi di WebAuthn", status: "running", startSeq: i + 1, startedAt: now - 3 * min, provider: "claude" };
    if (x.kind === "process") return { id: `pr${i}`, kind: "task", name: "pnpm dev --port 5174", status: "running", startSeq: i + 1, startedAt: now - 9 * min, taskType: "local_bash", taskId: "b1" };
    const title = titles[k++ % titles.length];
    const key = `c${i}`;
    return {
      id: id(key),
      kind: "agent",
      name: title,
      status: x.fail ? "failed" : "running",
      startSeq: i + 1,
      startedAt: now - 10 * min,
      provider: x.p,
      chat: {
        id: id(key),
        key,
        title,
        provider: x.p,
        state: x.fail ? "failed" : x.ask ? "approval" : x.chats ? "waiting" : "running",
        ...(x.ask ? { asks: true } : {}),
        ...(x.agents ? { agents: x.agents } : {}),
        ...(x.jobs ? { jobs: x.jobs } : {}),
        ...(x.chats ? { chats: x.chats, chatsAtWork: x.chats } : {}),
        // Its own agents and processes at work, one by one (ChatPresence.running).
        ...(x.agents || x.jobs
          ? {
              running: [
                ...Array.from({ length: x.agents ?? 0 }, (_, j) => ({ id: `${key}-agent-${j}`, kind: "agent", name: `Subagente ${j + 1}` })),
                ...Array.from({ length: x.jobs ?? 0 }, (_, j) => ({ id: `${key}-job-${j}`, kind: "background-command", name: "pnpm test --watch" })),
              ],
            }
          : {}),
        settled: false,
      },
    };
  });
  // «Tutte finite»: the same chats, ended.
  const ended = cs.gone ? [{ id: id("c0"), kind: "agent", name: titles[0], status: "completed", startSeq: 1, provider: "claude", chat: { id: id("c0"), key: "c0", title: titles[0], provider: "claude", state: "completed", settled: true } }] : [];
  const turns = [{ id: "turn-dir", conversationId: id("dir"), runId: run, status: running ? "running" : "completed", startedAt: at, ...(running ? {} : { endedAt: at + 90_000 }), startSeq: 1, endSeq: running ? undefined : items.length }];
  return { chat: id("dir"), now, timeZone: "Europe/Rome", items, turns, executions: [...executions, ...ended], diffs: {}, history: {}, conversations: [], attachments: null, _case: n };
}

const env = { ...process.env, CADREGA_DATA_DIR: join(out, "data"), CADREGA_SHELL_SIZE: "1450x950", CADREGA_SHELL_SHIELD: "1" };
for (const key of Object.keys(env)) if (key.startsWith("CADREGA_") && !["CADREGA_DATA_DIR", "CADREGA_SHELL_SIZE", "CADREGA_SHELL_SHIELD"].includes(key)) delete env[key];
delete env.CLAUDE_CONFIG_DIR;
const shoot = (name, args, secs) => {
  if (only.length && !only.some((o) => name.endsWith(`-${o}`) || name === o)) return;
  const picture = join(out, `${name}.png`);
  const r = launchShellSync(bin, [...args, "--shot", picture, String(secs)], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, encoding: "utf8", timeout: 60_000 });
  console.log(`${name}: ${r.status === 0 ? picture : `failed (${r.status}) ${r.stderr.slice(-400)}`}`);
};

// Beyond the design's ten: many at once (requirement: every chat stays shown, however many),
// wide and at the narrowest column; and the
// same chats with nothing of their own at work, to measure what the moving marks cost.
const AG = { kind: "agent" };
const PR = { kind: "process" };
const many = (extra) => ({ title: "Molti", rest: true, live: [AG, AG, PR, { kind: "chat", p: "claude", agents: 4, jobs: 1 }, { kind: "chat", p: "codex", agents: 4, jobs: 1 }, { kind: "chat", p: "grok", agents: 4, jobs: 1 }], ...extra });
const still = { title: "Molti, fermi", rest: true, live: [{ kind: "chat", p: "claude" }, { kind: "chat", p: "codex" }, { kind: "chat", p: "grok" }] };
const EXTRA = [many({}), many({ narrow: true }), still];

/** The shell's CPU over ten seconds while a scene's window shows it (its marks moving). */
async function cpuOf(name, args) {
  const { spawn, execFileSync } = await import("node:child_process");
  const picture = join(out, `${name}.png`);
  const child = launchShell(bin, [...args, "--shot", picture, "16"], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: "ignore" });
  const read = () => {
    const [m, sec] = execFileSync("ps", ["-o", "cputime=", "-p", String(child.pid)], { encoding: "utf8" }).trim().split(":");
    return Number(m) * 60 + Number(sec);
  };
  await new Promise((r) => setTimeout(r, 4000));
  const before = read();
  await new Promise((r) => setTimeout(r, 10_000));
  const used = read() - before;
  await new Promise((r) => child.once("exit", r));
  console.log(`${name}: the shell's CPU in 10 s ${used.toFixed(2)} s`);
}

const marker = option("mark", "352 199");
// Beyond the design's twelve: an account to sign in to again (`auth`), the one failure only the
// person can unblock: in «Per te», not in the tree, the chat it
// started in its place; beside it a usage limit, its starter's, in the tree.
const AUTH = {
  id: "auth",
  starter: "Rifai il login con le passkey",
  budget: 15,
  spent: 3.1,
  tok: "640K",
  chats: [
    { id: "rev", title: "Revisione del flusso", p: "claude", role: "revisione", st: "run", doing: "Legge src/auth/passkey.ts", depth: 0, tok: "420K", cost: 1.9, el: "6m 2s", t: 5 },
    { id: "docs", title: "Documentazione", p: "codex", role: "docs", st: "fail", fail: { cls: "auth" }, depth: 0, tok: "90K", cost: 0.4, took: "1m 2s", t: 3 },
    { id: "ex", title: "Esempi di codice", p: "codex", role: "esempi", st: "run", doing: "Scrive examples/login.ts", depth: 1, parent: "docs", tok: "40K", cost: 0.2, el: "2m", t: 4 },
    { id: "i18n", title: "Traduzioni", p: "grok", role: "i18n", st: "fail", fail: { cls: "usage", acct: "Lavoro", at: "18:20" }, depth: 0, tok: "60K", cost: 0.3, took: "2m", t: 2 },
  ],
};
for (const S of [...STATES, AUTH]) {
  const file = join(out, `scene-menu-${S.id}.json`);
  writeFileSync(file, JSON.stringify(menuScene(S), null, 1));
  const steps = option("steps", "") || `wait 1500; click ${marker}; wait 900`;
  shoot(`menu-${S.id}`, ["--fixture", file, "--input", steps], 4);
}
[...CASES, ...EXTRA].forEach((cs, i) => {
  const n = `w${i + 1}`;
  const file = join(out, `scene-wait-${n}.json`);
  writeFileSync(file, JSON.stringify(waitScene(cs, n), null, 1));
  shoot(`wait-${n}`, ["--timeline-proto", "--worklog-view", file, "--width", cs.narrow ? "360" : "760"], 3);
});
// measure=1: the many marks moving and the same chats still; measure=w1,w11: those cases.
const measured = option("measure", "");
if (measured) {
  for (const n of measured === "1" ? ["w11", "w13"] : measured.split(","))
    await cpuOf(`misura-${n}`, ["--timeline-proto", "--worklog-view", join(out, `scene-wait-${n}.json`), "--width", "760"]);
}
