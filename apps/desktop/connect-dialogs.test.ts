import { t } from "@cadrega/i18n";
import { helperToShellSchema } from "../../packages/contracts/src/shell";
import { EventEmitter } from "node:events";
import { ChosenWrites } from "./chosen-writes";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import ts from "typescript";
import { beforeEach, expect, it, vi } from "vitest";

/**
 * From GPT-6 Astra's fourth reading (FC1, review-tests/fourth-chooser.review.test.ts): the file
 * dialog of a window on a Computer did not say who asks or where the file goes. Copied: Astra's
 * harness (the real chooseFiles of shell-host.ts and the real chosenFiles/giveFiles of powers.ts,
 * with a stand-in dialog and DevTools protocol) and its three controls. Adapted: the stand-in
 * surface says what it is (`kind: "browser"`) and where its page is (`getURL`), which chooseFiles
 * reads now; `dialogMessage` and `pageOrigin` are bound; each test takes a fresh computer.ts, so
 * that this Mac's own core can be tried too. Added: the page's host in the words, the app's own
 * page, «Salva con nome» (the real handler of main.ts), and the name a greeting cannot replace.
 */
const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const compile = (text: string, bindings: Record<string, unknown>) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function method(file: string, name: string, bindings: Record<string, unknown>) {
  const s = parse(file);
  let found: ts.MethodDeclaration | undefined;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.name.getText(s) === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!found?.body) throw new Error(name);
  const async = found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  return compile(`${async}function(${found.parameters.map((p) => p.getText(s)).join(",")}) ${found.body.getText(s)}`, bindings);
}
function variable(file: string, name: string, bindings: Record<string, unknown> = {}) {
  const s = parse(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.name.getText(s) === name && n.initializer) text = n.initializer.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!text) throw new Error(name);
  return compile(text, bindings);
}
/** The second argument of `ipcMain.handle("<channel>", …)` in a file. */
function handler(file: string, channel: string, bindings: Record<string, unknown>) {
  const s = parse(file);
  let text = "";
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.getText(s) === "ipcMain.handle" && n.arguments[0]?.getText(s) === `"${channel}"`) text = n.arguments[1]!.getText(s);
    ts.forEachChild(n, visit);
  };
  visit(s);
  if (!text) throw new Error(channel);
  return compile(text, bindings);
}

let computer: typeof import("./computer");
beforeEach(async () => {
  vi.resetModules();
  delete process.env.CADREGA_COMPUTER;
  computer = await import("./computer");
});

