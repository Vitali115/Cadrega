import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
// No Electron object is created: the module is replaced before ShellHost is imported (as places-sixth.review.test.ts).
vi.mock("electron", () => ({
  app: {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {},
  BrowserWindow: class {
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), { isDestroyed: () => this.destroyed, setWindowOpenHandler: vi.fn(), loadURL: vi.fn(async () => {}), send: vi.fn() });
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  },
}));
vi.mock("./app-frames", () => ({ confineAppFrames: vi.fn(), holdAppPages: vi.fn() }));
vi.mock("./devtools", () => ({ holdDevTools: vi.fn(), releaseDevTools: vi.fn() }));
vi.mock("./media-files", () => ({ watchViewerZoom: vi.fn() }));
vi.mock("./remote", () => ({ loadRemote: () => undefined }));
vi.mock("./shell-input", () => ({ INPUT_SCRIPT: "" }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";

afterEach(() => vi.restoreAllMocks());
const turns = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve)); };

it("drops a line for the shell once the shell's channel has ended, and nothing is thrown", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const failed = vi.spyOn(console, "error").mockImplementation(() => {});
  const uncaught = vi.fn();
  process.on("uncaughtException", uncaught);
  try {
    const host: any = new ShellHost("", async () => true);
    // A fake channel, admitted as the shell's socket is: written lines are read from its other side.
    const channel = new PassThrough();
    const written: string[] = [];
    const write = channel.write.bind(channel);
    channel.write = ((chunk: any, ...rest: any[]) => (written.push(String(chunk)), write(chunk, ...rest))) as typeof channel.write;
    const gone = vi.fn();
    await host.connect("", gone, channel);
    host.line({ type: "fixture", n: 1 });
    expect(written).toEqual(['{"type":"fixture","n":1}\n']);
    // The shell quit: its end of the channel ended, so this side is ended too. Then a late line.
    channel.end();
    host.line({ type: "fixture", n: 2 });
    await turns();
    expect(written).toHaveLength(1);
    expect(uncaught).not.toHaveBeenCalled();
    expect(failed.mock.calls.filter(([first]) => first === "Shell: socket failed")).toEqual([]);
  } finally {
    process.off("uncaughtException", uncaught);
  }
});

it("refuses in silence a request from the page of a surface let go; an untrusted sender still throws", async () => {
  const host: any = new ShellHost("", async () => true);
  for (const name of ["unpicture", "thaw", "letGo"]) vi.spyOn(host, name).mockImplementation(() => {});
  // The handler's body as the source has it, run without starting ShellHost's IPC (as places-sixth.review.test.ts).
  const source = (await import("node:fs")).readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
  const body = source.split('ipcMain.handle("shell.request", (event, raw: unknown) => {')[1]!.split("\n    });")[0]!;
  const ipc = new Function("event", "raw", body).bind(host);
  const main = {};
  const contents = Object.assign(new EventEmitter(), { mainFrame: main, isDestroyed: () => false });
  const surface = { id: "chat#1", kind: "page", contents, window: { isDestroyed: () => false, destroy: vi.fn() } };
  host.surfaces.set(surface.id, surface);
  const request = vi.spyOn(host, "pageRequest").mockImplementation(() => {});
  ipc({ sender: contents, senderFrame: main }, { action: "island.shown" });
  expect(request).toHaveBeenCalledTimes(1);
  // The app quitting lets the surface go; its page asks once more while it goes.
  host.drop(surface);
  expect(ipc({ sender: contents, senderFrame: main }, { action: "island.shown" })).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  // Only its main frame is refused in silence; any other sender is untrusted, as before.
  expect(() => ipc({ sender: contents, senderFrame: {} }, { action: "island.shown" })).toThrow("Untrusted shell request");
  expect(() => ipc({ sender: { mainFrame: main }, senderFrame: main }, { action: "island.shown" })).toThrow("Untrusted shell request");
});
