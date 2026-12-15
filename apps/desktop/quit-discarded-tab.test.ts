import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { UnsavedFiles } from "./unsaved-files";
import { dialogs } from "./app-host";
import { EditorSeal, type QuitSeal } from "./editor-seal";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter(), app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("does not report a closed tab whose known dirty revision was explicitly discarded", async () => {
  vi.useFakeTimers();
  const name = "/fixture/already-discarded.txt";
  const seal = new EditorSeal();
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn((channel: string, ticket: string | number, attempt?: QuitSeal) => {
      if (channel === "files.release") return seal.release(ticket as number);
      if (channel !== "files.flush") return;
      const receipt = attempt && seal.seal(attempt);
      if (receipt) ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
      ipcMain.emit("files.flushed", { sender: page }, ticket, [name], receipt, [{owner:"editor", revision:1}]);
    }),
  });
  const pages = [page];
  const held = new UnsavedFiles(() => ({ pages: () => pages, owns: (p: unknown) => p === page, workspaceTab: () => "reported-tab" }) as never);
  const inventory = vi.fn();
  held.onInventory = inventory;
  held.installIpc();
  ipcMain.emit("files.unsaved", { sender: page }, [name], [{owner:"editor", revision:1}]);

  const asks = vi.mocked(dialogs.message);
  asks.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    .mockResolvedValueOnce({ response: 1, checkboxChecked: false })
    .mockResolvedValue({ response: 0, checkboxChecked: false });
  const reports: { state: string; files: string[]; gone?: string[] }[] = [];
  const quit = (attemptId: number) => held.preflight({
    type: "quit", mode: "ordinary", attemptId, durationMs: 1000,
  }, report => reports.push(report));

  await quit(1);
  expect(reports.at(-1)).toMatchObject({ state: "cancel", files: [name] });

  // This is ShellHost.close's production interleaving around settle and destroy.
  expect(await held.settle("close", [page as never])).toBe(true);
  expect(asks.mock.calls[1]![1]).toMatchObject({ detail: expect.stringContaining(name) });
  pages.pop();
  page.emit("destroyed");

  const calls = inventory.mock.calls;
  const discarded = calls.at(-2)![1];
  expect(discarded).toMatchObject({kind:"discarded", entries:[{owner:"editor",path:name,revision:1,tabId:"reported-tab"}]});
  expect(calls.at(-1)![1]).toEqual({kind:"retired",generation:discarded.entries[0].generation,revision:1,clean:true});

  await quit(2);
  expect(reports.at(-1)).toMatchObject({ state: "allow", files: [] });
  expect(asks).toHaveBeenCalledTimes(2);
});

it("distinguishes a live dirty buffer from a vanished one at the same path in the discard confirmation", async () => {
  vi.useFakeTimers();
  const name = "/fixture/shared.txt";
  function ownedPage() {
    const seal = new EditorSeal();
    const page = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      send: vi.fn((channel: string, ticket: string | number, attempt?: QuitSeal) => {
        if (channel === "files.release") return seal.release(ticket as number);
        if (channel !== "files.flush") return;
        const receipt = attempt && seal.seal(attempt);
        if (receipt) ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
        ipcMain.emit("files.flushed", { sender: page }, ticket, [name], receipt, [{owner:"editor", revision:1}]);
      }),
    });
    return page;
  }
  const old = ownedPage();
  const live = ownedPage();
  const pages = [old, live];
  const held = new UnsavedFiles(() => ({ pages: () => pages, owns: (p: typeof live) => pages.includes(p) }) as never);
  held.installIpc();
  ipcMain.emit("files.unsaved", { sender: old }, [name], [{owner:"editor", revision:1}]);
  ipcMain.emit("files.unsaved", { sender: live }, [name], [{owner:"editor", revision:1}]);

  const asks = vi.mocked(dialogs.message);
  asks.mockResolvedValue({ response: 0, checkboxChecked: false });
  const quit = (attemptId: number) => held.preflight({
    type: "quit", mode: "ordinary", attemptId, durationMs: 1000,
  }, () => {});

  await quit(1);
  pages.shift();
  old.emit("destroyed");
  await quit(2);
  const detail = asks.mock.calls[1]![1].detail;
  expect(detail?.split("\n")).toEqual(expect.arrayContaining([name, name + " (scheda chiusa)"]));
});

it("keeps a departed name when its ordinary warning is cancelled, then includes it in the signal report", async () => {
  vi.useFakeTimers();
  const name = "/fixture/warning-cancelled.txt";
  const pages = [Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })];
  const held = new UnsavedFiles(() => ({ pages: () => [...pages], owns: () => true }) as never);
  held.installIpc();
  ipcMain.emit("files.unsaved", { sender: pages[0] }, [name], [{owner:"editor", revision:1}]);

  const reports: { attemptId: number; state: string; files: string[]; gone?: string[] }[] = [];
  const quit = (attemptId: number, mode: QuitSeal["mode"]) => held.preflight({
    type: "quit", mode, attemptId, durationMs: 1000,
  }, report => reports.push(report));
  const first = quit(1, "ordinary");
  pages.pop()!.emit("destroyed");
  const asks = vi.mocked(dialogs.message);
  asks.mockResolvedValue({ response: 0, checkboxChecked: false });

  await first;
  await quit(2, "ordinary");
  expect(asks).toHaveBeenCalledTimes(2);
  expect(reports.at(-1)).toMatchObject({ state: "cancel", gone: [name] });

  const signal = quit(3, "flush-only");
  await vi.advanceTimersByTimeAsync(1000);
  await signal;
  expect(reports.at(-1)).toMatchObject({ attemptId: 3, state: "pending", files: [name], gone: [name] });
});

