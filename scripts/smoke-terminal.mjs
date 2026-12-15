import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import electron from "electron";
import { fork, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

async function until(fn, label) {
  for (let i = 0; i < 100; i++) {
    const result = await fn();
    if (result) return result;
    await delay(200);
  }
  throw new Error(`Timed out: ${label}`);
}
async function main() {
  if (typeof electron !== "string") {
    const { app, BrowserWindow } = electron;
    const root = process.env.CADREGA_TERMINAL_SMOKE;
    app.setPath("userData", join(root, "electron"));
    app.setName("Cadrega terminal verification");
    try {
      await app.whenReady();
      const ready = JSON.parse(
        await readFile(join(root, "ready.json"), "utf8"),
      );
      const window = new BrowserWindow({
        show: false,
        width: 1600,
        height: 850,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      const wc = window.webContents;
      const errors = [];
      wc.on("console-message", (_event, level, message) => {
        if (level >= 3) errors.push(message);
      });
      const js = (code) => wc.executeJavaScript(code);
      const click = (text) =>
        js(
          `(()=>{const e=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});e?.click();return !!e})()`,
        );
      await wc.loadURL(`${ready.url}/#${ready.token}`);
      window.showInactive();
      await until(
        () =>
          js(
            `(()=>{const e=[...document.querySelectorAll('.sb-thread')].find(e=>e.textContent.includes('Terminal smoke A'));e?.click();return !!e})()`,
          ),
        "conversation",
      );
      const terminalShortcut = () => {
        wc.sendInputEvent({ type: "keyDown", keyCode: "`", modifiers: ["control"] });
        wc.sendInputEvent({ type: "keyUp", keyCode: "`", modifiers: ["control"] });
      };
      terminalShortcut();
      await until(
        () => js(`document.querySelectorAll('.xterm').length === 1`),
        "one mounted terminal",
      );
      await until(
        () =>
          js(
            `document.querySelector('.terminal-surface')?.textContent.includes('READY')`,
          ),
        "terminal output",
      );
      await click("Nuovo");
      await until(
        () =>
          js(
            `document.querySelector('select[aria-label="Terminale attivo"]')?.selectedOptions[0]?.textContent.startsWith('Terminale')`,
          ),
        "interactive terminal",
      );
      await js(`document.querySelector('.xterm-helper-textarea').focus()`);
      await wc.insertText("printf 'UI_%s_OK\\n' INPUT");
      wc.sendInputEvent({ type: "keyDown", keyCode: "Return" });
      wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
      await until(
        () =>
          js(
            `document.querySelector('.terminal-surface')?.textContent.includes('UI_INPUT_OK')`,
          ),
        "keyboard input",
      );
      await js(`document.querySelector('button[aria-label="Nascondi schede"]').click()`);
      await until(() => js(`document.querySelectorAll('.xterm').length === 0`), "hidden terminal unmounted");
      await until(
        () => js(`!!document.querySelector('.activity-stop[aria-label="Ferma Server persistente"]')`),
        "server remains stoppable in the activity summary",
      );
      assert.equal(await js(`document.querySelectorAll('.environment-view').length`), 0);
      await until(() => click("Mostra altri 1"), "more processes control");
      await until(
        () => js(`!!document.querySelector('.activity-stop[aria-label="Ferma Processo 7"]')`),
        "seventh process reachable",
      );
      await js(`document.querySelector('.activity-stop[aria-label="Ferma Processo 7"]').click()`);
      await until(
        () => js(`!document.querySelector('.activity-stop[aria-label="Ferma Processo 7"]')`),
        "process stopped from the summary",
      );
      await js(
        `(()=>{const e=[...document.querySelectorAll('.sb-thread')].find(e=>e.textContent.includes('Terminal smoke B'));e.click()})()`,
      );
      await until(
        () => js(`!document.querySelector('.activity-stop[aria-label="Ferma Server persistente"]') && document.querySelectorAll('.xterm').length === 0`),
        "other conversation has no server or terminal",
      );
      await js(
        `(()=>{const e=[...document.querySelectorAll('.sb-thread')].find(e=>e.textContent.includes('Terminal smoke A'));e.click()})()`,
      );
      await until(
        () => js(`!!document.querySelector('.activity-stop[aria-label="Ferma Server persistente"]')`),
        "return to owning conversation",
      );
      assert.equal(await js(`document.querySelector('.error-banner')?.textContent ?? ""`), "");
      await writeFile(join(root, "activity.png"), (await wc.capturePage()).toPNG());
      await delay(350); // Workspace persistence is intentionally debounced.
      await wc.reload();
      await until(
        () => js(`document.querySelectorAll('.sb-thread').length>=2`),
        "reloaded conversations",
      );
      await js(
        `(()=>{const e=[...document.querySelectorAll('.sb-thread')].find(e=>e.textContent.includes('Terminal smoke A'));e.click()})()`,
      );
      terminalShortcut();
      await until(
        () => js(`document.querySelectorAll('.xterm').length===1`),
        "reattached terminal",
      );
      await delay(400); // Wait for the debounced fit after mounting the viewport.
      assert.equal(await js(`document.querySelector('.error-banner')?.textContent ?? ""`), "");
      const domNodes = await js(`document.querySelectorAll('*').length`);
      await writeFile(
        join(root, "terminal.png"),
        (await wc.capturePage()).toPNG(),
      );
      await writeFile(
        join(root, "ui.json"),
        JSON.stringify(
          {
            domNodes,
            errors,
            checks: [
              "keyboard input",
              "one xterm mounted",
              "no xterm in hidden panel; process accessible in activity summary",
              "reattach after reload",
              "expand and stop a process beyond the first six",
              "no error banner during chat switching or reload",
            ],
          },
          null,
          2,
        ),
      );
      assert.equal(errors.length, 0, errors.join("\n"));
      window.destroy();
      app.exit(0);
    } catch (error) {
      console.error(error);
      app.exit(1);
    }
  } else {
    await mkdir(".test-data", { recursive: true });
    const root = await mkdtemp(resolve(".test-data/terminal-smoke-"));
    let core, ui;
    const report = { date: new Date().toISOString(), checks: [] };
    try {
      core = fork(resolve("dist/core/core.mjs"), [], {
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        env: {
          ...process.env,
          CADREGA_DATA_DIR: join(root, "data"),
          CADREGA_WORKSPACE: root,
          CADREGA_DEMO: "1",
          CADREGA_PORT: "0",
          CADREGA_DESKTOP_BROWSER: "0",
          CADREGA_USAGE: "0",
          CADREGA_PULL_REQUESTS: "0",
        },
      });
      let diagnostics = "";
      core.stderr.on(
        "data",
        (chunk) => (diagnostics = (diagnostics + chunk).slice(-5000)),
      );
      const ready = await new Promise((resolve, reject) => {
        core.once("message", resolve);
        core.once("exit", (code) =>
          reject(new Error(`Core exited ${code}: ${diagnostics}`)),
        );
      });
      const rpc = async (command) => {
        const response = await fetch(ready.url + "/rpc", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ready.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(command),
          signal: AbortSignal.timeout(15000),
        });
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        return data.result;
      };
      assert.equal(
        (
          await fetch(ready.url + "/environment", {
            method: "POST",
            body: "{}",
          })
        ).status,
        401,
      );
      const a = await rpc({
        method: "conversation.create",
        provider: "demo",
        cwd: root,
        title: "Terminal smoke A",
      });
      const b = await rpc({
        method: "conversation.create",
        provider: "demo",
        cwd: root,
        title: "Terminal smoke B",
      });
      const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
      const code = `require('http').createServer((q,s)=>s.end('ONLINE')).listen(0,'127.0.0.1',function(){console.log('READY '+this.address().port)});setInterval(()=>console.log('heartbeat'),1000)`;
      const terminal = await rpc({
        method: "terminal.open",
        conversationId: a.id,
        command: `${quote(process.execPath)} -e ${quote(code)}`,
        title: "Server persistente",
      });
      for (let i = 2; i <= 7; i++) {
        await rpc({ method: "terminal.open", conversationId: a.id,
          command: "sleep 120", title: `Processo ${i}` });
      }
      const server = await until(
        async () =>
          (
            await rpc({ method: "environment.list", conversationId: a.id })
          ).resources.find((p) => p.kind === "server"),
        "server discovery",
      );
      const url = `http://127.0.0.1:${server.ports[0]}`;
      assert.equal(await (await fetch(url)).text(), "ONLINE");
      assert.deepEqual(
        (await rpc({ method: "environment.list", conversationId: b.id }))
          .resources,
        [],
      );
      await assert.rejects(
        rpc({
          method: "environment.stop",
          conversationId: b.id,
          id: server.id,
        }),
      );
      report.checks.push(
        "scoped environment API",
        "real listening port",
        "conversation isolation",
      );
      await writeFile(join(root, "ready.json"), JSON.stringify(ready), {
        mode: 0o600,
      });
      ui = spawn(electron, [resolve("scripts/smoke-terminal.mjs")], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "",
          CADREGA_TERMINAL_SMOKE: root,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      ui.stdout.pipe(process.stdout);
      ui.stderr.pipe(process.stderr);
      const uiExit = new Promise((resolve) => ui.once("exit", resolve));
      // Keep checking the real socket while the UI switches, unmounts and reloads.
      const duration = Number(process.env.CADREGA_TERMINAL_SOAK_MS ?? 60000),
        start = Date.now();
      let requests = 0;
      while (Date.now() - start < duration) {
        assert.equal(await (await fetch(url)).text(), "ONLINE");
        requests++;
        await delay(1000);
      }
      assert.equal(await uiExit, 0, "Electron UI verification failed");
      report.ui = JSON.parse(await readFile(join(root, "ui.json"), "utf8"));
      report.soak = { ms: Date.now() - start, successfulRequests: requests };
      await rpc({
        method: "environment.stop",
        conversationId: a.id,
        id: server.id,
      });
      await assert.rejects(fetch(url));
      report.checks.push(
        "survives panel close, chat navigation and renderer reload",
        "server Stop releases the port",
      );
      const stopped = new Promise((resolve) => core.once("exit", resolve));
      core.kill("SIGTERM");
      assert.equal(await stopped, 0);
      report.checks.push("clean core shutdown with interactive PTY");
      await writeFile(
        join(root, "report.json"),
        JSON.stringify(report, null, 2),
      );
      console.log(JSON.stringify({ root, ...report }, null, 2));
    } finally {
      if (ui && ui.exitCode === null) ui.kill("SIGTERM");
      if (core && core.exitCode === null) {
        const ended = new Promise((resolve) => core.once("exit", resolve));
        core.kill("SIGTERM");
        await ended;
      }
    }
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
