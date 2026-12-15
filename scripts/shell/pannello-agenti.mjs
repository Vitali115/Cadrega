import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher and a simulated hidden or minimised state");
// The panel's page live or its picture. Requirement: the agents and sub-agents panel must stay a
// live, clickable page; it must never turn into a stretched still image. A chat that directs,
// three chats it started at work,
// the panel open on «Subagenti» (a Files tab beside it); then, one at a time, what swaps a page
// for its picture or changes the panel's size, each followed by a look at the page (what the
// shell shows of it: the page, or its still, and at what size) and a press on one of its controls
// (the fold of the Orchestra section), whose effect is read back from the page itself.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/pannello-agenti.mjs [out=.test-data/pannello] [bin=target/release/cadrega-shell] [only=a,b]
//
// Scenes: `walk` (the panel opened and closed, its divider, the window resized, its tab switched,
// another chat and back, the Panoramica, a side chat opened from a row and closed, a started
// chat in front and back, the divider swung while the chats write, the app hidden, the window
// minimised; quickly and after the page rested), `walk-rest` (the same, pages resting 1.5 s out of
// sight), `walk-side` (a side chat in front through the same), `hidden` (the app hidden while the
// page rests), `walk-more` (the full view, the sidebar, the zoom), `stuck-pano` (the pointer over
// a resting page in the Panoramica), `stuck-switch` and `stuck-switch-files` (the fault: a page
// resting while its chat is away, the chat brought back with the pointer moving over the panel,
// the keyboard elsewhere; Subagenti, and Files), `restart` (the app started again on `walk`'s
// data, the panel open). `explore` and `pano-map` are for finding where things are.
//
// Real core, the diagnostic provider only (CADREGA_DEMO=1), throwaway data under <out>. The
// window is a check's: quiet (2 % over the others, never the focus or the pointer: in sight, so
// its pages freeze only when the walk hides it), the person's pointer kept out
// (CADREGA_SHELL_SHIELD). Each look's picture is the window's own with each page laid over it as
// the window shows it, the page's own picture or the still standing in its place (`picture` in
// script.rs); what the shell shows of each page is read from its `surfaces …` lines, what the
// page has open from `say`. It exits 1 when a look found the page a picture, shown at a size not
// its own, or a press that did not reach it.
import { launchShell } from "../check-shell.mjs";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/pannello"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "").split(",").filter(Boolean);
const root = resolve(".");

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

