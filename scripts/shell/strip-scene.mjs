// The panel's strip in the real shell (docs/moveset.md, "Strip"): pictures of its three states,
// filmstrips of its motions, and what a switch, a resize and rest cost. On throwaway data with
// the shell's own core and helper; the window is shielded (never activated, never the pointer's).
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/strip-scene.mjs scene=pictures [theme=dark|light] [out=.test-data/strip]
//   node scripts/shell/strip-scene.mjs scene=switch|narrow [theme=…]     (a filmstrip, frames at fixed times)
//   node scripts/shell/strip-scene.mjs scene=cost [label=dopo] [bin=…]  (switches, a divider swung, rest)
//
// pictures: one tab, four, eight wide (over the whole workspace), eight tight (beside the chat,
//   700 wide), twenty (scrolling), each its own chat; <out>/<theme>/<n>.png.
// switch: eight tight, an icon pressed and the pill travelling to it; <out>/<theme>/switch/.
// narrow: five tabs wide beside the chat, the divider dragged until they are tight; …/narrow/.
// riposo: twenty tabs, the sidebar put away (the strip alone asks for a chat at work's dots), five
//   seconds at rest with nothing at work, then with a side chat at work whose tab is scrolled out
//   of view (no frame of its dots), then with another at work whose tab is in view (its dots at
//   30 a second): the shell's processor time and the frames drawn.
// tagliato: the same, a side chat at work whose tab is scrolled by hand (the wheel) to show its
//   edge in the view while its dots lie outside the strip's clip: no frame of them.
// pano: the sidebar away from the first frame; five seconds at rest, then in the Panoramica with
//   nothing at work, then with a side chat at work that writes nothing (its turn open on a process
//   it left), no chat followed live ("still"): its chip's dots the only thing moving, 25 a second.
// cost: eight tight: ten switches, its first and last tabs in turn (a press every 700 ms), the divider swung for five seconds, five
//   seconds at rest; for each, the shell's processor time, the frames it drew and the atlas's
//   tiles made (the frame log, `CADREGA_FRAME_LOG`; the tiles with a shell built with
//   `--features atlas-count`, vendor/CADREGA.md, else "–").
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const root = resolve(".");
const scene = option("scene", "pictures");
const theme = option("theme", "dark");
const label = option("label", "dopo");
const out = resolve(option("out", ".test-data/strip"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const keep = option("keep", "0") === "1";
mkdirSync(out, { recursive: true });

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
    await delay(200);
  }
}
const uuid = () => crypto.randomUUID();

// ── The world: chats with tabs of every kind ──────────────────────────────────────────────
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR" && key !== "ELECTRON_RUN_AS_NODE"));
const dirOf = mkdtempSync(join(tmpdir(), "cadrega-strip-"));
const data = join(dirOf, "data"),
  cwd = join(dirOf, "workspace");
