import "../check-electron.mjs";
// What the native sidebar costs a frame with a long list (docs/shell.md, "The sidebar"): a
// data folder of a few hundred chats made through the core (a temporary folder: 300 chats in
// 60 projects, every one open, so the list has 300 rows and 60 headers), then the shell on a
// copy of it, two fingers over the sidebar down the list and back up (the input script's
// `wheel`), then ⌃⌘→ and ⌃⌘← from chat to chat; each frame's line from CADREGA_SIDEBAR_TIMES
// (sidebar/timing.rs): the sidebar's elements built, its own layout, prepaint and paint, the
// whole frame, the rows built. Prints each phase's mean, median, 95th percentile and worst.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/sidebar-bench.mjs [chats=300] [projects=60] [all] [keep]
//
// `all` measures with every row drawn (CADREGA_SIDEBAR_ALL=1), as before; before that, the list
// scrolled halfway is pictured both ways and the sidebar's pixels compared.
import { launchShell } from "../check-shell.mjs";
import { app, nativeImage } from "electron";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const CHATS = Number(option("chats", "300")),
  PROJECTS = Number(option("projects", "60"));
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

async function startCore(data) {
  const child = spawn(process.execPath, [join(root, "dist/core/core.mjs")], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CADREGA_DATA_DIR: data, CADREGA_BOTS_DIR: join(data, "bots"), CADREGA_DEMO: "1", CADREGA_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const address = await new Promise((done, fail) => {
    let text = "";
    child.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /(http:\/\/127\.0\.0\.1:\d+)\/#(\S+)/.exec(text);
      if (found) done({ origin: found[1], token: found[2] });
    });
    child.on("exit", (code) => fail(new Error(`the core stopped (${code})`)));
  });
  const rpc = async (method, params = {}) => {
    const response = await fetch(`${address.origin}/rpc`, { method: "POST", headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" }, body: JSON.stringify({ method, ...params }) });
    const answer = await response.json();
    if (answer.error) throw new Error(`${method}: ${JSON.stringify(answer.error)}`);
    return answer.result ?? null;
  };
  return { rpc, stop: () => new Promise((done) => (child.exitCode !== null ? done() : (child.once("exit", done), child.kill()))) };
}

/** Each phase's frames: [from, to) seconds of the shell's clock. */
function summary(lines, phases) {
  const stats = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const at = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
    return { mean: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length), p50: at(0.5), p95: at(0.95), max: s.at(-1) ?? 0 };
  };
  const ms = (v) => (v / 1000).toFixed(2);
  for (const [name, from, to] of phases) {
    const frames = lines.filter(([t]) => t >= from && t < to);
    const [build, laid, frame, rows] = [1, 2, 3, 4].map((k) => stats(frames.map((f) => f[k])));
    console.log(
      `${name.padEnd(8)} ${String(frames.length).padStart(4)} frames · sidebar built ${ms(build.mean)} ms (p50 ${ms(build.p50)}, p95 ${ms(build.p95)}, worst ${ms(build.max)}) · its layout and paint ${ms(laid.mean)} ms (p95 ${ms(laid.p95)}) · frame ${ms(frame.mean)} ms (p95 ${ms(frame.p95)}, worst ${ms(frame.max)}) · rows ${Math.round(rows.mean)}`,
    );
  }
}