/** The data folder of a scene, its director made by a core of its own before the shell starts. */
async function prepare(data) {
  rmSync(data, { recursive: true, force: true });
  const places = {
    CADREGA_DATA_DIR: join(data, "data"),
    CADREGA_WORKSPACE: join(data, "workspace"),
    CADREGA_BOTS_DIR: join(data, "bots"),
    CADREGA_CHATS_DIR: join(data, "chats"),
    CADREGA_ACCOUNTS_DIR: join(data, "codex-accounts"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(data, "claude-accounts"),
    CADREGA_DEMO: "1",
    CADREGA_USAGE: "demo",
    CADREGA_USAGE_RATES: "0",
    CADREGA_PULL_REQUESTS: "0",
  };
  for (const d of [places.CADREGA_DATA_DIR, places.CADREGA_WORKSPACE]) mkdirSync(d, { recursive: true });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CADREGA_") && k !== "CLAUDE_CONFIG_DIR"));
  const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
  const ready = await new Promise((done, reject) => {
    first.once("message", done);
    first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
  });
  const core = { url: ready.url, token: ready.token };
  await rpc(core, { method: "orchestra.settings.save", settings: { ...(await rpc(core, { method: "orchestra.settings.get" })), enabled: true, parallel: 4, depth: 2 } });
  await rpc(core, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status", metadata: false } }] });
  // Other chats first, so that the director is the newest: ⌃⌘→ goes to them, ⌃⌘← back.
  for (const title of ["Terza chat", "Seconda chat", "Altra chat"]) await rpc(core, { method: "conversation.create", title, cwd: places.CADREGA_WORKSPACE, provider: "demo", permissions: { demo: "ask" } });
  const director = (await rpc(core, { method: "conversation.create", title: "Direttore", cwd: places.CADREGA_WORKSPACE, provider: "demo", permissions: { demo: "ask" } })).id;
  first.kill("SIGTERM");
  await new Promise((done) => first.once("exit", done));
  return { places, clean, director };
}

/**
 * Plays a scene: the shell on its data with `input`, the core driven by `run`. Returns what the
 * shell said (its stderr) for the scene's verdict.
 */
async function play(name, scene) {
  const data = join(out, name);
  const { places, clean, director } = scene.data ? JSON.parse(readFileSync(join(out, scene.data, "scene.json"), "utf8")) : await prepare(data);
  const pictures = join(out, `${name}-pictures`);
  rmSync(pictures, { recursive: true, force: true });
  mkdirSync(pictures, { recursive: true });
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "scene.json"), JSON.stringify({ places, clean, director }));
  const coreFile = join(data, "core.txt");
  rmSync(coreFile, { force: true });
  const env = {
    ...clean,
    ...places,
    CADREGA_ROOT: root,
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: option("quiet", "0.02"),
    CADREGA_SHELL_SEEN: option("seen", "0"),
    CADREGA_SHELL_PICTURE: "0.9999",
    CADREGA_SHELL_CHECK: "1",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_SIZE: "1450x950",
    ...(scene.env ?? {}),
  };
  const input = scene.input.replaceAll("<pictures>", pictures);
  const args = ["--chat", director, "--shot", join(out, `${name}.png`), String(scene.secs), "--input", input, "--", "--use-mock-keychain"];
  console.log(`${name}:`);
  const shell = launchShell(bin, args, { env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["ignore", "ignore", "pipe"] });
  const said = [];
  // `say do-<name>` in the script: the scene's `on[name]` acts through the core then (a tab
  // brought in front, as its press in the strip would, wherever the strip has scrolled it).
  let core;
  let partial = "";
  shell.stderr.on("data", (c) => {
    said.push(c);
    const lines = (partial + c).split("\n");
    partial = lines.pop();
    for (const line of lines) {
      const m = /^say do-(\S+): /.exec(line);
      if (m && core && scene.on?.[m[1]]) scene.on[m[1]](core, director).catch((error) => console.log(`  ${name}: do-${m[1]} failed: ${error}`));
    }
  });
  const ended = new Promise((done) => shell.once("exit", done));
  try {
    core = await until(async () => {
      if (!existsSync(coreFile)) return undefined;
      const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
      await rpc({ url, token }, { method: "bootstrap" });
      return { url, token };
    }, "the shell's core", 60_000);
    await scene.run?.(core, director);
  } catch (error) {
    console.log(`  ${name}: failed: ${error}`);
  }
  const code = await Promise.race([ended, delay((scene.secs + 40) * 1000).then(() => "timeout")]);
  if (code === "timeout") {
    shell.kill("SIGTERM");
    console.log(`  ${name}: the shell did not end; stopped`);
    await Promise.race([ended, delay(5000)]);
  }
  const log = Buffer.concat(said).toString("utf8");
  writeFileSync(join(data, "shell.log"), log);
  return log;
}

/** The director at work: three chats started, each working a while; Subagenti in front, a
 * Files tab beside it (the strip's tab switch), and another chat to switch to. */
function orchestra(minutes = 3, front = "agents") {
  return async (core, director) => {
    await delay(1500);
    await until(() => rpc(core, { method: "run.start", conversationId: director, text: `orchestra 3 ${minutes * 60}`, selection: { provider: "demo", model: "" } }).then(() => true), "the director's turn");
    await rpc(core, { method: "workspace.apply", ops: [{ type: "tool.show", owner: director, tool: "files", id: randomUUID() }] });
    await rpc(core, { method: "workspace.apply", ops: [{ type: "agents.show", owner: director, executionId: null, id: randomUUID() }] });
    if (front !== "agents") await select(front)(core, director);
    const doc = (await rpc(core, { method: "workspace.get" })).workspace;
    const tab = doc.tabs.find((t) => t.type === front && t.owner === director);
    console.log(`  the ${front} tab: tab:${tab?.id}`);
    return { agents: tab && `tab:${tab.id}` };
  };
}

/**
 * The walk, as the shell's script: each step, then a look (`picture`, `say`) and a press on the
 * fold of the Orchestra section, then a look again. `D` is where the divider is (the panel's left
 * edge), which the fold's place follows.
 */
