// Exercise the repository quit protocol on the checked shell.
import assert from "node:assert/strict";
import { checkFailure, createCheckData, createCheckPromptChannel, launchShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { hold, removeHeld } from "../../packages/shared/src/held.ts";

const source = fileURLToPath(new URL("../..", import.meta.url));
const modes = ["signal", "signal-clean", "ordinary", "check", "question", "shell-question"];
const needsConflict = (mode) => ["signal", "check", "question"].includes(mode);

async function until(get, description, signal, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    signal.throwIfAborted();
    const value = await get();
    if (value) return value;
    await delay(50, undefined, { signal });
  }
  throw Error("Timed out waiting for " + description);
}

async function evaluate(url, expression, onConsole) {
  const socket = new WebSocket(url);
  const timer = setTimeout(() => socket.close(), 12_000);
  try {
    return await new Promise((done, fail) => {
      socket.onerror = () =>
        fail(Error("The check's renderer connection failed"));
      socket.onclose = () =>
        fail(Error("The check's renderer connection closed"));
      const run = () => socket.send(JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression, returnByValue: true, awaitPromise: true },
      }));
      socket.onopen = () => {
        if (onConsole) socket.send(JSON.stringify({ id: 2, method: "Runtime.enable" }));
        else run();
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id === 2) {
          if (message.error) fail(Error(message.error.message));
          else run();
          return;
        }
        if (message.method === "Runtime.consoleAPICalled" && onConsole) {
          try { onConsole(message.params.args[0]?.value); }
          catch (error) { fail(error); }
          return;
        }
        if (message.id !== 1) return;
        if (message.result?.exceptionDetails || message.error)
          fail(
            Error(
              "The check could not exercise the editor: " +
                (message.result?.exceptionDetails?.exception?.description ??
                  message.error?.message),
            ),
          );
        else done(message.result?.result?.value);
      };
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