app.whenReady().then(async () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-sidebar-bench-"));
  let code = 0;
  try {
    const data = join(dir, "data");
    mkdirSync(data, { recursive: true });
    const folders = Array.from({ length: PROJECTS }, (_, i) => join(dir, "home", "work", `progetto-${String(i).padStart(2, "0")}`));
    for (const f of folders) mkdirSync(f, { recursive: true });
    const core = await startCore(data);
    const ids = [];
    try {
      for (let i = 0; i < CHATS; i++) {
        const made = await core.rpc("conversation.create", { provider: "demo", cwd: folders[i % PROJECTS], title: `Chat ${String(i).padStart(3, "0")} sul modulo ${["parser", "schema", "resize", "deploy", "cache"][i % 5]}` });
        ids.push(made.id);
      }
    } finally {
      await core.stop();
    }
    console.log(`${CHATS} chats in ${PROJECTS} projects`);
    // The shell on a copy of the data: `extra` its environment, `input` its script, a picture at `shot` s.
    const run = (name, extra, input, shot) => {
      const copy = join(dir, `shell-data-${name}`);
      cpSync(data, copy, { recursive: true });
      return new Promise((done) => {
        const child = launchShell(join(root, "target/release/cadrega-shell"), ["--chat", ids[0], "--input", input, "--shot", join(dir, `${name}.png`), String(shot)], {
          cwd: root,
          env: { CADREGA_SHELL_SHIELD: "1", ...process.env, ELECTRON_RUN_AS_NODE: "", CADREGA_ROOT: root, CADREGA_DATA_DIR: copy, CADREGA_BOTS_DIR: join(copy, "bots"), CADREGA_DEMO: "1", ...extra },
          stdio: ["ignore", "ignore", "ignore"],
        });
        const timer = setTimeout(() => child.kill(), 60000);
        child.on("exit", () => (clearTimeout(timer), done()));
      });
    };
    // Nothing looks different: the list scrolled halfway down, pictured with every row drawn
    // and with the rows out of sight as spacers; the sidebar's pixels compared.
    const halfway = `wait 7000; ${Array.from({ length: 20 }, () => "wheel 160 520 0 -160; wait 40").join("; ")}`;
    await run("all", { CADREGA_SIDEBAR_ALL: "1" }, halfway, 11);
    await run("spaced", {}, halfway, 11);
    const [a, b] = ["all", "spaced"].map((n) => nativeImage.createFromPath(join(dir, `${n}.png`)));
    if (!a.isEmpty() && !b.isEmpty()) {
      const scale = a.getSize().width / 1450 || 1;
      const [pa, pb] = [a.toBitmap(), b.toBitmap()];
      const width = a.getSize().width;
      let differ = 0,
        worst = 0;
      for (let y = 0; y < a.getSize().height; y++)
        for (let x = 0; x < Math.round(390 * scale); x++) {
          const i = (y * width + x) * 4;
          const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
          if (d > 0) differ++;
          worst = Math.max(worst, d);
        }
      console.log(`the sidebar scrolled halfway, every row drawn against spacers: ${differ} pixels differ (at most by ${worst})`);
    }
    const copy = join(dir, "shell-data");
    cpSync(data, copy, { recursive: true });
    const times = join(dir, "times.txt");
    // Down the list and back up over the sidebar, then from chat to chat.
    const steps = 40;
    const scroll = Array.from({ length: steps }, () => "wheel 160 520 0 -160; wait 30").join("; ");
    const back = Array.from({ length: steps }, () => "wheel 160 520 0 160; wait 30").join("; ");
    const keys = Array.from({ length: 6 }, () => "key ctrl-cmd-right; wait 450").join("; ") + "; " + Array.from({ length: 6 }, () => "key ctrl-cmd-left; wait 450").join("; ");
    const input = `wait 7000; ${scroll}; ${back}; wait 500; ${keys}`;
    await new Promise((done) => {
      const child = launchShell(join(root, "target/release/cadrega-shell"), ["--chat", ids[0], "--input", input, "--shot", join(dir, "shot.png"), "22"], {
        cwd: root,
        // `all`: every row drawn, as before the list drew only what is in sight.
        env: { CADREGA_SHELL_SHIELD: "1", ...process.env, ELECTRON_RUN_AS_NODE: "", CADREGA_ROOT: root, CADREGA_DATA_DIR: copy, CADREGA_BOTS_DIR: join(copy, "bots"), CADREGA_DEMO: "1", CADREGA_SIDEBAR_TIMES: times, ...(args.includes("all") ? { CADREGA_SIDEBAR_ALL: "1" } : {}) },
        stdio: ["ignore", "ignore", "ignore"],
      });
      const timer = setTimeout(() => child.kill(), 60000);
      child.on("exit", () => (clearTimeout(timer), done()));
    });
    const lines = readFileSync(times, "utf8").trim().split("\n").map((l) => l.split(" ").map(Number));
    // The phases by the frames themselves: the scroll from the first frame past the wait to the
    // first pause (the 500 ms before the keys), then the switches.
    const first = lines.findIndex(([t]) => t > 6.5);
    let end = first;
    while (end + 1 < lines.length && lines[end + 1][0] - lines[end][0] < 0.3) end++;
    const [start, scrolled] = [lines[first]?.[0] ?? 7, (lines[end]?.[0] ?? 10) + 0.001];
    summary(lines, [
      ["scroll", start, scrolled],
      ["switch", scrolled + 0.2, Infinity],
    ]);
  } catch (error) {
    console.error(error);
    code = 1;
  } finally {
    if (!args.includes("keep")) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    else console.log(dir);
    app.exit(code);
  }
});