function walk(steps) {
  let D = 972;
  let n = 0;
  const fold = () => `${D + 77} 76`;
  const look = (label) => {
    n++;
    const name = `${String(n).padStart(2, "0")}-${label}`;
    return [`picture <pictures>/${name}.png`, `say ${name}`, `click ${fold()}`, "wait 700", `picture <pictures>/${name}+press.png`, `say ${name}+press`, `click ${fold()}`, "wait 500"];
  };
  // A side chat in front: its timeline live or its picture standing in (no press: a press on a
  // timeline changes nothing a look can read).
  const side = (label) => {
    n++;
    const name = `${String(n).padStart(2, "0")}-${label}`;
    return [`picture <pictures>/${name}.png`, `say ${name}`];
  };
  const lines = [];
  for (const step of steps) {
    if (typeof step === "function") lines.push(...step({ set: (d) => (D = d), get: () => D }));
    else if (step.startsWith("look ")) lines.push(...look(step.slice(5)));
    else if (step.startsWith("side ")) lines.push(...side(step.slice(5)));
    else lines.push(step);
  }
  return lines.join("; ");
}

const at = {
  files: "1048 24", // the strip's first tab, Files
  agents: "1218 24", // its second, Subagenti
  row: "1082 115", // the first chat's row in Subagenti (the panel at 972)
  front: "1421 70", // «Porta davanti» in a side chat's header
  director: "143 198", // the director's row in the sidebar
  third: "143 363", // «Terza chat», the sidebar's last row
  composer: "640 902", // the director's composer
  agents3: "1100 24", // Subagenti in the strip with a side chat's tab after it
  side3: "1220 24", // that side chat's tab
};

/** The director's tab of a kind brought in front (`tab.select`), as a press on it in the strip. */
function select(type) {
  return async (core, director) => {
    const doc = (await rpc(core, { method: "workspace.get" })).workspace;
    const tab = doc.tabs.find((t) => t.type === type && t.owner === director);
    if (tab) await rpc(core, { method: "workspace.apply", ops: [{ type: "tab.select", owner: director, tabId: tab.id }] });
  };
}

/** The walk of the stuck scenes: `front` is the director's tab in front as it is left. */
function stuckSteps(front) {
  const pointer = Array.from({ length: 24 }, (_, i) => [`move ${1150 + (i % 6) * 12} ${380 + i * 6}`, "wait 30"]).flat();
  const look = front === "agents" ? "look" : "side";
  return [
    "wait 18000",
    `${look} start`,
    // The keyboard to the composer, as when the person writes to the director: the page in the
    // panel no longer has it (its focus emulation off).
    `click ${at.composer}`, "wait 600",
    `click ${at.third}`, "wait 13000",
    "picture <pictures>/away.png",
    `click ${at.director}`,
    ...pointer,
    "wait 2500",
    `${look} switch-pointer`,
    ({ set }) => (set(800), ["drag 972 500 800 500", "wait 1500"]),
    `${look} divider-800`,
    ({ set }) => (set(972), ["drag 800 500 972 500", "wait 15000"]),
    `${look} later`,
    "wait 1000",
  ];
}

