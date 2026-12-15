import { afterEach, expect, it, vi } from "vitest";
// No Electron object is created: the pill's window and its load are fakes.
const fake = vi.hoisted(() => ({ win: undefined as unknown, load: undefined as unknown as () => Promise<void> }));
vi.mock("electron", () => ({ screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) }, ipcMain: {}, BrowserWindow: class {} }));
vi.mock("./check-shield", () => ({ createWindow: () => fake.win, configureAuxiliaryWindow: () => {} }));
vi.mock("./powers", () => ({ loadPage: () => fake.load(), registerShortcut: () => {}, releaseShortcut: () => {} }));
vi.mock("./background", () => ({ refusedInBackground: () => false, whenForeground: () => {} }));
vi.mock("./computer", () => ({ actor: () => "fixture" }));
import { PillWindow } from "./pill";

afterEach(() => vi.restoreAllMocks());
const turns = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve)); };
/** Any method a no-op, but `isDestroyed`. */
const window = (destroyed: boolean) => {
  const any = (own: Record<string, unknown>) => new Proxy(own, { get: (target, key) => (key in target ? target[key as string] : () => {}) });
  return any({ isDestroyed: () => destroyed, webContents: any({ isDestroyed: () => destroyed }) });
};

it("a load stopped by the quit is not an unhandled rejection, and is said only while its window lives", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  const failed = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    // Electron's own rejection when a load is stopped: its message repeats the address.
    const stopped = () => Object.assign(new Error("ERR_FAILED (-2) loading 'http://127.0.0.1:1/'"), { code: "ERR_FAILED", errno: -2 });
    for (const destroyed of [true, false]) {
      fake.win = window(destroyed);
      fake.load = () => Promise.reject(stopped());
      new PillWindow("http://127.0.0.1:1", "/fixture/preload.js", { open() {} }).create();
      await turns();
    }
    expect(unhandled).not.toHaveBeenCalled();
    expect(failed.mock.calls).toHaveLength(1);
    expect(failed.mock.calls[0]![0]).toBe("Pill: page did not load");
    expect(String(failed.mock.calls[0]![1])).toMatch(/^ERR_FAILED at /);
    expect(String(failed.mock.calls[0]![1])).not.toContain("loading");
  } finally {
    process.off("unhandledRejection", unhandled);
  }
});
