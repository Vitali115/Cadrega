import { createWindow } from "./check-shield";
import { randomUUID } from "node:crypto";
import { session } from "electron";
import { actor } from "./computer";
import { loadPage } from "./powers";
import { closeNetwork, confineAppFrames, withoutPeers } from "./app-frames";

type Step = { click?: string; type?: [string, string]; expect?: { selector: string; text?: string }; wait?: number; reopen?: true };
type Input = { url: string; hosts: string[]; checks: { id: string; steps: Step[] }[] };

const OPEN_MS = 10_000;
const ANSWER_MS = 4000;
const STEP_MS = 5000;
const STEP_POLL_MS = 100;
const RUN_MS = 45_000;
/** What a page does at once after it opens: a failure here is one the person would see. */
const SETTLE_MS = 500;

/** A small host for the page: answers what MCP Apps asks first, and keeps data in memory for the run. */
const HOST = `<!doctype html><meta charset="utf-8"><body><iframe id="f" sandbox="allow-scripts allow-forms" style="width:900px;height:700px;border:0"></iframe><script>
const f = document.getElementById("f");
let data = {};
window.go = (next, fresh) => { if (fresh) data = {}; f.src = next; };
addEventListener("message", (e) => {
  if (e.source !== f.contentWindow) return;
  const m = e.data; if (!m || m.jsonrpc !== "2.0" || m.id === undefined || !m.method) return;
  const answer = (result) => f.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, result }, "*");
  const refuse = (message) => f.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message } }, "*");
  const tool = (result) => answer({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
  if (m.method === "ui/initialize") return answer({ protocolVersion: "2026-01-26", hostInfo: { name: "Cadrega", version: "3" }, hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {}, logging: {} }, hostContext: { theme: "dark", displayMode: "inline", availableDisplayModes: ["inline"] } });
  if (m.method === "ping" || m.method === "ui/update-model-context") return answer({});
  const args = m.params?.arguments ?? {};
  if (m.method === "tools/call" && m.params?.name === "app_data_get") return tool({ key: args.key, value: data[args.key] ?? null });
  if (m.method === "tools/call" && m.params?.name === "app_data_set") { data[args.key] = args.value; return tool({ key: args.key, saved: true }); }
  refuse("Not available while checking.");
});
</script>`;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const HUNG = Symbol("hung");

/**
 * An agent-made page in a hidden window, before anyone relies on it (docs/apps.md): no network but
 * what it declared, a partition of its own that dies with the run, no permissions. What it logs as
 * an error, a page that stops answering, or a check that no longer holds, stops the version.
 */
export async function checkAppPage(input: Input) {
  const partition = `app-check-${randomUUID()}`;
  const scoped = session.fromPartition(partition);
  await closeNetwork(scoped, new URL(input.url).host, input.hosts);
  const window = createWindow({ show: false, width: 960, height: 760, webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const errors: string[] = [];
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  confineAppFrames(window.webContents);
  withoutPeers(window.webContents);
  window.webContents.on("console-message", (details) => {
    if (details.level === "error" && details.frame?.url.includes("/app-views/")) errors.push(details.message.slice(0, 300));
  });
  window.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame && code !== -3) errors.push(`${url.slice(-60)} did not load: ${description}`);
  });
  const results: { id: string; ok: boolean; detail?: string }[] = [];
  const frame = () => window.webContents.mainFrame.frames.find((entry) => entry.url.includes("/app-views/"));
  /** Its answer, or that it gave none: a page stuck in a loop never replies, and this has to go on. */
  const ask = (expression: string) => Promise.race<unknown>([Promise.resolve(frame()?.executeJavaScript(expression)).catch(() => false), wait(ANSWER_MS).then(() => HUNG)]);

  /** The page as a person first sees it, with no data, or as they find it again. False, and an error, when it does not get there. */
  const open = async (keepData = false) => {
    await window.webContents.executeJavaScript(`go("about:blank", ${!keepData})`);
    const leaving = Date.now();
    while (frame() && Date.now() - leaving < OPEN_MS) await wait(STEP_POLL_MS);
    await window.webContents.executeJavaScript(`go(${JSON.stringify(input.url)}, false)`);
    const opening = Date.now();
    let state: unknown = false;
    while (state !== "complete" && state !== HUNG && Date.now() - opening < OPEN_MS) {
      if (frame()) state = await ask("document.readyState");
      if (state !== "complete" && state !== HUNG) await wait(STEP_POLL_MS);
    }
    if (state === "complete") {
      await wait(SETTLE_MS);
      if ((await ask("true")) !== HUNG) return true;
      state = HUNG;
    }
    errors.push(state === HUNG ? "The page stopped answering, perhaps stuck in a loop." : "The page did not open.");
    return false;
  };
  const run = async () => {
    await loadPage(actor(), window.webContents, `data:text/html;charset=utf-8,${encodeURIComponent(HOST)}`, "own");
    if (!(await open())) return;
    for (const [index, check] of input.checks.entries()) {
      // Each check on its own, so none passes or fails because of what the one before left behind.
      if (index && !(await open())) return;
      let detail: string | undefined;
      for (const step of check.steps) {
        if (step.reopen) {
          if (!(await open(true))) return;
          continue;
        }
        const expression = step.click
          ? `(() => { const e = document.querySelector(${JSON.stringify(step.click)}); if (!e) return false; e.click(); return true; })()`
          : step.type
            ? `(() => { const e = document.querySelector(${JSON.stringify(step.type[0])}); if (!e) return false; e.value = ${JSON.stringify(step.type[1])}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`
            : step.expect
              ? `(() => { const e = document.querySelector(${JSON.stringify(step.expect.selector)}); return !!e && ${step.expect.text === undefined ? "true" : `e.textContent.includes(${JSON.stringify(step.expect.text)})`}; })()`
              : undefined;
        if (!expression) {
          await wait(Math.min(step.wait ?? 0, 3000));
          continue;
        }
        const started = Date.now();
        let answer: unknown = false;
        while (answer !== true && answer !== HUNG && Date.now() - started < STEP_MS) {
          answer = await ask(expression);
          if (answer !== true && answer !== HUNG) await wait(STEP_POLL_MS);
        }
        if (answer === HUNG) detail = "The page stopped answering, perhaps stuck in a loop.";
        else if (answer !== true) detail = `It stopped at ${JSON.stringify(step).slice(0, 160)}.`;
        if (detail) break;
      }
      results.push(detail ? { id: check.id, ok: false, detail } : { id: check.id, ok: true });
    }
    // An error a step's click caused is logged a moment later.
    await wait(150);
  };
  try {
    const finished = await Promise.race([run().then(() => true), wait(RUN_MS).then(() => false)]);
    if (!finished) errors.push("Trying the page took too long.");
    return { errors, checks: results };
  } finally {
    window.destroy();
    await scoped.clearStorageData().catch(() => {});
  }
}
