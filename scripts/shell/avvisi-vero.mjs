// Orchestra's notices on the real core (docs/orchestra.md, "Dove la persona vede gli avvisi"):
// the shell with its own helper and core, on throwaway data, the diagnostic provider only
// (CADREGA_DEMO=1) and only its usage records (CADREGA_USAGE=demo: no real transcript is read).
// Each scene is set up through the shell's own core (CADREGA_SHELL_CORE_FILE) while the shell
// runs, and the shell takes its picture with scripted presses (`--input`, `--shot`).
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/avvisi-vero.mjs [out=.test-data/avvisi] [bin=target/release/cadrega-shell] [only=vero-chiedono,…]
//
// Pictures go to <out>/<scene>.png, each scene's data to <out>/vero-dati/<scene> (kept, so a
// scene can be started again on what an earlier one left: `riavvio`). What the core said at
// each step is printed. Coordinates are the shell window's points (1450 × 950).
import { launchShell } from "../check-shell.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/avvisi"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "").split(",").filter(Boolean);
const root = resolve(".");

/** Where things are in the window, as the pictures show them. */
const at = {
  row: "200 199", // the first row of the sidebar's first group
  mark: "352 199", // the Orchestra mark at its end
  header: "1334 25", // the chat's "⋯"
  forkItem: "1247 326", // «Crea un fork» in it
  without: "1052 360", // «Senza le chat avviate» in its submenu
  local: "1008 403", // «In locale»
  apri: "829 302", // the first «Apri» of «Chiedono a te», with the menu open
  budget: "499 348", // «Budget di questo lavoro», with a menu of two chats, nothing under them
  allow: "786 264", // «Concedi altri $N», the row under the heading
  with: "1045 328", // «Con le chat avviate»
  forkMark: "352 288", // the fork's Orchestra mark, its row under Inattivo
  memory: "557 500", // the first memory row in the fork's timeline, without the chats
};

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

/**
 * The scenes: what the core is made to do, and what the shell is pressed and pictured.
 * `input` runs from the shell's start; `secs` is when the picture is taken.
 */