function powers(needNow: unknown) {
  // Real operations; imports removed, no Electron or disk operation is run.
  const tree = parse("apps/desktop/powers.ts");
  const names = new Set(["given", "chosenFiles", "giveFiles"]);
  const parts = tree.statements.filter((s) =>
    ts.isFunctionDeclaration(s) ? names.has(s.name?.text ?? "") : ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => names.has(d.name.getText(tree))),
  );
  const source = parts.map((s) => s.getText(tree).replace(/^export /, "")).join("\n");
  return new Function("needNow", ts.transpileModule(source + "\nreturn {chosenFiles,giveFiles};", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(needNow);
}

type Frame = { id: string; url: string; loaderId?: string; securityOrigin?: string };
async function choose(
  options: { canceled?: boolean; computer?: string; kind?: "browser" | "page"; url?: string; frame?: Frame | null; frameId?: string; afterChoice?: (change: (next: Partial<Frame>, which?: string) => void) => void } = {},
) {
  const { canceled = false, kind = "browser", url = "https://upload.example/form" } = options;
  // The tab's frame tree as the protocol gives it: its own frame and, if asked, a frame inside it.
  const top: Frame = { id: "top", url, loaderId: "L1" };
  const tree = { frame: top, childFrames: options.frame ? [{ frame: options.frame }] : [] };
  const frameId = options.frameId ?? (options.frame ? options.frame.id : "top");
  if (options.computer !== undefined) computer.setComputer(options.computer);
  else if (!("computer" in options)) computer.setComputer("Archivio Remoto");
  const dialog = {
    showOpenDialog: vi.fn(async (..._: unknown[]) => {
      // What happens in the page while the panel is open.
      options.afterChoice?.(change);
      return { canceled, filePaths: canceled ? [] : ["/fixture/person-chose/report.txt"] };
    }),
    showMessageBox: vi.fn(async (_options: { message: string }) => ({ response: 0 })),
  };
  const send = vi.fn(async (method: string, _params?: unknown) =>
    method === "DOM.describeNode" ? { node: { attributes: ["accept", ".txt"] } } : method === "Page.getFrameTree" ? { frameTree: structuredClone(tree) } : {},
  );
  const change = (next: Partial<Frame>, which = frameId) => {
    const all = [tree.frame, ...tree.childFrames.map((c) => c.frame)];
    Object.assign(all.find((f) => f.id === which)!, next);
  };
  const contents = { isDestroyed: () => false, debugger: { sendCommand: send }, getURL: () => url };
  const host = { choosing: new WeakSet(), ask: vi.fn(), frame: undefined };
  const run = method("apps/desktop/shell-host.ts", "chooseFiles", {
    t,
    process: { env: {} },
    nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false,
    holdDevTools: vi.fn(),
    releaseDevTools: vi.fn(),
    acceptFilters: () => [{ name: "Text", extensions: ["txt"] }],
    app: { focus: vi.fn() },
    dialog,
    actor: computer.actor,
    dialogMessage: computer.dialogMessage,
    pageOrigin: variable("apps/desktop/shell-host.ts", "pageOrigin"),
    ...powers(computer.needNow),
  });
  await run.call(host, { id: "tab:fixture", kind, contents }, false, 23, frameId);
  const given = send.mock.calls.some((c) => c[0] === "DOM.setFileInputFiles");
  return { dialog, send, given, options: dialog.showOpenDialog.mock.calls[0]?.at(-1) as Record<string, unknown> | undefined, told: dialog.showMessageBox.mock.calls.map((c) => c[0].message) };
}

it("FC1: the native chooser names the Computer that asks, and the page the file goes to", async () => {
  const { send, options } = await choose();
  expect(send).toHaveBeenCalledWith("DOM.setFileInputFiles", { files: ["/fixture/person-chose/report.txt"], backendNodeId: 23 });
  // A blanket browser consent is not identification of this particular transfer.
  expect(JSON.stringify(options)).toContain("Archivio Remoto");
  expect(options?.message).toBe("Per «Archivio Remoto»: il file che scegli andrà a upload.example, nel browser di questo Mac.");
});

// ---- GPT-6.2 Astra's fifth reading (review-tests/fifth-dialog.review.test.ts): the words named the
// tab's page while the file field was a frame's inside it. Copied: its case (portal around uploads),
// on the real chooseFiles, and its checks of the host's words and the pairing's name. Adapted: the
// request goes straight to chooseFiles with its frameId (Astra's ran it through intercept() with a
// stand-in protocol listener; the frameId passing is in intercept's one line, checked below by
// reading it). Added: a frame of the same site, a frame that cannot be named, the document that
// changes while the panel is open, this Mac's own core, a frame inside the app's page.
it("fifth: the chooser names the document that asked, and the tab's page around it", async () => {
  const { options } = await choose({ url: "https://portal.example.test/", frame: { id: "form", url: "https://uploads.example.test/form", loaderId: "F1" } });
  expect(options?.message).toBe("Per «Archivio Remoto»: il file che scegli andrà a uploads.example.test, dentro portal.example.test, nel browser di questo Mac.");
  const same = await choose({ url: "https://portal.example.test/", frame: { id: "form", url: "https://portal.example.test/upload", loaderId: "F1" } });
  expect(same.options?.message).toBe("Per «Archivio Remoto»: il file che scegli andrà a portal.example.test, nel browser di questo Mac.");
});

it("fifth: intercept passes the frame that asked to chooseFiles", () => {
  const text = readFileSync("apps/desktop/shell-host.ts", "utf8");
  expect(text).toContain('void this.chooseFiles(surface, params.mode === "selectMultiple", params.backendNodeId, params.frameId)');
});

it("fifth: a frame that cannot be named gets nothing, and the person is told", async () => {
  for (const asked of [{ frameId: "gone" }, { frame: { id: "opaque", url: "about:srcdoc", securityOrigin: "null" } }, { frameId: "" }]) {
    const { dialog, given, told } = await choose(asked);
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(given).toBe(false);
    expect(told).toEqual(["Non si sa quale pagina chiede il file: nessun file è stato dato."]);
  }
});

it("fifth: a document that changed while the panel was open gets nothing, and the person is told", async () => {
  for (const next of [{ url: "https://elsewhere.example.test/" }, { loaderId: "F2" }]) {
    const { given, told } = await choose({ url: "https://portal.example.test/", frame: { id: "form", url: "https://uploads.example.test/form", loaderId: "F1" }, afterChoice: (change) => change(next) });
    expect(given).toBe(false);
    expect(told).toEqual(["La pagina che chiedeva il file è cambiata: il file non è stato dato."]);
  }
  const top = await choose({ url: "https://portal.example.test/", frame: { id: "form", url: "https://uploads.example.test/form", loaderId: "F1" }, afterChoice: (change) => change({ url: "https://other.example.test/" }, "top") });
  expect(top.given).toBe(false);
});

it("fifth: with this Mac's own core the same rules hold, and no words are added", async () => {
  const framed = await choose({ computer: undefined, url: "https://portal.example.test/", frame: { id: "form", url: "https://uploads.example.test/form", loaderId: "F1" } });
  expect(framed.options).not.toHaveProperty("message");
  expect(framed.given).toBe(true);
  const changed = await choose({ computer: undefined, url: "https://portal.example.test/", frame: { id: "form", url: "https://uploads.example.test/form", loaderId: "F1" }, afterChoice: (change) => change({ loaderId: "F2" }) });
  expect(changed.given).toBe(false);
});

it("fifth: a frame inside the app's page is named as one, not as the Computer", async () => {
  const { options } = await choose({ kind: "page", url: "http://127.0.0.1:4100/index.html", frame: { id: "widget", url: "http://127.0.0.1:4100/widgets/" + "a".repeat(64) + ".html", loaderId: "W1" } });
  expect(options?.message).toBe("Per «Archivio Remoto»: il file che scegli andrà a un riquadro della chat, mandato da «Archivio Remoto».");
});

it("fifth: a long international host is shown whole, in ASCII, without the address's user name", () => {
  computer.setComputer("Casa");
  const pageOrigin = variable("apps/desktop/shell-host.ts", "pageOrigin");
  const host = pageOrigin("https://display.example@" + "a".repeat(58) + ".bücher.example:8443/form");
  expect(host).toBe("a".repeat(58) + ".xn--bcher-kva.example:8443");
  expect(computer.dialogMessage(computer.actor(), { give: "page", origin: host })).toContain(host);
});

it("FC1: for the app's own page the chooser says the file goes to the Computer", async () => {
  const { options } = await choose({ kind: "page", url: "http://127.0.0.1:4100/index.html" });
  expect(options?.message).toBe("Per «Archivio Remoto»: il file che scegli andrà a «Archivio Remoto».");
});

it("FC1: for this Mac's own core the chooser says nothing more (nothing leaves)", async () => {
  const { options } = await choose({ computer: undefined });
  expect(options).not.toHaveProperty("message");
});

it("FC1: «Salva con nome» names the Computer the file comes from", async () => {
  computer.setComputer("Archivio Remoto");
  const save = vi.fn(async (_host: unknown, _options: Record<string, unknown>) => ({ canceled: true }));
  const run = handler("apps/desktop/main.ts", "files.saveAs", {
    host: {},
    isApp: () => true,
    remoteComputer: computer.remoteComputer,
    join,
    basename,
    app: { getPath: () => "/fixture/Downloads" },
    fileInside: vi.fn(),
    dialogs: { save },
    actor: computer.actor,
    dialogMessage: computer.dialogMessage,
    saveChosenFile: vi.fn(), resolve, unsaved: {writes:new ChosenWrites(()=>false,()=>{})},
  });
  expect(await run({ sender: {} }, "/remote/chat", "notes/plan.md", "text")).toBeNull();
  expect(save.mock.calls[0]![1]).toMatchObject({ defaultPath: "/fixture/Downloads/plan.md", message: "Da «Archivio Remoto»: il file sarà salvato su questo Mac, dove scegli." });
});

it("FC1: the name is the one the person gave at pairing; a greeting does not replace it", () => {
  computer.setComputer("Archivio Remoto");
  computer.setComputer("Il nome che il Computer dice di sé");
  expect(computer.remoteComputer()).toBe("Archivio Remoto");
  expect(computer.dialogMessage(computer.actor(), { save: true })).toContain("«Archivio Remoto»");
});

it.each([
  ["A".repeat(65), "A".repeat(64)],
  ["Mac\ud800mini", "Mac mini"],
  ["\u202e", "un altro Computer"],
])("the window helper safely names a Computer from its pairing in dialogs (%s)", async (name, shown) => {
  const dir = mkdtempSync(join(tmpdir(), "connect-dialog-name-"));
  const file = join(dir, "pairing.json");
  writeFileSync(file, JSON.stringify({ name }), { mode: 0o600 });
  vi.stubEnv("CADREGA_COMPUTER", file);
  vi.resetModules();
  try {
    const paired = await import("./computer");
    expect(paired.remoteComputer()).toBe(shown);
    paired.setComputer("Other");
    expect(paired.dialogMessage(paired.actor(), { save: true })).toContain(`«${shown}»`);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("the window helper applies the same rule when only the client greeting names the Computer", () => {
  const name = "A".repeat(65);
  computer.setComputer(name);
  expect(computer.remoteComputer()).toBe(name.slice(0, 64));
});

it("control: a cancelled chooser gives no files to the page", async () => {
  const { send } = await choose({ canceled: true });
  expect(send.mock.calls.map((c) => c[0])).not.toContain("DOM.setFileInputFiles");
});

it("control: only the person's paths are given; the chooser has no remote defaultPath", async () => {
  const { send, options } = await choose();
  expect(options).not.toHaveProperty("defaultPath");
  expect(send).toHaveBeenCalledWith("DOM.setFileInputFiles", { files: ["/fixture/person-chose/report.txt"], backendNodeId: 23 });
});

it("control: an actor cannot be forged or cloned, and paths cannot change after chosenFiles", async () => {
  computer.setComputer("Archivio Remoto");
  const who = computer.actor();
  const operations = powers(computer.needNow);
  expect(() => computer.needNow("files.chosen", { computer: undefined } as never)).toThrow();
  expect(() => computer.needNow("files.chosen", { ...who } as never)).toThrow();
  expect(() => computer.localOnly("files", who)).toThrow();
  const paths = ["/fixture/person-chose/one"];
  const files = operations.chosenFiles(who, paths);
  paths[0] = "/fixture/not-chosen";
  expect(Object.isFrozen(files)).toBe(true);
  expect(Object.isFrozen(files.paths)).toBe(true);
  const send = vi.fn(async () => {});
  await operations.giveFiles(who, files, send, 1);
  expect(send).toHaveBeenCalledWith("DOM.setFileInputFiles", { files: ["/fixture/person-chose/one"], backendNodeId: 1 });
});

it.each(["answer", "abort", "renderer failure", "page retirement", "shell disconnected"])("releases the discard sheet and returns focus after %s", async reason => {
  const parent = { isDestroyed: () => false, destroy: vi.fn() };
  const shellHost = {
    modal: method("apps/desktop/shell-host.ts", "modal", { app: { focus: vi.fn() }, nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false }),
    sheetParent: vi.fn(() => parent), reveal: vi.fn(), sheetLifetime:new AbortController(),
  };
  const action = new AbortController();
  const dialog = { showMessageBox: vi.fn(async (...args: unknown[]) => {
    if (reason !== "answer" && args.length === 2) await new Promise(() => {});
    return {response: 0, checkboxChecked: false};
  }) };
  const { message } = variable("apps/desktop/app-host.ts", "dialogs", { dialog, nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false });
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const pagePrompt = method("apps/desktop/unsaved-files.ts", "pagePrompt", {});
  const sheet = pagePrompt.call({localPrompts:new WeakMap()}, [page], action,
    () => message(shellHost, {message:"File", buttons:["Annulla","Scarta","Riprova"],
      focusId:2, defaultId:0, cancelId:0, discard:true, signal:action.signal}));
  expect(dialog.showMessageBox.mock.calls[0]![0]).toBe(parent);
  if (reason === "abort") action.abort();
  else if (reason === "renderer failure") page.emit("render-process-gone");
  else if (reason === "page retirement") page.emit("destroyed");
  if (reason === "shell disconnected") {
    shellHost.sheetLifetime.abort();
    await expect(sheet).rejects.toThrow();
  } else {
    await sheet;
    expect(action.signal.aborted).toBe(reason !== "answer");
  }
  expect(parent.destroy).toHaveBeenCalledOnce();
  expect(shellHost.reveal).toHaveBeenCalledTimes(reason === "shell disconnected" ? 0 : 1);
  await message(shellHost, {message:"Altre informazioni"});
  expect(dialog.showMessageBox).toHaveBeenLastCalledWith({message:"Altre informazioni"});
  expect(shellHost.sheetParent).toHaveBeenCalledOnce();
});

it("forwards only the helper menu command and its accelerator as a shell protocol message", () => {
  const socket = { destroyed:false, write:vi.fn() };
  const helper = {
    socket, say:method("apps/desktop/shell-host.ts","say",{helperToShellSchema}),
    line:method("apps/desktop/shell-host.ts","line",{}),
  };
  const file = "apps/desktop/shell-host.ts";
  const Menu = {buildFromTemplate:vi.fn(items => items), setApplicationMenu:vi.fn()};
  const requestQuit = method(file, "requestQuit", {}).bind(helper);
  method(file,"installQuitMenu",{t, Menu,app:{name:"Cadrega 3"}}).call({requestQuit});
  const items = Menu.setApplicationMenu.mock.calls[0]![0][0].submenu;
  const command = items.find((item: Electron.MenuItemConstructorOptions) => item.accelerator === "Command+Q");
  expect(command.role).toBeUndefined();
  expect(items.some((item: Electron.MenuItemConstructorOptions) => item.role === "quit")).toBe(false);
  expect(socket.write).not.toHaveBeenCalled();
  command.click();
  expect(socket.write).toHaveBeenCalledExactlyOnceWith(JSON.stringify({type:"quit.request"}) + "\n");
});

it("restores shell focus after the last discard sheet, keeping an overlapping sheet active", async () => {
  const modal = method("apps/desktop/shell-host.ts","modal",{app:{focus:vi.fn()}, nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false});
  const parent = () => ({isDestroyed:()=>false, destroy:vi.fn()});
  const first = parent();
  const second = parent();
  const host = {
    modal, sheetLifetime:new AbortController(), reveal:vi.fn(),
    sheetParent:vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second),
  };
  const one = new AbortController();
  const old = host.modal(() => new Promise(() => {}), {signal:one.signal});
  let answer!: () => void;
  const visible = host.modal(() => new Promise<void>(resolve => { answer = resolve; }), {});
  one.abort();
  try {
    await expect(old).rejects.toMatchObject({name:"AbortError"});
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(second.destroy).not.toHaveBeenCalled();
    expect(host.reveal).not.toHaveBeenCalled();
  } finally {
    answer();
    await visible;
  }
  expect(second.destroy).toHaveBeenCalledOnce();
  expect(host.reveal).toHaveBeenCalledOnce();
});

it("gives focus to the surviving sheet if the front sheet finishes first", async () => {
  const parent = () => ({isDestroyed:()=>false, destroy:vi.fn(), focus:vi.fn()});
  const back = parent(), front = parent();
  const host = {modal:method("apps/desktop/shell-host.ts", "modal", {app:{focus:vi.fn()}, nativeInteraction: (action: () => unknown) => action(), refusedInBackground: () => false}),
    sheetLifetime:new AbortController(), reveal:vi.fn(), sheetParent:vi.fn().mockReturnValueOnce(back).mockReturnValueOnce(front)};
  const close = new AbortController();
  const open = host.modal(() => new Promise(() => {}), {signal:close.signal});
  await host.modal(async () => {}, {});
  expect(front.destroy).toHaveBeenCalledOnce();
  expect(back.focus).toHaveBeenCalledOnce();
  expect(host.reveal).not.toHaveBeenCalled();
  close.abort();
  await expect(open).rejects.toMatchObject({name:"AbortError"});
  expect(back.destroy).toHaveBeenCalledOnce();
  expect(host.reveal).toHaveBeenCalledOnce();
});
