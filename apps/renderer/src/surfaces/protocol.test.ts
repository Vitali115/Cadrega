import { describe, expect, it, vi } from "vitest";
import { botsPlaceRequest, mergeContext, parseSurface, scrollsSideways, shellBridge, shortcutKey, shortcutRequest, visibleRect, type KeyPress } from "./protocol";

describe("parseSurface", () => {
  it("reads each kind from the page's query", () => {
    expect(parseSurface("?surface=chat&conversation=c1")).toEqual({ surface: "chat", conversation: "c1" });
    expect(parseSurface("?surface=chat&conversation=new")).toEqual({ surface: "chat", conversation: "new" });
    expect(parseSurface("?surface=tab&tab=t1&conversation=c1")).toEqual({ surface: "tab", tab: "t1", conversation: "c1" });
    expect(parseSurface("?surface=settings&section=styles")).toEqual({ surface: "settings", section: "styles" });
    expect(parseSurface("?surface=settings")).toEqual({ surface: "settings" });
    expect(parseSurface("?surface=overlay")).toEqual({ surface: "overlay" });
  });
  it("is the whole app without a surface, or with one it cannot mount", () => {
    expect(parseSurface("")).toBeNull();
    expect(parseSurface("?overlay=chat")).toBeNull();
    expect(parseSurface("?surface=chat")).toBeNull();
    expect(parseSurface("?surface=tab&tab=t1")).toBeNull();
    expect(parseSurface("?surface=browser&tab=t1")).toBeNull();
  });
  it("leaves out what is not its own", () => {
    expect(parseSurface("?surface=overlay&debug=1")).toEqual({ surface: "overlay" });
  });
});

describe("shellBridge", () => {
  it("without a shell says what it was asked and hears nothing", async () => {
    const log = vi.fn();
    const bridge = shellBridge(undefined, log);
    expect(bridge.present).toBe(false);
    await expect(bridge.request({ action: "conversation.select", conversationId: "c1" })).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("[shell]", { action: "conversation.select", conversationId: "c1" });
    const listener = vi.fn();
    expect(typeof bridge.onContext(listener)).toBe("function");
    expect(listener).not.toHaveBeenCalled();
  });
  it("refuses a request the shell would not understand, with or without it", async () => {
    const bridge = shellBridge(undefined, () => {});
    await expect(bridge.request({ action: "overlay.close", layer: 3, extra: 1 } as never)).resolves.toBeUndefined();
    // A close names the layer it closes (shell.rs `overlay_closes`): one naming none is refused.
    await expect(bridge.request({ action: "overlay.close" } as never)).rejects.toThrow();
    await expect(bridge.request({ action: "window.close" } as never)).rejects.toThrow();
    await expect(bridge.request({ action: "occluded" } as never)).rejects.toThrow();
  });
  it("hands requests to the shell and passes on the contexts it understands", async () => {
    let deliver: (value: unknown) => void = () => {};
    const off = vi.fn();
    const desktop = {
      request: vi.fn(async () => undefined),
      onContext: vi.fn((listener: (value: unknown) => void) => {
        deliver = listener;
        return off;
      }),
    };
    const log = vi.fn();
    const bridge = shellBridge(desktop, log);
    expect(bridge.present).toBe(true);
    await bridge.request({ action: "settings.open", section: "styles" });
    expect(desktop.request).toHaveBeenCalledWith({ action: "settings.open", section: "styles" });
    const listener = vi.fn();
    bridge.onContext(listener)();
    expect(off).toHaveBeenCalled();
    deliver({ visible: false, theme: "light" });
    expect(listener).toHaveBeenLastCalledWith({ visible: false, theme: "light" });
    deliver({ overlay: { kind: "rename", args: { conversationId: "c1" } } });
    expect(listener).toHaveBeenLastCalledWith({ overlay: { kind: "rename", args: { conversationId: "c1" } } });
    listener.mockClear();
    deliver({ visible: "yes" });
    deliver({ overlay: { kind: "rename" } });
    expect(listener).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(2);
  });
});

it("keeps what a context leaves out", () => {
  expect(mergeContext({ visible: true, theme: "dark" }, { visible: false })).toEqual({ visible: false, theme: "dark" });
  expect(mergeContext({ overlay: { kind: "bot.create" } }, { overlay: null })).toEqual({ overlay: null });
});

const press = (change: Partial<KeyPress>): KeyPress => ({
  key: "n",
  code: "KeyN",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  ...change,
});

describe("shortcutKey", () => {
  it("names a key as a binding does", () => {
    expect(shortcutKey(press({ key: "B", code: "KeyB", shiftKey: true }))).toBe("b");
    // ⌥ writes another character: the key's place names it.
    expect(shortcutKey(press({ key: "˜", code: "KeyN", altKey: true }))).toBe("n");
    expect(shortcutKey(press({ key: "!", code: "Digit1", shiftKey: true }))).toBe("1");
    expect(shortcutKey(press({ key: "`", code: "Backquote" }))).toBe("`");
    expect(shortcutKey(press({ key: ",", code: "Comma" }))).toBe(",");
    expect(shortcutKey(press({ key: "ArrowLeft", code: "ArrowLeft" }))).toBe("ArrowLeft");
    // The layout's letter, not the key's place: ⌘A on AZERTY is where QWERTY has Q.
    expect(shortcutKey(press({ key: "a", code: "KeyQ" }))).toBe("a");
  });
});