it("asks again when the close prompt outlives the revision it showed", async () => {
  const name = "/fixture/document";
  let revision = 0;
  const page = Object.assign(new EventEmitter(), {isDestroyed: () => false, send: (channel: string, ticket: string, attempt: QuitSeal) => {
    if (channel !== "files.flush") return;
    const receipt = {attemptId:attempt.attemptId, revision};
    ipcMain.emit("files.sealed", {sender:page}, ticket, receipt);
    ipcMain.emit("files.flushed", {sender:page}, ticket, [name], receipt, [{owner:"editor",revision}]);
  }});
  const files = new UnsavedFiles(() => ({pages:() => [page], owns:() => true}) as never);
  files.installIpc();
  const edit = () => ipcMain.emit("files.unsaved", {sender:page}, [name], [{owner:"editor", revision:++revision}]);
  edit();
  const ask = vi.mocked(dialogs.message);
  ask.mockImplementationOnce(async () => { edit(); return {response:1, checkboxChecked:false}; })
    .mockResolvedValueOnce({response:0, checkboxChecked:false});
  expect(await files.settle("close", [page as never])).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(files.count).toBe(1);
});

it.each(["equal","different","failed","late"])("checks a departed revision against a %s fresh core read", async result => {
  vi.useFakeTimers();
  const { createHash } = await import("node:crypto");
  const digest = "sha256:" + createHash("sha256").update("draft").digest("hex");
  const page = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const other = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const pages = [other, page];
  const files = new UnsavedFiles(() => ({pages:() => pages, owns:() => true}) as never);
  const inventory = vi.fn();
  files.onInventory = inventory;
  files.installIpc();
  const path = "/fixture/old";
  const destination = "/fixture/new";
  ipcMain.emit("files.unsaved", {sender:page}, [path], [{owner:"file", revision:2, bytes:"draft",file:{cwd:"/fixture",path:"old"}}]);
  pages.pop();
  page.emit("destroyed");
  const closed = inventory.mock.lastCall![0][0];
  expect(closed).toMatchObject({path, owner:"file", revision:2, status:"closed"});
  const saved = (path: string, digest: string | null) => ipcMain.emit("files.saved", {sender:other}, {kind:"saved",source:"write",owner:"sibling",revision:8,path,digest});
  saved(destination, null); // Missing on disk.
  saved(destination, digest);
  saved(path, "sha256:" + "0".repeat(64));
  expect(inventory.mock.lastCall![0]).toEqual([closed]);
  ipcMain.emit("files.unsaved", {sender:other}, [path], [{owner:"sibling",revision:8,bytes:"draft"}]);
  saved(path, digest);
  expect(inventory.mock.lastCall![1]).toMatchObject({kind:"saved",entry:{owner:"sibling",revision:8}});
  expect(inventory.mock.lastCall![0]).toContainEqual(closed);
  ipcMain.emit("files.unsaved", {sender:other}, [], []);
  expect(inventory.mock.lastCall![0]).toEqual([closed]);
  let finish!: (value:string) => void;
  files.readVersion = vi.fn(async () => {
    if (result === "late") return new Promise<string>(done => { finish = done; });
    if (result === "failed") throw Error("unreadable");
    return result === "equal" ? digest : "other";
  });
  vi.mocked(dialogs.message).mockResolvedValue({response:0,checkboxChecked:false});
  const report = vi.fn();
  const attempt = files.preflight({type:"quit",mode:"ordinary",attemptId:9,durationMs:5000},report);
  await vi.advanceTimersByTimeAsync(1501);
  await attempt;
  if (result === "late") { finish(digest); await vi.advanceTimersByTimeAsync(0); }
  expect(files.readVersion).toHaveBeenCalledWith({cwd:"/fixture",path:"old"},expect.any(AbortSignal),expect.any(String));
  expect(report.mock.lastCall![0]).toMatchObject({state:result === "equal" ? "allow" : "cancel",
    entries:result === "equal" ? [] : [closed]});
  expect(inventory.mock.lastCall![0]).toEqual(result === "equal" ? [] : [closed]);
});

it("cancels with the latest entries when the question outlives a dirty notification", async () => {
  const original = "/fixture/shown";
  const newer = "/fixture/current";
  const page = Object.assign(new EventEmitter(), {isDestroyed: () => false,
    send: (channel: string, ticket: string, attempt: QuitSeal) => {
      if (channel !== "files.flush") return;
      const receipt = {attemptId:attempt.attemptId, revision:1};
      ipcMain.emit("files.sealed", {sender:page}, ticket, receipt);
      ipcMain.emit("files.flushed", {sender:page}, ticket, [original], receipt, [{owner:"editor", revision:1}]);
    }});
  const files = new UnsavedFiles(() => ({pages:() => [page], owns:() => true}) as never);
  files.installIpc();
  ipcMain.emit("files.unsaved", {sender:page}, [original], [{owner:"editor", revision:1}]);
  vi.mocked(dialogs.message).mockImplementationOnce(async () => {
    ipcMain.emit("files.unsaved", {sender:page}, [newer], [{owner:"editor", revision:2}]);
    return {response:0, checkboxChecked:false};
  });
  const report = vi.fn();
  await files.preflight({type:"quit", mode:"ordinary", attemptId:1, durationMs: 1000}, report);
  expect(report.mock.lastCall![0]).toMatchObject({state:"cancel", files:[newer]});
});
