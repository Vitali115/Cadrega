import { loadMainFramePreload } from "./preload-test-frame";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { contextBridge, ipcMain, ipcRenderer } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorSeal } from "./editor-seal";
import { FileSession, flushFileSessions } from "../renderer/src/code/fileSession";
import { UnsavedFiles } from "./unsaved-files";
import { dialogs, type AppHost } from "./app-host";
import {
  helperToShellSchema,
  shellToHelperSchema,
} from "../../packages/contracts/src/shell";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: new EventEmitter(),
    ipcRenderer: Object.assign(new EventEmitter(), { sendSync: vi.fn(), send: vi.fn() }),
    contextBridge: { exposeInMainWorld: vi.fn() },
    app: {},
    session: {},
    shell: {},
    globalShortcut: {},
    nativeImage: {},
    systemPreferences: {},
  };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  ipcMain.removeAllListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function fixture() {
  const page = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn(),
  });
  const pages = [page];
  const host = {
    pages: () => [...pages] as unknown as WebContents[],
    owns: (p: object) => pages.some(page => page === p),
  };
  const files = new UnsavedFiles(() => host as unknown as AppHost);
  files.installIpc();
  ipcMain.emit("files.owner", {sender:page}, "editor", true, 1);
  const states: { attemptId: number; state: string; files: string[] }[] = [];
  const start = (id: number, mode: "ordinary" | "flush-only" = "ordinary") =>
    files.preflight(
      { type: "quit", attemptId: id, mode, decisionMs:9000, durationMs:13500 },
      (answer) => {
        expect(helperToShellSchema.safeParse(answer).success).toBe(true);
        states.push(answer);
      },
    );
  const edits = (names: string[]) =>
    ipcMain.emit("files.unsaved", { sender: page }, names, names.map(owner => ({owner, revision:1})));
  const reply = (ticket: string, names: string[] | null) => {
    const attempt = page.send.mock.calls.find(call => call[1] === ticket)?.[2];
    ipcMain.emit("files.sealed", {sender:page}, ticket, {attemptId:attempt?.attemptId, revision:1});
    ipcMain.emit("files.flushed", { sender: page }, ticket, names, { attemptId: attempt?.attemptId, revision: 1 }, names?.map(owner => ({owner, revision:1})));
  };
  return { page, pages, states, start, edits, reply };
}

it("asks every owned page including a newly edited page whose first dirty notification is still in transit", async () => {
  const { page, states, start, reply } = fixture();
  const work = start(1);
  expect(states[0]).toMatchObject({ state: "pending" });
  const ticket = page.send.mock.calls[0]![1];
  reply("previous-ticket", []);
  expect(states.at(-1)?.state).toBe("pending");
  reply(ticket, []);
  await work;
  expect(states.at(-1)).toMatchObject({
    state: "allow",
    attemptId: 1,
    files: [],
  });
  expect(dialogs.message).not.toHaveBeenCalled();
});

it.each([0, 1])(
  "uses the person's unsaved-file answer %i for an ordinary quit",
  async (response) => {
    const { page, states, start, edits, reply } = fixture();
    edits(["/fixture/note"]);
    vi.mocked(dialogs.message).mockResolvedValue({
      response,
      checkboxChecked: false,
    });
    const work = start(2);
    reply(page.send.mock.calls[0]![1], ["/fixture/note"]);
    await work;
    expect(vi.mocked(dialogs.message).mock.calls[0]![1].detail).toContain(
      "/fixture/note",
    );
    expect(states.at(-1)).toMatchObject({
      state: response ? "allow" : "cancel",
      files: ["/fixture/note"],
    });
  },
);

