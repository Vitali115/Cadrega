// A heavy scene to try the native shell by hand (docs/shell.md, "A heavy scene to try by
// hand"): /tmp/cadrega-carico/<name>/, a data folder made through the core as the app makes
// one (no database written by hand), and eight chats in eight throwaway projects, small git
// repositories with real code, tests and a seeded bug (scripts/shell/load-projects/). Each
// chat has 7 or 8 tabs: three or four browser tabs on the heavy pages (heavy-pages.mjs, on a
// fixed port), a canvas whose first board keeps drawing, a terminal (load-run.mjs starts a
// command printing in it), a file, a Review of the work in progress. The sidebar shows
// Activity, where running chats stand together.
//
//   node scripts/shell/load-scene.mjs [--name carico] [--force] [--look <a data folder>]
//                                     [--port 47831]
//
// `--look` takes appearance.json and the active style of another data folder (read only), as
// the person's app looks. `--force` makes the scene again from nothing. Nothing reaches a
// model here: the chats are made with Claude's default account and no message.
import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { PAGES_PORT, ROOT, electron, flag, has, inScenes, log, rpc, sceneDir, sceneEnv } from "./load-common.mjs";

const TEMPLATES = join(ROOT, "scripts/shell/load-projects");

/** The chats, in the sidebar's order: their project, their tabs, how their panel shows. */
export const PLAN = [
  { slug: "inventario", title: "Inventario: scorte e report", browsers: 4, layout: "side", front: "browser", file: "src/inventory.ts" },
  { slug: "prenotazioni", title: "Prenotazioni delle sale", browsers: 3, layout: "side", front: "canvas", file: "prenotazioni/calendar.py" },
  { slug: "markdown-lite", title: "Markdown in HTML", browsers: 4, layout: "full", front: "browser", file: "src/inline.ts" },
  { slug: "meteo", title: "Statistiche meteo", browsers: 3, layout: "side", front: "terminal", file: "meteo/stats.py" },
  { slug: "router-http", title: "Router HTTP e note", browsers: 4, layout: "hidden", front: "files", file: "src/router.ts" },
  { slug: "budget", title: "Budget di casa", browsers: 3, layout: "side", front: "review", file: "budget/ledger.py" },
  { slug: "coda-lavori", title: "Coda di lavori con retry", browsers: 4, layout: "full", front: "chat", file: "src/queue.ts" },
  { slug: "rotte", title: "Rotte più brevi", browsers: 3, layout: "side", front: "files", file: "rotte/dijkstra.py" },
];

const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "user.name=Carico", "-c", "user.email=carico@cadrega.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd, stdio: "ignore" });

/** A template copied into the scene, as a repository with a short history and work in progress. */
function project(dir, n, slug) {
  const cwd = join(dir, "projects", `${n}-${slug}`);
  cpSync(join(TEMPLATES, slug), cwd, { recursive: true, filter: (src) => !/__pycache__|\.pyc$/.test(src) });
  writeFileSync(join(cwd, ".gitignore"), "__pycache__/\n*.pyc\nnode_modules/\n");
  git(cwd, "init", "-q", "-b", "main");
  const tests = existsSync(join(cwd, "tests")) ? "tests" : "test";
  git(cwd, "add", "-A", "--", ".", `:!${tests}`, ":!README.md", ":!BACKLOG.md");
  git(cwd, "commit", "-qm", "Prima versione");
  git(cwd, "add", tests);
  git(cwd, "commit", "-qm", "I primi test");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "README e backlog");
  // Work in progress, for the Review tab to show from the start.
  appendFileSync(join(cwd, "README.md"), "\n## Note di lavoro\n\n- un test fallisce: da capire prima di tutto il resto\n- il backlog va fatto in ordine\n");
  writeFileSync(join(cwd, "NOTE.md"), `# Note\n\nAppunti sparsi su ${slug}, da riordinare.\n`);
  return cwd;
}

