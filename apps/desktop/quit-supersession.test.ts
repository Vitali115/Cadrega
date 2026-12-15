import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal } from "./editor-seal";
import { UnsavedFiles } from "./unsaved-files";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter(), app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const name = "/fixture/close-answer.txt";
const documents = [{owner:"editor", revision:1, bytes:"draft"}];
const request = {type:"quit", attemptId:11, mode:"ordinary", decisionMs:10500, durationMs:15000} as const;

function fixture() {
  const editor = new EditorSeal();
  const page = Object.assign(new EventEmitter(), {
    id:9, isDestroyed: ():boolean => false, getURL: () => "https://fixture.test/", send: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {webContents:page, destroy:vi.fn()});
  const host = {pages:()=>[page], owns:(candidate:unknown)=>candidate===page};
  const files = new UnsavedFiles(() => host as never);
  files.installIpc();
  ipcMain.emit("files.owner", {sender:page}, "editor", true, 1);
  ipcMain.emit("files.unsaved", {sender:page}, [name], documents);
  page.send.mockImplementation((kind, ref, attempt) => {
    if (kind === "files.release") return editor.release(ref);
    if (kind !== "files.flush") return;
    const receipt = editor.seal(attempt);
    ipcMain.emit("files.sealed", {sender:page}, ref, receipt);
    ipcMain.emit("files.flushed", {sender:page}, ref, [name], receipt, documents, editor.admittedRevision());
  });
  window.destroy.mockImplementation(() => {
    page.isDestroyed = () => true;
    page.emit("destroyed");
  });
  return {files, host, page, window, editor};
}

it.each(["close", "reload"] as const)("ignores a %s discard response already resolved when Quit dispatches", async action => {
  vi.useFakeTimers();
  const {files, page, window, editor} = fixture();
  let click!: () => void;
  const ask = vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(resolve => {
    click = () => resolve({response:1,checkboxChecked:false});
  })).mockResolvedValue({response:0,checkboxChecked:false});
  const navigate = vi.fn().mockResolvedValue(undefined);
  files.guardWindow(window as never, () => true, navigate);
  const event = {preventDefault:vi.fn()};
  if (action === "close") window.emit("close", event);
  else page.emit("will-prevent-unload", event);
  await vi.advanceTimersByTimeAsync(0);
  expect(ask.mock.calls[0]![1].buttons![1]).toBe(action === "close" ? "Chiudi senza salvare" : "Ricarica senza salvare");
  expect(editor.admit()).toBe(false);
  click(); // Electron returned the click; the helper has not consumed the response.
  const reports = vi.fn();
  await files.preflight(request, reports);
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(true);
  expect(reports.mock.lastCall![0]).toMatchObject({state:"cancel", entries:[{path:name, revision:1, status:"dirty"}]});
  expect(window.destroy).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(editor.admit()).toBe(true);
});

it("sends a separate receipt naming just the page that actually sealed", async () => {
  vi.useFakeTimers();
  const { files, page, host } = fixture();
  const silent = Object.assign(new EventEmitter(), {
    id:10, isDestroyed:() => false, getURL:page.getURL, send:vi.fn(),
  });
  host.pages = () => [page, silent];
  host.owns = candidate => candidate === page || candidate === silent;
  ipcMain.emit("files.owner", {sender:silent}, "silent-editor", true, 1);
  const state = vi.fn();
  const sealed = vi.fn();
  const attempt = files.preflight({...request, mode:"force-seal"}, state, sealed);
  await vi.advanceTimersByTimeAsync(1501);
  expect(sealed).toHaveBeenCalledOnce();
  expect(sealed.mock.calls[0]![0]).toMatchObject({type:"quit.sealed", attemptId:11,
    page:{pageLabel:"Scheda File #9"}, entries:[{owner:"editor", path:name, revision:1}]});
  expect(state.mock.calls.map(([report]) => report.state)).not.toContain("allow");
  await files.preflight({...request, release:true}, state);
  await attempt;
});