describe("shortcutRequest", () => {
  it("hands on the window's shortcuts the page did not take", () => {
    expect(shortcutRequest(press({ metaKey: true }), false)).toEqual({ action: "shortcut", key: "n", meta: true, shift: false, alt: false, ctrl: false });
    expect(shortcutRequest(press({ key: "B", code: "KeyB", metaKey: true, shiftKey: true }), true)).toMatchObject({ key: "b", shift: true });
    expect(shortcutRequest(press({ key: "˜", code: "KeyN", metaKey: true, altKey: true }), false)).toMatchObject({ key: "n", alt: true });
    expect(shortcutRequest(press({ key: "`", code: "Backquote", ctrlKey: true }), true)).toMatchObject({ key: "`", ctrl: true });
    expect(shortcutRequest(press({ key: "G", code: "KeyG", ctrlKey: true, shiftKey: true }), true)).toMatchObject({ key: "g", ctrl: true, shift: true });
    // ⌘K from a field: the field has no use for it.
    expect(shortcutRequest(press({ key: "k", code: "KeyK", metaKey: true }), true)).toMatchObject({ key: "k" });
  });
  it("leaves the page what it took, and text", () => {
    expect(shortcutRequest(press({ metaKey: true, defaultPrevented: true }), false)).toBeNull();
    expect(shortcutRequest(press({}), false)).toBeNull();
    expect(shortcutRequest(press({ shiftKey: true, key: "N" }), false)).toBeNull();
    expect(shortcutRequest(press({ altKey: true, key: "˜" }), false)).toBeNull();
    expect(shortcutRequest(press({ key: "Escape", code: "Escape" }), false)).toBeNull();
    expect(shortcutRequest(press({ metaKey: true, isComposing: true }), true)).toBeNull();
    expect(shortcutRequest(press({ key: "Meta", code: "MetaLeft", metaKey: true }), false)).toBeNull();
    expect(shortcutRequest(press({ key: "Control", code: "ControlLeft", ctrlKey: true }), false)).toBeNull();
  });
  it("leaves the page its editing", () => {
    for (const key of ["a", "c", "v", "x", "z"]) expect(shortcutRequest(press({ key, code: `Key${key.toUpperCase()}`, metaKey: true }), false)).toBeNull();
    expect(shortcutRequest(press({ key: "Z", code: "KeyZ", metaKey: true, shiftKey: true }), true)).toBeNull();
    // ⇧⌘A is the chat menu's «Archivia», not «Seleziona tutto».
    expect(shortcutRequest(press({ key: "A", code: "KeyA", metaKey: true, shiftKey: true }), false)).toMatchObject({ key: "a", shift: true });
  });
  it("leaves a field its caret and macOS's ⌃ bindings", () => {
    expect(shortcutRequest(press({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true }), true)).toBeNull();
    expect(shortcutRequest(press({ key: "Backspace", code: "Backspace", metaKey: true }), true)).toBeNull();
    expect(shortcutRequest(press({ key: "e", code: "KeyE", ctrlKey: true }), true)).toBeNull();
    // Out of a field they are the window's.
    expect(shortcutRequest(press({ key: "ArrowLeft", code: "ArrowLeft", metaKey: true }), false)).toMatchObject({ key: "ArrowLeft" });
    expect(shortcutRequest(press({ key: "e", code: "KeyE", ctrlKey: true }), false)).toMatchObject({ key: "e", ctrl: true });
  });
});

describe("scrollers", () => {
  it("keeps what shows of a scroller inside the boxes that clip it", () => {
    const page = { left: 0, top: 0, right: 800, bottom: 600 },
      timeline = { left: 0, top: 50, right: 800, bottom: 500 };
    expect(visibleRect({ left: 20.4, top: 100, right: 700.2, bottom: 260.5 }, [timeline, page])).toEqual([20, 100, 681, 161]);
    // Half under the timeline's top edge.
    expect(visibleRect({ left: 20, top: 0, right: 700, bottom: 120 }, [timeline, page])).toEqual([20, 50, 680, 70]);
    // Scrolled out of the timeline.
    expect(visibleRect({ left: 20, top: 520, right: 700, bottom: 700 }, [timeline, page])).toBeNull();
  });
  it("counts only what can move sideways", () => {
    expect(scrollsSideways(900, 600, "auto")).toBe(true);
    expect(scrollsSideways(900, 600, "scroll")).toBe(true);
    expect(scrollsSideways(900, 600, "hidden")).toBe(false);
    expect(scrollsSideways(900, 600, "visible")).toBe(false);
    expect(scrollsSideways(601, 600, "auto")).toBe(false);
  });
});

describe("botsPlaceRequest", () => {
  it("leaves ⌥← and ⌥→ to the shell unless a field with text or a menu has them", () => {
    const left = press({ key: "ArrowLeft", code: "ArrowLeft", altKey: true });
    expect(botsPlaceRequest(left, false, false)).toEqual({ action: "shortcut", key: "ArrowLeft", meta: false, shift: false, alt: true, ctrl: false });
    expect(botsPlaceRequest(left, true, false)).toBeNull();
    expect(botsPlaceRequest(left, false, true)).toBeNull();
    expect(botsPlaceRequest({ ...left, shiftKey: true }, false, false)).toBeNull();
    expect(botsPlaceRequest(press({ key: "ArrowUp", code: "ArrowUp", altKey: true }), false, false)).toBeNull();
  });
});
