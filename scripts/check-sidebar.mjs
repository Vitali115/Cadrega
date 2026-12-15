import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Real sidebar menus, persistence, bounded rows and timeline frame samples.
// pnpm build && node scripts/check-sidebar.mjs [--baseline] [--visible] [--perf-only]
// --baseline builds the pre-change sidebar from HEAD without modifying sources.
// --visible uses an unoccluded desktop window; hidden samples do not prove 120 Hz.
import { build } from "esbuild";
import { fork, spawn, execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2),
  desktop = args.includes("--desktop");
const project = resolve("."),
  script = fileURLToPath(import.meta.url);
const check = (value, message) => {
  if (!value) throw new Error(message);
};

if (!desktop) {
  const root = resolve(
    ".test-data/sidebar-views",
    new Date().toISOString().replace(/[:.]/g, "-"),
  );
  await mkdir(root, { recursive: true });
  const fixtureFile = join(root, "fixture.mjs");
  await build({
    stdin: {
      contents: `
    import { writeFixture } from ${JSON.stringify(resolve("scripts/long-timeline/fixture.ts"))};
    import { Database } from ${JSON.stringify(resolve("packages/persistence/src/database.ts"))};
    export function fixture(data, workspace) {
      const ids = writeFixture(data, workspace), db = new Database(data + '/cadrega.sqlite');
      const now = Date.now();
      const events = Array.from({length: 996}, (_, i) => ({type:'conversation', conversation: {
        id: 'sidebar-'+i, title: 'Chat '+i+' · controlla il comportamento della sidebar',
        cwd: workspace + '/project-'+(i%20), provider: i===1||i===2 ? 'demo' : ['codex','claude','grok','meta'][i%4],
        model:'', state:'completed', runId:null, createdAt: now-i*8640000, updatedAt:now-i*360000,
        ...(i%23===0 ? {projectless:true} : {})
      }}));
      const original = db.list().find(c => c.id === ids.chat);
      events.push({type:'conversation',conversation:{...original, updatedAt:now+1000}});
      db.append(events); db.close(); return ids;
    }`,
      resolveDir: project,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: fixtureFile,
    alias: { "@cadrega/contracts": resolve("packages/contracts/src/index.ts"), "@cadrega/i18n": resolve("packages/i18n/src/index.ts") },
    logLevel: "warning",
  });
  const runs = [];
  for (const name of args.includes("--baseline")
    ? args.includes("--perf-only")
      ? ["baseline", "current", "current-status"]
      : ["baseline", "current"]
    : ["current"]) {
    const { fixture } = await import(
      pathToFileURL(fixtureFile).href + "?" + name
    );
    const dist =
      name === "baseline" ? join(root, "baseline-dist") : resolve("dist");
    const data = join(root, name, "data"),
      workspace = await mkdtemp(join(tmpdir(), `cadrega-sidebar-${name}-`));
    await mkdir(data, { recursive: true });
    await mkdir(workspace, { recursive: true });
    for (let i = 0; i < 20; i++) await mkdir(join(workspace, `project-${i}`));
    const ids = fixture(data, workspace);
    await writeFile(
      join(data, "sidebar.json"),
      JSON.stringify({
        pinned: ["sidebar-0"],
        projectOrder: Array.from({ length: 20 }, (_, i) =>
          join(workspace, `project-${i}`),
        ),
        collapsed: [],
        archived: [],
        bots: "rail",
        pinnedProjects: [],
        hiddenProjects: [],
        ...(name === "current-status" ? { view: { groupBy: "status" } } : {}),
      }),
    );
    // A deterministic 12-second token stream through the real provider/event pipeline.
    const replay = [
      {
        at: 0,
        type: "item.start",
        item: {
          id: "perf-answer",
          kind: "assistant",
          title: "Assistant",
          text: "",
          status: "running",
          provider: "demo",
        },
      },
    ];
    for (let i = 0; i < 600; i++)
      replay.push({
        at: i * 20 + 20,
        type: "item.delta",
        itemId: "perf-answer",
        text: `Token ${i} · streaming diagnostic output. `,
      });
    replay.push({
      at: 12050,
      type: "item.complete",
      itemId: "perf-answer",
      status: "completed",
    });
    const replayPath = join(data, "replay.json");
    await writeFile(replayPath, JSON.stringify(replay));
    if (name === "baseline") {
      await mkdir(dist, { recursive: true });
      await cp(resolve("dist/core"), join(dist, "core"), { recursive: true });
      const originals = new Map(
        [
          "Sidebar.tsx",
          "sidebarState.ts",
          "sidebar.css",
          "sidebarIcons.tsx",
          "CxMenu.tsx",
          "cx.css",
        ].map((file) => [
          resolve("apps/renderer/src", file),
          execFileSync("git", ["show", `HEAD:apps/renderer/src/${file}`], {
            encoding: "utf8",
          }),
        ]),
      );
      const { build: viteBuild } = await import("vite"),
        { default: react } = await import("@vitejs/plugin-react");
      await viteBuild({
        root: resolve("apps/renderer"),
        configFile: false,
        logLevel: "error",
        plugins: [
          {
            name: "original-sidebar",
            enforce: "pre",
            transform(code, id) {
              return originals.get(id.split("?")[0]) ?? null;
            },
          },
          react(),
        ],
        worker: { format: "es" },
        resolve: {
          alias: {
            "@cadrega/contracts": resolve("packages/contracts/src/index.ts"),
            "@cadrega/i18n": resolve("packages/i18n/src/index.ts"),
            "@cadrega/client": resolve("packages/client/src/index.ts"),
          },
        },
        build: { outDir: join(dist, "renderer"), emptyOutDir: true },
      });
    }
    const config = join(root, `${name}.json`);
    await writeFile(
      config,
      JSON.stringify({
        name,
        dist,
        data,
        workspace,
        ids,
        replayPath,
        visible: args.includes("--visible"),
        perfOnly: args.includes("--perf-only"),
        root,
      }),
    );
    const { default: electron } = await import("electron");
    const wrapper = join(root, "desktop.cjs");
    await writeFile(
      wrapper,
      `const {app}=require('electron');app.whenReady().then(()=>import(${JSON.stringify(pathToFileURL(script).href)})).catch(e=>{console.error(e);app.exit(1)});`,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [wrapper, "--desktop", config], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "",
      errors = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => {
      errors = (errors + d).slice(-8000);
      process.stderr.write(d);
    });
    const code = await new Promise((r) => child.once("exit", r));
    check(code === 0, `${name} failed: ${output}\n${errors}`);
    const result = JSON.parse(
      await readFile(join(root, `${name}-result.json`), "utf8"),
    );
    runs.push(result);
    console.log(
      JSON.stringify({
        name,
        checks: result.checks,
        samples: result.samples,
        report: root,
      }),
    );
  }
  if (runs.length >= 2) {
    const delta = runs[1].samples.project.p99Ms - runs[0].samples.project.p99Ms;
    await writeFile(
      join(root, "comparison.json"),
      JSON.stringify(
        {
          projectP99DeltaMs: delta,
          ...(runs[2]
            ? {
                statusP99DeltaMs:
                  runs[2].samples.status.p99Ms - runs[0].samples.project.p99Ms,
              }
            : {}),
          visible: args.includes("--visible"),
          runs,
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ projectP99DeltaMs: delta, report: root }));
    check(delta <= 1, "sidebar project-view p99 regressed by more than 1 ms");
    if (runs[2])
      check(
        runs[2].samples.status.p99Ms - runs[0].samples.project.p99Ms <= 1,
        "sidebar status-view p99 regressed by more than 1 ms",
      );
  }
} else {
  console.error("sidebar check: desktop setup");
  const { app, BrowserWindow, screen } = await import("electron");
  const config = JSON.parse(
    await readFile(args[args.indexOf("--desktop") + 1], "utf8"),
  );
  app.setActivationPolicy?.("accessory");
  app.on("window-all-closed", () => {});
  console.error("sidebar check: waiting for Electron");
  await app.whenReady();
  console.error("sidebar check: starting isolated core");
  let core, win;
  try {
    core = fork(join(config.dist, "core/core.mjs"), [], {
      execPath: process.execPath,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        CADREGA_DATA_DIR: config.data,
        CADREGA_WORKSPACE: config.workspace,
        CADREGA_DEMO: "1",
        CADREGA_USAGE: "0",
        CADREGA_PULL_REQUESTS: "0",
        CADREGA_DESKTOP_BROWSER: "0",
        CADREGA_REPLAY: config.replayPath,
      },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let coreLog = "";
    core.stderr.on("data", (d) => (coreLog = (coreLog + d).slice(-4000)));
    const ready = await Promise.race([
      new Promise((r) => core.once("message", r)),
      delay(30000).then(() => {
        throw new Error("core timeout: " + coreLog);
      }),
    ]);
    const rpc = async (command) => {
      const r = await fetch(ready.url + "/rpc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + ready.token,
        },
        body: JSON.stringify(command),
      });
      const d = await r.json();
      if (d.error) throw new Error(JSON.stringify(d.error));
      return d.result;
    };
    const errors = [];
    win = new BrowserWindow({
      show: false,
      width: 1400,
      height: 940,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.webContents.on("console-message", (event) => {
      if (event.level === "error") errors.push(event.message);
    });
    win.webContents.on("render-process-gone", (_event, details) =>
      errors.push(details.reason),
    );
    const cdp = (method, params = {}) =>
      win.webContents.debugger.sendCommand(method, params);
    const js = (code) => win.webContents.executeJavaScript(code, true);
    const until = async (code, message) => {
      for (let i = 0; i < 100; i++) {
        if (await js(code)) return;
        await delay(100);
      }
      throw new Error(message);
    };
    await win.loadURL(ready.url + "/#" + ready.token);
    win.webContents.debugger.attach("1.3");
    await cdp("Performance.enable");
    if (config.visible) win.showInactive();
    await until(
      `!!document.querySelector('.sb-thread')`,
      "sidebar failed to load",
    );
    const click = async (selector, text) => {
      await js(
        `(()=>{const el=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>${text ? `(e.querySelector(".cx-item-label")?.textContent??e.textContent).trim()===${JSON.stringify(text)}` : "true"});if(!el)throw new Error('missing control: '+${JSON.stringify(selector + " " + (text ?? ""))});el.click();})()`,
      );
      await delay(160);
    };
    const choose = async (parent, label) => {
      await click('[aria-label="Organizza chat"]');
      await click('[role="menuitem"]', parent);
      await click('[role^="menuitem"]', label);
    };
    const shot = async (name) =>
      writeFile(
        join(config.root, `${config.name}-${name}.png`),
        (await win.webContents.capturePage()).toPNG(),
      );
    const selectLong = async () => {
      await js(
        `(()=>{const row=document.querySelector('.sb-thread[aria-label="Fixture · chat lunga"]');if(!row)throw new Error('selected chat missing');row.click();})()`,
      );
      await until(
        `!!document.querySelector('.chat-scroll')`,
        "chat did not open",
      );
      await delay(600);
    };
    await selectLong();
    const result = {
      name: config.name,
      visible: config.visible,
      display: screen.getPrimaryDisplay().displayFrequency,
      checks: [],
      samples: {},
      errors,
    };
    const sample = async (name) => {
      const replay = await readFile(config.replayPath, "utf8");
      const itemId = `perf-${name}`;
      await writeFile(
        config.replayPath,
        replay.replaceAll(/perf-(answer|project|status)/g, itemId),
      );
      const beforeMetrics = Object.fromEntries(
        (await cdp("Performance.getMetrics")).metrics.map((m) => [
          m.name,
          m.value,
        ]),
      );
      await js(
        `(()=>{const old=window.__sidebarPerf;if(old)old.stop=true;const p=window.__sidebarPerf={frames:[],long:[],mutations:0,stop:false};let last;const frame=t=>{if(p.stop)return;if(last)p.frames.push(t-last);last=t;requestAnimationFrame(frame);};requestAnimationFrame(frame);p.observer=new PerformanceObserver(l=>{for(const e of l.getEntries())p.long.push(e.duration);});p.observer.observe({type:'longtask'});p.mutation=new MutationObserver(m=>p.mutations+=m.length);p.mutation.observe(document.querySelector('#sidebar'),{subtree:true,attributes:true,childList:true,characterData:true});})()`,
      );
      await rpc({
        method: "run.start",
        conversationId: config.ids.chat,
        text: "replay 1",
      });
      // Scroll through settled history while the current turn streams.
      for (let i = 0; i < 55; i++) {
        await delay(200);
        await js(
          `(()=>{const el=document.querySelector('.chat-scroll');if(el)el.scrollTop+=${i < 28 ? -65 : 65};})()`,
        );
      }
      result.samples[name] = await js(
        `(()=>{const p=window.__sidebarPerf;p.stop=true;p.observer.disconnect();p.mutation.disconnect();const f=p.frames.sort((a,b)=>a-b),q=x=>f[Math.min(f.length-1,Math.floor(f.length*x))];return {frames:f.length,medianMs:q(.5),p99Ms:q(.99),maxMs:f.at(-1),longTasks:p.long,sidebarMutations:p.mutations,rows:document.querySelectorAll('.sb-thread').length,nodes:document.querySelectorAll('#sidebar *').length};})()`,
      );
      await delay(1600);
      const page = await rpc({
        method: "timeline.page",
        conversationId: config.ids.chat,
        limit: 100,
      });
      const streamed =
        page.items.find((i) => i.id === itemId)?.text.length ?? 0;
      check(streamed > 1000, "sample did not receive diagnostic token deltas");
      result.samples[name].streamedCharacters = streamed;
      const afterMetrics = Object.fromEntries(
        (await cdp("Performance.getMetrics")).metrics.map((m) => [
          m.name,
          m.value,
        ]),
      );
      result.samples[name].cpuMs = Object.fromEntries(
        [
          "ScriptDuration",
          "TaskDuration",
          "RecalcStyleDuration",
          "LayoutDuration",
        ].map((key) => [key, (afterMetrics[key] - beforeMetrics[key]) * 1000]),
      );
    };
    if (config.perfOnly) {
      await rpc({
        method: "run.start",
        conversationId: "sidebar-1",
        text: "question",
      });
      await rpc({
        method: "run.start",
        conversationId: "sidebar-2",
        text: "agents 120",
      });
      await until(
        `!!document.querySelector('.sb-pending')`,
        "diagnostic question did not start",
      );
      await delay(2000);
    }
    await sample(config.name === "current-status" ? "status" : "project");
    if (config.name === "current" && !config.perfOnly) {
      await choose("Raggruppa per", "Stato");
      await rpc({
        method: "run.start",
        conversationId: "sidebar-1",
        text: "question",
      });
      await rpc({
        method: "run.start",
        conversationId: "sidebar-2",
        text: "agents 120",
      });
      await until(
        `!!document.querySelector('[data-group="status:attention"]') && !!document.querySelector('[data-group="status:running"]')`,
        "status groups did not react to real runs",
      );
      result.checks.push(
        "Real question → Richiede input; live run → In corso; settled chats → Inattivo",
      );
      check(
        await js(
          `document.querySelectorAll('.sb-act-row .sb-act-provider .provider-mark svg').length>0 && [...document.querySelectorAll('.sb-act-provider')].every(e=>e.getAttribute('aria-label') && e.getAttribute('title'))`,
        ),
        "provider marks or accessible names missing",
      );
      // A group's label on the titles' column (37), its arrow in the state column before it.
      const head = await js(
        `(()=>{const h=document.querySelector('[data-group="status:running"] .sb-act-head'),l=h.querySelector('.sb-act-head-label').getBoundingClientRect(),c=h.querySelector('.sb-act-chev').getBoundingClientRect(),b=h.getBoundingClientRect();return {label:l.left-b.left,arrow:c.left+c.width/2-b.left};})()`,
      );
      check(head.label === 37 && head.arrow === 17, "group label or arrow off the columns");
      await click('[data-group="status:inactive"] .sb-act-head');
      await delay(250);
      const docked = await js(
        `(()=>{const g=document.querySelector('[data-group="status:inactive"]'),s=document.querySelector('.sb-scroll');return {docked:g.classList.contains('is-docked'),bottomGap:s.getBoundingClientRect().bottom-g.querySelector('.sb-act-head').getBoundingClientRect().bottom};})()`,
      );
      check(
        docked.docked && docked.bottomGap >= 8 && docked.bottomGap <= 17,
        "closed Inattivo did not dock at the bottom",
      );
      await shot("inactive-docked");
      await click('[data-group="status:inactive"] .sb-act-head');
      await delay(250);
      check(
        await js(
          `!document.querySelector('[data-group="status:inactive"]').classList.contains('is-docked')`,
        ),
        "open Inattivo stayed docked",
      );
      result.checks.push(
        "Group label at 37, arrow on the state column at 17; closed Inattivo at the bottom, open in normal flow",
      );
      await shot("status-dark");
      await js(
        `document.body.classList.add('synara-light');document.documentElement.style.colorScheme='light'`,
      );
      await delay(150);
      check(
        await js(
          `getComputedStyle(document.querySelector('#sidebar')).getPropertyValue('--sb-bg').trim()==='#fcfcfc'`,
        ),
        "light sidebar did not apply",
      );
      await shot("status-light");
      await js(
        `document.body.classList.remove('synara-light');document.documentElement.style.colorScheme='dark'`,
      );
      await delay(150);
      await click('[aria-label="Organizza chat"]');
      await shot("menu");
      await click('[role="menuitem"]', "Raggruppa per");
      await shot("group-menu");
      await js(
        `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
      );
      await sample("status");
      await choose("Filtra", "Richiede input");
      check(
        await js(`document.querySelectorAll('.sb-thread').length===1`),
        "attention filter includes other chats",
      );
      await click('[aria-label^="Rimuovi filtro"]');
      await choose("Raggruppa per", "Nessuno");
      await click('[aria-label="Organizza chat"]');
      await click('[role="menuitem"]', "Visualizza tutto");
      check(
        await js(`document.querySelectorAll('.sb-thread').length<45`),
        "View all mounted unbounded rows",
      );
      await js(`document.querySelector('.sb-scroll').scrollTop=18000`);
      await delay(300);
      check(
        await js(
          `document.querySelectorAll('.sb-thread').length>5 && document.querySelectorAll('.sb-thread').length<45`,
        ),
        "virtual rows did not follow scroll",
      );
      check(
        await js(
          `document.querySelector('.sb-scroll').scrollWidth<=document.querySelector('.sb-scroll').clientWidth`,
        ),
        "horizontal sidebar overflow",
      );
      result.checks.push(
        "998 chats: View all stays below 45 mounted rows and supports deep scroll without horizontal overflow",
      );
      await shot("all-virtual");
      await js(`document.querySelector('.sb-scroll').scrollTop=0`);
      await choose("Ordina per", "Nome");
      await choose("Ordina per", "Crescente");
      await choose("Mostra", "Metadati");
      check(
        // Activity's rows keep their two lines whatever the metadata say (docs/sidebar.md).
        await js(`document.querySelectorAll('.sb-act-row').length>0 && [...document.querySelectorAll('.sb-act-row')].every(r=>r.querySelector('.sb-act-two'))`),
        "rows lost their second line with the metadata off",
      );
      await choose("Raggruppa per", "Data");
      await shot("date");
      await choose("Raggruppa per", "Provider");
      await shot("provider");
      await choose("Raggruppa per", "Stato");
      await click('[aria-label="Organizza chat"]');
      await js(
        `document.querySelector('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))`,
      );
      check(
        await js(
          `document.activeElement?.textContent.includes('Raggruppa per')`,
        ),
        "menu keyboard navigation failed",
      );
      await js(
        `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`,
      );
      await delay(200);
      check(
        await js(
          `document.activeElement?.getAttribute('role')==='menuitemradio'`,
        ),
        "submenu radio keyboard navigation failed",
      );
      await js(
        `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`,
      );
      await win.reload();
      await until(
        `!!document.querySelector('[data-group="status:attention"]')`,
        "view did not persist on reload",
      );
      const { sidebar: saved } = await rpc({ method: "sidebar.get" });
      check(
        saved.view.groupBy === "status" &&
          saved.view.sortBy === "title" &&
          saved.view.direction === "asc" &&
          !saved.view.metadata,
        "view preferences not persisted",
      );
      result.checks.push(
        "All grouping modes, ordering, metadata, filter reset, keyboard submenus and preferences across reload",
      );
      await rpc({ method: "run.cancel", conversationId: "sidebar-1" });
      await rpc({ method: "run.cancel", conversationId: "sidebar-2" });
    }
    await writeFile(
      join(config.root, `${config.name}-result.json`),
      JSON.stringify(result, null, 2),
    );
    check(!errors.length, "renderer errors: " + errors.join("; "));
  } catch (error) {
    console.error(error.stack);
    if (win && !win.isDestroyed()) {
      await writeFile(
        join(config.root, `${config.name}-failure.png`),
        (await win.webContents.capturePage()).toPNG(),
      ).catch(() => {});
      console.error(
        await win.webContents
          .executeJavaScript(
            `JSON.stringify({groups:[...document.querySelectorAll('[data-group]')].map(e=>e.getAttribute('data-group')), sidebar:document.querySelector('#sidebar')?.innerText, menus:[...document.querySelectorAll('[role="menu"]')].map(e=>e.textContent), errors:[...document.querySelectorAll('[role="alert"]')].map(e=>e.textContent)})`,
          )
          .catch(String),
      );
    }
    process.exitCode = 1;
  } finally {
    win?.destroy();
    core?.kill();
    await delay(300);
    app.exit(process.exitCode ?? 0);
  }
}
