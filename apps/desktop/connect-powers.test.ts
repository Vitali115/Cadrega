// From GPT-6 Astra's review of codex/connect (C3, C4: review-tests/desktop.review.test.ts and
// review-tests/source.ts). The helper's real handlers are extracted from the sources with the
// TypeScript AST and run with stand-ins for Electron, as Astra wrote them. Adapted: the bindings
// now hold the table of powers (computer.ts: `need`, `granted`), which the handlers ask; a
// refused or unconsented power rejects the call, so C3a/C3b expect a rejection and that nothing
// local was touched; and a case that this Mac's browser is refused outright, whatever was consented
// before (it was a consent until 2026-11-21). Since
// powers.ts: the handlers' bindings hold its real operations (extracted the same way, with
// stand-ins for Electron inside them), and the table is asked for an actor (`actor()`).
import { runInNewContext } from "node:vm";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { browserActionSchema } from "../../packages/contracts/src/browser";
import { browserUrl } from "../../packages/browser/src/lifetime";
import { actor, granted, localOnly, need, needNow, remoteComputer, setComputer, setConsent } from "./computer";

const source = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const code = (text: string, bindings: Record<string, unknown> = {}) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function method(file: string, name: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let found: ts.MethodDeclaration | undefined;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.name.getText(s) === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!found?.body) throw Error(name);
  const async = found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  return code(`${async}function(${found.parameters.map((p) => p.getText(s)).join(",")}) ${found.body.getText(s)}`, bindings);
}
function variable(file: string, name: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.name.getText(s) === name && n.initializer) text = n.initializer.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!text) throw Error(name);
  return code(text, bindings);
}
/** One of powers.ts's real operations, with the table, and stand-ins for what it reaches. */
function power(name: string, bindings: Record<string, unknown> = {}) {
  const s = source("apps/desktop/powers.ts");
  const declaration = s.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  if (!declaration) throw Error(name);
  return code(declaration.getText(s).replace(/^export\s+/, ""), { need, needNow, granted, localOnly, actor, ...bindings });
}
function callback(file: string, call: string, bindings: Record<string, unknown> = {}) {
  const s = source(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(s) === call) text = n.arguments[0]!.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  return code(text, bindings);
}

const file = "apps/desktop/browser-host.ts";
const owner = { conversationId: "00000000-0000-4000-8000-000000000001", cwd: "" };
const id = "00000000-0000-4000-8000-000000000002";
function rig() {
  setComputer("Remote less trusted");
  const handlers = new Map<string, Function>();
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame };
  const host: any = { host: { owns: (x: any) => x === sender }, tabs: new Map(), runs: new Map(), restored: Promise.resolve(), following: new Set(), active: {}, downloads: { act: vi.fn() }, profilesOf: () => ["shared"] };
  const bindings = { z, ownerSchema: variable(file, "ownerSchema", { z }), browserActionSchema, downloadActionSchema: variable(file, "downloadActionSchema", { z }), localOnly, remoteComputer, need, needNow, granted, actor, ipcMain: { handle: (n: string, f: Function) => handlers.set(n, f) } };
  for (const name of ["quiet", "trusted", "personAction", "action", "passwords", "password", "takeControl"]) host[name] = method(file, name, { ...bindings, browserUrl }).bind(host);
  method(file, "installIpc", bindings).call(host);
  return { host, handlers, event };
}

it("C3a: a window on another Computer cannot fill a saved password, nor read this Mac's browser, without a consent here", async () => {
  const { host, handlers, event } = rig();
  const fixture = "FAKE-LOCAL-PASSWORD";
  host.vault = { get: vi.fn(async () => ({ username: "fixture", password: fixture })) };
  class Input {
    stored = "";
    form: any;
    get value() {
      return this.stored;
    }
    set value(v: string) {
      this.stored = v;
    }
    dispatchEvent() {}
  }
  const password = new Input(), username = new Input();
  password.form = { querySelector: () => username };
  const context = { HTMLInputElement: Input, Event: class {}, location: { origin: "https://example.invalid" }, document: { querySelector: () => password } };
  const evaluate = async (script: string) => runInNewContext(script, context);
  const tab = { info: { id }, owner, profile: "shared", view: { webContents: { getURL: () => "https://example.invalid/login", executeJavaScript: vi.fn(evaluate) } }, page: { connect: async () => {}, close: () => {}, evaluate: vi.fn(evaluate) } };
  host.tabs.set(id, tab);
  host.require = () => tab;
  await expect(handlers.get("browser.fillPassword")!(event, id)).rejects.toThrow(/password/);
  expect(host.vault.get).not.toHaveBeenCalled();
  expect(password.value).toBe("");
  await expect(handlers.get("browser.action")!(event, owner, { action: "evaluate", tabId: id, expression: 'document.querySelector("input[type=password]").value' })).rejects.toThrow(/browser/);
  expect(tab.page.evaluate).not.toHaveBeenCalled();
});