it("a signal supersedes a personal question, ignores its late answer and reports the outstanding file", async () => {
  const { page, states, start, edits, reply } = fixture();
  edits(["/fixture/file"]);
  let dismiss!: () => void;
  vi.mocked(dialogs.message).mockImplementation(
    (_host, options) =>
      new Promise((resolve) => {
        dismiss = () => resolve({ response: 0, checkboxChecked: false });
        options.signal?.addEventListener("abort", dismiss);
      }),
  );
  const ordinary = start(3);
  reply(page.send.mock.calls[0]![1], ["/fixture/file"]);
  await vi.advanceTimersByTimeAsync(0);
  const signal = start(4, "flush-only");
  await vi.advanceTimersByTimeAsync(9001);
  await Promise.all([ordinary, signal]);
  expect(
    states.filter((s) => s.attemptId === 3).every((s) => s.state === "pending"),
  ).toBe(true);
  expect(states.at(-1)).toMatchObject({
    attemptId: 4,
    state: "pending",
    files: ["/fixture/file"],
  });
  await start(3);
  expect(page.send.mock.calls.filter(([word]) => word === "files.flush")).toHaveLength(2);
  expect(dialogs.message).toHaveBeenCalledTimes(1);
});

it("an unanswered page with no earlier receipt cannot allow a personal quit", async () => {
  const { states, start } = fixture();
  vi.mocked(dialogs.message).mockImplementation(
    (_host, options) =>
      new Promise((resolve) => {
        options.signal?.addEventListener("abort", () =>
          resolve({ response: 0, checkboxChecked: false }),
        );
      }),
  );
  const work = start(1);
  await vi.advanceTimersByTimeAsync(9001);
  await work;
  expect(states.at(-1)).toMatchObject({
    state: "pending",
    files: ["Scheda File senza conferma"],
  });
  expect(states.every((s) => s.state === "pending")).toBe(true);
});

it("the local protocol requires an attempt and mode on a quit and only admits the three decision states", () => {
  expect(shellToHelperSchema.safeParse({ type: "quit" }).success).toBe(false);
  expect(
    shellToHelperSchema.safeParse({
      type: "quit",
      attemptId: 1,
      mode: "flush-only",
      durationMs: 123,
    }).success,
  ).toBe(true);
  expect(
    helperToShellSchema.safeParse({
      type: "quit.state",
      attemptId: 1,
      state: "discard",
      files: [],
    }).success,
  ).toBe(false);
});

it.each(["ordinary", "flush-only"] as const)("re-enumerates pages during a %s attempt", async mode => {
  const {page,pages,states,start,reply} = fixture();
  const work = start(1,mode);
  const second = Object.assign(new EventEmitter(),{isDestroyed:()=>false,send:vi.fn()});
  pages.push(second);
  ipcMain.emit("files.owner", {sender:second}, "editor", true, 1);
  ipcMain.emit("files.unsaved",{sender:second},["/fixture/new"], [{owner:"editor", revision:1}]);
  reply(page.send.mock.calls[0]![1],[]);
  await vi.advanceTimersByTimeAsync(0);
  expect(states.at(-1)).toMatchObject({state:"pending",files:["/fixture/new"]});
  expect(second.send).toHaveBeenCalledTimes(1);
  reply(page.send.mock.calls[1]![1],[]);
  ipcMain.emit("files.sealed",{sender:second},second.send.mock.calls[0]![1],{attemptId:1,revision:1});
  ipcMain.emit("files.flushed",{sender:second},second.send.mock.calls[0]![1],[],{attemptId:1,revision:1});
  await work;
  expect(states.at(-1)).toMatchObject({state:"allow",files:[]});
});

it("asks again before discarding a later edit to the same named file", async () => {
  const {page,states,start,edits,reply} = fixture();
  let consent!: () => void;
  vi.mocked(dialogs.message).mockImplementationOnce(() => new Promise(resolve => {
    consent = () => resolve({response:1,checkboxChecked:false});
  })).mockResolvedValue({response:0,checkboxChecked:false});
  edits(["/fixture/draft"]);
  const work = start(1);
  reply(page.send.mock.calls[0]![1],["/fixture/draft"]);
  await vi.advanceTimersByTimeAsync(0);
  edits(["/fixture/draft"]);
  consent();
  await vi.advanceTimersByTimeAsync(0);
  expect(states.some(state=>state.state==="allow")).toBe(false);
  reply(page.send.mock.calls[1]![1],["/fixture/draft"]);
  await work;
  expect(dialogs.message).toHaveBeenCalledTimes(2);
  expect(states.at(-1)?.state).toBe("cancel");
});