const scenes = {
  // A started chat asks a question: the row in Richiede input, the mark amber, «Chiedono a te».
  "vero-chiedono": {
    secs: 32,
    input: `wait 24000; click ${at.mark}; wait 3000`,
    async run(core, h, scene) {
      await h.setup();
      const dir = await h.director("Rifai il login", "orchestra 2 120 domanda");
      const asks = await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 2 && (await h.chat(dir)).orchestraAsks, "two asks");
      say(scene, "orchestraAsks", asks.map((a) => ({ kind: a.kind, question: a.question })));
      say(scene, "tree.asks", (await h.tree(dir)).tree.asks?.length);
    },
  },
  // The menu open before the asks arrive: the row and the sheet follow them while it stays open.
  "vero-chiedono-aperto": {
    secs: 34,
    input: `wait 14000; click ${at.mark}; wait 18000`,
    async run(core, h, scene) {
      await h.setup();
      const dir = await h.director("Rifai il login", "orchestra 2 4");
      await until(async () => (await h.started(dir)).length === 2 && (await h.started(dir)).every((c) => c.orchestra.report), "two chats done");
      await delay(9000);
      // chat-1 and chat-2 are the same finished chats again; chat-3 and chat-4 are new, and ask.
      await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "orchestra 4 120 domanda", selection: { provider: "demo", model: "" } }).then(() => true), "the director to take more work");
      await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 2, "two asks");
      say(scene, "asks arrived with the menu open");
    },
  },
  // A permission: «chiede un permesso: …».
  "vero-permesso": {
    secs: 32,
    input: `wait 24000; click ${at.mark}; wait 3000`,
    async run(core, h, scene) {
      await h.setup();
      const dir = await h.director("Pulisci la cache", "orchestra 1 120 permesso");
      const asks = await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 1 && (await h.chat(dir)).orchestraAsks, "the ask");
      say(scene, "orchestraAsks", asks);
    },
  },
  // «Apri»: the asking chat at the side of its starter, its question waiting there.
  "vero-apri": {
    secs: 36,
    input: `wait 22000; click ${at.mark}; wait 2500; move ${at.apri}; wait 300; down ${at.apri}; up ${at.apri}; wait 8000`,
    async run(core, h, scene) {
      await h.setup();
      const dir = await h.director("Rifai il login", "orchestra 1 120 domanda");
      await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 1, "the ask");
      say(scene, "asking", (await h.chat(dir)).orchestraAsks[0].chat);
    },
  },
  // Answered: everything goes back at once.
  "vero-risposto": {
    secs: 34,
    input: `wait 27000; click ${at.mark}; wait 3000`,
    async run(core, h, scene) {
      await h.setup();
      const dir = await h.director("Rifai il login", "orchestra 2 120 domanda");
      await until(async () => (await h.chat(dir))?.orchestraAsks?.length === 2, "two asks");
      const approvals = (await rpc(core, { method: "bootstrap" })).approvals;
      for (const a of approvals) await rpc(core, { method: "approval.resolve", id: a.id, allow: true, answers: { via: "Dall'ultimo passo" } });
      const gone = await until(async () => !(await h.chat(dir))?.orchestraAsks?.length && Date.now(), "the asks gone");
      say(scene, "answered, orchestraAsks gone", true);
      void gone;
    },
  },
  // The work's spending against the setting's budget, three quarters and more; a branch past its own.
  "vero-spesa": {
    secs: 40,
    input: `wait 32000; click ${at.mark}; wait 3000`,
    async run(core, h, scene) {
      await h.setup({ budget: 1 });
      const dir = await h.director("Rifai il login", "orchestra 2 1 spesa 0.40 budget 0.30");
      const t = await until(async () => {
        const t = (await h.tree(dir)).tree;
        return t.spent?.cost >= 0.8 - 1e-9 && t;
      }, "what they used");
      say(scene, "tree", { spent: t.spent, budget: t.budget });
      const rows = await rpc(core, { method: "executions.list", conversationId: dir });
      say(scene, "rows", rows.filter((r) => r.chat).map((r) => ({ spent: r.chat.spent, overBudget: r.chat.overBudget, budget: r.chat.budget })));
    },
  },
  // The budget used: the mark amber, the row and «Concedi altri $5».
  "vero-budget-finito": {
    secs: 40,
    input: `wait 32000; click ${at.mark}; wait 3000`,
    async run(core, h, scene) {
      await h.setup({ budget: 0.5 });
      const dir = await h.director("Rifai il login", "orchestra 2 1 spesa 0.40");
      const over = await until(async () => (await h.chat(dir))?.orchestraOver, "orchestraOver");
      say(scene, "orchestraOver", over);
      say(scene, "tree.budget", (await h.tree(dir)).tree.budget);
    },
  },
  // «Concedi altri $5» pressed: the row goes, and the work goes on (a chat given more work spends again).
  "vero-budget-concesso": {
    secs: 46,
    input: `wait 26000; click ${at.mark}; wait 2500; move ${at.allow}; wait 300; down ${at.allow}; up ${at.allow}; wait 14000`,
    async run(core, h, scene) {
      await h.setup({ budget: 0.5 });
      const dir = await h.director("Rifai il login", "orchestra 2 1 spesa 0.40");
      await until(async () => (await h.chat(dir))?.orchestraOver, "orchestraOver");
      say(scene, "over, waiting for the press");
      await until(async () => !(await h.chat(dir))?.orchestraOver, "the person allowing more", 60_000);
      say(scene, "allowed: tree.budget", (await h.tree(dir)).tree.budget);
      // The demo's keys are chat-1, chat-2…: three asks for a third, a chat really started
      // after the concession. The director may be woken meanwhile: asked until it takes it.
      await until(() => rpc(core, { method: "run.start", conversationId: dir, text: "orchestra 3 1 spesa 0.40", selection: { provider: "demo", model: "" } }).then(() => true), "the director to take more work");
      const t = await until(async () => {
        const t = (await h.tree(dir)).tree;
        return (await h.started(dir)).length === 3 && t.spent?.cost >= 1.2 - 1e-9 && t;
      }, "a third chat that spent", 40_000);
      say(scene, "the work went on: a third chat, tree", { spent: t.spent, budget: t.budget });
    },
  },
  // The same, the menu closed after the press (a second press on the mark): the row as it is.
  "vero-budget-concesso-riga": {
    secs: 46,
    input: `wait 26000; click ${at.mark}; wait 2500; move ${at.allow}; wait 300; down ${at.allow}; up ${at.allow}; wait 1500; click ${at.mark}; wait 12000`,
    run: (...args) => scenes["vero-budget-concesso"].run(...args),
  },
  // Started again with an ask still open: the core and the shell start anew on the same data.
  "vero-riavvio": {
    data: "vero-chiedono",
    secs: 22,
    input: `wait 14000; click ${at.mark}; wait 4000`,
    async run(core, h, scene) {
      const dir = (await h.chats()).find((c) => c.orchestraAsks?.length || c.title === "Rifai il login");
      say(scene, "after the restart, orchestraAsks", dir?.orchestraAsks?.map((a) => a.kind));
    },
  },
  // «Crea un fork» › «Con le chat avviate» › «In locale», through the shell's own menu.
  "vero-fork-con": {
    secs: 72,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 14000`,
    async run(core, h, scene) {
      const dir = await forkable(core, h, scene);
      await forked(core, h, scene, dir);
    },
  },
  // The fork's Orchestra menu: the copies, at rest.
  "vero-fork-con-menu": {
    secs: 80,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 12000; click ${at.forkMark}; wait 4000`,
    async run(core, h, scene) {
      const dir = await forkable(core, h, scene);
      await forked(core, h, scene, dir);
    },
  },
  // The same with «Senza le chat avviate»: the fork's rows are memories.
  "vero-fork-senza": {
    secs: 74,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.without}; wait 300; down ${at.without}; up ${at.without}; wait 600; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 14000`,
    async run(core, h, scene) {
      const dir = await forkable(core, h, scene);
      await forked(core, h, scene, dir);
    },
  },
  // A memory pressed: the chat that stayed with the original opens where it lives.
  "vero-memoria-apri": {
    secs: 84,
    input: `wait 50000; click ${at.row}; wait 2500; click ${at.header}; wait 900; move ${at.forkItem}; wait 900; move ${at.without}; wait 300; down ${at.without}; up ${at.without}; wait 600; move ${at.local}; wait 300; down ${at.local}; up ${at.local}; wait 12000; click ${at.memory}; wait 8000`,
    async run(core, h, scene) {
      const dir = await forkable(core, h, scene);
      await forked(core, h, scene, dir);
    },
  },
  // At rest: everything ended, the shell's CPU and the core's pushes over ten seconds, first with
  // nothing open, then with the Orchestra menu open (its mark still: nothing works).
  "vero-riposo": {
    secs: 62,
    input: `wait 44000; click ${at.mark}; wait 16000`,
    async run(core, h, scene, shell) {
      await h.setup({ budget: 1 });
      const dir = await h.director("Rifai il login", "orchestra 2 1 spesa 0.40");
      await until(async () => {
        const mine = await h.started(dir);
        return mine.length === 2 && mine.every((c) => !c.runId && c.orchestra.report?.read) && !(await h.chat(dir)).runId;
      }, "everything ended");
      await delay(Math.max(0, 30_000 - (Date.now() - shell.began)));
      const measure = async (what) => {
        const cpu = () => {
          const t = execFileSync("ps", ["-o", "cputime=", "-p", String(shell.pid)], { encoding: "utf8" }).trim();
          const [m, sec] = t.split(":");
          return Number(m) * 60 + Number(sec);
        };
        let pushes = 0;
        const types = {};
        const controller = new AbortController();
        const reading = fetch(`${core.url}/events?token=${core.token}&client=avvisi-riposo`, { signal: controller.signal })
          .then(async (r) => {
            let buffer = "";
            for await (const chunk of r.body) {
              buffer += Buffer.from(chunk).toString("utf8");
              for (let at; (at = buffer.indexOf("\n\n")) >= 0; ) {
                const frame = buffer.slice(0, at);
                buffer = buffer.slice(at + 2);
                const line = frame.split("\n").find((l) => l.startsWith("data: "));
                if (!line) continue;
                const push = JSON.parse(line.slice(6));
                if (push.type === "hello" || push.type === "opened") continue;
                pushes++;
                types[push.type] = (types[push.type] ?? 0) + 1;
              }
            }
          })
          .catch(() => {});
        await delay(500);
        const before = cpu();
        await delay(10_000);
        const after = cpu();
        controller.abort();
        await reading;
        say(scene, `${what}: the shell's CPU in 10 s`, `${(after - before).toFixed(2)} s`);
        say(scene, `${what}: the core's pushes in 10 s`, { pushes, types });
      };
      await measure("at rest, nothing open");
      await delay(Math.max(0, 47_000 - (Date.now() - shell.began)));
      await measure("at rest, the Orchestra menu open");
    },
  },
  // «Budget di questo lavoro»: the setting's, none, the sizes.
  "vero-budget-scelta": {
    secs: 38,
    input: `wait 28000; click ${at.mark}; wait 2500; move ${at.budget}; wait 300; down ${at.budget}; up ${at.budget}; wait 2500`,
    async run(core, h, scene) {
      await h.setup({ budget: 15 });
      const dir = await h.director("Rifai il login", "orchestra 2 1 spesa 0.40");
      await until(async () => (await h.tree(dir)).tree.spent?.cost >= 0.8 - 1e-9, "what they used");
      say(scene, "tree.budget", (await h.tree(dir)).tree.budget);
    },
  },
};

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
