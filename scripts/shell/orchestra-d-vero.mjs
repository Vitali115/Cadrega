// Design D on the real core (docs/orchestra.md, «Finite, a livelli»): the shell with its own
// helper and core, on throwaway data, the diagnostic provider only (CADREGA_DEMO=1) and its
// usage records (CADREGA_USAGE=demo). Each scene is driven through the shell's own core with
// the diagnostic provider's words («orchestra 2 20 annidata sfalsata subagenti 2 processo 6»,
// «spartito 15», «domanda», «fallisce»…), and the shell pictures its timeline's wait line
// (`picture` in `--input`) and its Orchestra menu (`--shot`). What cannot be driven so (other
// providers' colours, a chat stuck for minutes, long titles) is staged: orchestra-d.mjs.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/orchestra-d-vero.mjs [out=.test-data/d] [bin=target/release/cadrega-shell] [only=vero-lavoro,…]
//
// Pictures: <out>/<scene>.png (the menu, or the timeline) and <out>/<scene>-linea.png (the
// timeline's line, taken before the menu opens). What the core said at the picture's moment is
// printed, and the shell's CPU where a scene measures it.
import { launchShell } from "../check-shell.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/d"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "").split(",").filter(Boolean);
const root = resolve(".");
mkdirSync(out, { recursive: true });

/** Where things are in the window, as the pictures show them (points of a 1450 × 950 window). */
const at = {
  row: "200 199", // the first row of the sidebar's first group
  mark: "352 199", // the Orchestra mark at its end
  fold: option("fold", "420 246"), // the menu's first row, under its heading
  header: "1334 25",
  forkItem: "1247 326",
  without: "1052 360",
  local: "1008 403",
  forkMark: "352 288",
};
const P = (name) => join(out, `${name}.png`);

async function rpc(core, command) {
  const r = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`${command.method}: ${JSON.stringify(body.error ?? r.status)}`);
  return body.result;
}
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(150);
  }
}
const say = (scene, what, value) => console.log(`  ${scene}: ${what}${value === undefined ? "" : ` ${JSON.stringify(value)}`}`);

/** The steps every scene shares: Orchestra on, the sidebar in Activity, a demo chat that directs. */
function helpers(core, scene) {
  const chats = async () => (await rpc(core, { method: "bootstrap" })).conversations;
  const chat = async (id) => (await chats()).find((c) => c.id === id);
  return {
    chats,
    chat,
    async setup(settings = {}) {
      const current = await rpc(core, { method: "orchestra.settings.get" });
      await rpc(core, { method: "orchestra.settings.save", settings: { ...current, enabled: true, parallel: 4, depth: 2, ...settings } });
      await rpc(core, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] });
    },
    async director(title, text) {
      const cwd = join(out, "vero-dati", scene, "workspace");
      mkdirSync(cwd, { recursive: true });
      const c = await rpc(core, { method: "conversation.create", title, cwd, provider: "demo", permissions: { demo: "ask" } });
      await rpc(core, { method: "run.start", conversationId: c.id, text, selection: { provider: "demo", model: "" } });
      return c.id;
    },
    started: async (parent) => (await chats()).filter((c) => c.orchestra?.parent === parent),
    tree: (id) => rpc(core, { method: "orchestra.chats", conversationId: id }),
  };
}


