import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { UnsavedFiles } from "./unsaved-files";
import { installMediaFiles } from "./media-files";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: Object.assign(new EventEmitter(), { handle: vi.fn() }),
    app: { getPath: () => "/fixture/downloads" },
    session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {},
  };
});
vi.mock("./powers", () => ({
  attachmentFile: async () => "/fixture/attachments/diagram.png",
  copyToChosen: vi.fn(),
}));
vi.mock("./app-host", () => ({
  dialogs: { save: vi.fn().mockImplementation(() => new Promise(resolve => { chooser = resolve; })) },
}));

let chooser: (result: { canceled: boolean; filePath?: string }) => void;

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("reports a filename while an attachment export waits for its chosen location", async () => {
  vi.useFakeTimers();
  const id = "95161cc1-c5d5-45fb-af0e-8889e351e494";
  const host = () => ({ pages: () => [], owns: () => true }) as never;
  const files = new UnsavedFiles(host);
  installMediaFiles(host, files.writes);
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(call => call[0] === "media.saveAs")![1];
  const saving = handler({ sender: {} } as never, id);
  await vi.advanceTimersByTimeAsync(0);

  const reports: { state: string; files: string[] }[] = [];
  const preflight = files.preflight({ type: "quit", mode: "flush-only", attemptId: 1, durationMs: 1000 },
    answer => reports.push(answer));
  const duringChoice = reports.at(-1);
  chooser({ canceled: true });
  await saving;
  await preflight;

  expect(duringChoice?.state).toBe("pending");
  expect(duringChoice?.files.some(name => name.endsWith("diagram.png")), JSON.stringify(duringChoice)).toBe(true);
});
