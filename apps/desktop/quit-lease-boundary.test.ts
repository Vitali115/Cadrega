import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { EditorSeal, PAGE_MARGIN_MS, RECEIPT_WAIT_MS, type QuitSeal } from "./editor-seal";
import { UnsavedFiles } from "./unsaved-files";
import { dialogs } from "./app-host";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter(), app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function fixture() {
  const editor = new EditorSeal();
  const page = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => false, getURL: () => "https://fixture.test/", send: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), { webContents: page, destroy: vi.fn() });
  const files = new UnsavedFiles(() => ({ pages: () => [page], owns: () => true }) as never);
  const name = "/fixture/lease.txt";
  files.installIpc();
  let sequence = 0;
  const owner = (id: string, open: boolean) => {
    const event = { sender: page, returnValue: null as QuitSeal | "registered" | null };
    ipcMain.emit("files.owner", event, id, open, ++sequence);
    if (event.returnValue && event.returnValue !== "registered") editor.seal(event.returnValue);
  };
  const dirty = (revision: number) => ipcMain.emit("files.unsaved", { sender: page }, [name], [{ owner: "editor", revision, bytes: String(revision) }]);
  return { editor, page, window, files, name, owner, dirty };
}

function answerClean(page: unknown, editor: EditorSeal, ticket: string, receipt: unknown) {
  ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
  ipcMain.emit("files.flushed", { sender: page }, ticket, [], receipt, [], editor.admittedRevision());
}

it("does not acknowledge an ordinary commit when wall-clock skew already reopened the renderer", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  const { files, page, editor, owner, dirty } = fixture();
  owner("editor", true);
  const helperClock = Date.now.bind(Date);
  let rendererContext = false;
  vi.spyOn(Date, "now").mockImplementation(() => helperClock() + (rendererContext ? 300 : 0));
  const atRenderer = <T>(work: () => T) => {
    rendererContext = true;
    try { return work(); } finally { rendererContext = false; }
  };
  page.send.mockImplementation((kind: string, arg: string | number, attempt: QuitSeal | number) => {
    if (kind === "files.flush")
      answerClean(page, editor, String(arg), atRenderer(() => editor.seal(attempt as QuitSeal)));
  });
  const request = { type: "quit", attemptId: 1, mode: "ordinary", decisionMs: 1000, durationMs: 5500 } as const;
  const states = vi.fn();
  await files.preflight(request, states);
  expect(states.mock.lastCall![0]).toMatchObject({ state: "allow", entries: [] });

  await vi.advanceTimersByTimeAsync(951);
  const admitted = atRenderer(() => editor.admit());
  const outbound = admitted ? () => dirty(1) : () => {};
  const ack = files.committed(1);
  outbound(); // The next edit's report was still in flight when the helper answered.
  expect({ admitted, accepted: ack.accepted }).toEqual({ admitted: false, accepted: true });
});

it("a delivered cancel releases the seal even if the renderer temporarily has no open document", async () => {
  vi.useFakeTimers();
  const { files, page, editor, owner } = fixture();
  owner("editor", true);
  page.send.mockImplementation((kind: string, arg: number | string, seal: QuitSeal) => {
    if (kind === "files.flush") answerClean(page, editor, String(arg), editor.seal(seal));
    if (kind === "files.release") editor.release(Number(arg));
  });
  const request = { type: "quit", attemptId: 1, mode: "ordinary", durationMs: 2000 } as const;
  await files.preflight(request, () => {});
  expect(editor.sealed()).toBe(true);
  owner("editor", false);
  await files.preflight({ ...request, release: true }, () => {});
  owner("editor-2", true);
  expect(editor.admit()).toBe(true);
});

