import { loadMainFramePreload } from "./preload-test-frame";
import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal, PAGE_MARGIN_MS, RECEIPT_WAIT_MS, type QuitSeal } from "./editor-seal";
import { UnsavedFiles } from "./unsaved-files";
import type { DirtySnapshot, QuitEntry } from "../../packages/contracts/src/shell";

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
  const editor = new EditorSeal();
  const page = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: (): boolean => false, getURL: () => "https://fixture.test/", send: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), { webContents: page, destroy: vi.fn() });
  const pages = [page];
  const files = new UnsavedFiles(() => ({ pages: () => pages, owns: (candidate:typeof page) => pages.includes(candidate) }) as never);
  files.installIpc();
  const name = "/fixture/unresponsive.txt";
  const doc = { owner: "editor", revision: 1, bytes: "unsaved" };
  const reportDirty = () => ipcMain.emit("files.unsaved", { sender: page }, [name], [doc]);
  const reply = (channel: string, ticket: string, attempt: QuitSeal) => {
    if (channel === "files.release") { editor.release(Number(ticket)); return; }
    if (channel !== "files.flush") return;
    const receipt = editor.seal(attempt);
    ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
    ipcMain.emit("files.flushed", { sender: page }, ticket, [], receipt, [], editor.admittedRevision());
  };
  return { files, page, pages, window, editor, name, reportDirty, reply };
}

it("closes an owned surface without a document without waiting for a renderer round trip", async () => {
  vi.useFakeTimers();
  const { window, files, page } = fixture();
  files.guardWindow(window as never, () => true, vi.fn());
  const event = { preventDefault: vi.fn() };
  window.emit("close", event);
  await vi.advanceTimersByTimeAsync(0);
  expect({ destroyed: window.destroy.mock.calls.length, sent: page.send.mock.calls.length }).toEqual({ destroyed: 1, sent: 0 });
});

it.each(["close", "quit", "reload"] as const)(
  "offers a named way to proceed on %s when a dirty page never answers",
  async action => {
    vi.useFakeTimers();
    const { files, page, name, reportDirty } = fixture();
    reportDirty();
    const ask = vi.mocked(dialogs.message).mockResolvedValue({ response: 1, checkboxChecked: false });
    const leaving = files.settle(action, [page as never]);
    await vi.advanceTimersByTimeAsync(4000);
    expect({ permitted: await leaving, detail: ask.mock.lastCall?.[1].detail }).toMatchObject({
      permitted: true, detail: expect.stringContaining(name),
    });
  },
);

