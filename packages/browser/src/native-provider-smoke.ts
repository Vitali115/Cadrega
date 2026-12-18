import { own } from "../../shared/src/processes";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { connectBrowserProcess } from "../../../apps/desktop/browser-process";
import type { BrowserHost } from "../../../apps/desktop/browser-host";

/** Real providers, real core IPC, synthetic local pages, isolated workspace. */
export async function smokeBrowserProviders(
  host: BrowserHost,
  directory: string,
  fixture: string,
) {
  const cwd = join(directory, "provider-workspace");
  await mkdir(cwd, { recursive: true });
  const core = own("smoke").fork(resolve("dist/core/core.mjs"), [], {
    execPath: process.execPath,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      CADREGA_DESKTOP_BROWSER: "1",
      CADREGA_DATA_DIR: join(directory, "provider-core"),
      CADREGA_WORKSPACE: cwd,
      CADREGA_PORT: "0",
      CADREGA_DEMO: "0",
    },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let errors = "";
  core.stderr!.on("data", (chunk) => {
    errors = (errors + chunk).slice(-4000);
  });
  connectBrowserProcess(core, () => host);
  const ready: any = await new Promise((resolve, reject) => {
    core.on("message", (message: any) => {
      if (message.type === "ready") resolve(message);
    });
    core.once("exit", () => reject(new Error("Core exited: " + errors)));
  });
  const rpc = async (command: unknown) => {
    const response = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ready.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data.result;
  };
  const report = [];
  console.log("PROVIDERS CORE READY");
  try {
    const conversation = await rpc({
      method: "conversation.create",
      provider: "codex",
      cwd,
    });
    // One provider alone on request (CADREGA_BROWSER_PROVIDER=meta, grok or mistral), else the three.
    const only = process.env.CADREGA_BROWSER_PROVIDER;
    const providers = only === "meta" ? ["meta"] as const : only === "grok" ? ["grok"] as const : only === "mistral" ? ["mistral"] as const : ["codex", "claude", "grok"] as const;
    for (const [index, provider] of providers.entries()) {
      await rpc({
        method: "conversation.configure",
        conversationId: conversation.id,
        provider,
      });
      const text =
        index === 0
          ? `This is a browser integration test on a LOCAL SYNTHETIC page. Use ONLY the cadrega_browser MCP browser tool; do not use shell, files, other tools or external sites. Open a new tab at ${fixture}. Take a snapshot. Type CODEX_SHARED_BROWSER into the Unsaved draft textbox. Take a fresh snapshot, then click Local click exactly once. Capture a screenshot of the page as evidence. Reply DONE. Do not close the browser tab.`
          : `This is the second half of a LOCAL SYNTHETIC browser integration test. Use ONLY the cadrega_browser MCP browser tool; do not use shell, files, other tools or external sites. Use tabs to find the existing fixture tab (do NOT navigate or open a new tab). Take a screenshot and confirm the existing draft says CODEX_SHARED_BROWSER. Take a snapshot and click Local click exactly once. Capture a final screenshot. Reply DONE and the draft you saw. Leave the tab open.`;
      console.log("PROVIDER START " + provider);
      const started = Date.now();
      const { runId } = await rpc({
        method: "run.start",
        conversationId: conversation.id,
        text,
      });
      let complete = false;
      for (let i = 0; i < 360; i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const boot = await rpc({ method: "bootstrap" });
        for (const approval of boot.approvals) {
          // Only the local browser MCP operation requested by this test is approved.
          const allow = /cadrega_browser/.test(
            approval.title + " " + approval.detail,
          );
          await rpc({ method: "approval.resolve", id: approval.id, allow, ...(approval.options ? {optionId: approval.options.find((o: any) => o.allow === allow && o.scope === "once")?.id} : {}) });
        }
        const current = boot.conversations.find(
          (c: any) => c.id === conversation.id,
        );
        if (!current.runId) {
          if (current.state !== "completed") {
            const failed = await rpc({
              method: "timeline.page",
              conversationId: conversation.id,
              limit: 100,
            });
            throw new Error(
              `${provider}: ${current.state}: ${JSON.stringify(failed.items.filter((i: any) => i.runId === runId && i.kind === "notice").map((i: any) => i.text))}`,
            );
          }
          complete = true;
          break;
        }
      }
      if (!complete) {
        await rpc({ method: "run.cancel", conversationId: conversation.id });
        throw new Error(provider + " browser test timed out");
      }
      const page = await rpc({
        method: "timeline.page",
        conversationId: conversation.id,
        limit: 100,
      });
      const items = page.items.filter((item: any) => item.runId === runId);
      const tools = items.filter((item: any) => item.kind === "tool");
      assert.ok(
        tools.some((item: any) =>
          /browser/i.test(item.title + JSON.stringify(item.activity)),
        ),
        `${provider} did not call browser: ${JSON.stringify(items.map((i: any) => ({ title: i.title, text: i.text?.slice(0, 1500) })))}`,
      );
      const tab = host
        .state()
        .tabs.find((t) => t.conversationId === conversation.id);
      assert.ok(
        tab,
        `${provider} did not create/use a browser tab: ${JSON.stringify(items.map((i: any) => ({ kind: i.kind, title: i.title, text: i.text?.slice(0, 3000) })))}`,
      );
      assert.ok(
        (host as any).tabs.get(tab.id).evidence,
        `${provider} did not save screenshot evidence`,
      );
      for (const failed of tools.filter((t: any) => t.status !== "completed")) {
        console.log("FAILED BROWSER CALL", JSON.stringify(failed));
        console.log(
          "FAILED CALL HISTORY",
          JSON.stringify(
            await rpc({
              method: "history",
              conversationId: conversation.id,
              action: "show",
              itemId: failed.id,
            }),
          ).slice(0, 12000),
        );
      }
      assert.ok(
        tools.every((t: any) => t.status === "completed"),
        `${provider} had a failed browser call`,
      );
      const wc = (host as any).tabs.get(tab.id).view.webContents;
      assert.equal(
        await wc.executeJavaScript("document.querySelector('#draft').value"),
        "CODEX_SHARED_BROWSER",
      );
      assert.equal(
        await wc.executeJavaScript("window.fixtureState.clicks"),
        index + 1,
      );
      assert.equal(host.diagnostics.runs, 0);
      assert.equal(host.diagnostics.debuggers, 0);
      report.push({
        provider,
        ms: Date.now() - started,
        toolCalls: tools.length,
        cleanup: host.diagnostics,
        draftPreserved: true,
        clicks: index + 1,
      });
      console.log("PROVIDER PASS " + provider);
    }
    return report;
  } finally {
    core.kill("SIGTERM");
    const force = setTimeout(() => core.kill("SIGKILL"), 10000);
    await new Promise<void>((resolve) => core.once("exit", () => resolve()));
    clearTimeout(force);
  }
}
