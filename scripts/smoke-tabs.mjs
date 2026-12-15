import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Drives a built app (CADREGA_DIST, default dist) in an isolated Electron instance over CDP: opens the
// tab panel through every state of docs/workspace.md, screenshots
// each one, samples the panel's edge in motion, downloads a file from a local server.
// Usage: env -u ELECTRON_RUN_AS_NODE node scripts/smoke-tabs.mjs [shots-dir]
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:http";
import { readdir } from "node:fs/promises";
const outDir = process.argv[2] ?? ".test-data/tabs/shots";
const dist = resolve(process.env.CADREGA_DIST ?? "dist");
const port = 9400 + Math.floor(Math.random() * 300);
const root = resolve(".test-data/tabs");
const dataDir = join(root, `data-${Date.now()}`),
  workspace = join(root, "ws");
await mkdir(dataDir, { recursive: true });
await mkdir(workspace, { recursive: true });
await mkdir(outDir, { recursive: true });
const downloadsDir = join(dataDir, "downloads");
await mkdir(downloadsDir, { recursive: true });
// A page that offers a file: the browser's downloads list must show it.
const files = createServer((req, res) => {
  if (req.url === "/report.pdf") {
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": 'attachment; filename="report.pdf"',
      "content-length": "20000",
    });
    res.end(Buffer.alloc(20000, 1));
  } else {
    res.writeHead(200, { "content-type": "text/html" });
    res.end('<title>Scarica</title><a id="dl" href="/report.pdf">report</a>');
  }
});
await new Promise((r) => files.listen(0, "127.0.0.1", r));
const filesPort = files.address().port;
const electron = spawn(
  resolve("node_modules/.bin/electron"),
  [join(dist, "desktop/main.cjs"), `--remote-debugging-port=${port}`],
  {
    env: {
      ...process.env,
      CADREGA_DATA_DIR: dataDir,
      CADREGA_WORKSPACE: workspace,
      CADREGA_DEMO: "1",
      CADREGA_DOWNLOADS_DIR: downloadsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "";
electron.stdout.on("data", (c) => (log = (log + c).slice(-6000)));
electron.stderr.on("data", (c) => (log = (log + c).slice(-6000)));
const stop = async () => {
  electron.kill("SIGTERM");
  await Promise.race([
    new Promise((r) => electron.once("exit", r)),
    delay(4000),
  ]);
  if (electron.exitCode === null) electron.kill("SIGKILL");
};
const errors = [];
let step = "start";
try {
  let target;
  for (let i = 0; i < 120 && !target; i++) {
    await delay(500);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      target = list.find(
        (t) =>
          t.type === "page" &&
          /^http:\/\/127\.0\.0\.1:\d+\/(#.*)?$/.test(t.url),
      );
    } catch {}
  }
  if (!target) throw new Error("renderer not found: " + log);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    if (m.id && waiting.has(m.id)) {
      const { ok, reject } = waiting.get(m.id);
      waiting.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : ok(m.result);
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push(
        step + ": " + m.params.exceptionDetails.exception?.description ??
          m.params.exceptionDetails.text,
      );
    else if (m.method === "Log.entryAdded" && m.params.entry.level === "error")
      errors.push(
        step + ": " + m.params.entry.text + " @" + (m.params.entry.url ?? ""),
      );
    else if (
      m.method === "Runtime.consoleAPICalled" &&
      m.params.type === "error"
    )
      errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  };
  const cdp = (method, params = {}) =>
    new Promise((ok, reject) => {
      const n = ++id;
      waiting.set(n, { ok, reject });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression, awaitPromise = true) => {
    const r = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error(
        r.exceptionDetails.exception?.description ?? "evaluate failed",
      );
    return r.result.value;
  };
  const shot = async (name) => {
    step = name;
    const r = await cdp("Page.captureScreenshot", { format: "png" });
    await writeFile(join(outDir, `${name}.png`), Buffer.from(r.data, "base64"));
    console.log("saved", name);
  };
  const rectOf = (selector) =>
    evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`,
      false,
    );
  const mouse = async (type, x, y, extra = {}) =>
    cdp("Input.dispatchMouseEvent", { type, x, y, ...extra });
  const hover = async (selector) => {
    const r = await rectOf(selector);
    if (!r) throw new Error("no " + selector);
    if (r.w === 0 || r.h === 0) throw new Error("hidden " + selector);
    await mouse("mouseMoved", r.x, r.y);
    return r;
  };
  const click = async (selector) => {
    await hover(selector);
    // Hover can change the row's controls. Let layout settle, then hit-test the
    // current position instead of clicking coordinates measured before hover.
    await evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
    const r = await rectOf(selector);
    if (!r || !await evaluate(`document.querySelector(${JSON.stringify(selector)})?.contains(document.elementFromPoint(${r.x}, ${r.y}))`, false))
      throw new Error("covered or hidden " + selector);
    await mouse("mousePressed", r.x, r.y, { button: "left", clickCount: 1 });
    await mouse("mouseReleased", r.x, r.y, { button: "left", clickCount: 1 });
    return r;
  };
  await cdp("Runtime.enable");
  await cdp("Page.enable");
  await cdp("Log.enable");
  for (let i = 0; i < 60; i++) {
    if (
      await evaluate(
        `!!document.querySelector('.sb-row') && !!sessionStorage.getItem('cadrega-local-session')`,
      )
    )
      break;
    await delay(500);
  }
  const rpc = (command) =>
    evaluate(
      `(async () => { const r = await fetch('/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('cadrega-local-session') }, body: ${JSON.stringify(JSON.stringify(command))} }); const d = await r.json(); if (d.error) throw new Error(d.error); return d.result; })()`,
    );
  const conversation = await rpc({
    method: "conversation.create",
    cwd: workspace,
    provider: "demo",
  });
  await delay(600);
  await evaluate(
    `(() => { document.querySelector('.sb-thread')?.click(); return true; })()`,
    false,
  );
  await delay(1200);
  const size = await evaluate(`[innerWidth, innerHeight]`, false);
  console.log("window", size, "conversation", conversation.id);
  // 1. Chat alone: the expand corners and the "+" box at the right of the header.
  await mouse("mouseMoved", 300, 500);
  await shot("01-chat-only");
  await hover(".tabs-box");
  await delay(700);
  await shot("02-box-hover-menu");
  console.log(
    "menu rows:",
    await evaluate(
      `[...document.querySelectorAll('.cx-menu .cx-item')].map((r) => r.textContent)`,
      false,
    ),
    "tip:",
    await evaluate(
      `document.querySelector('.tip')?.textContent ?? null`,
      false,
    ),
  );
  // 2. Open a new tab beside the chat and sample the edge while it opens.
  await evaluate(
    `(() => { const panel = document.querySelector('.workspace-panel'); const chat = document.querySelector('#agents'); window.__samples = []; const t0 = performance.now(); const f = () => { window.__samples.push([Math.round(performance.now() - t0), panel.getBoundingClientRect().width.toFixed(1), chat.getBoundingClientRect().width.toFixed(1), document.querySelector('#workspace').dataset.moving ?? '-']); if (performance.now() - t0 < 900) requestAnimationFrame(f); }; f(); return true; })()`,
    false,
  );
  await click(".tabs-box");
  await delay(45);
  await shot("03a-open-mid");
  await delay(900);
  await shot("03-newtab-side");
  console.log(
    "open samples:",
    JSON.stringify(
      (await evaluate(`window.__samples`, false)).filter((_, i) => i % 3 === 0),
    ),
  );
  console.log(
    "strip:",
    await evaluate(
      `[...document.querySelectorAll('.tool-tab')].map((t) => [t.textContent, t.className, t.getBoundingClientRect().width.toFixed(0)])`,
      false,
    ),
  );
  console.log(
    "cards:",
    await evaluate(
      `[...document.querySelectorAll('.newtab-card')].map((c) => c.textContent)`,
      false,
    ),
  );
  // 3. Hover the tab: hover box at once, the preview card after 300 ms.
  await hover(".tool-tab");
  await delay(120);
  await shot("04-tab-hover");
  await delay(500);
  await shot("05-preview-newtab");
  console.log(
    "preview:",
    await evaluate(
      `(() => { const c = document.querySelector('.tab-preview'); if (!c) return null; const r = c.getBoundingClientRect(); const t = document.querySelector('.tool-tab').getBoundingClientRect(); return { visible: c.classList.contains('is-visible'), left: r.left - t.left, top: r.top - t.bottom, w: r.width, h: r.height, text: c.textContent }; })()`,
      false,
    ),
  );
  await mouse("mouseMoved", 700, 700);
  await delay(300);
  // 4. The Canvas card turns the new tab into a canvas tab.
  await click('.newtab-card[data-tool="canvas"]');
  await delay(1500);
  await shot("06-canvas-tab");
  console.log(
    "strip after canvas:",
    await evaluate(
      `[...document.querySelectorAll('.tool-tab')].map((t) => t.textContent)`,
      false,
    ),
  );
  // 5. A second new tab, navigated to a real page.
  await click(".tab-add");
  await delay(500);
  await click(".browser-address input");
  await cdp("Input.insertText", { text: "example.com" });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await delay(5000);
  await mouse("mouseMoved", 300, 700);
  await delay(300);
  await shot("07-page-tab");
  console.log(
    "strip with page:",
    await evaluate(
      `[...document.querySelectorAll('.tool-tab')].map((t) => [t.textContent, !!t.querySelector('img')])`,
      false,
    ),
  );
  await hover(".tool-tab:nth-child(2)");
  const trace = [];
  for (let i = 0; i < 9; i++) {
    await delay(100);
    trace.push(
      await evaluate(
        `[!!document.querySelector('.tool-tab:nth-child(2):hover'), !!document.querySelector('.tab-preview'), document.querySelector('.tab-preview')?.classList.contains('is-visible') ?? null, !!document.querySelector('.tabs:hover')]`,
        false,
      ),
    );
  }
  console.log("hover trace:", JSON.stringify(trace));
  await shot("08-page-preview");
  console.log(
    "page preview:",
    await evaluate(
      `(() => { const c = document.querySelector('.tab-preview'); return c ? { visible: c.classList.contains('is-visible'), img: !!c.querySelector('img'), text: c.textContent } : null; })()`,
      false,
    ),
  );
  // Slide to the first tab.
  await evaluate(
    `(() => { window.__slide = []; const t0 = performance.now(); const f = () => { const c = document.querySelector('.tab-preview'); window.__slide.push([Math.round(performance.now() - t0), c ? c.getBoundingClientRect().left.toFixed(1) : null, c?.classList.contains('is-visible')]); if (performance.now() - t0 < 400) requestAnimationFrame(f); }; f(); return true; })()`,
    false,
  );
  await hover(".tool-tab:nth-child(1)");
  await delay(60);
  await shot("08b-preview-slide");
  await delay(500);
  console.log(
    "slide samples:",
    JSON.stringify(
      (await evaluate(`window.__slide`, false)).filter((_, i) => i % 2 === 0),
    ),
  );
  await shot("08c-preview-after-slide");
  await mouse("mouseMoved", 300, 700);
  await delay(400);
  // 6. Full view: the chat tab, the environment icon, the controls.
  await evaluate(
    `(() => { const panel = document.querySelector('.workspace-panel'); const chat = document.querySelector('#agents'); window.__samples = []; const t0 = performance.now(); const f = () => { window.__samples.push([Math.round(performance.now() - t0), panel.getBoundingClientRect().width.toFixed(1), chat.getBoundingClientRect().width.toFixed(1), getComputedStyle(chat).display, document.querySelector('#workspace').dataset.moving ?? '-']); if (performance.now() - t0 < 900) requestAnimationFrame(f); }; f(); return true; })()`,
    false,
  );
  await click(
    '.tools-controls [aria-label="Passa alla visualizzazione completa"]',
  );
  await delay(70);
  await shot("09a-full-mid");
  await delay(1000);
  await shot("09-full-view");
  console.log(
    "full samples:",
    JSON.stringify(
      (await evaluate(`window.__samples`, false)).filter((_, i) => i % 3 === 0),
    ),
  );
  console.log(
    "full strip:",
    await evaluate(
      `[...document.querySelectorAll('.tool-tab')].map((t) => t.textContent)`,
      false,
    ),
    "controls:",
    await evaluate(
      `[...document.querySelectorAll('.tools-controls button')].map((b) => [b.getAttribute('aria-label'), b.className])`,
      false,
    ),
  );
  await click(".tool-tab.is-chat");
  await delay(800);
  await shot("10-full-chat-tab");
  await click(".tools-env");
  await delay(900);
  await shot("11-env-docked-toggle");
  console.log(
    "docked toggled, cards:",
    await evaluate(`document.querySelectorAll('.activity-card').length`, false),
    "popover:",
    await evaluate(`!!document.querySelector('.activity-popover')`, false),
  );
  await click(".tools-env");
  await delay(600);
  await click(".tool-tab:nth-child(3)");
  await delay(600);
  await click(".tools-env");
  await delay(900);
  await shot("11-env-popover");
  console.log(
    "popover:",
    await evaluate(
      `!!document.querySelector('.activity-popover .activity-card')`,
      false,
    ),
    "cards:",
    await evaluate(`document.querySelectorAll('.activity-card').length`, false),
  );
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await delay(300);
  await click(
    '.tools-controls [aria-label="Passa alla visualizzazione affiancata"]',
  );
  await delay(600);
  await shot("12-back-to-side");
  // 7. Hide the tabs: the counter, its menu, a row under the pointer.
  await evaluate(
    `(() => { const panel = document.querySelector('.workspace-panel'); window.__samples = []; const t0 = performance.now(); const f = () => { window.__samples.push([Math.round(performance.now() - t0), panel.getBoundingClientRect().width.toFixed(1), document.querySelector('#workspace').dataset.moving ?? '-']); if (performance.now() - t0 < 500) requestAnimationFrame(f); }; f(); return true; })()`,
    false,
  );
  await click('.tools-controls [aria-label="Nascondi schede"]');
  await delay(700);
  await mouse("mouseMoved", 300, 700);
  await delay(400);
  await shot("13-hidden-count");
  console.log(
    "close samples:",
    JSON.stringify(
      (await evaluate(`window.__samples`, false)).filter((_, i) => i % 2 === 0),
    ),
  );
  console.log(
    "box:",
    await evaluate(`document.querySelector('.tabs-box')?.textContent`, false),
  );
  await hover(".tabs-box");
  await delay(700);
  await shot("14-schede-aperte");
  // The heading is the menu's first child: the second tab is its third.
  await hover(".cx-menu.is-tabs .cx-tab-row:nth-child(3)");
  await delay(500);
  await shot("15-row-hover");
  console.log(
    "row tip:",
    await evaluate(
      `document.querySelector('.tip')?.textContent ?? null`,
      false,
    ),
  );
  await click(".cx-menu.is-tabs .cx-tab-row:nth-child(3) .cx-tab-full");
  await delay(900);
  await shot("16-full-from-menu");
  console.log(
    "view:",
    await evaluate(
      `[document.querySelector('.workspace-panel').className, document.querySelector('.tool-tab.active')?.textContent]`,
      false,
    ),
  );
  await click(
    '.tools-controls [aria-label="Passa alla visualizzazione affiancata"]',
  );
  await delay(600);
  // 8. Swap the panes from the divider.
  const divider = await rectOf(".workspace-resizer");
  await mouse("mouseMoved", divider.x, divider.y);
  await delay(500);
  await shot("17-swap-button");
  await click(".swap-panes");
  await delay(600);
  await mouse("mouseMoved", 700, 700);
  await delay(300);
  await shot("18-swapped");
  console.log(
    "swapped:",
    await evaluate(
      `[document.querySelector('#workspace').className, document.querySelector('#agents').getBoundingClientRect().left, document.querySelector('.workspace-panel').getBoundingClientRect().left]`,
      false,
    ),
  );
  await click(".swap-panes").catch(async () => {
    const d = await rectOf(".workspace-resizer");
    await mouse("mouseMoved", d.x, d.y);
    await delay(300);
    await click(".swap-panes");
  });
  await delay(600);
  // 9. Downloads popover, and the "⋯" menu.
  await click(".tool-tab:nth-child(2)");
  await delay(600);
  await click('.browser-tools [aria-label="Download"]');
  await delay(600);
  await shot("19-downloads");
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await delay(300);
  await hover(".browser-more");
  await delay(600);
  await shot("20-more-tooltip");
  // 9b. A real download from a page of the local fixture server.
  await click(".browser-address input");
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "a",
    code: "KeyA",
    modifiers: 4,
    windowsVirtualKeyCode: 65,
    commands: ["selectAll"],
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "a",
    code: "KeyA",
    modifiers: 4,
    windowsVirtualKeyCode: 65,
  });
  await cdp("Input.insertText", { text: `127.0.0.1:${filesPort}/report.pdf` });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
  await delay(3000);
  await mouse("mouseMoved", 300, 700);
  await delay(200);
  await click('.browser-tools [aria-label="Download"]');
  await delay(900);
  await shot("19b-download-row");
  console.log(
    "load banner:",
    await evaluate(
      `document.querySelector('.browser-error')?.textContent ?? null`,
      false,
    ),
  );
  console.log(
    "download rows:",
    await evaluate(
      `[...document.querySelectorAll('.browser-download')].map((r) => r.textContent)`,
      false,
    ),
    "files:",
    await readdir(downloadsDir),
  );
  if (await rectOf(".browser-download")) {
    await hover(".browser-download");
    await delay(200);
    await click(".browser-download-more > button");
    await delay(400);
    await shot("19c-download-menu");
    await evaluate(
      `(() => { [...document.querySelectorAll('.browser-download-menu button')].find((b) => b.textContent.includes('Rimuovi'))?.click(); return true; })()`,
      false,
    );
    await delay(600);
    console.log(
      "rows after remove:",
      await evaluate(
        `document.querySelectorAll('.browser-download').length`,
        false,
      ),
    );
    await shot("19d-after-remove");
    console.log(
      "after remove:",
      await evaluate(
        `[location.href.slice(0, 40), !!document.querySelector('#shell'), document.querySelectorAll('.workspace-panel').length, document.querySelectorAll('.tool-tab').length, document.activeElement?.className]`,
        false,
      ),
      "errors so far:",
      JSON.stringify(errors.slice(0, 5)),
    );
  }
  await cdp("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await cdp("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
  });
  await delay(300);
  // 10. Light theme of the new tab page.
  console.log(
    "strip now:",
    await evaluate(
      `[...document.querySelectorAll('.tool-tab')].map((t) => t.textContent)`,
      false,
    ),
    "panel:",
    await evaluate(
      `document.querySelector('.workspace-panel')?.className`,
      false,
    ),
  );
  await click(".tabs .tool-tab");
  await delay(300);
  await click(".tab-add");
  await delay(500);
  await evaluate(`document.body.classList.add('synara-light')`, false);
  await mouse("mouseMoved", 300, 700);
  await delay(400);
  await shot("21-light-newtab");
  await evaluate(`document.body.classList.remove('synara-light')`, false);
  console.log("state:", JSON.stringify(await rpc({ method: "workspace.get" })));
  console.log("errors:", JSON.stringify(errors.slice(0, 12)));
  console.log("main log tail:", log.slice(-1500));
  ws.close();
} finally {
  await stop();
  files.close();
}
