import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, dumpDom, headless } from "../test/headless-chromium";

// Real React and document events in the repository's isolated headless test shell.
// All RPC results come from this fixture and it never starts Cadrega or a service.
const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Cell, Client } from "@cadrega/client";
import { CreateBotDialog } from "./apps/renderer/src/bots/CreateBotDialog";
import { RemoteBotPanel } from "./apps/renderer/src/bots/RemoteBotPanel";
import { TabSurface } from "./apps/renderer/src/surfaces/TabSurface";
import { useArming } from "./apps/renderer/src/surfaces/arming";
import { loadVisitAttempt } from "./apps/renderer/src/bots/botCreateAttempt";

window.cadregaDesktop = { inWindow: true, computer: "Mac mini" };
const $ = (selector) => document.querySelector(selector);
const after = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const pin = "M".repeat(43);
const other = "S".repeat(43);
const choices = [
  { computer: pin, name: "Mac mini", available: true },
  { computer: other, name: "Studio", available: true },
];
const botHomes = { visit: 42, on: pin, choices, draft: { name: "Ada", shape: "star", color: "cyan" } };
const catalog = {
  models: [{ provider: "codex", model: "synthetic", label: "Synthetic", effort: "medium",
    efforts: ["medium"], isDefault: true, fast: false }],
  errors: {},
};
const original = {
  id: "bot-mini-1", cwd: "/synthetic/ada", title: "Ada", provider: "codex",
  model: "synthetic", effort: "medium", fast: false, state: "idle", runId: null,
  updatedAt: 1, botRevision: 3, bot: { name: "Ada", description: "Old", shape: "star", color: "cyan" },
};
const current = {
  botRevision: 5, profile: { ...original.bot, name: "From owner" },
  selection: { provider: "codex", model: "synthetic", effort: "medium", fast: false },
};
const fixture = (answer, refresh = async () => {}, readCatalog = () => Promise.resolve(catalog)) => {
  const sent = [];
  let catalogReads = 0;
  const client = new Client({
    request: (cmd) => {
      if (cmd.method === "models.list") {
        catalogReads++;
        return readCatalog();
      }
      if (cmd.method === "loadout.get") return Promise.resolve(null);
      // bot-remoto (REVISION 2): the panel's «Lavori affidati» reads the Bot's jobs; none here.
      if (cmd.method === "delegation.list") return Promise.resolve({ revision: 0, rows: [] });
      sent.push(cmd);
      return answer(cmd);
    },
    subscribe: () => () => {},
  });
  client.connected.set(true);
  client.conversations.set([original]);
  if (refresh) client.refresh = refresh;
  return { client, sent, catalogReads: () => catalogReads };
};
const createButton = "[data-bot-create-submit]";
const retryButton = "[data-bot-create-retry]";
const createForm = "[data-bot-create]";
const saveButton = "[data-bot-panel-save]";
const createState = () => $(createForm).dataset.botCreateState;
const panelState = () => $("[data-bot-panel]").dataset.botPanelState;
const panelFields = () => ({
  name: $('[data-bot-panel] [data-bot-field="name"]').value,
  revision: Number($("[data-bot-panel]").dataset.botPanelRevision),
  state: panelState(),
});
const name = (value) => {
  const input = $('[data-bot-panel] [data-bot-field="name"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const mount = (element) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  flushSync(() => root.render(element));
  return { render: (next) => flushSync(() => root.render(next)), close: () => { root.unmount(); host.remove(); } };
};
function Form({ client, onSelectHome, onClose = () => {}, homes = botHomes, visit = homes.visit }) {
  useArming(true);
  return <CreateBotDialog client={client} computerName="Mac mini" currentHome={pin}
    botHomes={{ ...homes, visit }} remote onClose={onClose} onCreated={() => {}}
    onSelectHome={onSelectHome} />;
}
function Panel({ client, shown = true, conversation = original }) {
  useArming(shown);
  return <RemoteBotPanel client={client} conversation={conversation} computerName="Mac mini" />;
}
const seen = {};
(async () => {
  try {
    if (document.documentElement.dataset.mode === "reload") {
      const { client, sent } = fixture(() => Promise.reject(Object.assign(new Error("lost"), { status: 502 })));
      mount(<Form client={client} onSelectHome={() => {}} />);
      window.reloadProbe = () => ({
        state: createState(),
        armed: !!$("[data-bot-create] [data-armed]"),
        warning: $("[data-bot-create-unknown]")?.textContent ?? "",
        sent,
      });
      return;
    }
    {
      const { client, sent } = fixture(() => new Promise(() => {}));
      const switches = [];
      const form = mount(<Form client={client} onSelectHome={(computer) => switches.push(computer)} />);
      $(createForm).requestSubmit();
      $(createButton).click();
      seen.earlyCreate = sent.length;
      await after(500);
      // The native submit used by Enter, followed by a button activation in the same event turn.
      $(createForm).requestSubmit();
      $(createButton).click();
      $('[data-bot-home="' + other + '"]').click();
      seen.double = { count: sent.length, distinct: new Set(sent.map((call) => call.createId)).size };
      seen.switchedWhileSubmitting = switches.length;
      form.close();
      sessionStorage.clear();
    }
    {
      const lost = Object.assign(new Error("lost"), { status: 502 });
      const { client, sent } = fixture(() => sent.length === 1 ? Promise.reject(lost) : Promise.resolve({ id: "made" }));
      const form = mount(<Form client={client} onSelectHome={() => {}} />);
      await after(500);
      $(createButton).click();
      await after();
      seen.unknown = createState();
      seen.fieldsLocked = $("[data-bot-field=name]").disabled;
      client.connected.set(false);
      await after();
      client.connected.set(true);
      await after(500);
      seen.afterReconnect = sent.length;
      form.close();
      const reloaded = mount(<Form client={client} onSelectHome={() => {}} />);
      seen.reloaded = createState();
      $(retryButton).click();
      seen.earlyRetry = sent.length;
      await after(500);
      $(retryButton).click();
      await after();
      seen.retrySame = JSON.stringify(sent[0]) === JSON.stringify(sent[1]);
      seen.reloadedAfterSuccess = loadVisitAttempt(42, pin, "Mac mini") !== null;
      reloaded.close();
      sessionStorage.clear();
    }
    {
      const lost = Object.assign(new Error("lost"), { status: 502 });
      const { client, sent } = fixture(() => Promise.reject(lost));
      const switches = [];
      const form = mount(<Form client={client} onSelectHome={(computer, draft) => switches.push({ computer, draft })} />);
      await after(500);
      $(createButton).click();
      await after();
      // A handoff request is asynchronous: the shell has not confirmed that this visit closed.
      $('[data-bot-home="' + other + '"]').click();
      seen.switchUnknown = {
        visible: createState(),
        persisted: loadVisitAttempt(42, pin, "Mac mini")?.createId ?? null,
        sent: sent[0]?.createId ?? null,
        switches: switches.length,
      };
      form.close();
      sessionStorage.clear();
    }
    {
      const stale = Object.assign(new Error("stale"), { code: "stale", current });
      const { client, sent } = fixture(() => Promise.reject(stale), async () => { throw new Error("no refresh"); });
      const panel = mount(<Panel client={client} />);
      name("My edit");
      await after();
      $(saveButton).click();
      seen.earlySave = sent.length;
      panel.render(<Panel client={client} conversation={{ ...original, botRevision: 4, bot: { ...original.bot, name: "Pushed" } }} />);
      await after(500);
      $(saveButton).click();
      await after();
      seen.pushedWhileDirty = { expectedRevision: sent[0]?.expectedRevision, patch: sent[0]?.patch, state: panelState() };
      $("[data-bot-panel-reload]").click();
      await after();
      seen.conflictReload = panelFields();
      panel.close();
    }
    {
      const { client } = fixture(() => Promise.resolve({
        ...original, botRevision: 4, bot: { ...original.bot, name: "Saved draft" },
      }), () => new Promise(() => {}));
      const panel = mount(<Panel client={client} />);
      name("Saved draft");
      await after(500);
      $(saveButton).click();
      await after();
      seen.afterSave = panelFields();
      panel.close();
    }
    {
      const { client } = fixture(
        () => Promise.reject(Object.assign(new Error("lost"), { status: 504 })),
        async () => { throw new Error("reread failed"); },
      );
      const panel = mount(<Panel client={client} />);
      name("Draft after timeout");
      await after(500);
      $(saveButton).click();
      await after();
      seen.beforeFailedRead = panelFields();
      $("[data-bot-panel-reload]").click();
      await after();
      seen.afterFailedRead = panelFields();
      panel.close();
    }
    {
      const { client, sent } = fixture(() => new Promise(() => {}));
      const context = new Cell({ sight: "shown", visible: true });
      window.botPageVerification = { client, context };
      const panel = mount(<TabSurface tabId="bot" conversationId={original.id} />);
      // bot-remoto (rule 2): the page draws the panel as a Bot of this Mac has it; its name opens
      // the settings page (the remote editor) at its field, where the same draft and Save are.
      seen.panelName = $("[data-bot-panel-name]")?.textContent ?? null;
      $("[data-bot-panel-name]").click();
      await after();
      seen.focusedField = document.activeElement?.dataset?.botField ?? null;
      name("Kept while away");
      await after(500);
      context.set({ sight: "away", visible: false });
      await after();
      seen.sight = $("[data-bot-surface-sight]").dataset.botSurfaceSight;
      seen.awayName = panelFields().name;
      $(saveButton).click();
      seen.savedWhileAway = sent.length;
      client.conversations.set([{ ...original, botRevision: 4, bot: { ...original.bot, name: "Owner new" } }]);
      context.set({ sight: "shown", visible: true });
      await after(40);
      $(saveButton).click();
      seen.beforeResettle = sent.length;
      seen.onReturn = panelFields();
      await after(500);
      $(saveButton).click();
      seen.afterResettle = sent.map((call) => ({ revision: call.expectedRevision, patch: call.patch }));
      panel.close();
    }
    {
      const model = Object.assign(new Error("model removed"), { code: "model", current: { providers: ["codex"] } });
      const { client, catalogReads } = fixture(() => Promise.reject(model));
      const form = mount(<Form client={client} onSelectHome={() => {}} />);
      await after(500);
      $(createButton).click();
      await after();
      seen.modelRefusal = { state: createState(), reads: catalogReads() };
      form.close();
      sessionStorage.clear();
    }
    {
      const { client, sent } = fixture(() => new Promise(() => {}), undefined, () => new Promise(() => {}));
      const form = mount(<Form client={client} onSelectHome={() => {}} />);
      await after(500);
      $(createButton).click();
      seen.beforeCatalog = sent.map((call) => call.selection);
      form.close();
      sessionStorage.clear();
    }
    {
      const lost = Object.assign(new Error("lost"), { status: 504 });
      const { client, sent } = fixture((call) => Promise.reject(call.method === "bootstrap" ? new Error("offline") : lost), null);
      const panel = mount(<Panel client={client} />);
      name("Draft during outage");
      await after(500);
      $(saveButton).click();
      await after();
      $("[data-bot-panel-reload]").click();
      await after();
      seen.realFailedRefresh = {
        ...panelFields(),
        connected: client.connected.get(),
        requests: sent.map((call) => call.method),
      };
      panel.close();
    }
    {
      let finish;
      const reread = new Promise((resolve) => { finish = resolve; });
      const lost = Object.assign(new Error("lost"), { status: 504 });
      const { client, sent } = fixture((call) => call.method === "bootstrap" ? reread : Promise.reject(lost), null);
      const panel = mount(<Panel client={client} />);
      name("Before read");
      await after(500);
      $(saveButton).click();
      await after();
      $("[data-bot-panel-reload]").click();
      name("Typed after starting reread");
      await after();
      seen.duringRead = panelFields().name;
      finish({ conversations: [{ ...original, botRevision: 4, bot: { ...original.bot, name: "On owner" } }], approvals: [] });
      await after();
      seen.lateRefresh = { ...panelFields(), requests: sent.map((call) => call.method) };
      panel.close();
    }
    {
      const { client, sent, catalogReads } = fixture(() => Promise.resolve({ id: "unexpected" }), undefined,
        () => Promise.reject(new Error("no catalogue")));
      client.connected.set(false);
      const homes = {
        ...botHomes,
        choices: [
          { computer: null, name: "Questo Mac", available: true },
          { ...choices[0], available: false, reason: "Non raggiungibile" },
        ],
      };
      const switches = [];
      let closed = 0;
      const form = mount(<Form client={client} homes={homes} onSelectHome={(computer) => switches.push(computer)} onClose={() => closed++} />);
      await after();
      const tryExits = () => {
        $('[data-bot-home="here"]').click();
        $("[data-bot-create-close]").click();
      };
      tryExits();
      seen.offlineExits = { disabled: $(createButton).disabled, closed, switches: switches.length };
      client.connected.set(true);
      form.render(<Form client={client} homes={{ ...homes, choices: [homes.choices[0], choices[0]] }}
        onSelectHome={(computer) => switches.push(computer)} onClose={() => closed++} />);
      await after();
      $("[data-bot-create-catalog-notice] button").click();
      await after();
      tryExits();
      seen.failedCatalogExits = {
        disabled: $(createButton).disabled, closed, switches, reads: catalogReads(), sent: sent.length,
      };
      form.close();
    }
    {
      window.cadregaDesktop = { inWindow: false, computer: null };
      const { client } = fixture(() => Promise.resolve({ id: "local" }));
      const local = { visit: 43, on: null, choices: [{ computer: null, name: "Questo Mac", available: true }] };
      const form = mount(<CreateBotDialog client={client} botHomes={local} currentHome={null}
        onClose={() => {}} onCreated={() => {}} onSelectHome={() => {}} />);
      seen.local = {
        home: $('[data-bot-home="here"]').textContent,
        description: !!$('[data-bot-field="description"]'),
      };
      form.close();
    }
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  $("#result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

// Keep the real TabSurface dispatch, sight logic, DOM, child and arming. Its helper
// connection and the unrelated tab renderers are the only seams in this bundle.
const tabFixtureModules: Record<string, string> = {
  "./hooks": `
    import { useSyncExternalStore } from "react";
    export const useSurfaceClient = () => window.botPageVerification.client;
    export const useSurfaceContext = () => {
      const cell = window.botPageVerification.context;
      return useSyncExternalStore((f) => cell.subscribe(f), () => cell.get());
    };
    export const scopeWorkspace = () => Promise.resolve();
    export const selectChat = () => {};
    export const useFollowedChat = () => {};
    export const useHomeReport = () => {};
    export const useOccludedReport = () => {};
    export const useScrollerReport = () => {};
    export const useShellShortcuts = () => {};
    export const useSurfaceLook = () => {};
  `,
  "../code/CodePoolProvider": "export const CodePoolProvider = ({children}) => children;",
  "../WorkspacePanel": "export const TabBody = () => null;",
  "../code/fileSession": "export const flushFileSessions = async () => {};",
  "./viewerInOverlay": "export const useViewerInOverlay = () => {};",
  "../widgets/overlay": "export const useWidgetViewerInOverlay = () => {};",
  "../media/MediaTab": "export const ComputerMediaGrid = () => null;",
  "../AgentsView": "export const ComputerAgentsView = () => null;",
  "./computerPage": "export const RemoteTabPage = () => null, useFollowedLanes = () => {}, useWindowLook = () => {};",
  "./BrowserViewer": "export const COMPUTER_BROWSER_VIEW = /^browser\\/(.+)$/, ComputerBrowserSurface = () => null;",
};

async function makeFixturePage(dir: string, mode = "observations") {
  const bundle = await build({
    stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty" },
    alias: {
      react: join(process.cwd(), "node_modules/react"),
      "react-dom": join(process.cwd(), "node_modules/react-dom"),
      "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
      "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
    },
    plugins: [{
      name: "bot-tab-fixture",
      setup(plugin) {
        plugin.onResolve({ filter: /^\./ }, (args) => {
          if (args.importer.endsWith("/surfaces/TabSurface.tsx") && Object.hasOwn(tabFixtureModules, args.path))
            return { namespace: "bot-tab-fixture", path: args.path };
        });
        plugin.onLoad({ filter: /.*/, namespace: "bot-tab-fixture" }, ({ path }) => ({
          contents: tabFixtureModules[path],
          resolveDir: process.cwd(),
        }));
      },
    }],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
  const html = join(dir, "page.html");
  await writeFile(html, `<!doctype html><html data-mode="${mode}"><meta charset="utf-8"><pre id="result"></pre><script src="page.js"></script>`);
  return html;
}

let observed: Promise<any> | undefined;
function observations() {
  return (observed ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-pages-verification-"));
    try {
      const html = await makeFixturePage(dir);
      const result = await dumpDom(html, { virtualTimeMs: 12_000, limitMs: 30_000 });
      const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(result.stdout)?.[1];
      expect(encoded, result.stderr.slice(-500)).toBeTruthy();
      const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
      expect(seen.error, result.stderr.slice(-1600)).toBeUndefined();
      return seen;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })());
}

const check = it.skipIf(!headless.binary);

check("pre-arm submit, retry and Save are refused; reconnect alone and remount never send", async () => {
  const seen = await observations();
  expect([seen.earlyCreate, seen.earlyRetry, seen.earlySave, seen.afterReconnect]).toEqual([0, 1, 0, 1]);
  expect(seen.unknown).toBe("unknown");
  expect(seen.fieldsLocked).toBe(true);
  expect(seen.reloaded).toBe("unknown");
  expect(seen.retrySame).toBe(true);
  expect(seen.reloadedAfterSuccess).toBe(false);
});

check("a submit followed by Crea in the same event turn opens only one named attempt", async () => {
  expect((await observations()).double).toEqual({ count: 1, distinct: 1 });
});

check("Vive su cannot hand off after submission starts even in the same event turn", async () => {
  expect((await observations()).switchedWhileSubmitting).toBe(0);
});

check("an unacknowledged Vive su switch leaves the unresolved attempt recoverable", async () => {
  const { switchUnknown } = await observations();
  expect(switchUnknown.visible).toBe("unknown");
  expect(switchUnknown.persisted).toBe(switchUnknown.sent);
});

check("a push while dirty keeps the read revision and Rileggi keeps the authoritative conflict.current", async () => {
  const seen = await observations();
  expect(seen.pushedWhileDirty).toEqual({ expectedRevision: 3, patch: { name: "My edit" }, state: "conflict" });
  expect(seen.conflictReload).toEqual({ name: "From owner", revision: 5, state: "idle" });
});

check("a successful Save keeps the acknowledged profile while the nearby cached profile is older", async () => {
  expect((await observations()).afterSave).toEqual({ name: "Saved draft", revision: 4, state: "saved" });
});

check("a failed reread after an ambiguous Save keeps both the draft and its unknown outcome", async () => {
  const seen = await observations();
  expect(seen.beforeFailedRead).toEqual({ name: "Draft after timeout", revision: 3, state: "unknown" });
  expect(seen.afterFailedRead).toEqual(seen.beforeFailedRead);
});

check("an accessibility-style click while the Bot panel is at rest cannot send Save", async () => {
  const seen = await observations();
  expect(seen.sight).toBe("away");
  expect(seen.awayName).toBe("Kept while away");
  expect(seen.savedWhileAway).toBe(0);
});

check("a model refusal rereads the owner's catalog even after the first catalog loaded", async () => {
  expect((await observations()).modelRefusal).toEqual({ state: "refused", reads: 2 });
});

check("without a pairing the local form is the same «Nuovo Bot»: its home and its instructions", async () => {
  expect((await observations()).local).toEqual({ home: "Questo Mac", description: true });
});

check("remote Crea waits for its owner's first catalog and saved default", async () => {
  expect((await observations()).beforeCatalog).toEqual([]);
});

check("a real document reload retains an unresolved Enter submission and waits for explicit retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-document-reload-"));
  try {
    const html = await makeFixturePage(dir, "reload");
    const page = await drivePage(html, { limitMs: 10_000 });
    try {
      const evaluate = async (expression: string) => {
        const result = await page.send("Runtime.evaluate", { expression, returnByValue: true });
        return result.result?.value;
      };
      const probe = () => evaluate("window.reloadProbe?.()");
      const armed = async (state: string, count: number) => {
        await expect.poll(async () => {
          const seen = await probe().catch(() => undefined);
          return seen && [seen.state, seen.sent.length, seen.armed];
        }, { timeout: 3000 }).toEqual([state, count, true]);
      };
      await armed("editing", 0);
      await evaluate("document.querySelector('[data-bot-field=name]').focus()");
      const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", unmodifiedText: "\r", ...enter });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
      await armed("unknown", 1);
      const first = (await probe()).sent[0];
      await page.send("Page.reload");
      await armed("unknown", 0);
      await evaluate("document.querySelector('[data-bot-create-retry]').click()");
      await armed("unknown", 1);
      expect((await probe()).sent).toEqual([first]);
    } finally {
      await page.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

check("real Client.refresh failure leaves the typed profile and unresolved Save on screen", async () => {
  expect((await observations()).realFailedRefresh).toEqual({
    name: "Draft during outage", revision: 3, state: "unknown", connected: false,
    requests: ["bot.update", "bootstrap"],
  });
});

check("Rileggi does not silently erase typing after its newer bootstrap was requested", async () => {
  const seen = await observations();
  expect(seen.duringRead).toBe("Typed after starting reread");
  expect(seen.lateRefresh.requests).toEqual(["bot.update", "bootstrap"]);
  expect(seen.lateRefresh.name).toBe("Typed after starting reread");
});

check("an offline first catalog or another failed Riprova lettura still permits both exits", async () => {
  const seen = await observations();
  expect(seen.offlineExits).toEqual({ disabled: true, closed: 1, switches: 1 });
  expect(seen.failedCatalogExits).toEqual({ disabled: true, closed: 2, switches: [null, null], reads: 2, sent: 0 });
});

check("a parked draft survives a newer live profile and cannot Save until the anchor resettles", async () => {
  const seen = await observations();
  // bot-remoto: the paired panel is BotPanelBody's; its name opens the remote editor at the name field.
  expect(seen.panelName).toBe("Ada");
  expect(seen.focusedField).toBe("name");
  expect(seen.onReturn).toEqual({ name: "Kept while away", revision: 3, state: "idle" });
  expect(seen.beforeResettle).toBe(0);
  expect(seen.afterResettle).toEqual([{ revision: 3, patch: { name: "Kept while away" } }]);
});

check("Abbandona shows the duplicate warning and clears the old UUID across document reload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-bot-abandon-reload-"));
  try {
    const html = await makeFixturePage(dir, "reload");
    const page = await drivePage(html, { limitMs: 12_000 });
    try {
      const evaluate = async (expression: string) => {
        const result = await page.send("Runtime.evaluate", { expression, returnByValue: true });
        return result.result?.value;
      };
      const probe = () => evaluate("window.reloadProbe?.()");
      const armed = async (state: string, count: number) => {
        await expect.poll(async () => {
          const seen = await probe().catch(() => undefined);
          return seen && [seen.state, seen.sent.length, seen.armed];
        }, { timeout: 3000 }).toEqual([state, count, true]);
      };
      await armed("editing", 0);
      await evaluate("document.querySelector('[data-bot-create-submit]').click()");
      await armed("unknown", 1);
      const first = (await probe()).sent[0];
      expect((await probe()).warning).toContain("il Bot potrebbe già esistere su Mac mini");
      await evaluate("document.querySelector('[data-bot-create-abandon]').click()");
      await armed("editing", 1);
      await page.send("Page.reload");
      await armed("editing", 0);
      await evaluate(`(() => {
        const input = document.querySelector("[data-bot-field=name]");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "New name");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await evaluate("document.querySelector('[data-bot-create-submit]').click()");
      await armed("unknown", 1);
      const second = (await probe()).sent[0];
      expect(second.createId).not.toBe(first.createId);
      expect(second.profile.name).toBe("New name");
      await page.send("Page.reload");
      await armed("unknown", 0);
      await evaluate("document.querySelector('[data-bot-create-retry]').click()");
      await armed("unknown", 1);
      expect((await probe()).sent).toEqual([second]);
    } finally {
      await page.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
