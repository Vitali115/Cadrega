import { loadMainFramePreload } from "./preload-test-frame";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { contextBridge, ipcMain, ipcRenderer } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { UnsavedFiles } from "./unsaved-files";
import { dialogs } from "./app-host";
import type { QuitEntry } from "../../packages/contracts/src/shell";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: new EventEmitter(),
    ipcRenderer: Object.assign(new EventEmitter(), { sendSync: vi.fn(), send: vi.fn() }),
    contextBridge: { exposeInMainWorld: vi.fn() },
    app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {},
  };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  ipcRenderer.removeAllListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("keeps a departed entry if the helper allows but the shell declines the quit after a newer report", async () => {
  vi.useFakeTimers();
  const old = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const pages = [old];
  const files = new UnsavedFiles(() => ({ pages: () => pages, owns: (p: typeof old) => pages.includes(p) }) as never);
  files.installIpc();
  const departed = "/fixture/departed.txt";
  ipcMain.emit("files.unsaved", { sender: old }, [departed], [{ owner: "old", revision: 1, bytes: "draft" }]);
  pages.pop();
  old.emit("destroyed");

  let latest: QuitEntry[] = [];
  files.onInventory = entries => { latest = entries; };
  const reports: { state: string; entries: QuitEntry[] }[] = [];
  vi.mocked(dialogs.message).mockResolvedValue({ response: 1, checkboxChecked: false });
  await files.preflight({ type: "quit", attemptId: 1, mode: "ordinary", durationMs: 1000 },
    report => reports.push(report));
  expect(reports.at(-1)).toMatchObject({ state: "allow", entries: [{ path: departed, status: "closed" }] });

  // A late chooser invocation is refused under the seal. Its new inventory
  // makes the shell reject the earlier allow. It sends release to stay open.
  await expect(files.writes.run("/fixture/late.txt", async () => {})).rejects.toThrow("sospeso");
  expect(latest).toEqual(expect.arrayContaining([expect.objectContaining({ path: "/fixture/late.txt" })]));
  await files.preflight({ type: "quit", attemptId: 1, mode: "ordinary", release: true, durationMs: 0 }, () => {});
  vi.mocked(dialogs.message).mockResolvedValue({ response: 0, checkboxChecked: false });
  await files.preflight({ type: "quit", attemptId: 2, mode: "ordinary", durationMs: 1000 },
    report => reports.push(report));
  expect(reports.at(-1)).toMatchObject({ state: "cancel", entries: [expect.objectContaining({ path: departed, status: "closed" })] });
});

it("does not destroy a page on close consent while its later revision is in transit to the helper", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => ipcRenderer.emit(channel, {}, ...args),
  });
  const pages = [page];
  const files = new UnsavedFiles(() => ({ pages: () => pages, owns: (p: typeof page) => pages.includes(p) }) as never);
  files.installIpc();
  vi.mocked(ipcRenderer.sendSync).mockImplementation(channel => {
    const event = { sender: page, returnValue: null };
    ipcMain.emit(channel, event);
    return event.returnValue;
  });
  const pending: (() => void)[] = [];
  let delayDirty = false;
  vi.mocked(ipcRenderer.send).mockImplementation((channel, ...args) => {
    const deliver = () => { ipcMain.emit(channel, { sender: page }, ...args); };
    if (delayDirty && channel === "files.unsaved") pending.push(deliver);
    else deliver();
  });
  vi.resetModules();
  await loadMainFramePreload(() => import("./preload"));
  const editor = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0]![1].files;
  const name = "/fixture/close.txt";
  let revision = 1;
  editor.onFlush(async () => ({names:[name], documents:[{owner:"editor", revision}]}));
  expect(editor.admitEdit()).toBe(true);
  editor.setUnsaved([name], [{ owner: "editor", revision: 1, bytes: "shown" }]);

  let consent!: () => void;
  const asks = vi.mocked(dialogs.message);
  asks.mockImplementationOnce(() => new Promise(resolve => {
    consent = () => resolve({ response: 1, checkboxChecked: false });
  })).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
  const close = files.settle("close", [page as never]).then(allowed => {
    if (allowed) { pages.pop(); page.emit("destroyed"); }
    return allowed;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(asks).toHaveBeenCalledOnce();

  delayDirty = true;
  const laterEdit = editor.admitEdit();
  if (laterEdit) revision++;
  if (laterEdit) editor.setUnsaved([name], [{ owner: "editor", revision: 2, bytes: "not shown" }]);
  consent();
  await vi.advanceTimersByTimeAsync(0);
  pending.forEach(deliver => deliver());

  if (laterEdit) {
    expect(await close).toBe(false);
    expect(asks).toHaveBeenCalledTimes(2);
  } else {
    expect(await close).toBe(true);
  }
});