/** Everything a person does without thinking that swaps a page for its picture or resizes it. */
const steps = [
  "wait 18000",
  "look start",
  // The panel closed and opened (⇧⌘B).
  "key shift-cmd-b", "wait 1500", "key shift-cmd-b", "wait 700",
  "look panel-reopened",
  // Its divider dragged, and back.
  ({ set }) => (set(800), ["drag 972 500 800 500", "wait 700"]),
  "look divider-800",
  ({ set }) => (set(972), ["drag 800 500 972 500", "wait 700"]),
  "look divider-back",
  // The window resized, and back.
  "size 1250 850", "wait 900",
  ({ set }) => (set(772), []),
  "look window-1250",
  "size 1450 950", "wait 900",
  ({ set }) => (set(972), []),
  "look window-back",
  // The panel's tab switched and back: quickly, then after the page rested (10 s).
  `click ${at.files}`, "wait 1000", `click ${at.agents}`, "wait 700",
  "look tab-back-quick",
  `click ${at.files}`, "wait 12000", `click ${at.agents}`, "wait 700",
  "look tab-back-rested",
  // Another chat and back (⌃⌘→ ⌃⌘←): quickly, then after the page rested.
  "key ctrl-cmd-right", "wait 1500", "picture <pictures>/away.png", "key ctrl-cmd-left", "wait 900",
  "look chat-back-quick",
  "key ctrl-cmd-right", "wait 12000", "key ctrl-cmd-left", "wait 900",
  "look chat-back-rested",
  // The Panoramica opened and left.
  "pano", "wait 1500", "pano-close", "wait 1500",
  "look pano",
  // A side chat opened from a row and closed (⌘W): quickly, then after the page rested.
  `click ${at.row}`, "wait 2500", "picture <pictures>/side.png", "key cmd-w", "wait 900",
  "look side-closed-quick",
  `click ${at.row}`, "wait 12000", "key cmd-w", "wait 900",
  "look side-closed-rested",
  // A started chat brought in front from its side chat («Porta davanti»), and the director again
  // from the sidebar.
  // (The side chat stays in front of the panel, as it was left: a picture, not a look.)
  `click ${at.row}`, "wait 2500", `click ${at.front}`, "wait 2500", "picture <pictures>/started.png", `click ${at.director}`, "wait 1200",
  "picture <pictures>/started-back.png",
  "key cmd-w", "wait 900",
  "look started-back-closed",
  // The divider swung while the chats write.
  "swing 972 500 120 3000", "wait 700",
  "look swing",
  // The app hidden and shown again; the window minimised and restored.
  "hide", "wait 4000", "show", "wait 1200",
  "look hidden-back",
  "minimize", "wait 3000", "restore", "wait 1500",
  "look restored",
  "wait 1000",
];

/** The same with a side chat in front of the panel (a started chat opened from its row). */
const sideSteps = [
  // Late enough for the started chats' rows to be in the page, however slow their start.
  "wait 26000",
  `click ${at.row}`, "wait 2500",
  "side side-open",
  "say do-agents", "wait 1000", "say do-side", "wait 1200",
  "side tab-back-first",
  "drag 972 500 800 500", "wait 700",
  "side divider-800",
  "drag 800 500 972 500", "wait 700",
  "side divider-back",
  "size 1250 850", "wait 900",
  "side window-1250",
  "size 1450 950", "wait 900",
  "side window-back",
  "say do-agents", "wait 1000", "say do-side", "wait 1200",
  "side tab-back-quick",
  "say do-agents", "wait 12000", "say do-side", "wait 1200",
  "side tab-back-rested",
  "key ctrl-cmd-right", "wait 1500", "key ctrl-cmd-left", "wait 900",
  "side chat-back-quick",
  "key ctrl-cmd-right", "wait 12000", "key ctrl-cmd-left", "wait 900",
  "side chat-back-rested",
  "pano", "wait 1500", "pano-close", "wait 1500",
  "side pano",
  "swing 972 500 120 3000", "wait 700",
  "side swing",
  "hide", "wait 4000", "show", "wait 1200",
  "side hidden-back",
  "minimize", "wait 3000", "restore", "wait 1500",
  "side restored",
  "wait 1000",
];