it("C3b: a window on another Computer cannot open a downloaded file of this Mac", async () => {
  const { host, handlers, event } = rig();
  const openPath = vi.fn(async () => "");
  host.downloads = { find: () => ["shared", { id, path: "/tmp/fixture-only/download.command" }], onChange: () => {} };
  const shell = { openPath, showItemInFolder: vi.fn() };
  host.downloads.act = method("apps/desktop/browser-downloads.ts", "act", { actor, openPath: power("openPath", { shell }), revealPath: power("revealPath", { shell }), app: { getPath: () => "/tmp/fixture-only/Downloads" } }).bind(host.downloads);
  await expect(handlers.get("browser.download")!(event, { action: "open", id })).rejects.toThrow();
  // And the download's own operations, were the entry passed: opening, showing, its folder.
  await expect(host.downloads.act({ action: "open", id })).rejects.toThrow(/solo con/);
  await expect(host.downloads.act({ action: "show", id })).rejects.toThrow(/solo con/);
  await expect(host.downloads.act({ action: "folder" })).rejects.toThrow(/solo con/);
  expect(openPath).not.toHaveBeenCalled();
  expect(shell.showItemInFolder).not.toHaveBeenCalled();
});

it("this Mac's browser is refused to a window on another Computer: never asked, and a consent kept from before opens nothing", async () => {
  // It was a consent until 2026-11-21 (computer.ts `POWERS`): a page of this Mac's opened in a tab
  // of the Computer's was what that Computer's doings could take over, close or move. A window
  // that had the consent kept it in its folder: the file is read, and counts for nothing.
  const { host, handlers, event } = rig();
  const dir = mkdtempSync(join(tmpdir(), "cadrega-consents-"));
  try {
    const file = join(dir, "consents.json");
    writeFileSync(file, JSON.stringify({ browser: true, microphone: true }));
    const asked: string[] = [];
    setConsent({ ask: async (computer, what) => (asked.push(`${computer}: ${what}`), true), file });
    expect(granted("browser", actor())).toBe(false);
    // The consent of another power, kept the same way, still holds: the rule is the browser's.
    expect(granted("microphone", actor())).toBe(true);
    host.state = vi.fn(() => ({ tabs: [] }));
    await expect(handlers.get("browser.state")!(event)).rejects.toThrow(/non può usare il browser di questo Mac/);
    expect(host.state).not.toHaveBeenCalled();
    expect(host.following.size).toBe(0);
    expect(asked).toEqual([]);
    await expect(handlers.get("browser.fillPassword")!(event, id)).rejects.toThrow(/password/);
  } finally {
    setConsent({ ask: async () => false, file: "/nonexistent/consents.json" });
    rmSync(dir, { force: true, recursive: true });
  }
});

it("the shell's own ways to this Mac's history (suggestions, a row forgotten, the history cleared) are refused to a window on another Computer", async () => {
  // The native shell asks these three of the helper with no page of the app in between
  // (shell-host.ts `browser.suggest`, `browser.forget`, `browser.clearHistory`): no handler's
  // check stood before them (GPT-6.2 Astra's third reading found the same of a newer one).
  setComputer("Remote less trusted");
  const history = { list: vi.fn(async () => []), forget: vi.fn(async () => {}), forgetSearch: vi.fn(async () => {}), clear: vi.fn(async () => {}), revision: 0 };
  const host: any = { tabs: new Map(), history, profile: () => "shared", profilesOf: () => ["shared"], require: () => undefined, takeControl: vi.fn() };
  const bindings = { needNow, actor };
  for (const name of ["suggestFor", "forgetFor", "clearHistoryFor"]) host[name] = method(file, name, bindings).bind(host);
  await expect(host.suggestFor(undefined, "ex", false)).rejects.toThrow(/non può usare il browser di questo Mac/);
  await expect(host.forgetFor(undefined, { url: "https://example.invalid/" })).rejects.toThrow(/non può usare il browser di questo Mac/);
  await expect(host.clearHistoryFor(undefined)).rejects.toThrow(/non può usare il browser di questo Mac/);
  for (const touched of Object.values(history)) if (typeof touched === "function") expect(touched).not.toHaveBeenCalled();
});

it("an embedded page sees no browser state or downloads and never reaches the host operations", async () => {
  const { host, handlers } = rig();
  const sender = { mainFrame: {} };
  const event = { sender, senderFrame: sender.mainFrame };
  host.embedded = (contents: unknown) => contents === sender;
  host.state = vi.fn();
  expect(await handlers.get("browser.state")!(event)).toEqual({ available: false, tabs: [], active: {}, passwordStorage: false });
  expect(await handlers.get("browser.downloads")!(event)).toEqual([]);
  await handlers.get("browser.download")!(event, { action: "open", id });
  expect(host.state).not.toHaveBeenCalled();
  expect(host.downloads.act).not.toHaveBeenCalled();
});

it("control: unrelated web contents cannot call browser APIs", async () => {
  const { handlers } = rig();
  const sender = { mainFrame: {} };
  await expect(Promise.resolve().then(() => handlers.get("browser.action")!({ sender, senderFrame: sender.mainFrame }, owner, { action: "tabs" }))).rejects.toThrow(/Untrusted/);
});

it.each(["clipboard-read", "media"])("C4: a window on another Computer does not inherit this Mac's %s permission", (permission) => {
  setComputer("Remote less trusted");
  const contents = {};
  const check = callback("apps/desktop/powers.ts", "session.defaultSession.setPermissionCheckHandler", { trusted: (v: any, _origin: string, mainFrame: boolean) => v === contents && mainFrame, who: actor(), UI_PERMISSIONS: variable("apps/desktop/powers.ts", "UI_PERMISSIONS"), granted });
  expect(check(contents, permission, "http://127.0.0.1:12345", { isMainFrame: true, mediaType: "audio" })).toBe(false);
});