/** Three boards, the first with a picture that is drawn again every frame (as stress-switch's). */
function boards(title) {
  const html = (b) =>
    `<!doctype html><meta charset=utf-8><style>body{margin:0;font:14px system-ui;background:#fafafa;color:#222}.c{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;padding:16px}.t{height:90px;border-radius:10px;background:linear-gradient(135deg,hsl(${b * 60},70%,70%),hsl(${b * 60 + 40},70%,60%));box-shadow:0 4px 14px rgba(0,0,0,.2);padding:8px}</style><h2 style="padding:16px 16px 0">${title} ${b + 1}</h2>${b === 0 ? `<canvas id=live width=320 height=120 style="margin:0 16px;border-radius:8px"></canvas><script>const g=document.getElementById("live").getContext("2d");let f=0;(function draw(){f++;g.fillStyle="#123";g.fillRect(0,0,320,120);g.fillStyle="#6cf";g.fillRect(160+Math.sin(f/20)*140,50,20,20);requestAnimationFrame(draw)})()</script>` : ""}<div class=c>${Array.from({ length: 48 }, (_, i) => `<div class=t>Scheda ${i}</div>`).join("")}</div>`;
  const config = { v: 3, title, launch: { view: "canvas", page: "page-1" }, pages: [{ id: "page-1", name: "Pagina 1" }], boards: {} };
  const sources = {};
  for (let b = 0; b < 3; b++) {
    const name = `Lavagna-${b + 1}.dc.html`;
    config.boards[name] = { title: `Lavagna ${b + 1}`, x: b * 900, y: 0, w: 820, h: 620, page: "page-1" };
    sources[name] = html(b);
  }
  return { config, sources };
}

/** The core on the scene's data folder, alone: no window, no helper. */
async function startCore(dir) {
  const core = join(ROOT, "dist/core/core.mjs");
  if (!existsSync(core)) throw new Error("no dist/core/core.mjs: run `pnpm build` first");
  const child = spawn(electron(), [core], {
    cwd: dir,
    env: { ...sceneEnv(dir), ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr.pipe(createWriteStream(join(dir, "logs", "scene-core.log")));
  const ready = await new Promise((done, fail) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const m = /^Cadrega 3: (http:\/\/127\.0\.0\.1:\d+)\/#([0-9a-f]+)$/.exec(line);
      if (m) done({ url: m[1], token: m[2] });
    });
    child.once("exit", (code) => fail(new Error(`the core stopped (${code}); see ${join(dir, "logs", "scene-core.log")}`)));
    setTimeout(() => fail(new Error("the core did not start in 60 s")), 60_000).unref();
  });
  return {
    ...ready,
    async stop() {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await gone;
      clearTimeout(timer);
    },
  };
}