const scenes = {
  explore: {
    secs: 30,
    input: "wait 20000; picture <pictures>/a.png; say a; wait 3000",
    run: orchestra(1),
  },
  // As the person has it: pages rest 10 s after they leave the screen.
  walk: { secs: 230, input: walk(steps), run: orchestra(5), env: { CADREGA_SHELL_DEBUG: "1" } },
  // Pages resting 1.5 s after they leave the screen: every move goes through their pictures.
  "walk-rest": { secs: 230, input: walk(steps), run: orchestra(5), env: { CADREGA_SHELL_DEBUG: "1", CADREGA_SHELL_REST_MS: "1500" } },
  // A side chat in front of the panel through the same moves.
  "walk-side": { secs: 200, input: walk(sideSteps), run: orchestra(5), env: { CADREGA_SHELL_DEBUG: "1" }, watch: "side", on: { agents: select("agents"), side: select("chat") } },
  // The app hidden while the Subagenti page is out of sight (Files in front), long enough for the
  // pages to freeze (2 s) and for that page to rest (10 s); then shown, and Subagenti brought back.
  hidden: {
    secs: 120,
    input: walk([
      "wait 18000",
      "look start",
      "say do-files", "wait 1500",
      "hide", "wait 16000", "show", "wait 2000",
      "say do-agents", "wait 1500",
      "look after-hidden-16s",
      "say do-files", "wait 11000",
      "hide", "wait 6000", "show", "wait 300",
      "say do-agents", "wait 1500",
      "look after-rested-then-hidden",
      "say do-files", "wait 1500",
      "hide", "wait 30000", "show", "wait 2000",
      "say do-agents", "wait 1500",
      "look after-hidden-30s",
      "wait 1000",
    ]),
    run: orchestra(5),
    env: { CADREGA_SHELL_DEBUG: "1" },
    on: { agents: select("agents"), files: select("files") },
  },
  // The other moves of the layout: the full view in and out, the sidebar put away and back, the
  // app's zoom.
  "walk-more": {
    secs: 140,
    input: walk([
      "wait 18000",
      "look start",
      "key shift-cmd-f", "wait 1200", "picture <pictures>/full.png", "say full",
      "key shift-cmd-f", "wait 1200",
      "look full-back",
      "key cmd-b", "wait 1200",
      ({ set }) => (set(972), []),
      "picture <pictures>/sidebar-away.png", "say sidebar-away",
      "key cmd-b", "wait 1200",
      "look sidebar-back",
      "key cmd-=", "wait 1500", "picture <pictures>/zoom-in.png", "say zoom-in",
      "key cmd-0", "wait 1500",
      "look zoom-back",
      "key shift-cmd-f", "wait 12000", "key shift-cmd-f", "wait 1200",
      "look full-rested-back",
      "wait 1000",
    ]),
    run: orchestra(5),
    env: { CADREGA_SHELL_DEBUG: "1" },
  },
  // Where things are in the Panoramica with the Subagenti page resting (for the next scene).
  "pano-map": {
    secs: 60,
    input: walk(["wait 18000", "say do-files", "wait 12500", "pano", "wait 1800", "picture <pictures>/pano.png", "say pano", "pano-close", "wait 1500"]),
    run: orchestra(5),
    env: { CADREGA_SHELL_DEBUG: "1" },
    on: { agents: select("agents"), files: select("files") },
  },
  // The pointer over the Subagenti page while it rests and shows its still (in the Panoramica,
  // where nothing wakes a page), then the page brought back: by the Panoramica closing and a press
  // on its tab (A), and by choosing its window in the Panoramica (B).
  "stuck-pano": {
    secs: 100,
    input: walk([
      "wait 18000",
      "look start",
      "say do-files", "wait 12500",
      "pano", "wait 1800",
      "move 1250 450", "wait 40", "move 1265 470", "wait 40", "move 1280 490", "wait 300",
      "pano-close", "wait 1500",
      "say do-agents", "wait 2500",
      "look pano-pointer-then-tab",
      "say do-files", "wait 12500",
      "pano", "wait 1800",
      "move 1250 450", "wait 40", "move 1265 470", "wait 40", "move 1280 490", "wait 300",
      "click 1272 490", "move 1200 400", "wait 40", "move 1150 380", "wait 40", "move 1120 360", "wait 2500",
      "look pano-pointer-then-chosen",
      "wait 1000",
    ]),
    run: orchestra(5),
    env: { CADREGA_SHELL_DEBUG: "1" },
    on: { agents: select("agents"), files: select("files") },
  },
  // The director's Subagenti page left to rest three chats away, then the director brought back
  // with the pointer moving over the panel while the chats cross (a hand on the trackpad): the
  // page is placed resting, its still in its place, and the moves are its. Then the divider
  // dragged, and a while later another look: the page must be live, at its size, every time.
  "stuck-switch": { secs: 110, input: walk(stuckSteps("agents")), run: orchestra(5), env: { CADREGA_SHELL_DEBUG: "1" } },
  // The same with the Files tab in front of the director's panel.
  "stuck-switch-files": { secs: 110, input: walk(stuckSteps("files")), run: orchestra(5, "files"), env: { CADREGA_SHELL_DEBUG: "1" }, tab: "files" },
  // The app started again on what `walk` left, the panel open on Subagenti.
  restart: {
    data: "walk",
    secs: 40,
    input: walk(["wait 14000", "look restart", "key ctrl-cmd-right", "wait 1500", "key ctrl-cmd-left", "wait 900", "look restart-chat-back", "wait 1000"]),
    env: { CADREGA_SHELL_DEBUG: "1" },
    run: async (core, director) => {
      const doc = (await rpc(core, { method: "workspace.get" })).workspace;
      const agents = doc.tabs.find((t) => t.type === "agents" && t.owner === director);
      return { agents: agents && `tab:${agents.id}` };
    },
  },
};