it("the helper emits a clean certificate for the remaining live owner after a clean sibling retires", async () => {
  vi.useFakeTimers();
  const {files, page, host, window, editor} = fixture();
  const survivingEditor = new EditorSeal();
  const nextPage = Object.assign(new EventEmitter(), {
    id:10, isDestroyed:():boolean=>false, getURL:page.getURL, send:vi.fn(),
  });
  host.owns = candidate => candidate === page || candidate === nextPage;
  host.pages = () => [page, nextPage];
  const inventories = vi.fn();
  files.onInventory = inventories;
  ipcMain.emit("files.owner", {sender:nextPage}, "editor-two", true, 1);

  const clean = (page:typeof nextPage, renderer:EditorSeal, ref:unknown, attempt:Parameters<EditorSeal["seal"]>[0]) => {
    const receipt = renderer.seal(attempt);
    ipcMain.emit("files.sealed", {sender:page}, ref, receipt);
    ipcMain.emit("files.flushed", {sender:page}, ref, [], receipt, [], renderer.admittedRevision());
  };
  page.send.mockImplementation((kind, ref, attempt) => {
    if (kind === "files.flush") clean(page, editor, ref, attempt);
  });
  let finish!: () => void;
  let hold = true;
  nextPage.send.mockImplementation((kind, ref, attempt) => {
    if (kind !== "files.flush") return;
    if (hold) finish = () => clean(nextPage, survivingEditor, ref, attempt);
    else clean(nextPage, survivingEditor, ref, attempt);
  });
  const state = vi.fn(), sealed = vi.fn();
  const quitting = files.preflight(request,state,sealed);
  expect(sealed.mock.lastCall![0]).toMatchObject({page:{pageLabel:"Scheda File #9"},entries:[]});
  const sealedPage = sealed.mock.lastCall![0].page;
  expect(inventories.mock.calls.map(([,evidence]) => evidence)).toContainEqual({
    kind:"clean", generation:sealedPage.generation, revision:sealedPage.revision,
    entries:[expect.objectContaining({owner:"editor",generation:sealedPage.generation,revision:1,path:name})],
  });
  window.destroy();
  expect(inventories.mock.lastCall![2]).toMatchObject([{pageLabel:"Scheda File #10"}]);
  const closing = sealed.mock.lastCall![0].page;
  expect(inventories.mock.lastCall![1]).toEqual({kind:"retired", generation:closing.generation, revision:closing.revision, clean:true});
  hold = false;
  finish();

  await quitting;
  expect(state.mock.lastCall![0]).toMatchObject({
    state:"allow", confirmed:true, entries:[], pages:[{pageLabel:"Scheda File #10"}],
  });
});

it("sends the exact closed revision with a dirty retirement on the helper wire", () => {
  const {files, window} = fixture();
  const inventories = vi.fn();
  files.onInventory = inventories;
  window.destroy();
  const [entries, evidence, pages] = inventories.mock.lastCall!;
  expect(entries).toMatchObject([{owner:"editor", revision:1, path:name, status:"closed", closed:true}]);
  expect(evidence).toEqual({kind:"retired", generation:entries[0].generation, revision:1, clean:false});
  expect(pages).toEqual([]);
});

it("does not convert the helper's isolated core-link failure into a personal Quit", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const onCoreExit = main.match(/    core\.once\("exit", \(code\) => \{[\s\S]+?\n    \}\);/)?.[0];
  const beforeQuit = main.match(/  app\.on\("before-quit", \(event\) => \{[\s\S]+?\n  \}\);/)?.[0];
  expect(onCoreExit).toBeDefined();
  expect(beforeQuit).toBeDefined();
  const core = Object.assign(new EventEmitter(), { connected:false });
  const helper = { connected:true, requestQuit:vi.fn() };
  const app = new EventEmitter();
  const preventDefault = vi.fn();
  const quit = vi.fn(() => app.emit("before-quit", {preventDefault}));
  Object.assign(app, {quit});
  const log = vi.spyOn(console,"error").mockImplementation(() => {});
  new Function("app","helper","core","unsaved",
    "let quitting = false; const forked = undefined; const browser = undefined;\n" + beforeQuit + "\n" + onCoreExit
  )(app, helper, core, {ending:false, cancelLocalActions:vi.fn()});

  // The desktop link can emit exit on socket close while the independent
  // shell link and the core process are both alive.
  core.emit("exit", 0);
  expect(log).toHaveBeenCalledWith("Cadrega core went away: its link closed");
  expect(helper.requestQuit).not.toHaveBeenCalled();
  expect(quit).toHaveBeenCalledOnce();
  expect(preventDefault).not.toHaveBeenCalled();
});

