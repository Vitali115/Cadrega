import { afterEach, expect, it, vi } from "vitest";
import { helperToShellSchema, shellToHelperSchema } from "../../packages/contracts/src/shell";
import { Quiescence, WorkLedger, type QuiescenceWord } from "./helper-quiescence";

/**
 * The helper's half of idle retirement (helper-quiescence.ts; helper.rs `retire_if_idle` is the
 * shell's, with the Zero Electron lifecycle test): fail-closed, `false` said before the work starts,
 * `true` after a moment of quiet, and a retirement decided after every line before it, the core
 * link let go before the yes.
 */
vi.mock("electron", () => ({ app: { focus() {} }, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
const { ShellHost, QUIESCENCE_SOURCES } = await import("./shell-host");
const { helperWork } = await import("./helper-quiescence");

const stopped: Array<() => void> = [];
afterEach(() => {
  for (const stop of stopped.splice(0)) stop();
  vi.restoreAllMocks();
});

const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

function tracker(required: string[] = ["a"]) {
  const said: QuiescenceWord[] = [];
  const work = new WorkLedger();
  const quiet = new Quiescence({ required, say: (word) => void said.push(word), work, settleMs: 20, pollMs: 1000 });
  stopped.push(() => quiet.stop());
  return { quiet, said, work };
}

it("the contract carries the hint, the answer with its number, and the shell's question", () => {
  expect(helperToShellSchema.safeParse({ type: "helper.quiescence", quiescent: true }).success).toBe(true);
  expect(helperToShellSchema.safeParse({ type: "helper.quiescence", quiescent: false, seq: 3, reason: "a: busy" }).success).toBe(true);
  expect(helperToShellSchema.safeParse({ type: "helper.quiescence", quiescent: "yes" }).success).toBe(false);
  expect(helperToShellSchema.safeParse({ type: "helper.quiescence", quiescent: true, seq: 0 }).success).toBe(false);
  expect(helperToShellSchema.safeParse({ type: "helper.quiescence", quiescent: true, reason: "x".repeat(201) }).success).toBe(false);
  expect(shellToHelperSchema.safeParse({ type: "helper.retire", seq: 1 }).success).toBe(true);
  expect(shellToHelperSchema.safeParse({ type: "helper.retire" }).success).toBe(false);
});

it("is busy until every required source is in place, and for any source unknown or unreadable", () => {
  const { quiet } = tracker(["a", "b"]);
  expect(quiet.reason()).toBe("a: not started");
  quiet.probe("a", () => null);
  expect(quiet.reason()).toBe("b: not started");
  const removeB = quiet.probe("b", () => undefined);
  expect(quiet.reason()).toBe("b: unknown");
  quiet.probe("b", () => { throw new Error("gone"); });
  expect(quiet.reason()).toMatch(/^b: unreadable/);
  quiet.probe("b", () => false);
  expect(quiet.quiescent()).toBe(true);
  quiet.probe("c", () => "a window in sight");
  expect(quiet.reason()).toBe("c: a window in sight");
  removeB(); // a replaced probe's old removal changes nothing
  expect(quiet.reason()).toBe("c: a window in sight");
});

it("says false at once, before the work runs, and true only after a moment of quiet", async () => {
  const { quiet, said, work } = tracker();
  quiet.probe("a", () => null);
  quiet.start();
  expect(said).toEqual([]);
  await tick(40);
  expect(said).toEqual([{ quiescent: true }]);
  let seenDuring: QuiescenceWord[] = [];
  const end = work.begin("render");
  seenDuring = [...said];
  expect(seenDuring.at(-1)).toEqual({ quiescent: false, reason: "render: 1 in flight" });
  end();
  end(); // once only
  expect(said).toHaveLength(2);
  // A burst: begun again within the settle, nothing more is said.
  await tick(5);
  const again = work.begin("render");
  again();
  await tick(40);
  expect(said).toEqual([{ quiescent: true }, { quiescent: false, reason: "render: 1 in flight" }, { quiescent: true }]);
  // Work whose end is not seen counts for a while, and is looked at again when it ends.
  work.touch("remote browser", 30);
  expect(said.at(-1)).toEqual({ quiescent: false, reason: "remote browser: lately" });
  await vi.waitFor(() => expect(said.at(-1)).toEqual({ quiescent: true }), { timeout: 500 });
});

it("refuses a retirement while busy, with why, and says the next quiet again", async () => {
  const { quiet, said, work } = tracker();
  quiet.probe("a", () => null);
  quiet.start();
  await tick(40);
  const end = work.begin("wallet request");
  const letGo = vi.fn();
  expect(await quiet.retire(4, letGo)).toBe(false);
  expect(letGo).not.toHaveBeenCalled();
  expect(said.at(-1)).toEqual({ quiescent: false, seq: 4, reason: "wallet request: 1 in flight" });
  end();
  await tick(40);
  expect(said.at(-1)).toEqual({ quiescent: true });
});

it("accepts a retirement only after letting go, and from then on is busy for good and says nothing", async () => {
  const { quiet, said, work } = tracker();
  quiet.probe("a", () => null);
  quiet.start();
  await tick(40);
  const order: string[] = [];
  let release!: () => void;
  const answered = quiet.retire(5, () => {
    order.push("core link closed");
    return new Promise<void>((done) => (release = done));
  });
  // The core link goes in the same turn as the decision.
  expect(order).toEqual(["core link closed"]);
  expect(said.some((word) => word.seq === 5)).toBe(false);
  release();
  expect(await answered).toBe(true);
  expect(said.at(-1)).toEqual({ quiescent: true, seq: 5 });
  expect(quiet.reason()).toBe("retiring");
  const count = said.length;
  work.begin("late")();
  await tick(40);
  expect(said).toHaveLength(count);
  expect(await quiet.retire(6, () => {})).toBe(false);
});

/** A ShellHost whose socket is a list, with the sources main.ts adds. */
function shellHost() {
  const apps = { list: async () => [], open: vi.fn(async (_id: string, _path: string) => {}) };
  const host = new ShellHost("preload.cjs", async () => true, apps);
  const ends = host as unknown as { line: (m: unknown) => void; receive: (line: string) => void };
  const lines: Array<{ type: string; quiescent?: boolean; seq?: number; reason?: string }> = [];
  ends.line = (m) => void lines.push(m as (typeof lines)[number]);
  stopped.push(() => host.quiescence.stop());
  const words = () => lines.filter((line) => line.type === "helper.quiescence");
  const hear = (message: unknown) => ends.receive(JSON.stringify(message));
  return { host, apps, lines, words, hear };
}

it("the helper is busy until main.ts's sources are in place, then quiet with nothing in it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, words, hear } = shellHost();
  expect(QUIESCENCE_SOURCES).toEqual(["shell", "browser", "windows"]);
  host.quiescence.start();
  expect(words()).toEqual([{ type: "helper.quiescence", quiescent: false, reason: "browser: not started" }]);
  host.quiescence.probe("browser", () => null);
  host.quiescence.probe("windows", () => null);
  await vi.waitFor(() => expect(words().at(-1)).toEqual({ type: "helper.quiescence", quiescent: true }), { timeout: 1000 });
  // Every line the shell sends clears its hint (helper.rs `send_line`), whatever it turns out to be
  // (even one this helper refuses): it is answered with false, then quiet again.
  const count = words().length;
  hear({ type: "surface.nothing", id: "x#1", epoch: 0 });
  expect(words()[count]).toEqual({ type: "helper.quiescence", quiescent: false, reason: "shell message: 1 in flight" });
  await vi.waitFor(() => expect(words().slice(count)).toEqual([
    { type: "helper.quiescence", quiescent: false, reason: "shell message: 1 in flight" },
    { type: "helper.quiescence", quiescent: true },
  ]), { timeout: 1000 });
});

it("a retirement after a line still at work is refused (FIFO), and accepted once it is done, letting go first", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, apps, words, hear } = shellHost();
  host.quiescence.probe("browser", () => null);
  host.quiescence.probe("windows", () => null);
  host.quiescence.start();
  await vi.waitFor(() => expect(words().at(-1)?.quiescent).toBe(true), { timeout: 1000 });
  let opened!: () => void;
  apps.open.mockImplementation(() => new Promise<void>((done) => (opened = done)));
  // «Apri con» arrives just before the question: its work is counted before the question is read.
  hear({ type: "open.with", id: "finder", path: "/tmp" });
  hear({ type: "helper.retire", seq: 1 });
  await tick();
  expect(words().at(-2)).toEqual({ type: "helper.quiescence", quiescent: false, reason: "shell message: 1 in flight" });
  expect(words().at(-1)).toEqual({ type: "helper.quiescence", quiescent: false, seq: 1, reason: "shell message: 1 in flight" });
  opened();
  await vi.waitFor(() => expect(words().at(-1)).toEqual({ type: "helper.quiescence", quiescent: true }), { timeout: 1000 });
  const order: string[] = [];
  host.onRetire = async () => { order.push("let go"); await tick(10); order.push("closed"); };
  hear({ type: "helper.retire", seq: 2 });
  await vi.waitFor(() => expect(words().at(-1)).toEqual({ type: "helper.quiescence", quiescent: true, seq: 2 }), { timeout: 1000 });
  expect(order).toEqual(["let go", "closed"]);
});