for (const d of [data, cwd, join(cwd, "src")]) mkdirSync(d, { recursive: true });
for (const [file, text] of [["README.md", "# Strip\n"], ["src/strip.rs", "fn main() {}\n"], ["package.json", "{}\n"], ["docs.md", "# Docs\n"]]) writeFileSync(join(cwd, file), text);
const places = {
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dirOf, "bots"),
  CADREGA_CHATS_DIR: join(dirOf, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dirOf, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dirOf, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_LOGIN_SHELL: "0",
};
writeFileSync(join(data, "pill.json"), JSON.stringify({ right: 640, top: 150 }));
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
const pre = { url: ready.url, token: ready.token, cwd };
const make = async (title, provider = "demo") => (await rpc(pre, { method: "conversation.create", title, cwd, provider, permissions: { demo: "ask" } })).id;
// The side chats a strip shows (the owner's own strip in the recording is side chats).
const sides = [];
for (const title of ["Isola dinamica montata", "Voce: la sfera per voce", "Revisione dei file", "Orchestra, terzo giro", "Fix del porting"]) sides.push({ id: await make(title), title });
// What each kind of tab is, in order of how often it is wanted.
let seq = 0;
const apply = (ops) => rpc(pre, { method: "workspace.apply", ops, clientId: "strip-scene", seq: ++seq });
const kinds = (owner, n) => {
  const ops = [];
  const ids = [];
  const pool = [
    (id) => ({ type: "chat.open", owner, conversationId: sides[0].id, title: sides[0].title, id }),
    (id) => ({ type: "tool.open", owner, tool: "canvas", id }),
    (id) => ({ type: "file.open", owner, path: join(cwd, "README.md"), cwd, preview: false, id }),
    (id) => ({ type: "chat.open", owner, conversationId: sides[1].id, title: sides[1].title, id }),
    (id) => ({ type: "tool.open", owner, tool: "review", id }),
    (id) => ({ type: "chat.open", owner, conversationId: sides[2].id, title: sides[2].title, id }),
    (id) => ({ type: "tool.open", owner, tool: "agents", id }),
    (id) => ({ type: "file.open", owner, path: join(cwd, "src/strip.rs"), cwd, preview: false, id }),
    (id) => ({ type: "tool.open", owner, tool: "widgets", id }),
    (id) => ({ type: "chat.open", owner, conversationId: sides[3].id, title: sides[3].title, id }),
    (id) => ({ type: "tool.open", owner, tool: "media", id }),
    (id) => ({ type: "file.open", owner, path: join(cwd, "package.json"), cwd, preview: false, id }),
    (id) => ({ type: "chat.open", owner, conversationId: sides[4].id, title: sides[4].title, id }),
    (id) => ({ type: "file.open", owner, path: join(cwd, "docs.md"), cwd, preview: false, id }),
  ];
  for (let i = 0; i < n; i++) {
    const id = uuid();
    ids.push(id);
    // Past the kinds there are, new tabs ("Nuova scheda") and canvases.
    ops.push(i < pool.length ? pool[i](id) : i % 2 ? { type: "tab.new", owner, id } : { type: "tool.open", owner, tool: "canvas", id });
  }
  return { ops, ids };
};
const chats = {};
async function strip(name, n, { full = false, front = 0, width = 700 } = {}) {
  const owner = await make(name);
  const { ops, ids } = kinds(owner, n);
  await apply(ops);
  // A side chat's tab shows only the chat it is not: each strip's own.
  await apply([...(full ? [{ type: "view.set", owner, view: "full", id: uuid() }] : []), { type: "tab.select", owner, tabId: ids[front] }]);
  chats[name] = { owner, ids, width, full };
}
await strip("uno", 1);
await strip("quattro", 4, { front: 1 });
await strip("otto-larghe", 8, { full: true, front: 3 });
await strip("otto-strette", 8, { front: 3 });
await strip("venti", 20, { front: 9 });
await strip("cinque", 5, { front: 1, width: 760 });
// The clipped dots' scene starts every run alike: the sidebar away and the panel at 600 from the
// first frame, so the strip's scroll (the least that keeps the tab in front in sight) is the same.
if (scene === "tagliato" || scene === "pano") {
  await rpc(pre, { method: "sidebar.apply", ops: [{ type: "hidden.set", hidden: true }], clientId: "strip-scene", seq: ++seq });
  await apply([{ type: "width.set", width: 600 }]);
  chats["venti"].width = 600;
}
const appearance = await rpc(pre, { method: "appearance.get" }).catch(() => null);
// In the Panoramica's scene no chat is followed live (its "still" quality): a chat at work there is
// pictured as it changes, and the one used writes nothing, so its chip's dots are what moves.
await rpc(pre, { method: "appearance.save", appearance: { ...(appearance ?? {}), theme, ...(scene === "pano" ? { panoramica: { preset: "still", live: 0, rate: 1, budget: 4 } } : {}) } });
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