it("keeps a local Close open on a helper process exit until the shell dispatches Quit", async () => {
  vi.useFakeTimers();
  const {files, window} = fixture();
  const ask = vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue({response:0, checkboxChecked:false});
  files.guardWindow(window as never, () => true, vi.fn());
  window.emit("close", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(0);
  const local = ask.mock.calls[0]![1].signal!;
  const cleanup = files.settle("helper-exit");
  await vi.advanceTimersByTimeAsync(0);
  expect(ask).toHaveBeenCalledOnce();
  expect(local.aborted).toBe(false);
  const state = vi.fn();
  await files.preflight(request,state);
  expect(local.aborted).toBe(true);
  expect(await cleanup).toBe(false);
  expect(state.mock.lastCall![0]).toMatchObject({state:"cancel", entries:[{path:name, revision:1}]});
  expect(window.destroy).not.toHaveBeenCalled();
});

it("keeps a programmatic helper exit from covering an open shell quit sheet", async () => {
  vi.useFakeTimers();
  const {files} = fixture();
  const ask = vi.mocked(dialogs.message).mockImplementationOnce((_host, options) => new Promise(resolve => {
    options.signal!.addEventListener("abort", () => resolve({response:0, checkboxChecked:false}), {once:true});
  })).mockResolvedValue({response:0, checkboxChecked:false});
  const native = files.preflight(request, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(ask).toHaveBeenCalledOnce();
  const cleanup = files.settle("helper-exit");
  await vi.advanceTimersByTimeAsync(1501);
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(false);
  await files.preflight({...request, release:true}, vi.fn());
  await native;
  await expect(cleanup).resolves.toBe(true);
  expect(ask).toHaveBeenCalledOnce();
});

it("keeps an Electron process quit and the existing Close consent local to the helper", async () => {
  vi.useFakeTimers();
  const {files, host, window} = fixture();
  let localClick!: () => void;
  const ask = vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(resolve => {
    localClick = () => resolve({response:1, checkboxChecked:false});
  })).mockResolvedValue({response:1, checkboxChecked:false});
  files.guardWindow(window as never, () => true, vi.fn());
  window.emit("close", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(0);
  expect(ask.mock.calls[0]![1].buttons).toContain("Chiudi senza salvare");

  // Run just the production before-quit callback with a native-mode helper,
  // which can receive the foreground application's Quit event.
  const source = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const from = source.indexOf('  app.on("before-quit", (event) => {');
  const to = source.indexOf("\n  });", from);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  const app = new EventEmitter();
  const helperExit = vi.fn();
  const link = {close:vi.fn()};
  const core = Object.assign(new EventEmitter(), {connected:true});
  const helper = {closePointer:vi.fn(), requestQuit:vi.fn()};
  const quit = () => {
    const preventDefault = vi.fn();
    app.emit("before-quit", {preventDefault});
    if (!preventDefault.mock.calls.length) helperExit();
  };
  Object.assign(app, {quit});
  new Function("app", "unsaved", "host", "helper", "core", "link",
    "let quitting = false; const forked = undefined; const cleanup = async () => {};\n" + source.slice(from, to + 6)
  )(app, files, host, helper, core, link);

  quit();
  expect(helper.requestQuit).not.toHaveBeenCalled();
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(8001);
  localClick();
  await vi.advanceTimersByTimeAsync(0);
  expect(window.destroy).toHaveBeenCalledOnce();
  expect({helperExits:helperExit.mock.calls.length, closedCoreLinks:link.close.mock.calls.length}).toEqual({
    helperExits:0, closedCoreLinks:1,
  });
  // The shell never answered anything. Electron still finishes its local
  // cleanup when the base's 8 s fallback fires.
  await vi.advanceTimersByTimeAsync(8000);
  expect(helperExit).toHaveBeenCalledOnce();
  expect(helper.requestQuit).not.toHaveBeenCalled();
});

it("does not display a local helper exit prompt over a still-open final shell force prompt after the lease expires", async () => {
  vi.useFakeTimers();
  const {files} = fixture();
  const ask = vi.mocked(dialogs.message).mockResolvedValue({response:0, checkboxChecked:false});
  const reports = vi.fn();
  const force = {...request, mode:"force-seal" as const, decisionMs:1000, durationMs:5500};
  await files.preflight(force, reports);
  expect(reports.mock.lastCall![0]).toMatchObject({
    state:"allow", confirmed:true, entries:[{path:name, revision:1}],
  });
  expect(ask).not.toHaveBeenCalled();

  // The shell shows this newer draft in its final sheet and has not sent a
  // release or dropped the socket. A local Electron process exit arrives.
  const cleanup = files.settle("helper-exit");
  try {
    await vi.advanceTimersByTimeAsync(force.durationMs + 1);
    expect(ask).not.toHaveBeenCalled();
  } finally {
    await files.preflight({...force, release:true}, reports);
    await cleanup;
  }
});

it("names silent and dirty pages within one helper cleanup budget when AppKit outlives its editing lease", async () => {
  vi.useFakeTimers();
  const {files, page, editor, host} = fixture();
  const inventory = vi.fn();
  files.onInventory = inventory;
  const ask = vi.mocked(dialogs.message);
  const report = vi.fn();
  const force = {...request, mode:"force-seal" as const, decisionMs:1000, durationMs:5500};
  await files.preflight(force, report);
  await vi.advanceTimersByTimeAsync(5751);
  expect(editor.admit()).toBe(true);
  const silent = Object.assign(new EventEmitter(), {id:10, isDestroyed:():boolean=>false, getURL:page.getURL, send:vi.fn()});
  host.pages = () => [page,silent];
  host.owns = p => p === page || p === silent;
  ipcMain.emit("files.owner",{sender:silent},"other",true,1);
  const end = files.settle("helper-exit");
  expect(files.settle("helper-exit")).toBe(end);
  expect(editor.admit()).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  await expect(end).resolves.toBe(true);
  expect(files.standaloneTeardownRemaining()).toBe(6500);
  expect(inventory.mock.lastCall![0]).toMatchObject([
    {owner:"editor",revision:1,path:name,status:"dirty"},
    {owner:"page",pageLabel:"Scheda File #10",status:"unconfirmed"},
  ]);
  expect(ask).not.toHaveBeenCalled();
});

it("a replacement with only an AppKit question releases ownership only for its current ticket", async () => {
  vi.useFakeTimers();
  const {files,editor} = fixture();
  const reply = vi.fn();
  files.awaitQuestion(17);
  await files.preflight({...request,attemptId:16,release:true}, reply);
  expect(files.shellOwnsQuestion).toBe(true);
  expect(editor.admit()).toBe(true);
  await files.preflight({...request,attemptId:17,release:true}, reply);
  files.awaitQuestion(17);
  expect(files.shellOwnsQuestion).toBe(false);
  vi.mocked(dialogs.message).mockResolvedValue({response:0,checkboxChecked:false});
  await expect(files.settle("helper-exit")).resolves.toBe(false);
  expect(dialogs.message).toHaveBeenCalledOnce();
  files.awaitQuestion(18);
  files.shellDisconnected();
  expect(files.shellOwnsQuestion).toBe(false);
});

it("ends a local process quit within eight seconds even if a window vetoes the helper exit", async () => {
  vi.useFakeTimers();
  const {files,page,host} = fixture();
  files.awaitQuestion(request.attemptId);
  page.send.mockImplementation(() => {}); // No receipt. The shell still knows the draft.
  const inventory = vi.fn();
  files.onInventory = inventory;
  const source = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const beforeQuit = source.match(/  app\.on\("before-quit", \(event\) => \{[\s\S]+?\n  \}\);/)![0];
  const app = Object.assign(new EventEmitter(), {quit:vi.fn(), exit:vi.fn()});
  app.quit.mockImplementation(() => app.emit("before-quit", {preventDefault:vi.fn()}));
  const core = Object.assign(new EventEmitter(), {connected:true});
  const helper = {requestQuit:vi.fn()};
  new Function("app","unsaved","host","helper","core",
    "let quitting = false; const forked = undefined; const cleanup = () => new Promise(() => {});\n" + beforeQuit
  )(app,files,host,helper,core);
  app.quit();
  await vi.advanceTimersByTimeAsync(1500);
  expect(inventory.mock.lastCall![0]).toMatchObject([{owner:"editor",revision:1,path:name,status:"unconfirmed"}]);
  await vi.advanceTimersByTimeAsync(6499);
  expect(app.exit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(0);
  expect(dialogs.message).not.toHaveBeenCalled();
  expect(helper.requestQuit).not.toHaveBeenCalled();
});
