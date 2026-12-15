import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
/**
 * The address field's history and Cadrega's own page for a failed load, on the real browser host
 * (docs/browser.md, «Pagina di errore» and «Suggerimenti nel campo indirizzo»). Shielded: no window
 * is shown or takes the focus, the data is a throwaway folder, and every host name but the local
 * fixture's resolves to «not found» before any lookup, so nothing reaches the network.
 *
 * Run by scripts/browser-omnibox/run.mjs, which bundles this file and starts the fixture server.
 */
import { app, BrowserWindow, nativeTheme, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { strict as assert } from "node:assert";
import { createServer, type Server } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BrowserHost } from "../../apps/desktop/browser-host";
import { WindowHost } from "../../apps/desktop/app-host";
import type { BrowserAction } from "../../packages/contracts/src/browser";
import { FUME, describeFailure, errorPage, errorTheme } from "../../packages/browser/src/net-error";

app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1");
app.setPath("userData", process.env.OMNIBOX_DATA!);
app.setName("Cadrega omnibox verification");
app.on("window-all-closed", () => {});
app.dock?.hide();

const OUT = process.env.OMNIBOX_OUT!;
const FIXTURE = process.env.OMNIBOX_FIXTURE!;
const checks: string[] = [];
const check = (name: string) => {
  checks.push(name);
  console.log("CHECK " + name);
};
const waitFor = async (fn: () => boolean | Promise<boolean>, what: string, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting for " + what);
};
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
/** One pixel of a capture, as #rrggbb. */
const pixel = (image: Electron.NativeImage, x: number, y: number) => {
  const { width } = image.getSize();
  const bitmap = image.toBitmap(); // BGRA
  const scale = bitmap.length / 4 / (width * image.getSize().height);
  const s = Math.round(Math.sqrt(scale));
  const i = (Math.round(y * s) * width * s + Math.round(x * s)) * 4;
  const h = (n: number) => n.toString(16).padStart(2, "0");
  return "#" + h(bitmap[i + 2]!) + h(bitmap[i + 1]!) + h(bitmap[i]!);
};
const close = (a: string, b: string, by = 3) =>
  [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= by);