/** The verdict of a scene: each look's page live at its own size, and each press seen. */
function verdict(name, log, tab, watch) {
  if (watch === "side") return verdictSide(name, log);
  // A tab without the Orchestra fold is looked at only (`side` steps): live at its size.
  const lines = log.split("\n");
  const surfaces = new Map(lines.filter((l) => l.startsWith("surfaces ")).map((l) => [l.slice(9, l.indexOf(": ")).split("/").pop().replace(".png", ""), l.slice(l.indexOf(": ") + 2)]));
  const says = new Map();
  for (const l of lines) {
    const m = /^say (\S+):\s+(tab:\S+): (.*)$/.exec(l);
    if (m && (!tab || m[2] === tab)) says.set(m[1], m[3]);
  }
  const failures = [];
  for (const [label, state] of surfaces) {
    // Pictures taken along the way (`away`, `side`…) are for the eye; the looks are numbered.
    if (!/^\d\d-/.test(label)) continue;
    const mine = state.split("; ").find((s) => s.startsWith(tab ? `${tab}:` : "tab:"));
    if (!mine) {
      failures.push(`${label}: the panel's page is not shown`);
      continue;
    }
    const m = /: (\S+) (\d+)x(\d+) laid (\d+)x(\d+)/.exec(mine);
    const [, shows, w, h, lw, lh] = m ?? [];
    if (shows !== "live") failures.push(`${label}: the page shows as «${shows}» (${mine})`);
    else if (Math.abs(w - lw) > 1 || Math.abs(h - lh) > 1) failures.push(`${label}: shown ${w}x${h}, laid out ${lw}x${lh}`);
    if (!label.endsWith("+press") && surfaces.has(`${label}+press`)) {
      const before = /open (\d+) of/.exec(says.get(label) ?? "")?.[1], after = /open (\d+) of/.exec(says.get(`${label}+press`) ?? "")?.[1];
      if (before === undefined || after === undefined) failures.push(`${label}: the page did not answer (${says.get(label) ?? "-"} / ${says.get(`${label}+press`) ?? "-"})`);
      else if (before === after) failures.push(`${label}: the press on the fold changed nothing (open ${before})`);
    }
  }
  console.log(`  ${name}: ${[...surfaces.keys()].filter((l) => /^\d\d-/.test(l)).length} looks, ${failures.length ? `${failures.length} failed` : "all live, every press taken"}`);
  for (const f of failures) console.log(`    FAIL ${f}`);
  return failures.length;
}

/** A side chat's verdict: its own timeline at each look, not its picture. */
function verdictSide(name, log) {
  const looks = log.split("\n").filter((l) => l.startsWith("surfaces ")).map((l) => [l.slice(9, l.indexOf(": ")).split("/").pop().replace(".png", ""), l.slice(l.indexOf(": ") + 2)]).filter(([label]) => /^\d\d-/.test(label));
  const failures = [];
  for (const [label, state] of looks) {
    const side = /side \S+: (\S+) (\d+)x(\d+)/.exec(state);
    if (!side) failures.push(`${label}: no side chat in sight`);
    else if (side[1] !== "live") failures.push(`${label}: the side chat shows as «${side[1]}» ${side[2]}x${side[3]}`);
  }
  console.log(`  ${name}: ${looks.length} looks, ${failures.length ? `${failures.length} failed` : "the side chat live at each"}`);
  for (const f of failures) console.log(`    FAIL ${f}`);
  return failures.length;
}

let failed = 0;
for (const [name, scene] of Object.entries(scenes)) {
  if (only.length ? !only.includes(name) : ["explore", "pano-map"].includes(name)) continue;
  let tab;
  const run = scene.run;
  scene.run = async (core, director) => (tab = (await run?.(core, director))?.agents);
  const log = await play(name, scene);
  for (const line of log.split("\n").filter((l) => /^(say|surfaces|picture|shot) /.test(l))) console.log(`  ${line}`);
  failed += verdict(name, log, tab, scene.watch);
}
process.exitCode = failed ? 1 : 0;
