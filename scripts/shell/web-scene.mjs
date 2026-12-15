import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// One scene, seen by both builds: a core of its own with projects, chats without a project,
// a pin, Bots and a turn under way; the web build's window pictured with the Bots in the
// rail and in the sidebar, at rest and with a row under the pointer; and the same data
// written for the native shell's `--fixture`, so the two pictures can be laid side by
// side. After `pnpm build`:
//
//   node scripts/shell/web-scene.mjs <out dir>
//   cargo run --release -p cadrega-shell -- --fixture <out dir>/scene-rail.json --shot <out dir>/shell-rail.png
//
// Writes web-rail.png, web-sidebar.png, web-*-hover.png, scene-rail.json and
// scene-sidebar.json. The core is stopped at the end and its data removed, unless
// SCENE_DATA names a folder to keep it in (for the shell to run on, with CADREGA_DATA_DIR).
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(process.argv[2] ?? join(root, ".test-data/shell-scene"));
await mkdir(out, { recursive: true });
const kept = process.env.SCENE_DATA ? resolve(process.env.SCENE_DATA) : null;
const scratch = kept ?? (await mkdtemp(join(tmpdir(), "cadrega-scene-")));
const data = join(scratch, "data"),
  home = join(scratch, "Users", "ada");
const projects = { app: join(home, "work", "app"), api: join(home, "work", "api"), notes: join(home, "Notes") };
for (const dir of [data, ...Object.values(projects)]) await mkdir(dir, { recursive: true });

const core = spawn(process.execPath, [join(root, "dist/core/core.mjs")], {
  env: { ...process.env, CADREGA_DATA_DIR: data, CADREGA_DEMO: "1", CADREGA_PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  const address = await new Promise((resolve, reject) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const match = /(http:\/\/127\.0\.0\.1:\d+)\/#(\S+)/.exec(text);
      if (match) resolve({ origin: match[1], token: match[2] });
    });
    core.on("exit", (code) => reject(new Error(`the core ended (${code})`)));
  });
  const rpc = async (method, params = {}) => {
    const response = await fetch(`${address.origin}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" },
      body: JSON.stringify({ method, ...params }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method}: ${response.status} ${text}`);
    const answer = JSON.parse(text);
    if (answer.error) throw new Error(`${method}: ${answer.error}`);
    return answer.result ?? null;
  };
  const chat = (title, cwd) =>
    rpc("conversation.create", cwd ? { provider: "demo", cwd, title } : { provider: "demo", projectless: true, title });
  const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Oldest first: the newest is at the top of each project.
  const made = [];
  for (const [title, cwd] of [
    ["Refactor del parser", projects.api],
    ["Migrazione dello schema", projects.api],
    ["Note della riunione", projects.notes],
    ["Idee per il lancio", null],
    ["Sidebar nativa in GPUI", projects.app],
    ["Fix del resize", projects.app],
    ["Traduzioni mancanti", null],
    ["Test end-to-end", projects.app],
    ["Domande sul deploy", null],
    ["Profilo di memoria e tempi di avvio della finestra", projects.app],
  ]) {
    made.push(await chat(title, cwd));
    await settle(30);
  }
  const byTitle = (title) => made.find((c) => c.title === title);
  // A finished turn nobody has read: Completate, with its still square.
  await rpc("run.start", { conversationId: byTitle("Fix del resize").id, text: "ciao" });
  await settle(4000);
  for (const name of ["Ada", "Bea"]) {
    try {
      await rpc("bot.create", { profile: { name, label: "Ricerca" }, selection: { provider: "codex" } });
    } catch (error) {
      console.warn(`no Bot ${name}: ${error.message}`);
    }
  }
  const require = createRequire(import.meta.url);
  const electron = require(join(root, "node_modules/electron"));
  // Pinned, as the person would leave it; the width the web build starts at.
  const pinned = byTitle("Note della riunione").id;
  let seq = 0;
  const arrange = (ops) => rpc("sidebar.apply", { ops, seq: ++seq, clientId: "scene" });
  await arrange([{ type: "chat.pin", id: pinned, pinned: true }, { type: "width.set", width: 312 }]);
  for (const name of ["rail", "sidebar"]) {
    await arrange([{ type: "bots.set", bots: name }]);
    const scene = {
      now: Date.now(),
      bootstrap: await rpc("bootstrap"),
      sidebar: (await rpc("sidebar.get"))?.sidebar ?? null,
      workspace: (await rpc("workspace.get"))?.workspace ?? null,
      appearance: await rpc("appearance.get"),
    };
    await writeFile(join(out, `scene-${name}.json`), JSON.stringify(scene, null, 2) + "\n");
    for (const [suffix, hover] of [["", ""], ["-hover", name === "rail" ? "200,330" : "140,300"]]) {
      await new Promise((resolve, reject) => {
        const capture = spawn(electron, [join(root, "scripts/shell/scene-capture.cjs")], {
          // Electron itself, even when this runs under an Electron app acting as Node.
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "", CAPTURE_URL: `${address.origin}/#${address.token}`, CAPTURE_OUT: join(out, `web-${name}${suffix}.png`), CAPTURE_HOVER: hover },
          stdio: "inherit",
        });
        capture.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`capture ended (${code})`))));
      });
    }
  }
} finally {
  const ended = new Promise((resolve) => core.once("exit", resolve));
  core.kill();
  await ended;
  if (!kept) await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
}
