import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal, type QuitSeal } from "./editor-seal";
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
  vi.resetAllMocks();
});

function fixture() {
  const seal = new EditorSeal();
  const page = Object.assign(new EventEmitter(), { getURL: () => "https://example.invalid/", isDestroyed: () => false, send: vi.fn() });
  const files = new UnsavedFiles(() => ({ pages: () => [page], owns: (sender: unknown) => sender === page }) as never);
  files.installIpc();
  ipcMain.emit("files.owner", {sender:page}, "editor", true, 1);
  const name = "/fixture/seal-lifetime.txt";
  const dirty = (revision: number) => ipcMain.emit("files.unsaved", { sender: page }, [name], [{ owner: "editor", revision, bytes: String(revision) }]);
  const reply = (ticket: string, names: string[], attempt?: QuitSeal) => {
    const receipt = attempt && seal.seal(attempt);
    if (receipt) ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
    ipcMain.emit("files.flushed", { sender: page }, ticket, names, receipt,
      names.map(() => ({ owner: "editor", revision: seal.admittedRevision() })), seal.admittedRevision());
  };
  return { seal, page, files, name, dirty, reply };
}

it("releases an ordinary allow proposal when its deadline passes without commit or release", async () => {
  vi.useFakeTimers();
  const { seal, page, files, name, dirty, reply } = fixture();
  expect(seal.admit()).toBe(true);
  dirty(1);
  page.send.mockImplementation((channel, ticket, attempt) => {
    if (channel === "files.release") seal.release(ticket);
    if (channel === "files.flush") reply(ticket, [name], attempt);
  });
  vi.mocked(dialogs.message).mockResolvedValue({ response: 1, checkboxChecked: false });
  const report = vi.fn();
  await files.preflight({ type: "quit", mode: "ordinary", attemptId: 1, durationMs: 1000 }, report);
  expect(report.mock.lastCall![0]).toMatchObject({ state: "allow", files: [name] });
  expect(seal.admit()).toBe(false);

  // The helper remains running, but no terminal message arrives in either direction.
  await vi.advanceTimersByTimeAsync(1001);

  const inherited = { returnValue: null };
  ipcMain.emit("files.quitSeal", inherited);
  expect({ rendererSealed: seal.sealed(), inherited: inherited.returnValue }).toEqual({ rendererSealed: false, inherited: null });
  expect(files.committed(1)).toMatchObject({accepted:false, entries:[{path:name, revision:1}]});
});

it("does not close a formerly dirty page on a clean receipt from an unsealed revision", async () => {
  vi.useFakeTimers();
  const { seal, page, files, name, dirty, reply } = fixture();
  expect(seal.admit()).toBe(true);
  dirty(1);
  const pending: (() => void)[] = [];
  let displayedRevision = 0;
  page.send.mockImplementation((channel, ticket, attempt) => {
    if (channel === "files.release") { seal.release(ticket); return; }
    if (channel !== "files.flush") return;
    if (!displayedRevision) {
      // The first flush saved the former edit and constructed a clean reply.
      ipcMain.emit("files.unsaved", {sender:page}, [], []);
      displayedRevision = seal.admittedRevision();
      const firstReceipt = attempt && seal.seal(attempt);
      if (firstReceipt) ipcMain.emit("files.sealed", {sender:page}, ticket, firstReceipt);
      const nextEdit = seal.admit();
      if (nextEdit) pending.push(() => dirty(seal.admittedRevision()));
      ipcMain.emit("files.flushed", {sender:page}, ticket, [], firstReceipt, [], displayedRevision);
    } else {
      pending.splice(0).forEach(send => send());
      reply(ticket, [name], attempt);
    }
  });
  vi.mocked(dialogs.message).mockResolvedValue({ response: 0, checkboxChecked: false });
  const closing = files.settle("close", [page as never]);
  await vi.advanceTimersByTimeAsync(0);
  if (seal.admittedRevision() > displayedRevision) {
    expect(await closing).toBe(false);
  } else {
    expect(await closing).toBe(true);
  }
});

it("releases local close and global quit seals independently when a close overlaps a quit", () => {
  const seal = new EditorSeal();
  seal.seal({ attemptId: -1, mode: "ordinary", durationMs: 1000 });
  seal.seal({ attemptId: 1, mode: "ordinary", durationMs: 1000 });
  seal.release(-1);
  expect(seal.admit()).toBe(false);
  seal.release(1);
  expect(seal.admit()).toBe(true);
});


it("commits only the current ordinary proposal, with every page still present", async () => {
  vi.useFakeTimers();
  const {files, page, reply} = fixture();
  page.send.mockImplementation((channel, ticket, attempt) => {
    if (channel === "files.flush") reply(ticket, [], attempt);
  });
  const request = {type:"quit", mode:"ordinary", attemptId:5, durationMs: 1000} as const;
  await files.preflight(request, () => {});
  expect(files.committed(4).accepted).toBe(false);
  expect(files.committed(5)).toMatchObject({accepted:true, entries:[]});
  expect(files.committed(5).accepted).toBe(true); // Repeated delivery of the same commit.
});

it.each(["close", "reload"] as const)("waits for a sealed receipt before window %s", async action => {
  vi.useFakeTimers();
  const {page, files, reply, seal} = fixture();
  const window = Object.assign(new EventEmitter(), {webContents:page, destroy:vi.fn()});
  const navigate = vi.fn(async () => {});
  const allowed = page.getURL();
  files.guardWindow(window as never, url => url === allowed, navigate);
  const event = {preventDefault:vi.fn()};
  page.emit("will-navigate", event, allowed + "forbidden");
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(page.send).not.toHaveBeenCalled();
  if (action === "close") window.emit("close", event);
  if (action === "reload") page.emit("will-prevent-unload", event);
  const [channel, ticket, attempt] = page.send.mock.calls[0]!;
  expect(channel).toBe("files.flush");
  expect(attempt.attemptId).toBeLessThan(0);
  expect(window.destroy).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  page.send.mockImplementation((word, id) => { if (word === "files.release") seal.release(id); });
  reply(ticket, [], attempt);
  await vi.advanceTimersByTimeAsync(0);
  if (action === "close") expect(window.destroy).toHaveBeenCalledOnce();
  else expect(navigate).toHaveBeenCalledWith(allowed);
});

it("a concurrent navigation cannot release the seal held for a surface close", async () => {
  vi.useFakeTimers();
  const {files, page, reply, seal} = fixture();
  const window = Object.assign(new EventEmitter(), {webContents:page});
  const navigate = vi.fn(async () => {});
  files.guardWindow(window as never, () => true, navigate);
  page.send.mockImplementation((channel, ticket, attempt) => {
    if (channel === "files.flush") reply(ticket, [], attempt);
    if (channel === "files.release") seal.release(ticket);
  });
  expect(await files.settle("close", [page as never])).toBe(true);
  page.emit("will-navigate", {preventDefault:vi.fn()}, page.getURL());
  await vi.advanceTimersByTimeAsync(0);
  expect(navigate).not.toHaveBeenCalled();
  expect(seal.admit()).toBe(false);
});