it("an observation, a dialog, a chosen write or a busy source each keep the helper", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host, words, hear } = shellHost();
  let browser: string | null = null;
  host.quiescence.probe("browser", () => browser);
  host.quiescence.probe("windows", () => null);
  host.quiescence.start();
  await vi.waitFor(() => expect(words().at(-1)?.quiescent).toBe(true), { timeout: 1000 });
  const last = () => words().at(-1);

  hear({ type: "delegation.observe", owner: "chat-1", watch: 1 });
  // Said false as the line arrived; once handled, the observation is what keeps it.
  expect(last()).toEqual({ type: "helper.quiescence", quiescent: false, reason: "shell message: 1 in flight" });
  await tick();
  expect(host.quiescence.reason()).toBe("shell: an asking chat's delegations observed");
  await tick(300);
  expect(last()?.quiescent).toBe(false);
  hear({ type: "delegation.observe", owner: null, watch: 2 });
  await vi.waitFor(() => expect(last()?.quiescent).toBe(true), { timeout: 1000 });

  let answer!: () => void;
  const dialog = host.modal(() => new Promise<void>((done) => (answer = done)));
  expect(last()).toEqual({ type: "helper.quiescence", quiescent: false, reason: "dialog: 1 in flight" });
  answer();
  await dialog;
  await vi.waitFor(() => expect(last()?.quiescent).toBe(true), { timeout: 1000 });

  const unsaved = (host as unknown as { unsaved: { writes: { run: (name: string, work: () => Promise<void>) => Promise<void> } } }).unsaved;
  let written!: () => void;
  const write = unsaved.writes.run("/tmp/x.txt", () => new Promise<void>((done) => (written = done)));
  host.quiescence.evaluate();
  expect(last()).toEqual({ type: "helper.quiescence", quiescent: false, reason: "shell: a write the person chose" });
  written();
  await write;
  // No change is said for it: the next reading of the sources (each second) finds it done.
  await vi.waitFor(() => expect(last()?.quiescent).toBe(true), { timeout: 2500 });

  browser = "a page alive (1 tab(s))";
  host.quiescence.evaluate();
  expect(last()).toEqual({ type: "helper.quiescence", quiescent: false, reason: "browser: a page alive (1 tab(s))" });
  browser = null;
  await vi.waitFor(() => expect(last()?.quiescent).toBe(true), { timeout: 2500 });

  // The process's own ledger (wallet, canvas, Connect requests count there).
  const end = helperWork.begin("wallet request");
  expect(last()).toEqual({ type: "helper.quiescence", quiescent: false, reason: "wallet request: 1 in flight" });
  end();
  await vi.waitFor(() => expect(last()?.quiescent).toBe(true), { timeout: 1000 });
});

