import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal, PAGE_MARGIN_MS, RECEIPT_WAIT_MS, type QuitSeal } from "./editor-seal";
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

function pageFixture(id: number) {
  return Object.assign(new EventEmitter(), {
    id, isDestroyed: ():boolean => false, getURL: () => "https://fixture.test/", send: vi.fn(),
  });
}
type Page = ReturnType<typeof pageFixture>;

function fixture() {
  const first = pageFixture(1);
  const pages = [first];
  const host = () => ({ pages: () => pages, owns: (page: Page) => pages.includes(page) });
  const files = new UnsavedFiles(host as never);
  const window = Object.assign(new EventEmitter(), { webContents: first, destroy: vi.fn() });
  files.installIpc();
  return { first, pages, host, files, window };
}

function register(page: Page, editor: EditorSeal, renderer: (seal:()=>void)=>void = seal => seal()) {
  const event = { sender: page, returnValue: null as QuitSeal | "registered" | null };
  ipcMain.emit("files.owner", event, "document-" + page.id, true, 1);
  const ticket = event.returnValue;
  if (ticket && ticket !== "registered") renderer(() => editor.seal(ticket));
  return event.returnValue;
}

function connectClean(page: Page, editor: EditorSeal, renderer: (apply: () => void) => void = work => work()) {
  page.send.mockImplementation((kind, request, attempt) => renderer(() => {
    if (kind === "files.release") { editor.release(request); return; }
    if (kind !== "files.flush") return;
    const receipt = editor.seal(attempt);
    ipcMain.emit("files.sealed", { sender: page }, request, receipt);
    ipcMain.emit("files.flushed", { sender: page }, request, [], receipt, [], editor.admittedRevision());
  }));
}

it("declines inheritance after Node reaches the cutoff across sleep and the shell must recollect", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let awakeMs = 0;
  let suspendedMs = 0;
  let inRenderer = false;
  vi.spyOn(performance, "now").mockImplementation(() => awakeMs + (inRenderer ? 0 : suspendedMs));
  const renderer = <T>(work: () => T) => {
    inRenderer = true;
    try { return work(); } finally { inRenderer = false; }
  };
  const { first, pages, files } = fixture();
  const original = new EditorSeal();
  register(first, original);
  connectClean(first, original, renderer);
  const reports = vi.fn();
  await files.preflight({ type: "quit", attemptId: 1, mode: "ordinary", decisionMs: 10500, durationMs: 15000 }, reports);
  expect(reports.mock.lastCall![0]).toMatchObject({state:"allow", entries:[]});
  expect(files.committed(1)).toMatchObject({accepted:true, entries:[]});

  // The Rust and Blink uptime counters pause during sleep. The helper's
  // Node/libuv counter advances. Do not run timers before the new registration.
  suspendedMs = 16000;
  awakeMs = 500;
  expect(renderer(() => original.admit())).toBe(false);
  const second = pageFixture(2);
  const born = new EditorSeal();
  pages.push(second);
  const reply = register(second, born);
  expect({ reply, admitted: renderer(() => born.admit()) }).toMatchObject({
    reply: "registered",
    admitted: true,
  });
});

// Install only the production before-quit callback. The fake Electron app
// implements preventDefault and keeps its page alive while the core is busy.
function standalone(files: UnsavedFiles, host: ReturnType<typeof fixture>["host"]) {
  const source = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const from = source.indexOf('  app.on("before-quit", (event) => {');
  const to = source.indexOf("\n  });", from);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  const app = new EventEmitter();
  const terminated = vi.fn();
  const core = new EventEmitter();
  const forked = { exitCode:null, kill:vi.fn() };
  const quit = () => {
    const preventDefault = vi.fn();
    app.emit("before-quit", { preventDefault });
    if (!preventDefault.mock.calls.length) terminated();
  };
  Object.assign(app, { quit });
  new Function("app", "unsaved", "host", "core", "forked",
    "let quitting = false; const helper = undefined; const cleanup = async () => {};\n" + source.slice(from, to + 6)
  )(app, files, host(), core, forked);
  return { quit, terminated, forked };
}