/** What the tree is at a moment, in a line: each chat's state, settled, and the work. */
async function told(h, dir, scene, what) {
  const t = await h.tree(dir);
  const walk = (list, depth = 0) => list.flatMap((c) => [`${"  ".repeat(depth)}${c.key}:${c.state}${c.settled ? " settled" : ""}${c.lingers ? " lingers" : ""}${c.agents ? ` a${c.agents}` : ""}${c.jobs ? ` j${c.jobs}` : ""}${c.chatsAtWork ? ` c${c.chatsAtWork}` : ""}${c.running ? ` running[${c.running.map((r) => r.kind[0]).join("")}]` : ""}${c.unread ? " unread" : ""}`, ...walk(c.under ?? [], depth + 1)]);
  say(scene, what, { chats: walk(t.chats), work: t.tree.work, spent: t.tree.spent?.cost, budget: t.tree.budget?.limit, scores: t.scores?.map((s) => s.progress) });
}
/** The shell's CPU over ten seconds, from `ps`. */
async function cpu(shell, scene, what) {
  const read = () => {
    const [m, s] = execFileSync("ps", ["-o", "cputime=", "-p", String(shell.pid)], { encoding: "utf8" }).trim().split(":");
    return Number(m) * 60 + Number(s);
  };
  const before = read();
  await delay(10_000);
  say(scene, `${what}: the shell's CPU in 10 s`, `${(read() - before).toFixed(2)} s`);
}
const after = (shell, ms) => delay(Math.max(0, ms - (Date.now() - shell.began)));

