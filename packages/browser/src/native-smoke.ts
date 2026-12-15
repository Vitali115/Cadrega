import { requireElectronEntry } from "../../../scripts/electron-entry.cjs";
requireElectronEntry();
import { app, BrowserWindow, dialog, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { stat, readFile, copyFile } from "node:fs/promises";
import { BrowserVault } from "../../../apps/desktop/browser-vault";
import { smokeBrowserProviders } from "./native-provider-smoke";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BrowserHost } from "../../../apps/desktop/browser-host";
import { WindowHost } from "../../../apps/desktop/app-host";
import type { BrowserAction } from "../../contracts/src/browser";

app.setPath("userData", process.env.CADREGA_BROWSER_SMOKE_DATA!);
app.setName("Cadrega browser verification");
app.on("window-all-closed", () => {});
const waitFor = async (fn: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("Condition timed out");
};
void app
  .whenReady()
  .then(async () => {
    const window = new BrowserWindow({
      width: 1440,
      height: 1000,
      show: true,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    window.on("closed", () => console.log("ROOT WINDOW CLOSED"));
    await window.loadURL("data:text/html,<h1>Browser verification</h1>");
    const host = new BrowserHost(new WindowHost(window), app.getPath("userData"));
    host.installIpc();
    const owner = {
      conversationId: randomUUID(),
      cwd: process.cwd(),
      runId: randomUUID(),
    };
    const clients: Client[] = [];
    const checks: string[] = [];
    const mark = (name: string) => console.log("CHECK " + name);
    const contents = (id: string): WebContents =>
      (host as any).tabs.get(id).view.webContents;
    const bind = async () => {
      const access = await host.bind(owner);
      const client = new Client({ name: "native-test", version: "1" });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(access.url), {
          requestInit: { headers: { Authorization: `Bearer ${access.token}` } },
        }),
      );
      await client.listTools();
      return async (action: BrowserAction): Promise<any> => {
        const result = await client.callTool({
          name: "browser",
          arguments: action,
        });
        const content = result.content as { type: string; text?: string }[];
        if (result.isError) throw new Error(content[0]?.text);
        return JSON.parse(content.find((c) => c.type === "text")!.text!);
      };
    };
    try {
      mark("bind");
      let call = await bind();
      const { tab } = await call({
        action: "open",
        url: process.env.CADREGA_BROWSER_FIXTURE,
        newTab: true,
      });
      // The agent knows its pages as t1, t2…; host APIs take the page's own ID.
      assert.equal(tab.id, "t1");
      assert.ok(!("conversationId" in tab));
      const id = host.state().tabs.find((t) => t.conversationId === owner.conversationId)!.id;
      const wc = contents(id);
      host.setSurface({
        tabId: id,
        bounds: { x: 0, y: 72, width: 1280, height: 800 },
      });
      const snapshot = () => call({ action: "snapshot", tabId: id });
      const ref = (s: any, name: string) => {
        const line = s.page
          .split("\n")
          .find(
            (line: string) =>
              line.includes(` ${JSON.stringify(name)}`) &&
              /^\[e\d+\] (button|textbox|link|combobox)/.test(line),
          );
        assert.ok(line, `Missing ${name}: ${s.page}`);
        return line.match(/^\[(e\d+)\]/)[1];
      };
      mark("snapshot/type");
      let s = await snapshot();
      await call({
        action: "type",
        tabId: id,
        observation: s.observation,
        ref: ref(s, "Unsaved draft"),
        text: "Draft stays in the same page",
      });
      assert.equal(
        await wc.executeJavaScript("document.querySelector('#draft').value"),
        "Draft stays in the same page",
      );
      mark("click");
      s = await snapshot();
      await call({
        action: "click",
        tabId: id,
        observation: s.observation,
        ref: ref(s, "Local click"),
      });
      await waitFor(
        async () =>
          (await wc.executeJavaScript("window.fixtureState.clicks")) === 1,
      );
      // A ref names its element for the whole document: the same one acts
      // again without a new snapshot. Coordinates need the latest observation,
      // which the click has spent.
      await call({ action: "click", tabId: id, ref: ref(s, "Local click") });
      await waitFor(
        async () =>
          (await wc.executeJavaScript("window.fixtureState.clicks")) === 2,
      );
      await assert.rejects(
        call({ action: "click", tabId: id, observation: s.observation, x: 10, y: 10 }),
        /StaleObservation/,
      );
      checks.push(
        "real MCP snapshot, DOM refs that last the document, typing, click and stale coordinates rejection",
      );
      mark("surface");
      const nonce = await wc.executeJavaScript("window.fixtureState.nonce");
      await call({
        action: "resize",
        tabId: id,
        viewport: { mode: "fixed", width: 1280, height: 800 },
      });
      assert.equal(await wc.executeJavaScript("innerWidth"), 1280);
      // Shown in a panel smaller than the viewport, hidden behind an app menu, then
      // parked: one page. The clicks that follow land on a page shrunk to fit.
      const bounds = { x: 0, y: 56, width: 1000, height: 704 };
      host.setSurface({ tabId: id, bounds });
      host.setSurface({ tabId: id, bounds, occluded: true });
      host.setSurface({ tabId: null, bounds: null });
      assert.equal(contents(id).id, wc.id);
      assert.equal(
        await wc.executeJavaScript("window.fixtureState.nonce"),
        nonce,
      );
      assert.equal(await wc.executeJavaScript("innerWidth"), 1280);
      assert.equal(
        await wc.executeJavaScript("document.querySelector('#draft').value"),
        "Draft stays in the same page",
      );
      checks.push(
        "same WebContents/JS/form across shown, covered and parked with fixed 1280px viewport; clicks land on the shrunk page",
      );
      mark("screenshot");
      const shot = await call({ action: "screenshot", tabId: id });
      assert.ok((await stat(shot.path)).size > 1000);
      assert.ok(shot.observation);
      assert.deepEqual(shot.imageSize, shot.viewport);
      await copyFile(
        shot.path,
        join(process.cwd(), ".test-data/reports/browser-native.png"),
      );
      checks.push(
        "screenshot PNG delivered as MCP image and saved as evidence",
      );
      mark("popups");
      for (const label of ["Open URL popup", "Open blank then navigate"]) {
        s = await snapshot();
        await call({
          action: "click",
          tabId: id,
          observation: s.observation,
          ref: ref(s, label),
        });
        await waitFor(() => host.state().tabs.length === 2);
        const child = host.state().tabs.find((t) => t.id !== id)!;
        await waitFor(() => contents(child.id).getURL().includes("/popup?"));
        await waitFor(() => !contents(child.id).isLoading());
        const childSnapshot = await call({
          action: "snapshot",
          tabId: child.id,
        });
        await call({
          action: "click",
          tabId: child.id,
          observation: childSnapshot.observation,
          ref: ref(childSnapshot, "Return to opener"),
        });
        await waitFor(
          async () =>
            (await wc.executeJavaScript(
              "document.querySelector('#popup-result').textContent",
            )) === "returned",
        );
        await waitFor(() => host.state().tabs.length === 1);
      }
      checks.push(
        "URL and about:blank popups preserve opener, postMessage and window.close",
      );
      mark("dialogs");
      s = await snapshot();
      await call({
        action: "click",
        tabId: id,
        observation: s.observation,
        ref: ref(s, "Confirm"),
      });
      await call({ action: "dialog", tabId: id, accept: false });
      await waitFor(
        async () =>
          (await wc.executeJavaScript(
            "document.querySelector('#dialog-result').textContent",
          )) === '{"confirm":false}',
      );
      checks.push(
        "agent explicitly answers a page confirmation without a native modal deadlock",
      );
      mark("ownership");
      const other = { ...owner, conversationId: randomUUID() };
      await assert.rejects(
        host.action(
          other,
          { action: "snapshot", tabId: id },
          AbortSignal.timeout(1000),
        ),
        /another conversation/,
      );
      checks.push("cross-conversation tab access rejected");
      mark("handoffs");
      for (let i = 0; i < 4; i++) {
        await host.release(owner.runId);
        assert.equal(host.diagnostics.runs, 0);
        assert.equal(host.diagnostics.debuggers, 0);
        owner.runId = randomUUID();
        call = await bind();
        host.setSurface({ tabId: null, bounds: null });
        const hiddenShot = await call({ action: "screenshot", tabId: id });
        assert.deepEqual(hiddenShot.imageSize, hiddenShot.viewport);
        const after = await snapshot();
        assert.ok(after.page.includes("Shared-page continuity"));
        assert.equal(
          await wc.executeJavaScript("window.fixtureState.nonce"),
          nonce,
        );
      }
      await host.release(owner.runId);
      checks.push(
        "4 run handoffs keep the page and leave zero agent leases/debuggers",
      );
      mark("passwords");
      const vault = new BrowserVault(join(app.getPath("userData"), "browser"));
      assert.ok(
        vault.available,
        "OS password encryption unavailable on this verification host",
      );
      await host.action(
        owner,
        {
          action: "navigate",
          tabId: id,
          url: process.env.CADREGA_BROWSER_FIXTURE! + "login",
        },
        AbortSignal.timeout(10000),
      );
      const password = "synthetic-" + randomUUID();
      await wc.executeJavaScript(
        `document.querySelector('input[type=text]').value='fixture@example.test';document.querySelector('input[type=password]').value=${JSON.stringify(password)}`,
      );
      const originalDialog = dialog.showMessageBox;
      try {
        // Only the synthetic test confirmation is accepted; no user credential or site is involved.
        dialog.showMessageBox = (async () => ({
          response: 1,
          checkboxChecked: false,
        })) as typeof dialog.showMessageBox;
        await (host as any).password(
          (host as any).tabs.get(id),
          "savePassword",
        );
      } finally {
        dialog.showMessageBox = originalDialog;
      }
      assert.ok(
        !(
          await readFile(
            join(app.getPath("userData"), "browser", "passwords.json"),
            "utf8",
          )
        ).includes(password),
      );
      await wc.executeJavaScript(
        "document.querySelector('input[type=password]').value=''",
      );
      await (host as any).password((host as any).tabs.get(id), "fillPassword");
      assert.equal(
        await wc.executeJavaScript(
          "document.querySelector('input[type=password]').value",
        ),
        password,
      );
      owner.runId = randomUUID();
      call = await bind();
      assert.ok(!(await snapshot()).page.includes(password));
      await host.release(owner.runId);
      await wc.session.cookies.set({
        url: process.env.CADREGA_BROWSER_FIXTURE!,
        name: "cadrega_fixture",
        value: "login",
        expirationDate: Date.now() / 1000 + 3600,
      });
      await wc.session.cookies.flushStore();
      await host.action(
        owner,
        { action: "close", tabId: id },
        AbortSignal.timeout(10000),
      );
      await waitFor(() => wc.isDestroyed());
      assert.ok(
        !window.isDestroyed(),
        "Closing a browser tab must not close the app",
      );
      const reopened = (await host.action(
        owner,
        {
          action: "open",
          newTab: true,
          url: process.env.CADREGA_BROWSER_FIXTURE!,
        },
        AbortSignal.timeout(10000),
      )) as any;
      assert.ok(
        (
          await contents(reopened.tab.id).session.cookies.get({
            name: "cadrega_fixture",
          })
        ).length === 1,
      );
      checks.push(
        "OS-encrypted password roundtrip, no plaintext in file/snapshot, login cookie retained after closing tab",
      );
      mark("standalone/link");
      const standalone = { conversationId: randomUUID(), cwd: "" };
      const linked = { conversationId: randomUUID(), cwd: "" };
      const unbound = (await host.action(
        standalone,
        {
          action: "open",
          newTab: true,
          url: process.env.CADREGA_BROWSER_FIXTURE,
        },
        AbortSignal.timeout(10000),
      )) as { tab: { id: string } };
      const samePage = contents(unbound.tab.id);
      const standaloneNonce = await samePage.executeJavaScript(
        "window.fixtureState.nonce",
      );
      await host.assign(unbound.tab.id, linked);
      assert.equal(contents(unbound.tab.id).id, samePage.id);
      assert.equal(
        await samePage.executeJavaScript("window.fixtureState.nonce"),
        standaloneNonce,
      );
      await assert.rejects(
        host.action(
          standalone,
          { action: "snapshot", tabId: unbound.tab.id },
          AbortSignal.timeout(1000),
        ),
        /another conversation/,
      );
      assert.ok(
        (
          (await host.action(
            linked,
            { action: "snapshot", tabId: unbound.tab.id },
            AbortSignal.timeout(1000),
          )) as any
        ).page.includes("Shared-page continuity"),
      );
      await host.action(
        linked,
        { action: "close", tabId: unbound.tab.id },
        AbortSignal.timeout(1000),
      );
      checks.push(
        "standalone page opens without a chat and links to a conversation without reload; previous owner loses access",
      );
      const providers =
        process.env.CADREGA_NATIVE_SMOKE === "1"
          ? await smokeBrowserProviders(
              host,
              app.getPath("userData"),
              process.env.CADREGA_BROWSER_FIXTURE!,
            )
          : undefined;
      await host.close();
      assert.deepEqual(host.diagnostics, {
        tabs: 0,
        runs: 0,
        debuggers: 0,
      });
      console.log(
        JSON.stringify(
          { ok: true, electron: process.versions.electron, checks, providers },
          null,
          2,
        ),
      );
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      for (const client of clients) await client.close();
      await host.close();
      window.destroy();
      app.exit(process.exitCode === 1 ? 1 : 0);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