it("standalone Quit aborts the open Close sheet and begins its own collection", async () => {
  vi.useFakeTimers();
  const { first, files, host, window } = fixture();
  register(first, new EditorSeal());
  const app = standalone(files, host);
  const answers: (() => void)[] = [];
  const ask = vi.mocked(dialogs.message).mockImplementation(() => new Promise(resolve => {
    answers.push(() => resolve({response:0, checkboxChecked:false}));
  }));
  files.guardWindow(window as never, () => true, vi.fn());
  window.emit("close", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  expect(ask).toHaveBeenCalledOnce();
  expect(ask.mock.calls[0]![1].buttons).toContain("Chiudi senza salvare");

  app.quit();
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  answers.shift()!();
  await vi.advanceTimersByTimeAsync(RECEIPT_WAIT_MS);
  try {
    expect(ask.mock.lastCall![1].buttons).toContain("Esci senza salvare");
  } finally {
    for (const answer of answers) answer();
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("keeps an acknowledged standalone editor sealed while its core still delays teardown", async () => {
  vi.useFakeTimers();
  const { first, files, host } = fixture();
  const editor = new EditorSeal();
  register(first, editor);
  connectClean(first, editor);
  const { quit, terminated, forked } = standalone(files, host);

  quit();
  await vi.advanceTimersByTimeAsync(0);
  expect(forked.kill).toHaveBeenCalledWith("SIGTERM");
  expect(editor.admit()).toBe(false);
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  const afterLease = RECEIPT_WAIT_MS + PAGE_MARGIN_MS + 1;
  await vi.advanceTimersByTimeAsync(afterLease);
  expect(terminated).not.toHaveBeenCalled();
  const admitted = editor.admit();
  if (admitted) ipcMain.emit("files.unsaved", { sender:first }, ["/fixture/late.txt"], [{owner:"document-1",revision:1}]);
  await vi.advanceTimersByTimeAsync(8000 - afterLease);
  expect(terminated).toHaveBeenCalledOnce();

  // The bounded cleanup can keep the window alive, but it must either keep
  // admission closed or account for a late draft it accepted before exit.
  const named = log.mock.calls.some(args => args.flat().includes("/fixture/late.txt"));
  expect({ admitted, named }, "an accepted late draft disappeared at termination").not.toEqual({
    admitted:true, named:false,
  });
});

it.each([0, 1])("native Quit supersedes Close even if its dismissed sheet later returns %i", async closeResponse => {
  vi.useFakeTimers();
  const {first, files, window} = fixture();
  const editor = new EditorSeal();
  register(first, editor);
  const name = "/fixture/open-close.txt";
  const docs = [{owner:"document-1",revision:1}];
  first.send.mockImplementation((kind, ref, ticket) => {
    if (kind === "files.release") { editor.release(ref); return; }
    if (kind !== "files.flush") return;
    const receipt = editor.seal(ticket);
    ipcMain.emit("files.sealed", {sender:first}, ref, receipt);
    ipcMain.emit("files.flushed", {sender:first}, ref, [name], receipt, docs, editor.admittedRevision());
  });
  window.destroy.mockImplementation(() => {
    first.isDestroyed = () => true;
    first.emit("destroyed");
  });
  let answer!: () => void;
  const ask = vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(resolve => {
    answer = () => resolve({response:closeResponse,checkboxChecked:false});
  })).mockResolvedValue({response:0,checkboxChecked:false});
  files.guardWindow(window as never, () => true, vi.fn());
  window.emit("close", {preventDefault:vi.fn()});
  await vi.advanceTimersByTimeAsync(0);
  expect(ask.mock.calls[0]![1].buttons).toContain("Chiudi senza salvare");
  const report = vi.fn();
  const request = {type:"quit", mode:"ordinary", attemptId:41, decisionMs:10500, durationMs:15000} as const;
  const quitting = files.preflight(request, report);
  expect(ask.mock.calls[0]![1].signal?.aborted).toBe(true);
  await quitting;
  answer(); // Even a stale discard from the old sheet has no authority.
  await vi.advanceTimersByTimeAsync(20000);
  expect(window.destroy).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.lastCall![1].buttons).toContain("Esci senza salvare");
  expect(report.mock.lastCall![0]).toMatchObject({attemptId:41, state:"cancel", files:[name]});
  expect(editor.admit()).toBe(true);
});

it.each(["ordinary","force-seal","flush-only"] as const)("gives a fresh %s recipient the full duration across a partial sleep and reconnect", async mode => {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
  let awake = 0, sleep = 0;
  let inPage = false;
  vi.spyOn(performance,"now").mockImplementation(() => awake + (inPage ? 0 : sleep));
  const onPage = <T>(work:()=>T) => { inPage=true; try { return work(); } finally { inPage=false; } };
  const request = {type:"quit" as const,mode,attemptId:3,decisionMs:10500,durationMs:15000};
  let disconnected:EditorSeal[] = [];
  for (const id of [3,4]) {
    const {first, pages, files} = fixture();
    const original = new EditorSeal();
    register(first, original);
    connectClean(first, original, onPage);
    const reports = vi.fn();
    await files.preflight({...request,attemptId:id}, reports);
    expect(reports.mock.lastCall![0]).toMatchObject({state:"allow",attemptId:id,entries:[]});
    if (mode === "ordinary") expect(files.committed(id).accepted).toBe(true);
    sleep += 7500;
    awake += 100;
    const second = pageFixture(2), born = new EditorSeal();
    pages.push(second);
    const offer = register(second, born, onPage);
    expect(offer).toMatchObject({attemptId:id,durationMs:15000});
    expect(onPage(() => original.admit())).toBe(false);
    expect(onPage(() => born.admit())).toBe(false);
    connectClean(second, born, onPage);
    if (id === 3) {
      // The old connection disappears before release. Its preload timers run
      // independently of both the old helper and the replacement's new ticket.
      disconnected = [original,born];
      ipcMain.removeAllListeners();
      continue;
    }
    expect(disconnected.map(editor => onPage(() => editor.admit()))).toEqual([false,false]);
    await files.preflight({...request,attemptId:id,release:true}, reports);
    expect(onPage(() => original.admit())).toBe(true);
    expect(onPage(() => born.admit())).toBe(true);
    expect(files.committed(id).accepted).toBe(false);
    awake += request.durationMs + PAGE_MARGIN_MS;
    expect(disconnected.map(editor => onPage(() => editor.admit()))).toEqual([true,true]);
  }
});