it("retires a clean page without a phantom closed entry after a stalled quit", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const pages = [page];
  const files = new UnsavedFiles(() => ({ pages: () => pages, owns: (p: typeof page) => pages.includes(p) }) as never);
  files.installIpc();
  const name = "/fixture/completed.txt";
  ipcMain.emit("files.unsaved", { sender: page }, [name], [{ owner: "editor", revision: 1, bytes: "finished" }]);

  const reports: { state: string; entries: QuitEntry[] }[] = [];
  const quit = (attemptId: number) => files.preflight({
    type: "quit", attemptId, mode: "ordinary", durationMs: 1000,
  }, report => reports.push(report));

  const stalled = quit(1);
  await vi.advanceTimersByTimeAsync(1000);
  await stalled;

  // The already-started write finished after the earlier preflight expired.
  ipcMain.emit("files.saved", { sender: page }, {
    kind: "saved", source:"write", owner:"editor", revision:1, path: name, digest: "sha256:" + createHash("sha256").update("finished").digest("hex"),
  });
  ipcMain.emit("files.unsaved", { sender: page }, [], []);
  page.send.mockImplementation((channel, ticket, attempt) => {
    if (channel !== "files.flush") return;
    const receipt = {attemptId:attempt.attemptId, revision:1};
    ipcMain.emit("files.sealed", {sender:page}, ticket, receipt);
    ipcMain.emit("files.flushed", {sender:page}, ticket, [], receipt, []);
  });
  expect(await files.settle("close", [page as never])).toBe(true);
  pages.pop();
  page.emit("destroyed");

  vi.mocked(dialogs.message).mockResolvedValue({ response: 0, checkboxChecked: false });
  await quit(2);
  expect(reports.at(-1)).toMatchObject({ state: "allow", entries: [] });
  expect(dialogs.message).not.toHaveBeenCalled();
});

it("distinguishes two renderer documents that reuse the same session ID and revision across navigation", () => {
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const files = new UnsavedFiles(() => ({ pages: () => [page], owns: (p: typeof page) => p === page }) as never);
  files.installIpc();
  let snapshot: QuitEntry[] = [];
  files.onInventory = entries => { snapshot = entries; };

  const name = "/fixture/reloaded.txt";
  ipcMain.emit("files.unsaved", { sender: page }, [name], [{ owner: "1", revision: 1, bytes: "former" }]);
  page.emit("did-navigate");
  ipcMain.emit("files.unsaved", { sender: page }, [name], [{ owner: "1", revision: 1, bytes: "latter" }]);

  expect(snapshot).toHaveLength(2);
  expect(snapshot.map(entry => entry.status)).toEqual(["closed", "dirty"]);
  expect(new Set(snapshot.map(entry => entry.generation)).size).toBe(2);
});

it.each(["quit", "close", "reload"] as const)("keeps all three keyboard shortcuts safe when discarding on %s", async action => {
  const path = "/fixture/conflict";
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (channel: string, ticket: string, attempt: {attemptId:number}) => {
      if (channel !== "files.flush") return;
      const receipt = {attemptId:attempt.attemptId, revision:1};
      ipcMain.emit("files.sealed", {sender:page}, ticket, receipt);
      ipcMain.emit("files.flushed", {sender:page}, ticket, [path], receipt, [{owner:"editor",revision:1}]);
    },
  });
  const files = new UnsavedFiles(() => ({pages: () => [page], owns: () => true}) as never);
  files.installIpc();
  ipcMain.emit("files.unsaved", {sender:page}, [path], [{owner:"editor", revision:1}]);
  vi.mocked(dialogs.message).mockResolvedValue({response:0, checkboxChecked:false});
  expect(await files.settle(action, [page as never])).toBe(false);
  const [, options] = vi.mocked(dialogs.message).mock.calls[0]!;
  const discard = options.buttons!.findIndex(button => button.includes("senza salvare"));
  expect(discard).toBeGreaterThanOrEqual(0);
  for (const key of [options.defaultId, options.focusId, options.cancelId]) {
    expect(key).toBeDefined();
    expect(key).not.toBe(discard);
  }
  expect(options.buttons![options.cancelId!]).toBe("Annulla");
});

it("keeps a force seal after collection until the shell releases it", async () => {
  vi.useFakeTimers();
  const name = "/fixture/unconfirmed";
  const page = Object.assign(new EventEmitter(), {isDestroyed: () => false, send: vi.fn()});
  const files = new UnsavedFiles(() => ({pages: () => [page], owns: () => true}) as never);
  files.installIpc();
  ipcMain.emit("files.unsaved", {sender:page}, [name], [{owner:"editor", revision:2, bytes:"draft"}]);
  const request = {type:"quit" as const, mode:"force-seal" as const, attemptId:3, decisionMs:100, durationMs:4600};
  const report = vi.fn();
  const collecting = files.preflight(request, report);
  await vi.advanceTimersByTimeAsync(100);
  await collecting;
  expect(report.mock.lastCall![0].entries[0]).toMatchObject({path:name, status:"unconfirmed"});
  const preload = {returnValue:null};
  ipcMain.emit("files.quitSeal", preload);
  expect(preload.returnValue).toEqual({attemptId:3, mode:"force-seal", durationMs:4600});
  await files.preflight({...request, release:true}, report);
  ipcMain.emit("files.quitSeal", preload);
  expect(preload.returnValue).toBeNull();
});

it("rejects a filename-only report without inventing an owner", () => {
  const path = "/fixture/shared";
  const pages = [0, 1].map(() => Object.assign(new EventEmitter(), {isDestroyed: () => false}));
  const [old, live] = pages;
  const files = new UnsavedFiles(() => ({pages: () => pages, owns: () => true}) as never);
  const inventory = vi.fn();
  files.onInventory = inventory;
  files.installIpc();
  ipcMain.emit("files.unsaved", {sender:old}, [path]);
  old!.emit("destroyed");
  ipcMain.emit("files.unsaved", {sender:live}, [path], [{owner:"editor", revision:1, bytes:"mine"}]);
  ipcMain.emit("files.saved", {sender:live}, {kind:"saved",source:"write",owner:"editor",revision:1,path,digest:"sha256:"+createHash("sha256").update("mine").digest("hex")});
  expect(inventory.mock.lastCall![0]).toEqual([expect.objectContaining({path, owner:"editor", status:"dirty"})]);
});