export async function makeScene({ name = "carico", force = false, look, port = PAGES_PORT } = {}) {
  const dir = sceneDir(name);
  if (!inScenes(dir)) throw new Error(`${dir} is not under the scenes' folder`);
  if (existsSync(dir)) {
    if (!force) throw new Error(`${dir} exists: --force makes it again`);
    rmSync(dir, { recursive: true, force: true });
  }
  for (const sub of ["data", "bots", "chats", "downloads", "logs", "projects", "accounts/claude", "accounts/codex", "accounts/antigravity"])
    mkdirSync(join(dir, sub), { recursive: true });
  const projects = PLAN.map((p, i) => project(dir, i + 1, p.slug));
  log(`scene ${name}: ${projects.length} projects in ${join(dir, "projects")}`);

  const core = await startCore(dir);
  try {
    // Made last to first, so the first is on top of a list by last change.
    const chats = [];
    for (let i = PLAN.length - 1; i >= 0; i--) {
      const plan = PLAN[i];
      const c = await rpc(core, {
        method: "conversation.create",
        provider: "claude",
        providerInstanceId: "claude:default",
        cwd: projects[i],
        title: plan.title,
        // Throwaway projects: the agents never stop to ask.
        permissions: { claude: "fullAccess", codex: "fullAccess" },
      });
      chats[i] = { id: c.id, title: plan.title, cwd: projects[i], slug: plan.slug };
    }
    let page = 0;
    const pages = [];
    for (const [i, plan] of PLAN.entries()) {
      const owner = chats[i].id;
      const { config, sources } = boards(`Lavagna di ${plan.slug}`);
      const artifact = await rpc(core, { method: "canvas.create", title: `Canvas ${plan.slug}`, config });
      for (const [board, html] of Object.entries(sources)) {
        const res = await fetch(`${core.url}/canvas/${artifact.id}/assets/${encodeURIComponent(board)}`, { method: "PUT", headers: { Authorization: `Bearer ${core.token}` }, body: html });
        if (!res.ok) throw new Error(`board ${board}: ${res.status} ${await res.text()}`);
      }
      const ops = [],
        ids = {};
      for (let b = 0; b < plan.browsers; b++) {
        const id = randomUUID();
        ids.browser ??= id;
        ops.push({ type: "tab.new", owner, id }, { type: "browser.own", tabId: id, conversationId: owner, home: false });
        page++;
        pages.push({ id, conversationId: owner, url: `http://127.0.0.1:${port}/p/${page}`, title: `Pagina ${page}` });
      }
      ids.canvas = randomUUID();
      ids.terminal = randomUUID();
      ids.files = randomUUID();
      ids.review = randomUUID();
      ops.push(
        { type: "tool.open", owner, tool: "canvas", id: ids.canvas },
        { type: "canvas.set", tabId: ids.canvas, artifactId: artifact.id },
        { type: "tab.rename", tabId: ids.canvas, title: `Canvas ${plan.slug}` },
        { type: "tool.open", owner, tool: "terminal", id: ids.terminal },
        { type: "file.open", owner, path: plan.file, cwd: chats[i].cwd, preview: false, id: ids.files },
        { type: "review.open", owner, review: { scope: "uncommitted" }, id: ids.review },
      );
      if (plan.layout === "hidden") ops.push({ type: "tab.select", owner, tabId: ids[plan.front] }, { type: "tabs.hide", owner });
      else ops.push({ type: "view.set", owner, view: plan.layout, id: randomUUID() }, { type: "tab.select", owner, tabId: plan.front === "chat" ? "chat" : ids[plan.front] });
      await rpc(core, { method: "workspace.apply", ops });
      chats[i].layout = plan.layout === "hidden" ? "hidden" : `${plan.layout}:${plan.front}`;
      chats[i].tabs = plan.browsers + 4;
    }
    // Each browser tab's page, as the helper reports pages it opened for a tab under the
    // tab's own id: the tab keeps its address, and the shell opens it there.
    await rpc(core, { method: "workspace.apply", ops: [{ type: "browser.sync", scope: chats[0].id, first: false, pages }] });
    await rpc(core, { method: "sidebar.apply", ops: [{ type: "view.set", view: { groupBy: "status" } }] });
    if (look) {
      const appearance = JSON.parse(readFileSync(join(look, "appearance.json"), "utf8"));
      // Views chosen for the other folder's chats mean nothing here.
      delete appearance.transcriptViews;
      await rpc(core, { method: "appearance.save", appearance });
      const style = existsSync(join(look, "styles", "active.json")) ? JSON.parse(readFileSync(join(look, "styles", "active.json"), "utf8")) : null;
      if (style?.id) await rpc(core, { method: "style.activate", id: style.id }).catch((error) => log(`style ${style.id} not taken: ${error.message}`));
      log(`look taken from ${look}`);
    }
    const doc = (await rpc(core, { method: "workspace.get" })).workspace;
    const shown = doc.tabs.filter((t) => t.type === "browser" && t.browser?.url).length;
    if (shown !== pages.length) throw new Error(`${shown} of ${pages.length} browser tabs kept their page`);
    writeFileSync(join(dir, "scene.json"), JSON.stringify({ name, made: new Date().toISOString(), pagesPort: port, look: look ?? null, chats }, null, 2));
    log(`scene ${name}: ${chats.length} chats, ${doc.tabs.length} tabs (${pages.length} pages on :${port}) in ${dir}`);
  } finally {
    await core.stop();
  }
  return dir;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await makeScene({ name: flag("--name", "carico"), force: has("--force"), look: flag("--look"), port: Number(flag("--port", PAGES_PORT)) });
}