// ── The shell ──────────────────────────────────────────────────────────────────────────────
function tree(pid) {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,time=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .trim()
    .split("\n")
    .map((line) => {
      const [, p, pp, time, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
      return { pid: +p, ppid: +pp, time, command };
    });
  return rows;
}
const seconds = (time) => time.split(":").reduce((s, part) => s * 60 + Number(part), 0);
const shellCpu = (pid) => seconds(tree(pid).find((r) => r.pid === pid)?.time ?? "0:00");

/** Runs the shell on a chat with a script for `secs` (`--shot` then quits); resolves with its
 *  frame log once it has. */
async function run(name, input, { size = "1450x950", quiet, secs = 14, onStart } = {}) {
  const chat = chats[name];
  const log = join(dirOf, `frames-${name}-${Date.now()}.log`);
  const coreFile = join(dirOf, `core-${name}.txt`);
  rmSync(coreFile, { force: true });
  const shell = launchShell(bin, ["--chat", chat.owner, "--input", input, "--shot", join(dirOf, `end-${name}.png`), String(secs), "--", "--use-mock-keychain"], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...clean,
      ...places,
      CADREGA_ROOT: root,
      CADREGA_NATIVE_TIMELINE: "1",
      CADREGA_SHELL_CORE_FILE: coreFile,
      CADREGA_SHELL_SHIELD: "1",
      CADREGA_SHELL_PICTURE: "1",
      CADREGA_SHELL_SIZE: size,
      CADREGA_FRAME_LOG: log,
      ...(quiet ? { CADREGA_SHELL_QUIET: quiet } : {}),
    },
  });
  let err = "";
  shell.stderr.on("data", (chunk) => (err = (err + chunk).slice(-400000)));
  const gone = new Promise((done) => shell.once("exit", done));
  // The panel's width, as the chat has it, once the shell's core is up.
  const core = await until(async () => {
    const lines = readFileSync(coreFile, "utf8").trim().split("\n");
    return lines.length >= 2 ? { url: lines[0], token: lines[1] } : undefined;
  }, "the shell's core", 60_000).catch(() => null);
  if (core && !chat.full) await rpc(core, { method: "workspace.apply", ops: [{ type: "width.set", width: chat.width }], clientId: "strip-scene", seq: Date.now() * 1000 }).catch((e) => console.log("width not set:", String(e)));
  if (core && onStart) await onStart(core, shell.pid).catch((e) => console.log("onStart:", String(e)));
  const timer = setTimeout(() => shell.kill("SIGTERM"), (secs + 40) * 1000);
  await gone;
  clearTimeout(timer);
  return { log: existsSync(log) ? readFileSync(log, "utf8") : "", err, path: log };
}
/** The frame log so far: frames drawn, and the atlas's tiles made by the last. */
function frameCount(path) {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l.startsWith("frame ")) : [];
  const tiles = /tiles (\d+)/.exec(lines.at(-1) ?? "")?.[1];
  return { frames: lines.length, tiles: tiles === undefined ? null : +tiles };
}
/** The frame log's last strip line: each tab's left and width in the window, and the state. */
function stripOf(log) {
  const lines = log.split("\n").filter((l) => /^\s+strip .* places /.test(l));
  const last = lines.at(-1);
  if (!last) return null;
  const [, x, w, fit] = /strip \S+ at ([\d.-]+) w ([\d.-]+) tabs \d+ (\w+)/.exec(last);
  const tabs = last.split(" places ")[1].trim().split(" ").filter(Boolean).map((p) => p.split("+").map(Number));
  return { x: +x, w: +w, fit, tabs };
}
const divider = (log) => +(/divider at ([\d.]+)/.exec(log.split("\n").filter((l) => l.includes("divider at")).at(-1) ?? "")?.[1] ?? NaN);
const stripY = 25;