void app.whenReady().then(async () => {
  await mkdir(OUT, { recursive: true });
  nativeTheme.themeSource = "dark";
  const window = new BrowserWindow({ width: 1280, height: 880, show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await window.loadURL("data:text/html,<p>host</p>");
  const host = new BrowserHost(new WindowHost(window), app.getPath("userData"));
  host.installIpc();
  const internals = host as unknown as { tabs: Map<string, { view: { webContents: WebContents }; failureDrawn?: boolean; info: { failure?: unknown } }> };
  const contents = (id: string) => internals.tabs.get(id)!.view.webContents;
  const owner = { conversationId: randomUUID(), cwd: process.cwd(), runId: randomUUID() };
  let client: Client;
  /** The agent's run on the chat; the person's own command ends it, as in the app. */
  const bind = async () => {
    const access = await host.bind({ ...owner, runId: randomUUID() });
    client = new Client({ name: "omnibox-check", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(access.url), { requestInit: { headers: { Authorization: `Bearer ${access.token}` } } }));
  };
  await bind();
  const call = async (action: BrowserAction): Promise<any> => {
    const result = await client.callTool({ name: "browser", arguments: action });
    const content = result.content as { type: string; text?: string }[];
    if (result.isError) throw new Error(content[0]?.text);
    return JSON.parse(content.find((c) => c.type === "text")!.text!);
  };
  const report: Record<string, unknown> = {};
  let retryServer: Server | undefined;
  try {
    // ── An agent's failed load ──────────────────────────────────────────────────────────────
    const { tab } = await call({ action: "open", url: FIXTURE + "?agent", newTab: true });
    const id = host.state().tabs.find((t) => t.conversationId === owner.conversationId)!.id;
    host.setSurface({ tabId: id, bounds: { x: 0, y: 72, width: 1280, height: 800 } });
    const wc = contents(id);
    const entries = () => wc.navigationHistory.length();
    /** The tab's picture; placed again first, as the panel would after the person's command. */
    const capture = async () => {
      for (let i = 0; ; i++)
        try {
          host.setSurface({ tabId: id, bounds: { x: 0, y: 72, width: 1280, height: 800 } });
          await new Promise((r) => setTimeout(r, 60));
          return await wc.capturePage();
        } catch (error) {
          if (i >= 8) throw error;
          await new Promise((r) => setTimeout(r, 250));
        }
    };
    const before = entries();
    const port = await freePort();
    const refused = `http://127.0.0.1:${port}/missing`;
    await assert.rejects(call({ action: "navigate", tabId: tab.id, url: refused }), (error: Error) => {
      assert.match(error.message, /Navigation failed: Il sito non risponde \(ERR_CONNECTION_REFUSED\) for http:\/\/127\.0\.0\.1:\d+\/missing\. The tab now shows Cadrega's own error page, not the site's\./);
      return true;
    });
    check("an agent's navigation that fails says «Navigation failed: reason»");
    await waitFor(() => !!internals.tabs.get(id)!.failureDrawn, "the error page drawn");
    let state = host.state().tabs.find((t) => t.id === id)!;
    assert.equal(state.url, refused);
    assert.equal(state.failure?.title, "Il sito non risponde");
    assert.equal(state.failure?.url, refused);
    assert.equal(state.canBack, true);
    report.entries = { before, afterFailure: entries() };
    check("the tab keeps the failed address, and says the failure's title for the row");
    const snapshot = await call({ action: "snapshot", tabId: tab.id });
    assert.match(snapshot.note, /^This is Cadrega's own error page, not the site: the navigation to http:\/\/127\.0\.0\.1:\d+\/missing failed \(Il sito non risponde, ERR_CONNECTION_REFUSED\)/);
    assert.match(snapshot.page, /Il sito non risponde/);
    assert.match(snapshot.page, /Riprova/);
    check("a snapshot says the page is Cadrega's own, then reads it");
    // Nothing of the page is a script, and nothing came from the network.
    const document = await wc.executeJavaScript("[document.scripts.length, document.images.length, performance.getEntriesByType('resource').length, document.body.dataset.cadregaError, location.href]");
    assert.deepEqual(document.slice(0, 4), [0, 0, 0, "refused"]);
    report.errorDocument = document[4];
    check("the page is inert: no script, no image, no request");
    let picture = await capture();
    await writeFile(join(OUT, "host-refused-dark.png"), picture.toPNG());
    assert.ok(close(pixel(picture, 20, 20), FUME.dark.page), "dark page ground " + pixel(picture, 20, 20));
    check("the host's capture of the tab shows the page, in the dark theme's ground");

    // ── The theme follows the app ───────────────────────────────────────────────────────────
    const m = (top: string, bottom: string, light: number, shade: number, drop: number) => ({ fill: { top, bottom }, light, shade, drop });
    host.setTheme({ dark: false, page: m("#f6f6f6", "#f6f6f6", 0, 0, 0), well: m("#e6e6e6", "#eeeeee", 0.5, 0.14, 0), raised: { ...m("#fafafa", "#ececec", 0.5, 0, 0.3), edge: { top: "#dcdcdc" } } });
    await waitFor(async () => close(pixel(await capture(), 20, 20), "#f6f6f6"), "the light theme");
    picture = await capture();
    await writeFile(join(OUT, "host-refused-light.png"), picture.toPNG());
    check("a theme the app says redraws the page that is there");
    host.setTheme({ dark: true, page: m("#141414", "#141414", 0, 0, 0), well: m("#181818", "#1e1e1e", 0.027, 0.53, 0), raised: m("#2d2d2d", "#252525", 0.05, 0, 1) });

    // ── Reload retries, back is not polluted ────────────────────────────────────────────────
    retryServer = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<title>Back up</title><h1>Back up</h1>"));
    await new Promise<void>((r) => retryServer!.listen(port, "127.0.0.1", r));
    await call({ action: "reload", tabId: tab.id });
    await waitFor(() => host.state().tabs.find((t) => t.id === id)!.title === "Back up", "the retried page");
    state = host.state().tabs.find((t) => t.id === id)!;
    assert.equal(state.failure, undefined);
    assert.equal(state.url, refused);
    report.entries = { ...(report.entries as object), afterRetry: entries() };
    assert.equal(entries(), before + 1, "one entry for the address, failed then retried");
    check("Reload retries the failed address, and the page that comes clears the failure");
    await call({ action: "back", tabId: tab.id });
    await waitFor(() => wc.getURL().startsWith(FIXTURE), "back to the fixture");
    check("one Back goes to the page before: the failure left no entry of its own");
    await new Promise<void>((r) => retryServer!.close(() => r()));
    retryServer = undefined;

    // ── The person's typed address, its search and retry links ──────────────────────────────
    await host.act(id, { action: "navigate", url: "https://facebok.example/", typed: "facebok.example" }).catch(() => {});
    await waitFor(() => !!internals.tabs.get(id)!.failureDrawn, "the not-found page");
    state = host.state().tabs.find((t) => t.id === id)!;
    assert.deepEqual([state.failure?.title, state.failure?.typed, state.failure?.search], ["Sito non trovato", "facebok.example", true]);
    picture = await capture();
    await writeFile(join(OUT, "host-not-found-dark.png"), picture.toPNG());
    check("a typed address nobody answers to: «Sito non trovato», the typed text kept for the field");
    const count = entries();
    if (process.env.OMNIBOX_DEBUG)
      for (const name of ["will-frame-navigate", "will-navigate", "did-start-navigation", "did-fail-load", "did-stop-loading", "did-navigate", "did-finish-load"])
        wc.on(name as "did-stop-loading", (...args: unknown[]) => console.log("EVENT", name, JSON.stringify(args.slice(1)).slice(0, 160), (args[0] as { url?: string })?.url ?? "", JSON.stringify(host.state().tabs.find((t) => t.id === id)?.failure?.title ?? null), internals.tabs.get(id)!.failureDrawn));
    await wc.executeJavaScript("document.querySelector('a[href=\"cadrega-error:retry\"]').click()");
    await waitFor(() => !internals.tabs.get(id)!.failureDrawn, "the retry to start", 3000).catch(() => {});
    await waitFor(() => !!internals.tabs.get(id)!.failureDrawn, "the not-found page again");
    assert.equal(wc.getURL(), "https://facebok.example/");
    assert.equal(entries(), count);
    check("«Riprova» on the page loads the failed address again, with no new entry");
    await wc.executeJavaScript("document.querySelector('a[href^=\"cadrega-error:search\"]').click()");
    await waitFor(() => wc.getURL().startsWith("https://www.google.com/search?q=facebok.example"), "the search");
    check("«Cerca» on the page searches the typed text with the browser's engine (resolved to nothing here: no network)");

    // ── A site cannot use the page's links ──────────────────────────────────────────────────
    await bind();
    await call({ action: "navigate", tabId: tab.id, url: FIXTURE + "?imitation" });
    const here = wc.getURL();
    await wc.executeJavaScript("const a = document.createElement('a'); a.href = 'cadrega-error:retry'; a.textContent = 'Riprova'; document.body.append(a); a.click(); location.href = 'cadrega-error:search?q=x'");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(wc.getURL(), here);
    assert.equal(host.state().tabs.find((t) => t.id === id)!.failure, undefined);
    check("a site's link or script to the page's actions does nothing");

    // ── History: only the person's own visits, typed counted ───────────────────────────────
    await host.act(id, { action: "navigate", url: FIXTURE + "?typed", typed: "127.0.0.1" });
    await waitFor(() => wc.getURL().endsWith("?typed") && !wc.isLoading(), "the typed page");
    await new Promise((r) => setTimeout(r, 300));
    const visits = await (host as unknown as { history: { list(p: string): Promise<any[]> } }).history.list("shared");
    const typedVisit = visits.find((v) => v.url.endsWith("?typed"));
    assert.deepEqual([typedVisit?.visits, typedVisit?.typed], [1, 1]);
    for (const v of visits.filter((v) => /\?(agent|imitation)$/.test(v.url))) assert.equal(v.visits, 0, v.url);
    assert.ok(!visits.some((v) => v.url.startsWith("https://facebok.example")), "a failed load is no visit");
    check("the person's typed visit counts once as a visit and once as typed; an agent's pages at no visits; a failure none");
    const found = await host.suggestFor(id, "127", false);
    report.suggestions = found;
    assert.ok(found.rows.some((r) => r.kind === "page" && r.url.endsWith("?typed")));
    assert.ok(!found.rows.some((r) => r.kind === "page" && /\?(agent|imitation)$/.test(r.url)));
    assert.ok(found.completion.length > 0, "a typed page completes inline");
    check("the native field's suggestions come from that history, an agent's pages left out");

    // ── Every kind, dark and light, words on the page or in the row ───────────────────────
    const shots = new BrowserWindow({ width: 1100, height: 720, show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
    const kinds: [number, string, string, string?][] = [
      [-105, "ERR_NAME_NOT_RESOLVED", "https://facebok.com/", "facebok.com"],
      [-106, "ERR_INTERNET_DISCONNECTED", "https://www.corriere.it/"],
      [-102, "ERR_CONNECTION_REFUSED", "http://localhost:3000/"],
      [-118, "ERR_CONNECTION_TIMED_OUT", "https://lento.example/"],
      [-202, "ERR_CERT_AUTHORITY_INVALID", "https://self-signed.example/"],
      [-310, "ERR_TOO_MANY_REDIRECTS", "https://loop.example/"],
      [-300, "ERR_INVALID_URL", "https://exa mple/", "exa mple"],
    ];
    const themes = { dark: FUME.dark, light: errorTheme({ dark: false, page: m("#f6f6f6", "#f6f6f6", 0, 0, 0), well: m("#e6e6e6", "#eeeeee", 0.5, 0.14, 0), raised: { ...m("#fafafa", "#ececec", 0.5, 0, 0.3), edge: { top: "#dcdcdc" } } }) };
    const shot = async (name: string, html: string) => {
      await shots.loadURL("data:text/html;charset=utf-8;base64," + Buffer.from(html).toString("base64"));
      await new Promise((r) => setTimeout(r, 120));
      await writeFile(join(OUT, name), (await shots.webContents.capturePage()).toPNG());
    };
    for (const [mode, theme] of Object.entries(themes))
      for (const [code, name, url, typed] of kinds) {
        const failure = describeFailure(code, name, url, typed);
        await shot(`error-${failure.kind}-${mode}.png`, errorPage({ failure, url, typed, theme, words: "page" }));
        if (code === -105) await shot(`error-${failure.kind}-${mode}-row.png`, errorPage({ failure, url, typed, theme, words: "row" }));
      }
    shots.destroy();
    check("pictures of every kind, dark and light, and the mark-only variant");

    // ── The web build's field, on a seeded history ───────────────────────────────────────
    if (process.env.OMNIBOX_WEB) {
      for (const mode of ["dark", "light"]) {
        const web = new BrowserWindow({ width: 820, height: 760, show: false, focusable: false, webPreferences: { sandbox: true, contextIsolation: true } });
        await web.loadFile(process.env.OMNIBOX_WEB, { query: { mode } });
        // The page believes it has the focus; the window never takes it.
        web.webContents.debugger.attach("1.3");
        await web.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
        const run = (js: string) => web.webContents.executeJavaScript(js);
        await waitFor(() => run("!!document.querySelector('#live input')"), "the web field");
        await new Promise((r) => setTimeout(r, 300));
        const type = (text: string) =>
          run(`(() => { const input = document.querySelector('#live input'); input.focus();
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            set.call(input, ${JSON.stringify(text)}); input.setSelectionRange(${text.length}, ${text.length});
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ${JSON.stringify(text.slice(-1))} }));
            return input.value })()`);
        const key = (name: string) => run(`document.querySelector('#live input').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, bubbles: true }))`);
        const crop = async (selector: string, name: string, extra = 0) => {
          const r = await run(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.floor(b.x), y: Math.floor(b.y), width: Math.ceil(b.width), height: Math.ceil(b.height) } })()`);
          const image = await web.webContents.capturePage({ x: r.x, y: r.y, width: r.width, height: r.height + extra });
          await writeFile(join(OUT, name), image.toPNG());
        };
        await type("f");
        const value = await type("fa");
        const listed = await run("document.querySelectorAll('#live .browser-suggestion').length");
        const completed = await run("(() => { const i = document.querySelector('#live input'); return i.value.slice(i.selectionStart, i.selectionEnd) })()");
        report[`web-${mode}`] = { value, listed, completed };
        assert.equal(value, "facebook.com");
        assert.equal(completed, "cebook.com");
        await new Promise((r) => setTimeout(r, 200));
        await crop("#live", `web-${mode}-fa.png`, 330);
        await key("ArrowDown");
        await key("ArrowDown");
        await new Promise((r) => setTimeout(r, 200));
        await crop("#live", `web-${mode}-chosen-row.png`, 330);
        await run("document.querySelector('#live input').blur()");
        await new Promise((r) => setTimeout(r, 200));
        await crop("#failed-page", `web-${mode}-failed-row-page-words.png`);
        await crop("#failed-row", `web-${mode}-failed-row-row-words.png`);
        web.destroy();
      }
      check("the web field: «fa» completed to facebook.com, its list, a chosen row, a failed load's field, dark and light");
    }
    report.checks = checks;
    await writeFile(join(OUT, "harness.json"), JSON.stringify(report, null, 2));
    console.log("OMNIBOX OK " + checks.length);
  } catch (error) {
    console.error("OMNIBOX FAILED", error);
    process.exitCode = 1;
  } finally {
    retryServer?.close();
    await client.close().catch(() => {});
    await host.close().catch(() => {});
    app.exit(process.exitCode ?? 0);
  }
});
