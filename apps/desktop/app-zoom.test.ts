import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { contextBridge, ipcMain, ipcRenderer, Menu, webContents, type MenuItemConstructorOptions } from "electron";
import type { AppZoom } from "../renderer/src/appZoom";
import { installAppZoom } from "./app-zoom";
import { installMediaFiles, watchViewerZoom } from "./media-files";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    ipcMain: Object.assign(new EventEmitter(), { handle: vi.fn(), removeHandler: vi.fn() }),
    ipcRenderer: Object.assign(new EventEmitter(), { invoke: vi.fn(), sendSync: vi.fn() }),
    contextBridge: { exposeInMainWorld: vi.fn() },
    Menu: { buildFromTemplate: vi.fn(items => items), setApplicationMenu: vi.fn() },
    webContents: { getFocusedWebContents: vi.fn() },
    app: { getPath: () => "/fixture" },
  };
});
vi.mock("./powers", () => ({}));
vi.mock("./app-host", () => ({}));

afterEach(() => {
  ipcMain.removeAllListeners();
  ipcRenderer.removeAllListeners();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function fixture(standalone = true) {
  let factor = 1;
  const page = Object.assign(new EventEmitter(), {
    mainFrame: {},
    send: vi.fn((name: string, value: unknown) => ipcRenderer.emit(name, {}, value)),
    isDestroyed: () => false,
    setZoomFactor: vi.fn((value: number) => { factor = value; }),
    getZoomFactor: () => factor,
  });
  installMediaFiles(() => ({ owns: (sender: unknown) => sender === page }) as never, {} as never);
  if (standalone) installAppZoom(page as never);
  else watchViewerZoom(page as never);
  const event = { sender: page, senderFrame: page.mainFrame };
  const key = (key: string, options = {}) => {
    const preventDefault = vi.fn();
    page.emit("before-input-event", { preventDefault }, { type: "keyDown", key, control: true, ...options });
    return preventDefault.mock.calls.length;
  };
  const click = (key: string) => {
    const template = vi.mocked(Menu.buildFromTemplate).mock.calls[0][0];
    const items = template.find(item => item.role === "viewMenu")!.submenu as MenuItemConstructorOptions[];
    const item = items.find(item => item.accelerator === "CmdOrCtrl+" + key)!;
    item.click!({} as never, undefined, {} as never);
  };
  return { page, event, key, click };
}

it("takes a keyboard gesture once and shares exact percentage steps and reset with the View menu", () => {
  const { page, key, click } = fixture();
  expect(key("=", { control: false, meta: true })).toBe(1);
  expect(key("+", { shift: true })).toBe(1);
  expect(key("-")).toBe(1);
  click("0");
  click("-");
  click("Plus");
  expect(key("0")).toBe(1);
  expect(page.setZoomFactor.mock.calls.flat()).toEqual([1.1, 1.2, 1.1, 1, 0.9, 1, 1]);
  expect(page.send.mock.calls).toEqual([110, 120, 110, 100, 90, 100, 100].map(n => ["app-zoom.changed", n]));
  expect(key("f")).toBe(0);
  expect(key("-", { alt: true })).toBe(0);
  expect(key("=", { type: "keyUp" })).toBe(0);
  expect(key("+", { control: false })).toBe(0);
  const browser = { getZoomLevel: () => 1, setZoomLevel: vi.fn() };
  vi.mocked(webContents.getFocusedWebContents).mockReturnValueOnce(browser as never);
  click("Plus");
  expect(browser.setZoomLevel).toHaveBeenCalledWith(1.5);
  expect(page.send).toHaveBeenCalledTimes(7);
});

it("directs both menu and keyboard only to the viewer until close or navigation", () => {
  const { page, event, key, click } = fixture();
  ipcMain.emit("image-viewer.open", event, true);
  expect(key("=")).toBe(1);
  click("-");
  click("0");
  expect(page.setZoomFactor).not.toHaveBeenCalled();
  expect(page.send.mock.calls).toEqual([1, -1, 0].map(n => ["image-viewer.zoom", n]));
  ipcMain.emit("image-viewer.open", event, false);
  key("+");
  expect(page.send).toHaveBeenLastCalledWith("app-zoom.changed", 110);
  ipcMain.emit("image-viewer.open", event, true);
  page.emit("did-navigate");
  key("-");
  expect(page.send).toHaveBeenLastCalledWith("app-zoom.changed", 100);
});

it("leaves a GPUI surface its shortcuts, except for an open image viewer", () => {
  const { page, event, key } = fixture(false);
  expect(key("=")).toBe(0);
  expect(key("f")).toBe(0);
  expect(Menu.setApplicationMenu).not.toHaveBeenCalled();
  ipcMain.emit("image-viewer.open", event, true);
  expect(key("+")).toBe(1);
  expect(page.send).toHaveBeenCalledWith("image-viewer.zoom", 1);
  expect(page.setZoomFactor).not.toHaveBeenCalled();
});

it("connects the preload to the host frame only, unsubscribes and rejects other pages or arbitrary factors", async () => {
  const { page, event } = fixture();
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([id]) => id === "app-zoom")![1];
  vi.mocked(ipcRenderer.invoke).mockImplementation(async (id, command) => {
    expect(id).toBe("app-zoom");
    return handler(event as never, command);
  });
  vi.stubGlobal("process", { ...process, isMainFrame: true, argv: [] });
  await import("./preload");
  const zoom: AppZoom = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0][1].appZoom;
  const changed = vi.fn(), off = zoom.onChange(changed);
  expect(await zoom.get()).toBe(100);
  expect(await zoom.step(-1)).toBe(90);
  expect(await zoom.reset()).toBe(100);
  off();
  expect(await zoom.step(1)).toBe(110);
  expect(changed.mock.calls).toEqual([[90], [100]]);
  for (const command of [1, -1, 0, "get"]) {
    expect(handler({ ...event, senderFrame: {} } as never, command)).toBeUndefined();
    expect(handler({ ...event, sender: {} } as never, command)).toBeUndefined();
  }
  expect(handler(event as never, 8)).toBeUndefined();
  expect(page.setZoomFactor).toHaveBeenCalledTimes(3);
  page.emit("destroyed");
  expect(ipcMain.removeHandler).toHaveBeenCalledWith("app-zoom");
});
