// Widgets in the chat, live or their still. Requirements: widgets in the agents' chat on the right
// (Orchestra's agents) must be clickable, not still images; widgets in the timeline must not show
// for a moment and then vanish in very long chats; heavy widgets (3D) must not freeze out of view.
//
//   pnpm build && cargo build --release -p cadrega-shell -j 4
//   node scripts/shell/widget-vivi.mjs [out=.test-data/widget-vivi] [only=a,b] [timeline=native|web|both]
//
// Seeds, made once each with the shell running (its helper measures and pictures each page):
// `lunga`, one chat with three turns of «visuals 40» (126 pages: charts, tall tables, a canvas
// that never stops, a script that hogs its thread, a WebGL scene, a three.js scene from jsDelivr,
// a page that blocks its thread six seconds in ten); `orchestra`, a director whose started chat
// shows six pages, open beside it as a side chat. Then each scene in the native timeline
// (CADREGA_NATIVE_TIMELINE=1) and in the web one, the window quiet and shielded: a look is a
// picture of the window and a line per page in view saying what shows (live, its still, the page
// opening over it, held, or nothing), and some presses on a still.
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/widget-vivi"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const only = option("only", "").split(",").filter(Boolean);
const timelines = option("timeline", "both") === "both" ? ["native", "web"] : [option("timeline", "native")];
const root = resolve(".");

async function rpc(core, command) {
  const r = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(30_000),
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
    await delay(300);
  }
}
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CADREGA_") && k !== "CLAUDE_CONFIG_DIR"));
const placesOf = (data) => ({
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
});

/** A data folder with its chats made by a core of its own; the turns run later, in the shell. */
async function made(data, chats) {
  rmSync(data, { recursive: true, force: true });
  const places = placesOf(data);
  for (const d of [places.CADREGA_DATA_DIR, places.CADREGA_WORKSPACE]) mkdirSync(d, { recursive: true });
  const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
  const ready = await new Promise((done, reject) => {
    first.once("message", done);
    first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
  });
  const core = { url: ready.url, token: ready.token };
  await rpc(core, { method: "orchestra.settings.save", settings: { ...(await rpc(core, { method: "orchestra.settings.get" })), enabled: true, parallel: 4, depth: 2 } });
  const ids = {};
  for (const title of chats) ids[title] = (await rpc(core, { method: "conversation.create", title, cwd: places.CADREGA_WORKSPACE, provider: "demo", permissions: { demo: "ask" } })).id;
  first.kill("SIGTERM");
  await new Promise((done) => first.once("exit", done));
  return ids;
}