it("keeps a newer dirty report when the earlier flush receipt says clean", async () => {
  const {page,start,edits,reply,states} = fixture();
  const work = start(1,"flush-only");
  edits(["/fixture/later"]);
  reply(page.send.mock.calls[0]![1],[]);
  await vi.advanceTimersByTimeAsync(0);
  expect(states.at(-1)?.files).toEqual(["/fixture/later"]);
  await vi.advanceTimersByTimeAsync(9001);
  await work;
  expect(states.at(-1)).toMatchObject({state:"pending",files:["/fixture/later"]});
});

it("names a dirty page that disappeared while its flush was outstanding", async () => {
  const {page,pages,edits,start,states} = fixture();
  const work = start(1,"flush-only");
  edits(["/fixture/closed"]);
  pages.pop();
  page.emit("destroyed");
  await vi.advanceTimersByTimeAsync(9001);
  await work;
  expect(states.some(state=>state.state === "allow")).toBe(false);
  expect(states.at(-1)).toMatchObject({state:"pending",files:["/fixture/closed"]});
});

it("allows a flush-only quit after a conflict clears and a fresh pass confirms it", async () => {
  const {page,start,edits,reply,states} = fixture();
  edits(["/fixture/conflict"]);
  const work = start(1,"flush-only");
  reply(page.send.mock.calls[0]![1],["/fixture/conflict"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(states.at(-1)).toMatchObject({state:"pending",files:["/fixture/conflict"]});
  edits([]);
  await vi.advanceTimersByTimeAsync(0);
  reply(page.send.mock.calls[1]![1],[]);
  await work;
  expect(states.at(-1)).toMatchObject({state:"allow",files:[]});
  expect(dialogs.message).not.toHaveBeenCalled();
});

it.each(["ordinary", "flush-only"] as const)(
  "admits edits only before the %s sealed revision",
  async (mode) => {
    const { page, states, start } = fixture();
    const seal = new EditorSeal();
    const sent: Array<() => void> = [];
    vi.stubGlobal("window", {
      cadregaDesktop: {
        files: {
          admitEdit: seal.admit,
          sealed: seal.sealed,
          setUnsaved: (names: string[], documents: {owner:string; revision:number}[]) =>
            sent.push(() =>
              ipcMain.emit("files.unsaved", { sender: page }, names, documents),
            ),
        },
      },
    });
    let disk = "original";
    const editor = new FileSession(
      {
        watchFolder: () => () => {},
        request: async (request: { method: string; text?: string }) => {
          if (request.method === "files.write") disk = request.text!;
          return {
            text: disk,
            size: disk.length,
            version: "v1",
            eol: "none",
            binary: false,
            truncated: false,
          };
        },
      } as never,
      "/fixture",
      "note.txt",
    );
    try {
      editor.retain();
      await vi.advanceTimersByTimeAsync(0);
      expect(editor.edit("before the seal")).toBe(true);
      sent.shift()!();
      const work = start(7, mode);
      const [, ticket, request] = page.send.mock.calls[0]!;
      const receipt = seal.seal(request);
      ipcMain.emit("files.sealed",{sender:page},ticket,receipt);
      expect(receipt).toEqual({ attemptId: 7, revision: 1 });
      expect(await flushFileSessions()).toBe(0);
      sent.push(() =>
        ipcMain.emit("files.flushed", { sender: page }, ticket, [], receipt),
      );
      expect(editor.edit("after the clean receipt")).toBe(false);
      expect(editor.get().text).toBe("before the seal");
      for (const deliver of sent) deliver();
      await vi.advanceTimersByTimeAsync(0);
      for (const [, nextTicket] of page.send.mock.calls.slice(1)) {
        ipcMain.emit("files.sealed",{sender:page},nextTicket,receipt);
        ipcMain.emit(
          "files.flushed",
          { sender: page },
          nextTicket,
          [],
          receipt,
        );
      }
      await work;
      expect(states.at(-1)).toMatchObject({ state: "allow", files: [] });
      expect(disk).toBe("before the seal");
      const startup = { returnValue: undefined };
      ipcMain.emit("files.quitSeal", startup);
      const born = new EditorSeal();
      born.seal(startup.returnValue!);
      expect(born.admit()).toBe(false);
    } finally {
      editor.dispose();
      vi.unstubAllGlobals();
    }
  },
);

it.each(["ordinary", "flush-only"] as const)(
  "keeps an uncertified %s response pending and releases only a personal attempt on expiry",
  async (mode) => {
    const { page, start, states, edits } = fixture();
    edits([]);
    const work = start(5, mode);
    const [, ticket, attempt] = page.send.mock.calls[0]!;
    const seal = new EditorSeal();
    seal.seal(attempt);
    ipcMain.emit("files.flushed", { sender: page }, ticket, [], {
      attemptId: 4,
      revision: 1,
    });
    ipcMain.emit("files.flushed", { sender: page }, ticket, []);
    await vi.advanceTimersByTimeAsync(9001);
    await work;
    expect(states.every((s) => s.state === "pending")).toBe(true);
    expect(states.at(-1)?.files).toContain("Scheda File senza conferma");
    for (const [command, id] of page.send.mock.calls)
      if (command === "files.release") seal.release(id);
    expect(seal.admit()).toBe(mode === "ordinary");
    seal.seal({ ...attempt, attemptId: 6 });
    seal.release(5);
    expect(seal.admit()).toBe(false);
  },
);

it("seals a newly loaded document before its preload exposes the editor, then reopens it on a stalled personal quit", async () => {
  const { start, pages } = fixture();
  const attempt = start(12);
  const second = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn((channel: string, ...args: unknown[]) =>
      ipcRenderer.emit(channel, {}, ...args),
    ),
  });
  pages.push(second);
  vi.mocked(ipcRenderer.sendSync).mockImplementation((channel, ...args) => {
    const event = { sender: second, returnValue: null };
    ipcMain.emit(channel, event, ...args);
    return event.returnValue;
  });
  try {
    await loadMainFramePreload(() => import("./preload"));
    const exposed = vi.mocked(contextBridge.exposeInMainWorld).mock
      .calls[0]![1];
    exposed.files.owner("new-editor", true);
    expect(exposed.files.admitEdit()).toBe(false);
    ipcRenderer.emit("files.release", {}, 11);
    expect(exposed.files.admitEdit()).toBe(false);
    await vi.advanceTimersByTimeAsync(9001);
    await attempt;
    expect(exposed.files.admitEdit()).toBe(true);
  } finally {
    ipcRenderer.removeAllListeners();
  }
});

it("requires the clean receipt to match both the sealed attempt and its exact revision", async () => {
  const { page, start, states } = fixture();
  const work = start(17);
  const ticket = page.send.mock.calls[0]![1];
  ipcMain.emit("files.sealed", {sender:page}, ticket, {attemptId:17, revision:6});
  for (const receipt of [{attemptId:16, revision:6},{attemptId:17,revision:5}]) {
    ipcMain.emit("files.flushed", {sender:page}, ticket, [], receipt);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.state).toBe("pending");
  }
  ipcMain.emit("files.flushed", {sender:page}, ticket, [], {attemptId:17,revision:6});
  await work;
  expect(states.at(-1)).toMatchObject({state:"allow",files:[]});
});