it("refuses and resumes when the last core request is still working after drain", async () => {
  const {quiet, work, said} = tracker([]);
  const resume = vi.fn(), close = vi.fn();
  let end!: () => void;
  expect(await quiet.retire(8, close, async () => {
    end = work.begin("last request");
    return true;
  }, resume)).toBe(false);
  expect(said.at(-1)).toMatchObject({quiescent: false, seq: 8});
  expect(resume).toHaveBeenCalledOnce();
  end();
  expect(await quiet.retire(9, close, async () => false, resume)).toBe(false);
  expect(close).not.toHaveBeenCalled();
});

it("holds an outstanding remote browser request until its answer even past thirty seconds", async () => {
  const { remoteBrowserHost } = await import("./browser-remote-host");
  let reject!: (e: Error) => void;
  const open = () => new Promise<never>((_, fail) => { reject = fail; });
  const send = vi.fn();
  const host = remoteBrowserHost({open} as never, {enabled: () => true, send} as never);
  vi.useFakeTimers();
  try {
    expect(host.heard({type: "browser.remote", id: "ask", request: {op: "open", computer: "A".repeat(43),
      window: "w1", conversationId: "chat", requestId: "ask", port: 8080}})).toBe(true);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(helperWork.busy()).toContain("remote browser");
    reject(new Error("closed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({type: "browser.remoteReply", id: "ask"}));
    expect(helperWork.busy()).toBeNull();
  } finally { vi.useRealTimers(); }
});

it("keeps a pairing and its unread outcome until the person sees it", async () => {
  const { computers } = await import("./computers");
  const { connectSettingsWriter } = await import("../../packages/connect/src/app-files");
  const pairing = await import("../../packages/connect/src/pairing");
  const { HALF_WINDOW } = await import("../../packages/contracts/src/computers");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const dir = await mkdtemp("/tmp/cadrega-pairing-work-");
  const service = computers({ data: dir, send: vi.fn(), powers: {},
    core: {onState: () => () => {}, state: () => undefined} } as never);
  try {
    await connectSettingsWriter(dir).patch({bridge: "ws://127.0.0.1:1", name: "test"});
    let fail!: (e: Error) => void;
    vi.spyOn(pairing, "acceptPairing").mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const viewing = service.openScreen("unpaired");
    expect(service.pendingWork()).toBe("screen viewing");
    await expect(viewing).rejects.toThrow();
    expect(service.pendingWork()).toBeNull();
    const {id} = await service.accept("ABCD123456");
    expect(service.pendingWork()).toBeTruthy();
    fail(new Error(HALF_WINDOW));
    await vi.waitFor(async () => expect((await service.view()).outcomes).toHaveLength(1));
    expect(service.pendingWork()).toBeTruthy();
    await service.seen(id);
    expect(service.pendingWork()).toBeNull();
  } finally { service.close(); await rm(dir, { recursive: true, force: true }); }
});

it("flushes a download completed while its history is still opening", async () => {
  const powers = await import("./powers");
  const { BrowserDownloads } = await import("./browser-downloads");
  const { EventEmitter } = await import("node:events");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const dir = await mkdtemp("/tmp/cadrega-download-work-");
  try {
    vi.spyOn(powers, "startDownload").mockReturnValue(dir + "/file");
    vi.spyOn(powers, "downloadEnded").mockReturnValue(undefined);
    const item = Object.assign(new EventEmitter(), {getFilename: () => "file",
      getURL: () => "about:blank", getReceivedBytes: () => 10, getTotalBytes: () => 10});
    const history = new BrowserDownloads(dir);
    history.start(item as never, "profile", "00000000-0000-4000-8000-000000000001");
    item.emit("done", {}, "completed");
    expect(history.pending).toBe(true);
    await history.flush();
    expect(history.pending).toBe(false);
    expect(JSON.parse(await readFile(dir + "/profile.json", "utf8"))[0].state).toBe("completed");
  } finally { await rm(dir, {recursive: true, force: true}); }
});
