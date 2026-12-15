import { EventEmitter } from "node:events";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { FileSession, flushFileSessions } from "../renderer/src/code/fileSession";
import { UnsavedFiles } from "./unsaved-files";
import { EditorSeal, type QuitSeal } from "./editor-seal";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter(), app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} };
});
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn().mockResolvedValue({ response: 0 }) } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it.each(["ordinary", "flush-only"] as const)(
  "retains the filename at the deadline when the ordered disk read is still outstanding (%s quit)",
  async (mode) => {
    vi.useFakeTimers();
    const seal = new EditorSeal();
    const name = "/fixture/undo.txt";
    const initial = "before the edit";
    const outdated = "the edit the person undid";
    let disk = initial;
    let publishAndLoseAcknowledgement!: () => void;
    const formerSave = new Promise((_, reject) => {
      publishAndLoseAcknowledgement = () => {
        disk = outdated;
        reject(new Error("connection closed before the response"));
      };
    });
    const write = vi.fn((text: string) => text === outdated ? formerSave : Promise.resolve({ version: "v3", size: (disk = text).length }));
    const page = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      send: vi.fn((channel: string, ticket: string, attempt: QuitSeal) => {
        if (channel !== "files.flush") return;
        const receipt = seal.seal(attempt);
        ipcMain.emit("files.sealed", { sender: page }, ticket, receipt);
        void flushFileSessions().then(() => {
          ipcMain.emit("files.flushed", { sender: page }, ticket, editor.get().dirty ? [name] : [], receipt, editor.get().dirty ? [{owner:String(editor.id), revision:editor.revision}] : []);
        });
      }),
    });
    const files = new UnsavedFiles(() => ({ pages: () => [page], owns: (p: unknown) => p === page }) as never);
    vi.stubGlobal("window", { cadregaDesktop: { files: {
      admitEdit: seal.admit,
      sealed: seal.sealed,
      setUnsaved: (names: string[], documents: {owner:string; revision:number}[]) => ipcMain.emit("files.unsaved", { sender: page }, names, documents),
    } } });
    let finishRead!: (value: { text: string; size: number; version: string; eol: string; binary: boolean; truncated: boolean }) => void;
    const reconciliation = new Promise(resolve => { finishRead = resolve; });
    let reads = 0;
    const initialContent = () => ({ text: disk, size: disk.length, version: "v1", eol: "none", binary: false, truncated: false });
    const editor = new FileSession({
      watchFolder: () => () => {},
      request: async ({ method, text }: { method: string; text: string }) =>
        method === "files.write" ? write(text) : ++reads === 1 ? initialContent() : reconciliation,
    } as never, "/fixture", "undo.txt");
    files.installIpc();
    try {
      editor.retain();
      await vi.advanceTimersByTimeAsync(0);
      expect(editor.edit(outdated)).toBe(true);
      const firstSave = editor.save();
      expect(write).toHaveBeenCalledWith(outdated);
      expect(editor.edit(initial)).toBe(true);
      const replies: { state: string; files: string[] }[] = [];
      const quit = files.preflight({ type: "quit", attemptId: 1, mode, durationMs: 1000 }, answer => replies.push(answer));
      publishAndLoseAcknowledgement();
      await vi.advanceTimersByTimeAsync(1000);
      await quit;
      try {
        expect(reads).toBe(2);
        expect(editor.get()).toMatchObject({ text: initial, dirty: true });
        expect(disk).toBe(outdated);
        expect(replies.at(-1)).toMatchObject({ state: "pending", files: [name] });
      } finally {
        finishRead(initialContent());
        await firstSave;
      }
    } finally {
      editor.dispose();
    }
  },
);
