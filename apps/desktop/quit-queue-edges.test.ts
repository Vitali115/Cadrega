import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal, RECEIPT_WAIT_MS, type QuitSeal } from "./editor-seal";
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

const request = {type:"quit", attemptId:9, mode:"ordinary", decisionMs:10500, durationMs:15000} as const;

function page(id: number) {
  return Object.assign(new EventEmitter(), {
    id, isDestroyed: ():boolean => false, isCrashed: ():boolean => false, send: vi.fn(),
  });
}

function fixture() {
  const first = page(1);
  const pages = [first];
  const files = new UnsavedFiles(() => ({pages:()=>pages, owns:(page:typeof first)=>pages.includes(page)}) as never);
  files.installIpc();
  const register = (page:typeof first, editor:EditorSeal) => {
    const event = { sender:page, returnValue:null as QuitSeal | "registered" | null };
    ipcMain.emit("files.owner", event, "document-" + page.id, true, 1);
    if (event.returnValue && event.returnValue !== "registered") editor.seal(event.returnValue);
    return event.returnValue;
  };
  const firstEditor = new EditorSeal();
  register(first, firstEditor);
  return { first, pages, files, register, firstEditor };
}

it("native Quit aborts Close and collects before the renderer crashes", async () => {
  vi.useFakeTimers();
  const {first, files} = fixture();
  const ask = vi.mocked(dialogs.message);
  let dismiss!: () => void;
  ask.mockImplementation((_host, options) => new Promise(resolve => {
    dismiss = () => resolve({response:0,checkboxChecked:false});
    options.signal?.addEventListener("abort", dismiss, {once:true});
  }));
  ipcMain.emit("files.unsaved", {sender:first}, ["/fixture/close.txt"], [{owner:"document-1",revision:1}]);
  const local = files.settle("close", [first as never]);
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0]![1].buttons).toContain("Chiudi senza salvare");
  const reports = vi.fn();
  const quitting = files.preflight(request, reports);
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(true);
  expect(reports.mock.lastCall![0]).toMatchObject({state:"pending", attemptId:9, files:["/fixture/close.txt"]});

  try {
    // Losing the renderer leaves the BrowserWindow and its separate modal alive.
    first.isCrashed = () => true;
    first.emit("render-process-gone");
    await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS + 1);
    expect(await local).toBe(false);
    expect(ask.mock.lastCall![1].buttons).toContain("Esci senza salvare");
    expect(ask.mock.lastCall![1].detail).toContain("/fixture/close.txt (scheda chiusa)");
  } finally {
    dismiss();
    await local;
    await quitting;
  }
});

it("does not issue a whole quit lease to a newly opened document after the authority elapsed but the timers have not run", async () => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  let monotonic = 0;
  vi.spyOn(performance,"now").mockImplementation(() => monotonic);
  const {first, pages, files, register, firstEditor} = fixture();
  first.send.mockImplementation((kind, ref, ticket) => {
    if (kind === "files.release") return firstEditor.release(ref);
    if (kind !== "files.flush") return;
    const receipt = firstEditor.seal(ticket);
    ipcMain.emit("files.sealed", {sender:first}, ref, receipt);
    ipcMain.emit("files.flushed", {sender:first}, ref, [], receipt, [], firstEditor.admittedRevision());
  });
  const reports = vi.fn();
  await files.preflight(request, reports);
  expect(reports.mock.lastCall![0]).toMatchObject({state:"allow", entries:[]});
  expect(files.committed(9).accepted).toBe(true);

  // All clocks progressed by 15.251s. Registration is the next runnable
  // callback in the helper, ahead of its expiry timer. Release was lost.
  monotonic = 15251;
  expect(firstEditor.admit()).toBe(true);
  const second = page(2);
  const born = new EditorSeal();
  pages.push(second);
  const receipt = register(second, born);
  expect({receipt, admitted:born.admit()}).toEqual({receipt:"registered", admitted:true});
});

it.each(["did-navigate","render-process-gone","destroyed"])("ends the local discard sheet on %s and retains its named draft", async event => {
  vi.useFakeTimers();
  const {first, files} = fixture();
  const name = "/fixture/departed.txt";
  ipcMain.emit("files.unsaved", {sender:first}, [name], [{owner:"document-1", revision:7}]);
  let late!: () => void;
  const ask = vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(resolve => {
    late = () => resolve({response:1,checkboxChecked:false});
  })).mockResolvedValue({response:0,checkboxChecked:false});
  const local = files.settle("reload", [first as never]);
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(ask.mock.lastCall![1].buttons).toContain("Ricarica senza salvare");
  first.emit(event);
  expect(ask.mock.lastCall![1].signal?.aborted).toBe(true);
  expect(await local).toBe(false);
  late();
  const report = vi.fn();
  await files.preflight(request,report);
  expect(report.mock.lastCall![0]).toMatchObject({state:"cancel",entries:[{path:name,status:"closed",revision:7}]});
});