export async function checkQuitWithEdits(mode = "signal", conflict = needsConflict(mode), parent = tmpdir()) {
  if (!modes.includes(mode) || (!needsConflict(mode) && conflict) || (mode === "question" && !conflict)) {
    throw Error("Unsupported shielded quit mode or conflict fixture");
  }
  const executable = join(source, "target/release/cadrega-shell");
  const temp = realpathSync(tmpdir());
  const base = realpathSync(parent);
  if (base !== temp && !base.startsWith(temp + "/")) throw Error("Quit fixtures require the launcher temporary directory");
  const held = hold(realpathSync(mkdtempSync(join(base, "quit-check-"))));
  const area = held.path;
  const project = join(area, "project");
  const groups = new CheckProcesses();
  const interrupt = new AbortController();
  const signal = AbortSignal.any([interrupt.signal, checkFailure]);
  const waitFor = (get, description, timeout) => until(get, description, signal, timeout);
  const stop = () => {
    interrupt.abort(new Error("The quit scene was interrupted"));
    groups.signalGroups("SIGTERM");
  };
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, stop);
  const headless = mode === "signal" || mode === "signal-clean";
  const names = ["save.txt", "other.txt"];
  const coreFile = join(area, "ready"), quitFile = join(area, "quit");
  const firstQuitFile = join(area, "first-quit");
  const quitInput = (mode === "shell-question" ? "await " + firstQuitFile + "; key cmd-q; " : "") +
    "await " + quitFile + "; key cmd-q";

  let child, exited, answers;
  try {
    const data = createCheckData(area);
    mkdirSync(project, { mode: 0o700 });
    for (const name of names) writeFileSync(join(project, name), "original\n");
    if (mode === "question") {
      answers = await createCheckPromptChannel(data, [{
        prompt: {
          source: "helper", level: "warning", title: "Modifiche non salvate",
          detail: join(project, "other.txt") + "\nControlla le modifiche nella scheda File. Se il file è cambiato sul disco, scegli «Ricarica» o «Sovrascrivi».",
          buttons: [
            { label: "Annulla", default: true, focus: false, cancel: true },
            { label: "Esci senza salvare", default: false, focus: false, cancel: false },
            { label: "Riprova il salvataggio", default: false, focus: true, cancel: false },
          ],
        },
        response: 0,
      }]);
    }
    // Use the real renderer session and transport against this fixture's actual workspace.
    // An actual native quit or polite signal settles the same two editor sessions.
    const editor = await build({
      absWorkingDir: source,
      stdin: {
        contents: `
      import {Client,httpTransport} from "@cadrega/client";
      import {fileSession} from "./apps/renderer/src/code/fileSession";
      const client = new Client(httpTransport());
      export async function open(cwd,names) {
        await client.request({method:"conversation.create",cwd,provider:"demo",title:"Quit check"});
        const sessions = names.map(name => fileSession(client,cwd,name));
        sessions.forEach(session => session.retain());
        const end = Date.now()+5000;
        while (sessions.some(session=>session.get().loading) && Date.now()<end) await new Promise(done=>setTimeout(done,20));
        if (sessions.some(session=>session.get().text!=="original\\n")) throw Error("Could not read the initial file versions");
        return () => sessions.every(session=>session.edit("editor change\\n"));
      }`,
        resolveDir: source,
      },
      write: false,
      bundle: true,
      platform: "browser",
      format: "iife",
      globalName: "quitFixture",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const env = {
      CADREGA_DATA_DIR: data,
      TMPDIR: temp,
      CADREGA_DEMO: "1",
      CADREGA_LOGIN_SHELL: "0",
      CADREGA_SHELL_SHIELD: "1",
      CADREGA_SHELL_CORE_FILE: coreFile,
      ...(headless || mode === "check" ? { CADREGA_SHELL_CHECK: "1" } : {}),
      CADREGA_USAGE: "0",
      CADREGA_PROVIDER_VERSIONS: "0",
      CADREGA_PULL_REQUESTS: "0",
      ...(process.env.CADREGA_CHECK_AUDIT_DIR ? { CADREGA_CHECK_AUDIT_DIR: process.env.CADREGA_CHECK_AUDIT_DIR } : {}),
    };
    signal.throwIfAborted();
    console.log(`quit-check ${mode}: launch ${new Date().toISOString()}`);
    child = launchShell(
      executable,
      [
        ...(!headless
          ? ["--input", quitInput]
          : ["--headless"]),
        "--",
        "--use-mock-keychain",
        "--remote-debugging-port=0",
      ],
      { env, cwd: area, stdio: ["pipe", "pipe", "pipe"] },
    );
    groups.record(child);
    let unsavedDecisionAt, overlayRenderer;
    let log = "",
      ready = "";
    child.stdout.on("data", (bytes) => {
      ready = (ready + bytes).slice(-4096);
    });
    child.stderr.on("data", (bytes) => {
      log = (log + bytes).slice(-8192);
      overlayRenderer ??= log.match(/surface overlay#\d+ ready, renderer (\d+), context /)?.[1];
      if (unsavedDecisionAt === undefined && log.includes("quit: files without a save acknowledgement:")) unsavedDecisionAt = Date.now();
    });
    exited = new Promise((done, fail) => {
      child.once("error", fail);
      child.once("exit", (code, signal) => done({ code, signal }));
    });
    await waitFor(() => {
      if (child.exitCode !== null || child.signalCode)
        throw Error("The fixture shell exited before its core was ready");
      return (
        (!headless || /shell: surface overlay#\d+ ready/.test(ready)) &&
        existsSync(coreFile) &&
        existsSync(join(data, "DevToolsActivePort"))
      );
    }, "the fixture core and renderer debugger");
    const origin = new URL(readFileSync(coreFile, "utf8").split("\n")[0])
      .origin;
    const port = Number(
      readFileSync(join(data, "DevToolsActivePort"), "utf8").split("\n")[0],
    );
    const page = await waitFor(async () => {
      const targets = await fetch(
        "http://127.0.0.1:" + port + "/json/list", { signal },
      ).then((r) => r.json());
      // Auxiliary windows can have the same URL. The helper marks only its own app
      // surfaces with this immutable preload argument, even after the URL is tidied.
      for (const target of targets) {
        if (target.type !== "page" || !target.url.startsWith(origin + "/"))
          continue;
        const surface = await evaluate(
          target.webSocketDebuggerUrl,
          'new URLSearchParams(window.cadregaDesktop?.shell?.query || "").get("surface")',
        ).catch(() => null);
        if (
          headless || mode === "shell-question"
            ? surface === "overlay"
            : ["composer", "chat", "overlay"].includes(surface)
        )
          return target.webSocketDebuggerUrl;
      }
    }, "the shell-owned editing surface");
    // The app installs its own editor flush handler while its entry module evaluates.
    // Mount the fixture's two real sessions only after that registration is complete.
    await waitFor(
      () =>
        evaluate(
          page,
          'document.readyState === "complete" && !!document.querySelector(`script[type="module"][src]`)',
        ),
      "the app page's entry",
    );
    await evaluate(
      page,
      'import(document.querySelector(`script[type="module"][src]`).src).then(() => true)',
    );
    assert.equal(
      await evaluate(
        page,
        'typeof window.cadregaDesktop?.files?.onFlush === "function" && typeof window.cadregaDesktop.files.setUnsaved === "function"',
      ),
      true,
      "The editing page needs its own preload bridge",
    );
    assert.equal(
      await evaluate(
        page,
        editor.outputFiles[0].text +
          "\nquitFixture.open(" +
          JSON.stringify(project) +
          "," +
          JSON.stringify(names) +
          ").then(edit=>{globalThis.makeQuitEdits=edit;return true})",
      ),
      true,
    );
    if (mode === "shell-question") {
      const id = await waitFor(() => overlayRenderer, "the overlay's webContents ID");
      const title = await evaluate(page, "document.title");
      const label = "Scheda File #" + id + (title ? " · " + title : "");
      answers = await createCheckPromptChannel(data, [{
        prompt: {
          source: "shell", level: "warning", title: "Cadrega non si è chiusa",
          detail: "Modifiche non salvate o senza conferma:\n" + label + " (senza risposta)",
          buttons: [
            { label: "Apri la scheda File", default: false, focus: false, cancel: false },
            { label: "Riprova", default: false, focus: true, cancel: false },
            { label: "Esci senza salvare", default: false, focus: false, cancel: false },
            { label: "Annulla", default: true, focus: false, cancel: true },
          ],
        },
        response: 3,
      }]);
      // Block only the fixture's real File renderer. A synchronous task keeps
      // its flush listener from running while the helper and shell stay live.
      // Its console event is the barrier for starting the first quit.
      const marker = "quit-check: File renderer is withholding its receipt";
      let resumed = false;
      const stall = evaluate(page, `(() => {
        console.debug(${JSON.stringify(marker)});
        const end = performance.now() + 6000;
        while (performance.now() < end) {}
      })()`, (message) => {
        if (message === marker) {
          signal.throwIfAborted();
          writeFileSync(firstQuitFile, "");
        }
      }).then(() => { resumed = true; });
      await Promise.all([stall, waitFor(() => {
        if (child.exitCode !== null || child.signalCode) throw Error("Cancel did not keep the shell open");
        if (resumed) throw Error("The shell did not answer its question while the renderer was stalled");
        return log.includes("shield prompt answer: 3");
      }, "the shell's Cancel response while the renderer is silent", 16_000)]);
      await waitFor(() => evaluate(page, "window.cadregaDesktop.files.sealed() === false"), "the released editor");
    }
    assert.equal(
      await evaluate(page, "globalThis.makeQuitEdits()"),
      true,
      "Both editor buffers changed",
    );
    // Change the disk after the edit: a clean editor is allowed to adopt an external change.
    if (conflict)
      writeFileSync(join(project, "other.txt"), "changed outside Cadrega\n");
    assert.equal(
      readFileSync(join(project, "save.txt"), "utf8"),
      "original\n",
      "The first edit must still be pending when the fixture asks to quit",
    );
    let start = Date.now();
    if (headless) child.kill("SIGTERM");
    else writeFileSync(quitFile, "");
    if (mode === "question") {
      await waitFor(async () => {
        if (child.exitCode !== null || child.signalCode) throw Error("Cancel did not keep the shell open");
        return log.includes("shield prompt answer: 0") &&
          await evaluate(page, "window.cadregaDesktop.files.sealed() === false");
      }, "the Cancel response and release of the editor", 16_000);
      start = Date.now();
      child.kill("SIGTERM");
    }
    const end = await waitFor(() => child.exitCode === null && !child.signalCode ? null : {
      code: child.exitCode, signal: child.signalCode,
    }, "the " + mode + " quit preflight", 16_000);
    assert.deepEqual(end, { code: 0, signal: null });
    if (answers) {
      const evidence = readFileSync(join(data, "prompt-evidence.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
      const native = mode === "shell-question";
      assert.deepEqual(evidence.filter(record => record.prompt).map(record => record.prompt.source), [native ? "shell" : "helper"]);
      assert.deepEqual(evidence.filter(record => record.response !== undefined).map(record => record.response), [native ? 3 : 0]);
      for (const record of evidence) console.log("quit-check prompt", JSON.stringify(record));
    }
    assert.equal(
      readFileSync(join(project, "save.txt"), "utf8"),
      "editor change\n",
      log
        .split("\n")
        .filter((line) => /^(quit:|cadrega: SIG)/.test(line))
        .join("\n"),
    );
    assert.equal(
      readFileSync(join(project, "other.txt"), "utf8"),
      conflict ? "changed outside Cadrega\n" : "editor change\n",
    );
    if (!conflict)
      assert.doesNotMatch(log, /files without a save acknowledgement/);
    else
      assert.match(
        log,
        /files without a save acknowledgement:[^\n]*other\.txt/,
      );
    assert.doesNotMatch(log, /no first reply/);
    if (conflict) {
      assert(unsavedDecisionAt !== undefined, "The shell must log outstanding edits at its decision deadline");
      // Allow one scheduler tick for observation over the child stderr pipe.
      assert(unsavedDecisionAt - start < 16_000, "The flush-only decision exceeded its deadline");
    }
    return Date.now() - start;
  } finally {
    try {
      if (child && child.exitCode === null && !child.signalCode) {
        child.stdin.end();
        let timer;
        try {
          await Promise.race([
            exited,
            new Promise((done) => {
              timer = setTimeout(done, 18_000);
            }),
          ]);
          if (child.exitCode === null && !child.signalCode) {
            if (!await groups.stop()) throw Error("The quit fixture group did not stop");
            await exited;
          }
        } finally {
          clearTimeout(timer);
        }
      }
      if (child) console.log(`quit-check ${mode}: exit observed ${new Date().toISOString()}`);
    } finally {
      try { await answers?.close(); }
      finally {
        for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(name, stop);
        removeHeld(held, "the quit check's private folder");
      }
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [mode = "signal", ...extra] = process.argv.slice(2);
  if (extra.length || !modes.includes(mode)) {
    console.error("Usage: quit-check.mjs [signal|signal-clean|ordinary|check|question|shell-question]. Executable replacement is an owner checklist item.");
    process.exit(79);
  }
  console.log(`Checked quit (${mode}) completed in ${await checkQuitWithEdits(mode)} ms`);
}