it("offers only one discard prompt when close and reload overlap on the same page", async () => {
  vi.useFakeTimers();
  const { files, page, window, owner, dirty } = fixture();
  owner("editor", true);
  dirty(1);
  const answers: (() => void)[] = [];
  const ask = vi.mocked(dialogs.message).mockImplementation(() => new Promise(resolve => {
    answers.push(() => resolve({ response: 0, checkboxChecked: false }));
  }));
  files.guardWindow(window as never, () => true, vi.fn());
  const event = { preventDefault: vi.fn() };
  window.emit("close", event);
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(ask).toHaveBeenCalledOnce();
  page.emit("will-prevent-unload", event);
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  try { expect(ask).toHaveBeenCalledOnce(); }
  finally {
    for (const cancel of answers) cancel();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("names the last reported edit at quit after an allowed main-frame navigation", async () => {
  const { files, page, window, dirty, name } = fixture();
  dirty(1);
  files.guardWindow(window as never, () => true, vi.fn());
  const event = { preventDefault: vi.fn() };
  page.emit("will-navigate", event, page.getURL());
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(page.send).not.toHaveBeenCalled();
  page.emit("did-navigate");
  vi.mocked(dialogs.message).mockResolvedValue({ response: 0, checkboxChecked: false });
  const states = vi.fn();
  await files.preflight({ type: "quit", mode: "ordinary", attemptId: 1, durationMs: 1000 }, states);
  expect(states.mock.lastCall![0]).toMatchObject({ state: "cancel", entries: [{ path: name, status: "closed" }] });
});

it("uses the monotonic admission check when the release timers have not run", () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const editor = new EditorSeal();
  let monotonic = 0;
  vi.spyOn(performance, "now").mockImplementation(() => monotonic);
  editor.seal({ attemptId: -1, mode: "ordinary", durationMs: 500 });
  editor.seal({ attemptId: 1, mode: "ordinary", durationMs: 1000 });
  monotonic = 751;
  expect(editor.admit()).toBe(false);
  // The local close ticket already expired independently of the global quit.
  editor.release(1);
  expect(editor.admit()).toBe(true);
  // An expired local ticket cannot be renewed by a duplicate delivery.
  expect(editor.seal({ attemptId: -1, mode: "ordinary", durationMs: 1000 })).toBeUndefined();
});

it.each(["quit", "close"] as const)("checks every 50 ms of the %s authority with independent wall-clock jumps", async kind => {
  vi.useFakeTimers();
  const {files, page, editor, owner} = fixture();
  owner("editor", true);
  const duration = kind === "quit" ? 15000 : RECEIPT_WAIT_MS;
  const margin = PAGE_MARGIN_MS;
  const started = performance.now();
  let inRenderer = false;
  const realWall = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => {
    const jump = Math.floor((performance.now() - started) / 100) % 2 ? 8000 : -9000;
    return realWall + (inRenderer ? jump : -jump);
  });
  page.send.mockImplementation((word, ref, ticket) => {
    if (word === "files.release") return editor.release(ref);
    if (word !== "files.flush") return;
    expect(Object.keys(ticket).sort()).toEqual(["attemptId","durationMs","mode"]);
    setTimeout(() => {
      inRenderer = true;
      const receipt = editor.seal(ticket);
      inRenderer = false;
      answerClean(page, editor, ref, receipt);
    }, 200);
  });
  const reports = vi.fn();
  const work = kind === "quit"
    ? files.preflight({type:"quit",mode:"ordinary",attemptId:1,durationMs:duration,decisionMs:10500}, reports)
    : files.settle("close",[page as never]);
  for (let t=0; t<=duration+margin+250; t+=50) {
    if (t) await vi.advanceTimersByTimeAsync(50);
    if (kind === "quit" && t === 250) {
      expect(reports.mock.lastCall![0]).toMatchObject({state:"allow",entries:[]});
      expect(files.committed(1).accepted).toBe(true);
    }
    inRenderer = true;
    expect(editor.admit(), "offered at " + t).toBe(t < 200 || t >= duration+200+margin);
    inRenderer = false;
  }
  await work;
});

it("keeps the original preload endpoint and gives a fresh preload the whole duration on delayed registration", async () => {
  vi.useFakeTimers();
  const {files, page, owner, editor} = fixture();
  owner("editor", true);
  page.send.mockImplementation((word, ref, ticket) => {
    if (word === "files.flush") answerClean(page, editor, ref, editor.seal(ticket));
  });
  await files.preflight({type:"quit",mode:"ordinary",attemptId:1,durationMs:15000,decisionMs:10500}, vi.fn());
  expect(files.committed(1).accepted).toBe(true);
  await vi.advanceTimersByTimeAsync(12000);
  const register = {sender:page,returnValue:null as QuitSeal|null};
  ipcMain.emit("files.owner", register, "new-editor", true, 2);
  expect(register.returnValue?.durationMs).toBe(15000);
  editor.seal(register.returnValue!); // The duplicate cannot extend the first lease.
  const fresh = new EditorSeal();
  fresh.seal(register.returnValue!);
  await vi.advanceTimersByTimeAsync(3000 + PAGE_MARGIN_MS - 1);
  expect([editor.admit(),fresh.admit()]).toEqual([false,false]);
  await vi.advanceTimersByTimeAsync(1);
  expect([editor.admit(),fresh.admit()]).toEqual([true,false]);
  await vi.advanceTimersByTimeAsync(12000);
  expect(fresh.admit()).toBe(true);
});

it("delivers a release after helper expiry to an ownerless preload still within its margin", async () => {
  vi.useFakeTimers();
  const {files,page,editor,owner} = fixture();
  owner("editor", true);
  page.send.mockImplementation((word, ref, ticket) => {
    if (word === "files.flush") answerClean(page, editor, ref, editor.seal(ticket));
    if (word === "files.release") editor.release(ref);
  });
  const request = {type:"quit" as const, mode:"ordinary" as const, attemptId:1, durationMs:1000};
  await files.preflight(request, vi.fn());
  expect(files.committed(1).accepted).toBe(true);
  owner("editor", false);
  await vi.advanceTimersByTimeAsync(1001);
  expect(editor.admit()).toBe(false);
  await files.preflight({...request, release:true}, vi.fn());
  expect(editor.admit()).toBe(true);
});

it("drops close while a stalled reload's retry prompt is still open", async () => {
  vi.useFakeTimers();
  const {files,page,window,editor,owner} = fixture();
  owner("editor", true);
  Object.assign(page, {stop:vi.fn()});
  page.send.mockImplementation((word, ref, ticket) => {
    if (word === "files.flush") answerClean(page, editor, ref, editor.seal(ticket));
    if (word === "files.release") editor.release(ref);
  });
  let cancel!: () => void;
  const ask = vi.mocked(dialogs.message).mockImplementation(() => new Promise(resolve => {
    cancel = () => resolve({response:0,checkboxChecked:false});
  }));
  files.guardWindow(window as never, () => true, () => new Promise(() => {}));
  page.emit("will-prevent-unload", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(ask).toHaveBeenCalledOnce();
  window.emit("close", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(window.destroy).not.toHaveBeenCalled();
  cancel();
  await vi.advanceTimersByTimeAsync(0);
  expect(editor.admit()).toBe(true);
});