/** The shell on a data folder, `input` its script; `run(core)` drives the core meanwhile. */
async function shellOn(data, name, { chat, input, secs, run, native = true, env = {}, until: stop, on }) {
  const coreFile = join(data, "core.txt");
  rmSync(coreFile, { force: true });
  const pictures = join(out, `${name}-pictures`);
  rmSync(pictures, { recursive: true, force: true });
  mkdirSync(pictures, { recursive: true });
  const full = {
    ...clean,
    ...placesOf(data),
    CADREGA_ROOT: root,
    ...(native ? { CADREGA_NATIVE_TIMELINE: "1" } : {}),
    CADREGA_SHELL_CORE_FILE: coreFile,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_PICTURE: "0.9999",
    CADREGA_SHELL_CHECK: "1",
    CADREGA_ISLAND_LOG: "1",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_SIZE: "1450x950",
    ...env,
  };
  const args = ["--chat", chat, "--shot", join(out, `${name}.png`), String(secs), "--input", input.replaceAll("<pictures>", pictures), "--", "--use-mock-keychain"];
  console.log(`${name}:`);
  const shell = launchShell(bin, args, { env: { CADREGA_SHELL_SHIELD: "1", ...full }, stdio: ["ignore", "ignore", "pipe"] });
  const said = [];
  // `say do-<name>` in the script: the scene's `on[name]` acts then (outside the shell).
  let partial = "";
  // The core, for the scene's `on` handlers (they act on it, outside the shell).
  let coreNow;
  shell.stderr.on("data", (c) => {
    said.push(c);
    const lines = (partial + c).split("\n");
    partial = lines.pop();
    for (const line of lines) {
      const m = /^say do-(\S+): window /.exec(line);
      if (m && on?.[m[1]]) Promise.resolve(on[m[1]](coreNow, chat)).catch((error) => console.log(`  ${name}: do-${m[1]} failed: ${error}`));
    }
  });
  const ended = new Promise((done) => shell.once("exit", done));
  try {
    const core = await until(async () => {
      if (!existsSync(coreFile)) return undefined;
      const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
      await rpc({ url, token }, { method: "bootstrap" });
      return { url, token };
    }, "the shell's core", 90_000);
    coreNow = core;
    await run?.(core);
    if (stop) shell.kill("SIGTERM");
  } catch (error) {
    console.log(`  ${name}: failed: ${error}`);
  }
  const code = await Promise.race([ended, delay((secs + 60) * 1000, undefined, { ref: false }).then(() => "timeout")]);
  if (code === "timeout") {
    shell.kill("SIGTERM");
    await Promise.race([ended, delay(8000, undefined, { ref: false })]);
  }
  const log = Buffer.concat(said).toString("utf8");
  writeFileSync(join(out, `${name}.log`), log);
  return log;
}

/** A turn of a chat run to its end. */
async function turn(core, chat, text, ms = 600_000) {
  await until(() => rpc(core, { method: "run.start", conversationId: chat, text, selection: { provider: "demo", model: "" } }).then(() => true), `the turn «${text}»`);
  await delay(1500);
  await until(async () => !(await rpc(core, { method: "bootstrap" })).conversations.find((c) => c.id === chat)?.runId, `the end of «${text}»`, ms);
}