const scenes = {
  // Two branches (s12, s2, s10): the first all finished while the second works, its chats
  // waiting for theirs; two subagents each; the first chat's process after its answer.
  "vero-lavoro": {
    secs: 60,
    input: `wait 50000; click ${at.row}; wait 3500; picture ${P("vero-lavoro-linea")}; click ${at.mark}; wait 5000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 30 annidata sfalsata subagenti 2 processo 6 spesa 0.30");
      await after(shell, 53_000);
      await told(h, dir, scene, "at the line's picture");
      await after(shell, 58_500);
      await told(h, dir, scene, "at the menu's picture");
    },
  },
  // All finished (s1): the line gone, «Finito · N chat in T», «N finite» closed, then opened; the
  // menu open at rest measured.
  "vero-finito": {
    secs: 52,
    input: `wait 26000; click ${at.row}; wait 3000; picture ${P("vero-finito-linea")}; click ${at.mark}; wait 16000; move ${at.fold}; wait 200; down ${at.fold}; up ${at.fold}; wait 1500; move 700 700; wait 3000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 3 annidata subagenti 1 spesa 0.20");
      await after(shell, 30_000);
      await told(h, dir, scene, "at rest");
      await after(shell, 34_500);
      await cpu(shell, scene, "at rest, the Orchestra menu open");
    },
  },
  // The same at rest, the menu as it opens: «N finite» closed.
  "vero-finito-chiuso": {
    secs: 34,
    input: `wait 26000; click ${at.row}; wait 2500; click ${at.mark}; wait 4000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 3 annidata subagenti 1 spesa 0.20");
      await after(shell, 30_000);
      await told(h, dir, scene, "at rest");
    },
  },
  // Three ask the person (s3): «Per te» with «Apri», the dots on the line.
  "vero-chiede": {
    secs: 34,
    input: `wait 22000; click ${at.row}; wait 3000; picture ${P("vero-chiede-linea")}; click ${at.mark}; wait 5000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 3 120 domanda subagenti 2");
      await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 3, "three asks");
      await after(shell, 30_000);
      await told(h, dir, scene, "asking");
    },
  },
  // The budget used (s4): the allow row, the mark amber.
  "vero-budget": {
    secs: 36,
    input: `wait 26000; click ${at.row}; wait 2500; click ${at.mark}; wait 5000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 0.5 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 3 8 spesa 0.30");
      await until(async () => (await h.chat(dir))?.orchestraOver, "orchestraOver");
      await after(shell, 32_000);
      await told(h, dir, scene, "budget used");
    },
  },
  // One failed, the others past their own budget (s5): red at its level, all in «Per te».
  "vero-fallita": {
    secs: 36,
    input: `wait 26000; click ${at.row}; wait 2500; click ${at.mark}; wait 5000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 3 8 fallisce subagenti 1 spesa 0.30 budget 0.20");
      await after(shell, 32_000);
      await told(h, dir, scene, "ended");
    },
  },
  // Answered, its process still running (s11): «Aspetta un suo processo» with its sign, the
  // other chat in «1 finita»; on the line, the chat's mark with the process's sign.
  "vero-processo": {
    secs: 30,
    input: `wait 19000; click ${at.row}; wait 3000; picture ${P("vero-processo-linea")}; click ${at.mark}; wait 5000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 6 processo 40 subagenti 2 spesa 0.20");
      await after(shell, 23_000);
      await told(h, dir, scene, "lingering");
    },
  },
  // A score (s8): «N di 4» as the core counts it, what waits and why.
  "vero-spartito": {
    secs: 30,
    input: `wait 21000; click ${at.row}; wait 2500; click ${at.mark}; wait 4500`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Migrazione a passkey", "spartito 20");
      await after(shell, 28_000);
      await told(h, dir, scene, "the score");
    },
  },
  // The chat works, and its chats too (w8): the glyph leads, the chats at the line's end.
  "vero-lavora": {
    secs: 19,
    input: `wait 13000; click ${at.row}; wait 4500`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      // In Compatta a run's live row shows only while it waits for its agents (WorkLog.tsx, as
      // the native list): the chats at its end are pictured in Dettagliata, where it always is.
      const appearance = (await rpc(core, { method: "appearance.get" })) ?? {};
      await rpc(core, { method: "appearance.save", appearance: { ...appearance, transcriptView: "detailed" } });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 60 subagenti 2");
      await until(async () => (await h.started(dir)).length === 2 && !(await h.chat(dir)).runId, "two chats, the director at rest");
      await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "lavora 60", selection: { provider: "demo", model: "" } }).then(() => true), "the director at work");
      await after(shell, 17_000);
      await told(h, dir, scene, "both at work");
    },
  },
  // The sub-agents' marks: one chat with three sub-agents at work, each with its
  // own mark on the line; then, once it answered, the process it left running.
  "vero-marche-una": {
    secs: 46,
    input: `wait 10000; click ${at.row}; wait 2500; picture ${P("vero-marche-una-subagenti")}; wait 30000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 1 30 subagenti 3 processo 25");
      await after(shell, 12_400);
      await told(h, dir, scene, "the sub-agents' picture");
      await after(shell, 44_000);
      await told(h, dir, scene, "the process's picture");
    },
  },
  // Three chats with four sub-agents each, while they end one by one: two pictures ten seconds
  // apart, the marks that ended gone from the second.
  "vero-marche-tre": {
    secs: 26,
    input: `wait 10000; click ${at.row}; wait 2500; picture ${P("vero-marche-tre-prima")}; wait 11000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 3 30 subagenti 4");
      await after(shell, 12_400);
      await told(h, dir, scene, "the first picture");
      await after(shell, 24_500);
      await told(h, dir, scene, "the second picture");
    },
  },
  // The chat's own process beside its chats' sub-agents: its turn answered and waits on what it
  // left running, so the glyph leads and the line follows it.
  "vero-marche-propri": {
    secs: 32,
    input: `wait 20000; click ${at.row}; wait 10000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 2 45 subagenti 3");
      await until(async () => (await h.started(dir)).length === 2 && !(await h.chat(dir)).runId, "two chats, the director at rest");
      await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "lavora 3 processo 40", selection: { provider: "demo", model: "" } }).then(() => true), "the director at work");
      await after(shell, 30_000);
      await told(h, dir, scene, "beside");
      const rows = await rpc(core, { method: "executions.list", conversationId: dir });
      say(scene, "the director's own at work", rows.filter((r) => !r.chat && (r.status === "running" || r.status === "waiting")).map((r) => `${r.kind}:${r.name}`));
    },
  },
  // The same sub-agent, the same mark: the chat opened at the side from the menu, its own
  // timeline beside its starter's line.
  "vero-marche-lato": {
    secs: 14,
    input: `wait 8000; click ${at.row}; wait 1200; click ${at.mark}; wait 1000; move ${at.fold}; wait 200; down ${at.fold}; up ${at.fold}; wait 2400`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 1 40 subagenti 3");
      await after(shell, 12_500);
      await told(h, dir, scene, "beside");
      const [chat] = await h.started(dir);
      const own = await rpc(core, { method: "executions.list", conversationId: chat.id });
      say(scene, "the started chat's own executions", own.filter((r) => r.status === "running").map((r) => r.id));
    },
  },
  // What did not end well (requirement: failed chats stay open): a
  // failure its starter has not read yet while another chat works. The director keeps its turn
  // open on a process of its own, so the failure's report waits, unread, and its line is the
  // paused turn's, with its words.
  "vero-falliti-nuova": {
    secs: 26,
    input: `wait 18000; click ${at.row}; wait 3000; picture ${P("vero-falliti-nuova-linea")}; click ${at.mark}; wait 3500`,
    async run(core, h, scene, shell) {
      await failing(core, h);
      await after(shell, 24_000);
      await told(h, h.dir, scene, "unread");
    },
  },
  // The same once the director has read it: among the finished, the fold saying it; the line
  // without it.
  "vero-falliti-letta": {
    secs: 66,
    input: `wait 56000; click ${at.row}; wait 3000; picture ${P("vero-falliti-letta-linea")}; click ${at.mark}; wait 4500`,
    async run(core, h, scene, shell) {
      await failing(core, h);
      await until(async () => (await h.tree(h.dir)).chats.some((c) => c.state === "failed" && !c.unread), "the failure read", 70_000);
      await after(shell, 64_000);
      await told(h, h.dir, scene, "read");
    },
  },
  // An ask in «Per te» and nowhere else: the tree has only the chat that works.
  "vero-falliti-chiede": {
    secs: 30,
    input: `wait 21000; click ${at.row}; wait 2500; picture ${P("vero-falliti-chiede-linea")}; click ${at.mark}; wait 4500`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 1 90");
      await until(async () => (await h.started(dir)).length === 1 && !(await h.chat(dir)).runId, "one chat, the director at rest");
      await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "orchestra 3 120 domanda", selection: { provider: "demo", model: "" } }).then(() => true), "the director to start two more");
      await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 2, "two asks");
      await after(shell, 28_000);
      await told(h, dir, scene, "asking");
    },
  },
  // Nine chats (w3): five marks and «+4»; the line's cost while they work.
  "vero-nove": {
    secs: 40,
    input: `wait 18000; click ${at.row}; wait 20000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 15, parallel: 9 });
      const dir = await h.director("Rifai il login con le passkey", "orchestra 9 90");
      await after(shell, 22_000);
      await told(h, dir, scene, "nine");
      await cpu(shell, scene, "the wait line with nine chats at work");
    },
  },
  // The same with every Orchestra mark still: what their beats cost, by difference.
  "vero-nove-fermo": {
    env: { CADREGA_MARK_STILL: "1" },
    secs: 40,
    input: `wait 18000; click ${at.row}; wait 20000`,
    run: (...args) => scenes["vero-nove"].run(...args),
  },
  // A fork with the chats (s6): the copies, one cut at work, faint; the fork's menu.
  "vero-fork-con": {
    secs: 80,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 12000; click ${at.forkMark}; wait 4000`,
    async run(core, h, scene) {
      const dir = await forkable(core, h, scene);
      const fork = await forked(core, h, scene, dir);
      await told(h, fork.id, scene, "the fork");
    },
  },
  // A fork without them that then starts a chat of its own (s7): the memories in one fold.
  "vero-fork-senza": {
    secs: 84,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.without}; wait 300; down ${at.without}; up ${at.without}; wait 600; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 16000; click ${at.forkMark}; wait 4000`,
    async run(core, h, scene, shell) {
      const dir = await forkable(core, h, scene);
      const fork = await forked(core, h, scene, dir);
      await until(() => rpc(core, { method: "run.start", conversationId: fork.id, text: "orchestra 1 60", selection: { provider: "demo", model: "" } }).then(() => true), "the fork to start a chat");
      await until(async () => (await h.started(fork.id)).length === 1, "the fork's own chat");
      await after(shell, 80_000);
      await told(h, fork.id, scene, "the fork");
    },
  },
};

/**
 * A director with one chat that works a long while, then two more of which the last fails
 * (`fallisce`); meanwhile the director's own turn stays open on a process (`processo`), so the
 * reports wait for it, unread, until that turn ends.
 */
async function failing(core, h) {
  await h.setup({ budget: 15 });
  const dir = await h.director("Rifai il login con le passkey", "orchestra 1 80");
  h.dir = dir;
  await until(async () => (await h.started(dir)).length === 1 && !(await h.chat(dir)).runId, "one chat, the director at rest");
  await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "orchestra 3 6 fallisce", selection: { provider: "demo", model: "" } }).then(() => true), "the director to start two more");
  await until(async () => (await h.started(dir)).length === 3 && !(await h.chat(dir)).runId, "three chats, the director at rest");
  await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "lavora 2 processo 40", selection: { provider: "demo", model: "" } }).then(() => true), "the director at work");
}

/** A director whose three chats stand at the cut as the fork scenes need them. */
async function forkable(core, h, scene) {
  await h.setup({ forkChats: "copy" });
  const dir = await h.director("Rifai il login", "orchestra 2 2");
  // Done AND told: until the director has been woken with both answers (`read`) and that turn has
  // ended, its next message would carry them as a note before the person's words, and the
  // diagnostic director answers the note instead of starting chats (seen once in three runs on
  // 14 November 2026: no third chat for 150 s).
  await until(async () => (await h.started(dir)).length === 2 && (await h.started(dir)).every((c) => c.orchestra.report?.read && !c.runId) && !(await h.chat(dir)).runId, "two chats done and told", 60_000);
  const [first, second] = (await h.started(dir)).sort((a, b) => a.orchestra.key.localeCompare(b.orchestra.key));
  // chat-2, finished, said to be on a real provider (no turn runs): its rows in the fork must
  // show that provider's mark, and the diagnostic one stays the diagnostic chats' alone.
  await rpc(core, { method: "conversation.configure", conversationId: second.id, provider: "codex", model: "gpt-6.1-sol" })
    .then(() => say(scene, "chat-2 now on", "codex"))
    .catch((error) => say(scene, "chat-2 stays on demo:", String(error).slice(0, 160)));
  // chat-1: the person gives it more work; at the cut it has ended a turn and works again.
  await rpc(core, { method: "run.start", conversationId: first.id, text: "lavora 120", selection: { provider: "demo", model: "" } });
  // chat-3: new, at work on its first turn at the cut. chat-2 stays finished.
  await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "orchestra 3 120", selection: { provider: "demo", model: "" } }).then(() => true), "the director to take more work");
  await until(async () => (await h.started(dir)).length === 3 && !(await h.chat(dir)).runId, "a third chat, the director at rest", 150_000);
  say(scene, "ready to fork", (await h.started(dir)).map((c) => `${c.orchestra.key}: ${c.state}${c.runId ? " (at work)" : ""}`));
  return dir;
}
async function forked(core, h, scene, dir) {
  const fork = await until(async () => (await h.chats()).find((c) => c.forkOf === dir && c.orchestraForked), "the fork", 60_000);
  say(scene, "orchestraForked", fork.orchestraForked);
  const mine = await h.started(fork.id);
  say(scene, "the fork's chats", mine.map((c) => ({ title: c.title, copyOf: !!c.orchestra.copyOf, report: c.orchestra.report && { status: c.orchestra.report.status, reason: c.orchestra.report.reason, unstarted: c.orchestra.report.unstarted } })));
  const page = await rpc(core, { method: "timeline.page", conversationId: fork.id, scope: "root", limit: 100, wholeRuns: true });
  say(scene, "the fork's page: its rows name", page.items.filter((i) => i.activity?.kind === "agent").map((i) => `${i.id.slice(0, 8)}@${i.conversationId.slice(0, 8)}→${i.activity.chat?.id?.slice(0, 8)}`));
  say(scene, "fork, source", { fork: fork.id.slice(0, 8), source: dir.slice(0, 8) });
  const rows = await rpc(core, { method: "executions.list", conversationId: fork.id });
  say(scene, "the fork's rows", rows.filter((r) => r.chat).map((r) => ({ id: r.id.slice(0, 8), provider: r.chat.provider, state: r.chat.state, elsewhere: !!r.chat.elsewhere })));
  return fork;
}

async function play(name, scene) {
  if (only.length && !only.includes(name)) return;
  const data = join(out, "vero-dati", scene.data ?? name);
  if (!scene.data) rmSync(data, { recursive: true, force: true });
  mkdirSync(join(data, "workspace"), { recursive: true });
  const coreFile = join(data, "core.txt");
  rmSync(coreFile, { force: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CADREGA_") && k !== "CLAUDE_CONFIG_DIR"));
  Object.assign(env, {
    CADREGA_DATA_DIR: join(data, "data"),
    CADREGA_WORKSPACE: join(data, "workspace"),
    CADREGA_BOTS_DIR: join(data, "bots"),
    CADREGA_CHATS_DIR: join(data, "chats"),
    CADREGA_ACCOUNTS_DIR: join(data, "codex-accounts"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(data, "claude-accounts"),
    CADREGA_ROOT: root,
    CADREGA_DEMO: "1",
    CADREGA_USAGE: "demo",
    CADREGA_USAGE_RATES: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_SIZE: "1450x950",
    ...(scene.env ?? {}),
  });
  // GPUI stops drawing a window that is covered (sight.rs): under the person's windows a
  // picture can be of when it was last uncovered. `quiet=<alpha>` keeps it over the others at
  // that opacity, never the focus or the pointer (its picture as faint): off unless asked,
  // since it shows over the person's work.
  const quiet = option("quiet", "");
  if (quiet) env.CADREGA_SHELL_QUIET = quiet;
  const picture = join(out, `${name}.png`);
  const input = Object.entries(scene.at ?? {}).reduce((s, [k, v]) => s.replaceAll(k, v), scene.input);
  const args = ["--chat", crypto.randomUUID(), "--shot", picture, String(scene.secs), ...(input ? ["--input", input] : []), "--", "--use-mock-keychain"];
  console.log(`${name}:`);
  const shell = launchShell(bin, args, { env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["ignore", "ignore", "pipe"] });
  shell.began = Date.now();
  let log = "";
  const full = [];
  shell.stderr.on("data", (c) => {
    log = (log + c).slice(-6000);
    full.push(c);
  });
  shell.once("exit", () => import("node:fs").then((fs) => fs.writeFileSync(join(data, "shell.log"), Buffer.concat(full))));
  const ended = new Promise((done) => shell.once("exit", done));
  try {
    const core = await until(async () => {
      if (!existsSync(coreFile)) return undefined;
      const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
      await rpc({ url, token }, { method: "bootstrap" });
      return { url, token };
    }, "the shell's core", 60_000);
    await scene.run(core, helpers(core, name), name, shell);
  } catch (error) {
    say(name, "failed:", String(error));
  }
  const code = await Promise.race([ended, delay((scene.secs + 40) * 1000).then(() => "timeout")]);
  if (code === "timeout") {
    shell.kill("SIGTERM");
    say(name, "the shell did not end; stopped");
  }
  say(name, existsSync(picture) ? picture : `no picture (${code}) ${log.slice(-800)}`);
}


for (const [name, scene] of Object.entries(scenes)) await play(name, scene);