const dir = join(out, theme);
mkdirSync(dir, { recursive: true });
try {
  if (scene === "pictures") {
    for (const name of ["uno", "quattro", "otto-larghe", "otto-strette", "venti"]) {
      const picture = join(dir, `${name}.png`);
      // Eight with their titles over the whole workspace need a wider window than 1450.
      const r = await run(name, `wait 7000; leave 5 5; wait 600; picture ${picture}`, { secs: 9, size: name === "otto-larghe" ? "1760x950" : "1450x950" });
      const s = stripOf(r.log);
      console.log(`${name}: ${existsSync(picture) ? picture : "no picture"} ${s ? `${s.fit}, ${s.tabs.map(([x, w]) => `${x.toFixed(0)}+${w.toFixed(0)}`).join(" ")}` : r.err.slice(-300)}`);
    }
  } else if (scene === "switch" || scene === "narrow") {
    const name = scene === "switch" ? "otto-strette" : "cinque";
    // Where things are: a first run, laid out and at rest.
    const probe = await run(name, "wait 6000", { secs: 7 });
    const s = stripOf(probe.log);
    if (!s) throw new Error(`no strip in the frame log: ${probe.err.slice(-400)}`);
    console.log(`${name}: ${s.fit} at ${s.x} w ${s.w}: ${s.tabs.map(([x, w]) => `${x.toFixed(0)}+${w.toFixed(0)}`).join(" ")}`);
    const film = join(dir, scene);
    rmSync(film, { recursive: true, force: true });
    let input;
    if (scene === "switch") {
      // The icon two before the one in front, pressed in its middle, and later back.
      const [x, w] = s.tabs[1];
      input = `wait 6000; leave 5 5; wait 500; film ${film} 1200; wait 200; click ${(x + w / 2).toFixed(1)} ${stripY}; wait 1500`;
    } else {
      const d = divider(probe.log);
      if (!Number.isFinite(d)) throw new Error("no divider in the frame log");
      input = `wait 6000; leave 5 5; wait 500; film ${film} 1400; wait 200; drag ${d.toFixed(1)} 400 ${(d + 240).toFixed(1)} 400; wait 1500`;
    }
    // Over the others (never the focus or the pointer): a covered window is out of sight, and
    // out of sight the strip moves at once.
    const r = await run(name, input, { secs: 11, quiet: "1" });
    const after = stripOf(r.log);
    console.log(`after: ${after?.fit} ${after?.tabs.map(([x, w]) => `${x.toFixed(0)}+${w.toFixed(0)}`).join(" ")}`);
    // The strip's own frames, from the frame log: each tab's place a frame.
    writeFileSync(join(film, "frames.log"), r.log.split("\n").filter((l) => /^frame |^\s+strip /.test(l)).join("\n"));
    console.log(`${film}: ${existsSync(film) ? readdirSync(film).filter((f) => f.endsWith(".png")).length : 0} samples`);
  } else if (scene === "cost") {
    const name = "otto-strette";
    const probe = await run(name, "wait 6000", { secs: 7 });
    const s = stripOf(probe.log);
    const d = divider(probe.log);
    if (!s || !Number.isFinite(d)) throw new Error(`no strip or divider: ${probe.err.slice(-400)}`);
    const go = (n) => join(dirOf, `go-${n}`);
    // Presses that switch whichever tab is in front: 10 in from the first tab's start, and 60
    // short of the tabs' view's end (the last tab's in this rule, whose tabs fill the view; a tab
    // past the middle in the rule before, whose strip scrolled at 128 a tab). The view ends 9 and
    // the two buttons' 85 short of the strip's end.
    const viewEnd = s.x + s.w - 9 - 85;
    const [lx, lw] = s.tabs.at(-1);
    const [a, b] = [s.tabs[0][0] + 10, Math.min(lx + lw - 10, viewEnd - 60)];
    const clicks = Array.from({ length: 10 }, (_, i) => `click ${(i % 2 ? b : a).toFixed(1)} ${stripY}; wait 700`).join("; ");
    const input = [`wait 7000; leave 5 5`, `await ${go("switch")}`, clicks, `await ${go("swing")}`, `swing ${d.toFixed(1)} 400 120 5000`, `await ${go("rest")}`, `wait 5500`].join("; ");
    const result = { label, at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(), states: {} };
    let logPath;
    const r = await run(name, input, {
      quiet: "0.02",
      secs: 40,
      onStart: async (_, pid) => {
        logPath = readdirSync(dirOf).filter((f) => f.startsWith(`frames-${name}-`)).sort().map((f) => join(dirOf, f)).at(-1);
        await delay(8000);
        // Each state from its file to its end: the shell's processor time (a share of a core),
        // the frames drawn and the atlas's tiles made meanwhile.
        for (const [state, secs] of [["switch", 7.4], ["swing", 5.6], ["rest", 5.2]]) {
          const cpu0 = shellCpu(pid),
            f0 = frameCount(logPath),
            t0 = Date.now();
          writeFileSync(go(state), "");
          await delay(secs * 1000);
          const wall = (Date.now() - t0) / 1000,
            f1 = frameCount(logPath);
          result.states[state] = {
            seconds: +wall.toFixed(1),
            cpu: +(((shellCpu(pid) - cpu0) / wall) * 100).toFixed(1),
            frames: f1.frames - f0.frames,
            tiles: f0.tiles === null ? null : f1.tiles - f0.tiles,
          };
        }
      },
    });
    writeFileSync(join(out, `cost-${label}.json`), JSON.stringify(result, null, 1));
    writeFileSync(join(out, `cost-${label}.log`), r.log);
    for (const [state, v] of Object.entries(result.states)) console.log(`${label} ${state.padEnd(7)} cpu ${String(v.cpu).padStart(5)}%  frames ${String(v.frames).padStart(4)} in ${v.seconds} s  tiles ${v.tiles ?? "–"}`);
    void r;
  } else if (scene === "riposo") {
    const name = "venti";
    const go = (n) => join(dirOf, `go-${n}`);
    const input = [`wait 7000; key cmd-b; wait 800; leave 5 5`, `await ${go("nessuno")}`, `await ${go("fuori")}`, `await ${go("dentro")}`, `await ${go("fine")}`].join("; ");
    const result = { at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(), states: {} };
    // The side chats' tabs (kinds' order): «Isola…» 1st, «Voce…» 4th, «Revisione…» 6th,
    // «Orchestra…» 10th (in front), «Fix del porting» 13th.
    const sideTabs = [0, 3, 5, 9, 12];
    await run(name, input, {
      quiet: "0.02",
      secs: 50,
      onStart: async (core, pid) => {
        const logPath = readdirSync(dirOf).filter((f) => f.startsWith(`frames-${name}-`)).sort().map((f) => join(dirOf, f)).at(-1);
        await delay(10000);
        // The sidebar away gives the panel its room: back to 600, so the twenty tabs scroll.
        await rpc(core, { method: "workspace.apply", ops: [{ type: "width.set", width: 600 }], clientId: "strip-scene", seq: Date.now() * 1000 });
        await delay(1500);
        const s = stripOf(readFileSync(logPath, "utf8"));
        // In view: from the tabs' start (9 in) to "+"'s left once they scroll.
        const start = s.x + 9,
          end = s.x + s.w - 9 - 85 - (s.fit === "Scroll" ? 32 : 0);
        const out = sideTabs.filter((i) => i !== 9 && (s.tabs[i][0] + s.tabs[i][1] <= start || s.tabs[i][0] >= end));
        const inside = sideTabs.filter((i) => i !== 9 && s.tabs[i][0] >= start && s.tabs[i][0] + s.tabs[i][1] <= end);
        result.where = { fit: s.fit, start, end, tabs: Object.fromEntries(sideTabs.map((i) => [i + 1, s.tabs[i]])), out: out.map((i) => i + 1), inside: inside.map((i) => i + 1) };
        console.log(`${s.fit}, tabs in view from ${start.toFixed(0)} to ${end.toFixed(0)}; side chats out of view: ${out.map((i) => `${i + 1}th at ${s.tabs[i][0].toFixed(0)}`).join(", ")}; in view: ${inside.map((i) => `${i + 1}th at ${s.tabs[i][0].toFixed(0)}`).join(", ")}`);
        if (!out.length || !inside.length) throw new Error("no side chat out of view, or none in view");
        const measure = async (state) => {
          writeFileSync(go(state), "");
          await delay(2500);
          const cpu0 = shellCpu(pid),
            f0 = frameCount(logPath),
            t0 = Date.now();
          await delay(5000);
          const wall = (Date.now() - t0) / 1000;
          result.states[state] = { seconds: +wall.toFixed(1), cpu: +(((shellCpu(pid) - cpu0) / wall) * 100).toFixed(1), frames: frameCount(logPath).frames - f0.frames };
        };
        const chatOf = (i) => sides[sideTabs.indexOf(i)].id;
        await measure("nessuno");
        await rpc(core, { method: "run.start", conversationId: chatOf(out[0]), text: "lavora 40", selection: { provider: "demo", model: "" } });
        await measure("fuori");
        await rpc(core, { method: "run.start", conversationId: chatOf(inside[0]), text: "lavora 30", selection: { provider: "demo", model: "" } });
        await measure("dentro");
        writeFileSync(go("fine"), "");
      },
    });
    writeFileSync(join(out, "riposo.json"), JSON.stringify(result, null, 1));
    for (const [state, v] of Object.entries(result.states)) console.log(`${state.padEnd(8)} cpu ${String(v.cpu).padStart(5)}%  frames ${String(v.frames).padStart(4)} in ${v.seconds} s`);
  } else if (scene === "tagliato") {
    // Twenty tabs, the sidebar away, the panel at 600: the side chats' tabs (kinds' order) the
    // 1st, 4th, 6th, 10th (in front) and 13th. A tab is placed with its left 30 short of the view's
    // start: its 40 show their last 10, its dots (12 to 28 in it) none.
    const name = "venti";
    const sideTabs = [0, 3, 5, 9, 12];
    const go = (n) => join(dirOf, `go-${n}`);
    const startOf = (s) => s.x + 9;
    const setUp = async (core, logPath) => {
      await delay(10000);
      return stripOf(readFileSync(logPath, "utf8"));
    };
    const logOf = () => readdirSync(dirOf).filter((f) => f.startsWith(`frames-${name}-`)).sort().map((f) => join(dirOf, f)).at(-1);
    // First the wheel's way and scale: 30 points of it, and how far the tabs moved.
    let before, after;
    await run(name, `wait 7800; leave 5 5; await ${go("wheel0")}; wheel 1000 ${stripY} 30 0; wait 900; await ${go("end0")}`, {
      quiet: "0.02",
      secs: 25,
      onStart: async (core) => {
        const logPath = logOf();
        before = await setUp(core, logPath);
        writeFileSync(go("wheel0"), "");
        await delay(1500);
        after = stripOf(readFileSync(logPath, "utf8"));
        writeFileSync(go("end0"), "");
      },
    });
    const k = (after.tabs[0][0] - before.tabs[0][0]) / 30;
    const target = sideTabs.filter((i) => i !== 9).map((i) => [i, before.tabs[i][0] - startOf(before)]).filter(([, x]) => x < -30).sort((a, b) => b[1] - a[1])[0];
    if (!k || !target) throw new Error(`wheel moved the tabs by ${k} a point; no side chat left of the view`);
    const wheel = (-30 - target[1]) / k;
    console.log(`the wheel moves the tabs ${k.toFixed(2)} a point; the ${target[0] + 1}th tab at ${target[1].toFixed(1)} in the view, wheel ${wheel.toFixed(1)}`);
    const result = { at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(), states: {} };
    const input = [`wait 7800; leave 5 5`, `await ${go("wheel")}; wheel 1000 ${stripY} ${wheel.toFixed(2)} 0; wait 900`, `await ${go("nessuno")}`, `await ${go("tagliato")}`, `await ${go("dentro")}`, `await ${go("fine")}`].join("; ");
    await run(name, input, {
      quiet: "0.02",
      secs: 55,
      onStart: async (core, pid) => {
        const logPath = logOf();
        await setUp(core, logPath);
        writeFileSync(go("wheel"), "");
        await delay(1500);
        const s = stripOf(readFileSync(logPath, "utf8"));
        const [x, w] = s.tabs[target[0]];
        const atView = x - startOf(s);
        result.where = { tab: target[0] + 1, left: +atView.toFixed(1), width: +w.toFixed(1), dots: [+(atView + 12).toFixed(1), +(atView + 28).toFixed(1)] };
        console.log(`the ${target[0] + 1}th tab from ${atView.toFixed(1)} to ${(atView + w).toFixed(1)} in the view (its dots from ${(atView + 12).toFixed(1)} to ${(atView + 28).toFixed(1)})`);
        if (!(atView < 0 && atView + w > 0 && atView + 28 <= 0)) throw new Error("the tab does not straddle the view's start with its dots out");
        // The positive: a side chat wholly in view, neither that one nor the tab in front.
        const end = s.x + s.w - 9 - 85 - (s.fit === "Scroll" ? 32 : 0);
        const inside = sideTabs.filter((i) => i !== 9 && i !== target[0] && s.tabs[i][0] >= startOf(s) && s.tabs[i][0] + s.tabs[i][1] <= end);
        result.where.sides = Object.fromEntries(sideTabs.map((i) => [i + 1, +(s.tabs[i][0] - startOf(s)).toFixed(1)]));
        result.where.inside = inside.map((i) => i + 1);
        console.log(`side chats' tabs in the view (its tabs end at ${(end - startOf(s)).toFixed(0)}): ${sideTabs.map((i) => `${i + 1}th ${(s.tabs[i][0] - startOf(s)).toFixed(0)}`).join(", ")}; in view: ${inside.map((i) => i + 1).join(", ")}`);
        if (!inside.length) throw new Error("no side chat wholly in view");
        const measure = async (state) => {
          writeFileSync(go(state), "");
          await delay(2500);
          const cpu0 = shellCpu(pid),
            f0 = frameCount(logPath),
            t0 = Date.now();
          await delay(5000);
          const wall = (Date.now() - t0) / 1000;
          result.states[state] = { seconds: +wall.toFixed(1), cpu: +(((shellCpu(pid) - cpu0) / wall) * 100).toFixed(1), frames: frameCount(logPath).frames - f0.frames };
        };
        await measure("nessuno");
        await rpc(core, { method: "run.start", conversationId: sides[sideTabs.indexOf(target[0])].id, text: "lavora 40", selection: { provider: "demo", model: "" } });
        await measure("tagliato");
        await rpc(core, { method: "run.start", conversationId: sides[sideTabs.indexOf(inside[0])].id, text: "lavora 30", selection: { provider: "demo", model: "" } });
        await measure("dentro");
        writeFileSync(go("fine"), "");
      },
    });
    writeFileSync(join(out, "tagliato.json"), JSON.stringify(result, null, 1));
    for (const [state, v] of Object.entries(result.states)) console.log(`${state.padEnd(8)} cpu ${String(v.cpu).padStart(5)}%  frames ${String(v.frames).padStart(4)} in ${v.seconds} s`);
  } else if (scene === "pano") {
    const name = "quattro";
    const go = (n) => join(dirOf, `go-${n}`);
    const result = { at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(), states: {} };
    const input = [`wait 7000; leave 5 5`, `await ${go("apri")}; pano; wait 2500`, `await ${go("fine")}`].join("; ");
    await run(name, input, {
      quiet: "0.02",
      secs: 50,
      onStart: async (core, pid) => {
        const logPath = readdirSync(dirOf).filter((f) => f.startsWith(`frames-${name}-`)).sort().map((f) => join(dirOf, f)).at(-1);
        await delay(9000);
        const measure = async (state, settle) => {
          await delay(settle);
          const cpu0 = shellCpu(pid),
            f0 = frameCount(logPath),
            t0 = Date.now();
          await delay(5000);
          const wall = (Date.now() - t0) / 1000;
          result.states[state] = { seconds: +wall.toFixed(1), cpu: +(((shellCpu(pid) - cpu0) / wall) * 100).toFixed(1), frames: frameCount(logPath).frames - f0.frames };
        };
        await measure("riposo", 0);
        writeFileSync(go("apri"), "");
        // Opened: its windows pictured once each, four a second at most ("still"), then at rest.
        await measure("pano", 8000);
        // «Isola dinamica montata»: a second of work, its answer, then its turn open 40 s on a
        // process it left, writing nothing: a chip at work, its window pictured once.
        await rpc(core, { method: "run.start", conversationId: sides[0].id, text: "lavora 1 processo 40", selection: { provider: "demo", model: "" } });
        await measure("pano, una al lavoro", 5000);
        const boot = await rpc(core, { method: "bootstrap" });
        const c = boot.conversations.find((x) => x.id === sides[0].id);
        result.working = { state: c?.state, runId: c?.runId ?? c?.run_id ?? null };
        writeFileSync(go("fine"), "");
      },
    });
    writeFileSync(join(out, `pano-${label}.json`), JSON.stringify(result, null, 1));
    console.log(`the chat at work: ${JSON.stringify(result.working)}`);
    for (const [state, v] of Object.entries(result.states)) console.log(`${label} ${state.padEnd(20)} cpu ${String(v.cpu).padStart(5)}%  frames ${String(v.frames).padStart(4)} in ${v.seconds} s`);
  } else if (scene === "checks") {
    // What the strip did before still works with the new rule, each step read back from the core
    // (its tabs in order and the one in front) and pictured: an icon's hover (its box, its tip),
    // a drag along the strip, the key that moves the tab in front, "+", the pill's "×", the
    // tab's menu, a tab arriving from the Panoramica's bar.
    const name = "otto-strette";
    const probe = await run(name, "wait 6000", { secs: 7 });
    const s = stripOf(probe.log);
    if (!s) throw new Error(`no strip: ${probe.err.slice(-400)}`);
    const viewEnd = s.x + s.w - 9 - 85;
    const centre = (i) => s.tabs[i][0] + s.tabs[i][1] / 2;
    const steps = [
      // A side chat drawn natively has no card: its icon says its title in a tip.
      ["hover", `move ${centre(0).toFixed(1)} ${stripY}; wait 900`],
      ["drag", `leave 5 5; drag ${centre(1).toFixed(1)} ${stripY} ${(centre(1) + 260).toFixed(1)} ${stripY}; wait 900`],
      ["key", `key ctrl-alt-cmd-right; wait 900`],
      // In this rule the tight tabs fill the view: "+" stands at its end, the last tab's "×" 63 short of it.
      ["add", `click ${(viewEnd - 16).toFixed(1)} ${stripY}; wait 900`],
      ["close", `move ${(viewEnd - 63).toFixed(1)} ${stripY}; wait 300; click ${(viewEnd - 63).toFixed(1)} ${stripY}; wait 900`],
      ["menu", `rdown ${centre(0).toFixed(1)} ${stripY}; rup ${centre(0).toFixed(1)} ${stripY}; wait 700`],
      ["pano", `key escape; wait 400; pano; wait 1600; pano-tab; wait 1600; pano-close; wait 1800`],
    ];
    const go = (n) => join(dirOf, `go-${n}`);
    const input = [`wait 7000; leave 5 5`, ...steps.map(([n, step]) => `await ${go(n)}; ${step}; picture ${join(dir, `check-${n}.png`)}`)].join("; ");
    const read = async (core) => {
      const doc = (await rpc(core, { method: "workspace.get" })).workspace;
      const layout = doc.layouts?.[chats[name].owner] ?? {};
      const tabs = doc.tabs.filter((t) => t.owner === chats[name].owner || t.pinned).map((t) => t.id);
      return { tabs, active: layout.active, open: layout.open };
    };
    const short = (id) => (chats[name].ids.indexOf(id) >= 0 ? `t${chats[name].ids.indexOf(id)}` : id?.slice(0, 6));
    const said = [];
    const checked = await run(name, input, {
      secs: 45,
      onStart: async (core) => {
        await delay(8500);
        let before = await read(core);
        said.push(`start: ${before.tabs.map(short).join(" ")} front ${short(before.active)}`);
        for (const [n] of steps) {
          writeFileSync(go(n), "");
          await delay(n === "pano" ? 6500 : n === "close" ? 2400 : 2000);
          const now = await read(core);
          said.push(`${n}: ${now.tabs.map(short).join(" ")} front ${short(now.active)}`);
          before = now;
        }
      },
    });
    for (const line of said) console.log(line);
    writeFileSync(join(dir, "checks.txt"), said.join("\n") + "\n");
    writeFileSync(join(dir, "checks-frames.log"), checked.log.split("\n").filter((l) => /^frame |^\s+strip /.test(l)).join("\n"));
  }
} finally {
  if (!keep) rmSync(dirOf, { recursive: true, force: true });
  else console.log(`kept ${dirOf}`);
}
