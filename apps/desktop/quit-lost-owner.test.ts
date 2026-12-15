import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { UnsavedFiles } from "./unsaved-files";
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
});

it("cannot clear a dirty name on upgrade when the only receipt is from a replacement page", async () => {
  vi.useFakeTimers();
  const name = "/fixture/lost-owner.txt";
  const old = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const replacement = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: vi.fn(),
  });
  const pages = [old];
  const files = new UnsavedFiles(() => ({ pages: () => [...pages], owns: (p: typeof old) => pages.includes(p) }) as never);
  const replies: { attemptId: number; state: string; files: string[]; confirmed?: true }[] = [];
  const start = (attemptId: number, mode: QuitSeal["mode"]) =>
    files.preflight({ type: "quit", attemptId, mode, durationMs: 1000 }, answer => replies.push(answer));
  files.installIpc();
  ipcMain.emit("files.unsaved", { sender: old }, [name], [{owner:"editor", revision:1}]);
  const ordinary = start(1, "ordinary");
  expect(replies.at(-1)?.files).toContain(name);

  pages.splice(0, 1, replacement);
  old.emit("destroyed");
  ipcMain.emit("files.owner", {sender:replacement}, "editor", true, 1);
  const upgraded = start(2, "flush-only");
  const [, ticket, attempt] = replacement.send.mock.calls.find(([word]) => word === "files.flush")!;
  const receipt = new EditorSeal().seal(attempt);
  ipcMain.emit("files.sealed", { sender: replacement }, ticket, receipt);
  ipcMain.emit("files.flushed", { sender: replacement }, ticket, [], receipt);
  await vi.advanceTimersByTimeAsync(1000);
  await Promise.all([ordinary, upgraded]);

  expect(replies).toContainEqual(expect.objectContaining({
    attemptId: 2, confirmed: true, state: "pending", gone: [name],
    entries: [expect.objectContaining({path:name, status:"closed"})],
  }));
  expect(replies.some(reply => reply.attemptId === 2 && reply.state === "allow")).toBe(false);
});