const seeds = {
  async lunga() {
    const data = join(out, "seed-lunga");
    const { Lunga } = await made(data, ["Lunga"]);
    await shellOn(data, "seed-lunga", {
      chat: Lunga,
      input: "wait 1000",
      secs: 1500,
      until: true,
      run: async (core) => {
        for (const k of [1, 2, 3]) {
          await turn(core, Lunga, "visuals 40");
          console.log(`  seed-lunga: turn ${k} done`);
        }
      },
    });
    writeFileSync(join(data, "seed.json"), JSON.stringify({ chat: Lunga }));
  },
  // One page that tries to take the focus with no press (demo.ts `focus thief`).
  async fuoco() {
    const data = join(out, "seed-fuoco");
    const { Fuoco } = await made(data, ["Fuoco"]);
    await shellOn(data, "seed-fuoco", {
      chat: Fuoco,
      input: "wait 1000",
      secs: 300,
      until: true,
      run: async (core) => {
        await turn(core, Fuoco, "focus thief");
      },
    });
    writeFileSync(join(data, "seed.json"), JSON.stringify({ chat: Fuoco }));
  },
  // An empty chat: the scene starts the page that tries to take the focus while the person types.
  async fuocovuoto() {
    const data = join(out, "seed-fuocovuoto");
    const { Fuoco } = await made(data, ["Fuoco"]);
    writeFileSync(join(data, "seed.json"), JSON.stringify({ chat: Fuoco }));
  },
  // The long chat and, last, a turn that changed files: its diff card at the end. The chat's
  // folder (the long chat's own, in its seed) is made a Git repository, so the turn's changes are
  // a workspace diff; two of its files change while the turn runs.
  async lungadiff() {
    const data = join(out, "seed-lungadiff");
    rmSync(data, { recursive: true, force: true });
    cpSync(join(out, "seed-lunga"), data, { recursive: true });
    const { chat } = JSON.parse(readFileSync(join(data, "seed.json"), "utf8"));
    const folder = join(out, "seed-lunga", "workspace");
    const who = { GIT_AUTHOR_NAME: "Scena", GIT_AUTHOR_EMAIL: "scena@example.invalid", GIT_COMMITTER_NAME: "Scena", GIT_COMMITTER_EMAIL: "scena@example.invalid" };
    const git = (...args) => execFileSync("git", ["-C", folder, "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { env: { ...clean, ...who, GIT_CEILING_DIRECTORIES: out } });
    if (!existsSync(join(folder, ".git"))) {
      git("init", "-q");
      writeFileSync(join(folder, "README.md"), "Scena\n");
      git("add", ".");
      git("commit", "-qm", "inizio");
    }
    await shellOn(data, "seed-lungadiff", {
      chat,
      input: "wait 1000",
      secs: 600,
      until: true,
      run: async (core) => {
        await until(() => rpc(core, { method: "run.start", conversationId: chat, text: "stress 1", selection: { provider: "demo", model: "" } }).then(() => true), "the turn «stress 1»");
        for (const [ms, text] of [[700, "Scena\nCambiato durante il turno.\n"], [700, "Scena\nCambiato due volte durante il turno.\n"]]) {
          await delay(ms);
          writeFileSync(join(folder, "README.md"), text);
          writeFileSync(join(folder, "nota.md"), `Una nota scritta durante il turno: ${text}`);
        }
        await until(async () => !(await rpc(core, { method: "bootstrap" })).conversations.find((c) => c.id === chat)?.runId, "the end of «stress 1»", 600_000);
      },
    });
  },
  async orchestra() {
    const data = join(out, "seed-orchestra");
    const { Direttore } = await made(data, ["Direttore"]);
    await shellOn(data, "seed-orchestra", {
      chat: Direttore,
      input: "wait 1000",
      secs: 900,
      until: true,
      run: async (core) => {
        await turn(core, Direttore, "orchestra 1 30 visivi 4");
        const started = await until(async () => (await rpc(core, { method: "bootstrap" })).conversations.find((c) => c.orchestra?.parent === Direttore), "the started chat");
        await until(async () => {
          const c = (await rpc(core, { method: "bootstrap" })).conversations.find((x) => x.id === started.id);
          return c && !c.runId && c.orchestra?.report;
        }, "the started chat's end", 600_000);
        // Its side chat, as a press on its row opens it.
        await rpc(core, { method: "workspace.apply", ops: [{ type: "chat.open", owner: Direttore, conversationId: started.id, title: started.title, id: crypto.randomUUID() }] });
        await delay(1500);
        writeFileSync(join(data, "seed.json"), JSON.stringify({ chat: Direttore, started: started.id }));
      },
    });
  },
};

/** A look: the window's picture and what shows of each page, then `say` (the pages' own report). */
let n = 0;
const look = (label) => {
  n++;
  const name = `${String(n).padStart(2, "0")}-${label}`;
  return [`picture <pictures>/${name}.png`, `say ${name}`];
};

const scenes = {
  // The long chat, read from its end upwards: a stop every 700 px, looked at as the reader stops
  // (0.4 s), a moment later (1.5 s) and later still (5 s).
  long: {
    seed: "lunga",
    secs: 150,
    input: () => {
      n = 0;
      const steps = ["wait 14000", ...look("end")];
      for (let i = 0; i < 12; i++) steps.push("wheel 900 500 0 700", "wait 400", ...look(`up${i}-0.4s`), "wait 1100", ...look(`up${i}-1.5s`), "wait 3500", ...look(`up${i}-5s`));
      return steps.join("; ");
    },
  },
  // The long chat swept up and back down in 1,200 px steps, each stop settled (500 ms), as
  // a reader looking for something: many pages, the 3D ones among them, go live and back. Then
  // looks at rest at three places, a while apart.
  sweep: {
    seed: "lunga",
    secs: 170,
    input: () => {
      n = 0;
      const steps = ["wait 14000", ...look("end")];
      for (let i = 0; i < 28; i++) steps.push("wheel 900 500 0 1200", "wait 500");
      steps.push(...look("top-0.5s"), "wait 4000", ...look("top-4.5s"));
      for (let i = 0; i < 14; i++) steps.push("wheel 900 500 0 -1200", "wait 500");
      steps.push(...look("middle-0.5s"), "wait 4000", ...look("middle-4.5s"), "wait 8000", ...look("middle-12.5s"));
      for (let i = 0; i < 14; i++) steps.push("wheel 900 500 0 -1200", "wait 500");
      steps.push(...look("end-0.5s"), "wait 4000", ...look("end-4.5s"));
      return steps.join("; ");
    },
  },
  // The helper's GPU process lost (Chromium: «Restarting GPU process due to unrecoverable error.
  // Context was lost»): every WebGL context of every page
  // goes. The long chat's end has the WebGL scene in view; its GPU process (this checkout's
  // helper's own, never the person's) is killed, then the pages are looked at.
  gpu: {
    seed: "lunga",
    secs: 70,
    input: () => {
      n = 0;
      return ["wait 15000", ...look("before"), "say do-gpu", "wait 2000", ...look("after-2s"), "wait 4000", ...look("after-6s"), "wait 9000", ...look("after-15s"), "click 900 200", "wait 3000", ...look("pressed"), "wait 1000"].join("; ");
    },
    on: {
      gpu: () => {
        throw new Error("the GPU process has no owned signal handle");
      },
    },
  },
  // The page that blocks its thread six seconds in ten («Stuck, then back»), in view at rest:
  // given up once a block outlasts five seconds of silence, loaded again by a press.
  blocked: {
    seed: "lunga",
    secs: 80,
    input: () => {
      n = 0;
      const steps = ["wait 14000"];
      for (let i = 0; i < 7; i++) steps.push("wheel 900 500 0 700", "wait 400");
      steps.push("wait 1500", ...look("rest-1.5s"), "wait 7000", ...look("rest-8.5s"), "wait 7000", ...look("rest-15.5s"), "click 900 160", "wait 2500", ...look("pressed"), "wait 1000");
      return steps.join("; ");
    },
  },
  // The web timeline's frames while it scrolls by script (1,600 px/s, 3 s up and back) over the
  // heavy pages live (a canvas redrawn every frame, a script hogging its thread, the WebGL
  // scene), three times; and with no page in view, for the base. As docs/visivi.md «Misure».
  frames: {
    seed: "lunga",
    secs: 75,
    web: true,
    input: () => {
      n = 0;
      const steps = ["wait 14000"];
      for (let i = 0; i < 7; i++) steps.push("wheel 900 500 0 700", "wait 400");
      steps.push("wait 3000", ...look("heavy"), "measure 3000", "wait 1500", "measure 3000", "wait 1500", "measure 3000", "wait 1000");
      return steps.join("; ");
    },
  },
  // The app hidden 12 s with three pages live (the helper freezes its pages 2 s in): back in
  // sight, none may be given up for the silence its freeze made.
  hide: {
    seed: "lunga",
    secs: 60,
    input: () => {
      n = 0;
      return ["wait 15000", ...look("before"), "hide", "wait 12000", "show", "wait 1000", ...look("back-1s"), "wait 6000", ...look("back-7s"), "wait 1000"].join("; ");
    },
  },
  // A page that calls window.focus() and a field's focus() every 500 ms, never pressed (the
  // third review of widget-vivi, R4: the web timeline saw its frame take the focus after each
  // press on the composer, and nothing in Electron refuses it). The person presses the composer
  // and types a word in three presses while it tries: each time the gate gives the focus back
  // to the composer (`say`: the gate's `taken`, the field's text), and the third time within a
  // minute the page is given up with «Questo widget prendeva la tastiera · Ricarica». The page
  // shows what reached it (`keys`, its field) while it is live.
  // Where the long chat's pages are once its last turn changed files (the diff card at the end).
  diffseek: {
    seed: "lungadiff",
    secs: 45,
    native: true,
    input: () => {
      n = 0;
      const steps = ["wait 14000", ...look("end")];
      for (let i = 1; i <= 6; i++) steps.push("wheel 900 500 0 350", "wait 700", ...look(`up${i * 350}`));
      return steps.join("; ");
    },
  },
  // The fourth review's F1: the diff card's preview is no page an agent showed. The chat's end
  // has the card: its preview's page opens. Then, 985 px up where the long chat's own end was,
  // six pages pressed along the way and three in view: eight pages an agent showed live beside
  // the preview's, which stays open (none refused: the helper's own count).
  diff8: {
    seed: "lungadiff",
    secs: 80,
    native: true,
    input: () => {
      n = 0;
      const wheel = (dy, times = 1) => Array.from({ length: times }, () => [`wheel 900 500 0 ${dy}`, "wait 700"]).flat();
      const press = (x, y) => [`click ${x} ${y}`, "wait 400"];
      const steps = ["wait 14000", ...look("end-diff"), ...wheel(985), ...look("long-end"), ...wheel(700, 7)];
      // Where the pages are at these stops (this chat, these steps; measured on a run of them).
      steps.push(...press(900, 230), ...press(900, 450), ...wheel(700), ...press(900, 560), ...press(900, 200), ...look("up8-pressed"));
      steps.push(...wheel(-700, 2), ...press(900, 700), ...wheel(-700, 5), ...press(900, 300), ...look("up1-pressed"));
      steps.push(...wheel(-700), "wait 800", ...look("eight-and-diff"), "wait 3000", ...look("eight-and-diff-4s"), "wait 1000");
      return steps.join("; ");
    },
  },
  // The fourth review's F2: the composer already in use when the first page comes. The chat has
  // no page yet; the person presses the composer and types, and meanwhile (`do-thief`) the agent
  // shows the page, which goes live and tries; the rest of the word is typed after.
  focus: {
    seed: "fuocovuoto",
    secs: 70,
    input: () => {
      n = 0;
      return ["wait 12000", ...look("empty"), "click 600 900", "wait 300", "text pa", "wait 300", "say do-thief", "wait 6000", ...look("arrived"), "text ro", "wait 450", "text la", "wait 800", ...look("typed"), "wait 4000", ...look("later"), "wait 1000"].join("; ");
    },
    on: {
      thief: (core, chat) => rpc(core, { method: "run.start", conversationId: chat, text: "focus thief", selection: { provider: "demo", model: "" } }),
    },
  },
  // The third review's T1 in the app: a page holds a command it has not taken while eight others
  // are asked for. «Stuck, then back» takes no input here (CADREGA_CHECK_UNTAKEN, shell-host.ts
  // `devtools`): pressed, it is given ⌃A, a key its page never answers, which holds its order of
  // messages (pointer moves are not waited for). Six other pages pressed after it push it out of
  // the six kept; at the chat's end three in view and five kept are asked for, and it closes with
  // its key still pending. The helper's own count at every look, and its word when it destroys
  // a page with work still queued.
  pending: {
    seed: "lunga",
    secs: 80,
    native: true,
    env: { CADREGA_CHECK_UNTAKEN: "island:af92f2b6-1b16-4125-bdb4-c0440fd7b03c" },
    input: () => {
      n = 0;
      const wheel = (dy, times = 1) => Array.from({ length: times }, () => [`wheel 900 500 0 ${dy}`, "wait 700"]).flat();
      const press = (x, y) => [`click ${x} ${y}`, "wait 400"];
      const steps = ["wait 14000", ...look("end"), ...wheel(700, 7), ...look("up6")];
      steps.push(...press(900, 160), "key ctrl-a", "wait 400", ...look("keyed-untaken"));
      steps.push(...press(900, 450), ...press(900, 760), ...wheel(700), ...press(900, 560), ...look("up7-pressed"));
      steps.push(...wheel(-700, 2), ...press(900, 700), ...wheel(-700, 5), ...press(900, 300), ...look("up0-pressed"));
      steps.push("wheel 900 500 0 -700", "wait 200", ...look("end-0.2s"), "wait 800", ...look("end-1s"), ...press(900, 100), "wait 2600", ...look("end-pressed-4s"), "wait 8000", ...look("end-12s"), "wait 1000");
      return steps.join("; ");
    },
  },
  // The started chat beside its director: its pages, and a press on the first one's still.
  side: {
    seed: "orchestra",
    secs: 60,
    input: () => {
      n = 0;
      // 1210 300: a live page (its own press); 1150 598: the fourth page, beyond the three, its
      // still. Then the side chat read up and back down, its pages opening and closing.
      const steps = ["wait 16000", ...look("side"), "wait 3000", ...look("side-later"), "click 1210 300", "wait 2500", ...look("side-pressed"), "click 1150 598", "wait 3000", ...look("still-pressed")];
      for (let i = 0; i < 3; i++) steps.push("wheel 1210 400 0 500", "wait 120", ...look(`up${i}-moving`), "wait 600", ...look(`up${i}-settled`));
      steps.push("wheel 1210 400 0 -1500", "wait 120", ...look("down-moving"), "wait 600", ...look("down-settled"), "wait 1000");
      return steps.join("; ");
    },
  },
};

const fresh = (seed) => {
  const from = join(out, `seed-${seed}`);
  const to = join(out, `run-${seed}`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  return { data: to, ...JSON.parse(readFileSync(join(from, "seed.json"), "utf8")) };
};

for (const [name, make] of Object.entries(seeds)) {
  if (existsSync(join(out, `seed-${name}`, "seed.json")) || (only.length && !only.includes(`seed-${name}`) && !Object.entries(scenes).some(([k, s]) => s.seed === name && only.includes(k)))) continue;
  await make();
}
for (const [name, scene] of Object.entries(scenes)) {
  if (only.length && !only.includes(name)) continue;
  if (name === "gpu") {
    console.log("gpu: the check has no owned GPU signal handle");
    if (only.includes(name)) process.exitCode = 1;
    continue;
  }
  for (const timeline of scene.web ? ["web"] : timelines) {
    const { data, chat } = fresh(scene.seed);
    if (scene.native && timeline !== "native") continue;
    const log = await shellOn(data, `${name}-${timeline}`, { chat, input: scene.input(), secs: scene.secs, native: timeline === "native", on: scene.on, env: { ...(scene.env ?? {}), ...(process.env.WV_DEBUG ? { CADREGA_SHELL_DEBUG: "1" } : {}) } });
    for (const line of log.split("\n").filter((l) => /^(surfaces|say [0-9]|shot|measure) /.test(l))) console.log(`  ${line.replaceAll(out + "/", "").slice(0, 600)}`);
    // The pages an agent showed that the helper really has (its own count, as each opens and as
    // each one's window is destroyed): at each look, and the most between two looks.
    let open = 0,
      peak = 0,
      most = 0;
    const counts = [];
    for (const line of log.split("\n")) {
      const said = /^helper islands (\d+): /.exec(line);
      if (said) {
        open = Number(said[1]);
        peak = Math.max(peak, open);
        most = Math.max(most, open);
      }
      const at = /^say (\d\d-[^:]+): window /.exec(line);
      if (at) {
        counts.push(`${at[1]} ${open}${peak > open ? ` (${peak} between)` : ""}`);
        peak = open;
      }
    }
    if (most) console.log(`  helper's island pages: ${counts.join(", ")}; at most ${most}`);
    for (const line of log.split("\n").filter((l) => /^helper islands .* (with work queued|refused)/.test(l))) console.log(`  ${line}`);
  }
}