it("keeps the old editor usable while an allowed main-frame navigation is stalled", async () => {
  vi.useFakeTimers();
  const { files, page, window, editor, reply } = fixture();
  page.send.mockImplementation(reply);
  let finish!: () => void;
  const navigation = new Promise<void>(resolve => { finish = resolve; });
  const navigate = vi.fn(() => navigation);
  files.guardWindow(window as never, () => true, navigate);
  page.emit("will-navigate", { preventDefault: vi.fn() }, page.getURL());
  await vi.advanceTimersByTimeAsync(0);
  expect(navigate).not.toHaveBeenCalled();
  expect(editor.sealed()).toBe(false);
  try {
    await vi.advanceTimersByTimeAsync(4001);
    expect(editor.sealed()).toBe(false);
  } finally {
    finish();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("recovers editing if the helper accepted a commit but no receipt or release crosses the connection", async () => {
  vi.useFakeTimers();
  const { files, page, editor, reply } = fixture();
  page.send.mockImplementation(reply);
  ipcMain.emit("files.owner", {sender:page}, "clean-editor", true, 1);
  const request = { type: "quit", mode: "ordinary", attemptId: 1, durationMs: 1000 } as const;
  const reports = vi.fn();
  await files.preflight(request, reports);
  expect(reports.mock.lastCall![0]).toMatchObject({ state: "allow", files: [] });
  await vi.advanceTimersByTimeAsync(999);
  expect(files.committed(request.attemptId).accepted).toBe(true);
  // Neither the ACK nor the write of the shell's later release reaches its recipient.
  await vi.advanceTimersByTimeAsync(1001);
  expect(editor.admit()).toBe(true);
});

it("identifies a named owner that disappears during force collection as unconfirmed", async () => {
  vi.useFakeTimers();
  const { files, page, name, reportDirty } = fixture();
  reportDirty();
  const reports = vi.fn();
  const collecting = files.preflight({
    type: "quit", mode: "force-seal", attemptId: 1, durationMs: 1000,
  }, reports);
  page.isDestroyed = () => true;
  page.emit("destroyed");
  await collecting;
  expect(reports.mock.lastCall![0].entries).toContainEqual(
    expect.objectContaining({ path: name, status: "unconfirmed", closed:true, pageLabel: "Scheda File #42" }),
  );
});

it("allows main-frame navigation even if an owner cannot answer", async () => {
  const {files,page,window,reportDirty} = fixture();
  reportDirty();
  files.guardWindow(window as never, () => true, vi.fn());
  const event = {preventDefault:vi.fn()};
  page.emit("will-navigate", event, page.getURL());
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(page.send).not.toHaveBeenCalled();
});

// Each document gets a separate instance of the production preload. Only the
// Electron transport is simulated, so dropped messages pass through the real
// registration, seal timers, flush callback and edit-admission check.
async function preloadOwner(page: ReturnType<typeof fixture>["page"], deliver: (word:string, send:()=>void) => void) {
  const bus = Object.assign(new EventEmitter(), {
    send: (word:string, ...args:unknown[]) => deliver(word, () => ipcMain.emit(word, {sender:page}, ...args)),
    sendSync: (word:string, ...args:unknown[]) => {
      const event = {sender:page, returnValue:undefined};
      deliver(word, () => ipcMain.emit(word, event, ...args));
      if (word !== "files.owner") return event.returnValue;
      let received: unknown;
      deliver("files.owner.receipt", () => { received = event.returnValue; });
      return received;
    },
  });
  const exposeInMainWorld = vi.fn();
  vi.resetModules();
  vi.doMock("electron", () => ({ipcRenderer:bus, contextBridge:{exposeInMainWorld}, webUtils:{}}));
  await loadMainFramePreload(() => import("./preload"));
  page.send.mockImplementation((word, ...args) => deliver(word, () => bus.emit(word, {}, ...args)));
  return exposeInMainWorld.mock.calls[0]![1].files as {
    owner: (id:string, open:boolean) => void;
    admitEdit: () => boolean;
    setUnsaved: (names:string[], docs:DirtySnapshot["documents"]) => void;
    onFlush: (flush:()=>Promise<DirtySnapshot>) => void;
  };
}

const tickets = ["ordinary", "force-seal", "flush-only", "close", "reload", "quit"] as const;
const matrix = tickets.flatMap(kind => {
  const native = kind === "ordinary" || kind === "force-seal" || kind === "flush-only";
  const messages = ["files.owner", "files.owner.receipt", "files.unsaved", "files.flush", "files.sealed", "files.flushed"];
  if (native) messages.push("quit", "quit.state");
  if (kind === "ordinary") messages.push("quit.commit", "quit.committed");
  if (kind === "ordinary" || kind === "force-seal") messages.push("quit.release");
  if (kind !== "flush-only") messages.push("files.release");
  return messages.flatMap(message => (["drop","late"] as const).map(fault => ({kind, message, fault, native})));
});

it.each(matrix)("$kind with $fault $message preserves the inventory and eventually opens editing", async ({kind,message,fault,native}) => {
  vi.useFakeTimers();
  const {files,page,pages,name} = fixture();
  const request = {type:"quit" as const, mode:native ? kind as QuitSeal["mode"] : "ordinary" as const,
    attemptId:9, decisionMs: RECEIPT_WAIT_MS+500, durationMs: 4000};
  const decisionEnd = performance.now() + request.decisionMs;
  const late: (() => void)[] = [];
  let intercepted = 0;
  const deliver = (word:string, work:()=>void) => {
    if (word !== message) return work();
    intercepted++;
    if (fault === "late") late.push(work);
  };
  let inventory: string[] = [];
  const generations = new Map<string, string>();
  files.onInventory = (entries, _evidence, roster) => {
    for (const entry of roster) generations.set(entry.pageLabel!, entry.generation);
    deliver("quit.inventory", () => { inventory = entries.map(e => e.path); });
  };
  const editor = await preloadOwner(page, deliver);
  const doc = {owner:"editor", revision:1};
  editor.owner(doc.owner, true);
  // Registration must be the only evidence for this clean owner.
  const clean = message === "files.owner" || message === "files.owner.receipt";
  if (!clean) {
    expect(editor.admitEdit()).toBe(true);
    editor.setUnsaved([name], [doc]);
  }
  editor.onFlush(async () => clean ? {names:[], documents:[]} : {names:[name], documents:[doc]});
  const ask = vi.mocked(dialogs.message).mockResolvedValue({response:message === "files.release" && !native ? 0 : 1, checkboxChecked:false});
  const log = vi.spyOn(console,"warn").mockImplementation(() => {});
  const seen: {state:string; entries:QuitEntry[]; stalled:boolean}[] = [];
  let committed = false;
  let operation: Promise<unknown> | undefined;
  let local: boolean | undefined;
  const release = () => deliver("quit.release", () => {
    void files.preflight({...request, release:true}, () => {});
  });
  if (native) {
    deliver("quit", () => {
      operation = files.preflight(request, report => deliver("quit.state", () => {
        if (performance.now() >= decisionEnd) return;
        seen.push({state:report.state, entries:report.entries, stalled:!!report.stalled});
        if (report.state !== "allow") return;
        if (message === "quit.release" || message === "files.release") return;
        if (kind === "ordinary" && performance.now() < decisionEnd) deliver("quit.commit", () => {
          const result = files.committed(request.attemptId);
          deliver("quit.committed", () => { committed = result.accepted && performance.now() < decisionEnd; });
        });
      }));
    });
  } else operation = files.settle(kind as "close"|"reload"|"quit", kind === "quit" ? undefined : [page as never]).then(ok => { local = ok; if (ok) { pages.splice(pages.indexOf(page),1); page.emit("destroyed"); } });
  await vi.advanceTimersByTimeAsync(0);
  if (message === "quit.release" || (message === "files.release" && native)) release();
  if (!native) await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  // A fresh preload inherits the remaining duration when its document registers.
  const another = Object.assign(new EventEmitter(), {id:43, isDestroyed:()=>false, getURL:page.getURL, send:vi.fn()});
  pages.push(another);
  const born = await preloadOwner(another, deliver);
  born.owner("new-document", true);
  born.onFlush(async () => ({names:[], documents:[]}));
  const duration = kind === "quit" ? files.standaloneTeardownMs + RECEIPT_WAIT_MS : native ? 4000 : 0;
  // Both tickets cover teardown from their first delivery.
  const checkTeardown = message === "quit.committed" || (kind === "flush-only" && message === "files.flushed");
  const pastDecision = checkTeardown ? decisionEnd + PAGE_MARGIN_MS + 1 - performance.now() : 0;
  if (checkTeardown) {
    await vi.advanceTimersByTimeAsync(pastDecision);
    expect(editor.admitEdit()).toBe(false);
    expect(born.admitEdit()).toBe(false);
  }
  await vi.advanceTimersByTimeAsync(duration + PAGE_MARGIN_MS + 1 - pastDecision);
  const namesAtDecision = inventory;
  for (const send of late.splice(0)) send();
  // A request delivered after the original decision starts a bounded page-local
  // lease on receipt. The shell has already lost authority to use its answer.
  await vi.advanceTimersByTimeAsync(Math.max(duration, request.durationMs) + PAGE_MARGIN_MS + 1);
  await operation;
  expect(intercepted).toBeGreaterThan(0);
  const missingReceipt = ["files.flush","files.sealed","files.flushed"].includes(message);
  const silent = message === "quit" || message === "quit.state";
  const cancelled = message === "files.release" || message === "quit.release";
  const shouldCommit = kind === "ordinary" && !silent && !missingReceipt && !cancelled &&
    message !== "quit.commit" && message !== "quit.committed";
  expect(committed).toBe(shouldCommit);
  const original = {owner:"editor",revision:1,path:name,generation:generations.get("Scheda File #42"),pageLabel:"Scheda File #42"};
  expect(original.generation).toEqual(expect.any(String));
  if (native) {
    if (silent) {
      expect(seen).toEqual([]);
      expect(namesAtDecision).toEqual([name]);
    }
    else {
      const terminal = seen.at(-1)!;
      const allowed = !missingReceipt && (clean || kind !== "flush-only");
      expect(terminal).toEqual({state:allowed ? "allow" : "pending", entries:missingReceipt ? [
        {...original,status:"unconfirmed"},
        {owner:"page",generation:generations.get("Scheda File #43"),revision:0,
          pageLabel:"Scheda File #43",path:"Scheda File senza conferma",status:"unconfirmed"},
      ] : clean ? [] : [{...original,status:"dirty"}],
        stalled:missingReceipt && kind === "ordinary"});
    }
  } else {
    expect(local).toBe(!cancelled);
    expect(ask).toHaveBeenCalledTimes(clean ? 0 : 1);
    const line = missingReceipt
      ? "Scheda File #42 senza conferma · " + name + ". Proseguendo rinunci anche alle modifiche ancora in memoria."
      : name;
    expect(ask.mock.calls.map(call => call[1].detail?.split("\n")[0])).toEqual(clean ? [] : [line]);
    expect(log.mock.calls).toEqual(missingReceipt ? [["Document contents abandoned by consent","Scheda File #42",[name]]] : []);
  }
  // Independently prove that an interrupted or unacknowledged decision leaves
  // the exact draft available to the next decision, even with the pages gone.
  for (const owner of pages.splice(0)) owner.emit("destroyed");
  const recovery = vi.fn();
  ask.mockResolvedValue({response:0, checkboxChecked:false});
  await files.preflight({type:"quit", mode:"ordinary", attemptId:10, durationMs:1000}, recovery);
  const discarded = clean || (!native && local);
  const entries = discarded ? [] : [{...original,status:"closed",closed:true}];
  const final = recovery.mock.lastCall![0];
  expect(final.entries).toEqual(entries);
  expect(final.state).toBe(discarded ? "allow" : "cancel");
  await files.preflight({type:"quit", mode:"ordinary", attemptId:10, durationMs:0, release:true}, recovery);
  expect(editor.admitEdit()).toBe(true);
  expect(born.admitEdit()).toBe(true);
  const newest = {returnValue:null};
  ipcMain.emit("files.quitSeal", newest);
  expect(newest.returnValue).toBeNull();
  log.mockRestore();
});

it.each(["collecting", "proposed", "committed"] as const)(
  "losing the socket while %s retains the original lease on existing and new preloads", async phase => {
    vi.useFakeTimers();
    const {files,page,pages} = fixture();
    const deliver = (_word:string, send:()=>void) => send();
    const editor = await preloadOwner(page, (word, send) => {
      if (phase !== "collecting" || word !== "files.flushed") send();
    });
    editor.owner("first",true);
    editor.onFlush(async () => ({names:[],documents:[]}));
    const request = {type:"quit", mode:"ordinary", attemptId:9, decisionMs:10500, durationMs:15000} as const;
    const reports = vi.fn();
    const collection = files.preflight(request,reports);
    await vi.advanceTimersByTimeAsync(0);
    expect(reports.mock.lastCall![0].state).toBe(phase === "collecting" ? "pending" : "allow");
    if (phase === "committed") {
      expect(files.committed(request.attemptId)).toEqual({type:"quit.committed",attemptId:9,accepted:true,entries:[]});
    }
    expect(editor.admitEdit()).toBe(false);
    files.shellDisconnected();
    files.ending = true;
    const another = Object.assign(new EventEmitter(), {id:43,isDestroyed:()=>false,getURL:page.getURL,send:vi.fn()});
    pages.push(another);
    const fresh = await preloadOwner(another,deliver);
    fresh.owner("new-document",true);
    await collection;
    const end = request.durationMs + PAGE_MARGIN_MS;
    for (let elapsed = 0; elapsed <= end; elapsed += 50) {
      if (elapsed) await vi.advanceTimersByTimeAsync(50);
      expect([editor.admitEdit(),fresh.admitEdit()],phase + " at " + elapsed).toEqual([elapsed === end,elapsed === end]);
    }
    expect(page.send.mock.calls.some(([word]) => word === "files.release")).toBe(false);
    expect(another.send.mock.calls.some(([word]) => word === "files.release")).toBe(false);
  },
);

it("proceeds immediately after a renderer crash and retains its last reported file", async () => {
  vi.useFakeTimers();
  const {files,page,name,reportDirty} = fixture();
  reportDirty();
  Object.assign(page, {isCrashed:()=>true});
  expect(await files.settle("close", [page as never])).toBe(true);
  expect(page.send).not.toHaveBeenCalled();
  const reports = vi.fn();
  vi.mocked(dialogs.message).mockResolvedValue({response:0,checkboxChecked:false});
  await files.preflight({type:"quit",mode:"ordinary",attemptId:2,durationMs: 2000}, reports);
  expect(reports.mock.lastCall![0].entries).toContainEqual(expect.objectContaining({path:name,status:"closed"}));
});

it.each([true, false])("waits for a replacement write or its original four-second bound (receipt %s)", async answered => {
  vi.useFakeTimers();
  const {files, page, reportDirty, name} = fixture();
  reportDirty();
  let finished = false;
  const replacing = files.writeBeforeReplacement(page as never).then(() => { finished = true; });
  const [word, ticket, attempt] = page.send.mock.calls[0]!;
  expect([word, attempt]).toEqual(["files.flush", undefined]);
  await vi.advanceTimersByTimeAsync(2500);
  expect(finished).toBe(false);
  if (answered) ipcMain.emit("files.flushed", {sender:page}, ticket, [], undefined, []);
  else {
    await vi.advanceTimersByTimeAsync(1499);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
  }
  await replacing;
  page.isDestroyed = () => true;
  page.emit("destroyed");
  const reports = vi.fn();
  vi.mocked(dialogs.message).mockResolvedValue({response:0, checkboxChecked:false});
  await files.preflight({type:"quit",mode:"ordinary",attemptId:1,durationMs: 2000}, reports);
  const last = reports.mock.lastCall![0];
  if (answered) expect(last).toMatchObject({state:"allow", entries:[]});
  else expect(last.entries).toContainEqual(expect.objectContaining({path:name, status:"closed"}));
});

it("stops a stalled authorized reload before releasing its seal, then allows retry", async () => {
  vi.useFakeTimers();
  const {files, page, window, editor, reply} = fixture();
  const stop = vi.fn(() => { expect(editor.sealed()).toBe(true); });
  Object.assign(page, {stop});
  ipcMain.emit("files.owner", {sender:page}, "editor", true, 1);
  page.send.mockImplementation(reply);
  const navigate = vi.fn<() => Promise<void>>()
    .mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(undefined);
  const ask = vi.mocked(dialogs.message).mockResolvedValue({response:1,checkboxChecked:false});
  files.guardWindow(window as never, () => true, navigate);
  page.emit("will-prevent-unload", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(stop).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0]![1]).toMatchObject({message:"Operazione non completata",buttons:["Annulla","Riprova"]});
  expect(navigate).toHaveBeenCalledTimes(2);
  expect(editor.admit()).toBe(true);
});

it("names a departed draft on standalone quit even when its last window has closed", async () => {
  const {files, page, name, reportDirty} = fixture();
  reportDirty();
  page.emit("did-navigate");
  const ask = vi.mocked(dialogs.message).mockResolvedValue({response:0, checkboxChecked:false});
  expect(await files.settle("quit")).toBe(false);
  expect(ask.mock.lastCall![1].detail).toContain(name + " (scheda chiusa)");
  page.isDestroyed = () => true;
  page.emit("destroyed");
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect(await files.settle("quit")).toBe(true);
  expect(log.mock.calls.flat()).toContain(name);
  log.mockRestore();
});

it.each(["ordinary", "force-seal"] as const)("ignores a late %s request already released before its deadline", async mode => {
  vi.useFakeTimers();
  const {files, page, reportDirty} = fixture();
  reportDirty();
  const request = {type:"quit" as const, mode, attemptId:10, durationMs: 2000};
  await files.preflight({...request, release:true}, () => {});
  await vi.advanceTimersByTimeAsync(50);
  const states = vi.fn();
  await files.preflight(request, states);
  expect(page.send).not.toHaveBeenCalled();
  expect(states).not.toHaveBeenCalled();
  expect(files.count).toBe(1);
});

it.each(["drop","late"] as const)("registers a clean owner before its first dirty report with a %s registration message", async fault => {
  vi.useFakeTimers();
  const {files, page, name} = fixture();
  const delayed: (() => void)[] = [];
  const editor = await preloadOwner(page, (word, send) => {
    if (word !== "files.owner") return send();
    if (fault === "late") delayed.push(send);
  });
  editor.owner("clean-owner", true);
  // The final flush is held, just like a page whose save is in flight.
  let finish!: (value:DirtySnapshot) => void;
  editor.onFlush(() => new Promise(resolve => { finish = resolve; }));
  const reports = vi.fn();
  const work = files.preflight({type:"quit",mode:"ordinary",attemptId:1,durationMs:15000,decisionMs:10500}, reports);
  expect(page.send.mock.calls[0]![0]).toBe("files.flush");
  expect(editor.admitEdit()).toBe(false);
  for (const send of delayed) send();
  finish({names:[name], documents:[{owner:"clean-owner",revision:0}]});
  vi.mocked(dialogs.message).mockResolvedValue({response:0,checkboxChecked:false});
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  await work;
  expect(reports.mock.lastCall![0]).toMatchObject({state:"cancel",entries:[{owner:"clean-owner",revision:0,path:name}]});
  expect(editor.admitEdit()).toBe(true);
});

it("ignores the delayed registration of a document closed after its fallback succeeded", async () => {
  const {files,page} = fixture();
  let delayed!: () => void;
  let first = true;
  const editor = await preloadOwner(page, (word, send) => {
    if (word === "files.owner" && first) { first = false; delayed = send; }
    else send();
  });
  editor.owner("closed", true);
  editor.owner("closed", false);
  delayed();
  expect(await files.settle("close", [page as never])).toBe(true);
  expect(page.send).not.toHaveBeenCalled();
});

it("a new preload keeps the local cleanup seal when the shell releases its own question", async () => {
  vi.useFakeTimers();
  const {files,page,pages,reportDirty,reply} = fixture();
  reportDirty();
  page.send.mockImplementation(reply);
  const request = {type:"quit",mode:"force-seal",attemptId:12,durationMs:15000} as const;
  await files.preflight(request,vi.fn());
  const finishing = files.settle("helper-exit");
  const another = Object.assign(new EventEmitter(), {id:43,isDestroyed:()=>false,getURL:page.getURL,send:vi.fn()});
  pages.push(another);
  const fresh = await preloadOwner(another, (_message, deliver) => deliver());
  fresh.owner("new-document",true);
  expect(fresh.admitEdit()).toBe(false);
  await files.preflight({...request,release:true},vi.fn());
  expect(fresh.admitEdit()).toBe(false);
  await expect(finishing).resolves.toBe(true);
  await vi.advanceTimersByTimeAsync(files.standaloneTeardownMs + PAGE_MARGIN_MS);
  expect(fresh.admitEdit()).toBe(true);
});
