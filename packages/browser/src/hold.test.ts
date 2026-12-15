import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { BrowserPage } from "../../../apps/desktop/browser-page";
import { asBrowserError, type BrowserError } from "./errors";
import {
  HOLD_QUIET_MS,
  HOLD_SUSTAIN_MS,
  HOLD_WAIT_MS,
  HOLD_FIELD_MS,
  PageHold,
  TOUCH_NOTE,
  personInput,
  touchedError,
  type EditCommand,
  type HoldState,
  type PageInputEvent,
  type PersonInput,
} from "./hold";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("a page held by the person's touch", () => {
  it("goes back to the agent by itself after the quiet time", async () => {
    const changes: HoldState["mode"][] = [];
    const hold = new PageHold({ onChange: (s) => changes.push(s.mode) });
    hold.input("pointer");
    expect(hold.state).toMatchObject({ mode: "held", until: Date.now() + HOLD_QUIET_MS, field: false });
    expect(hold.free).toBe(false);
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS - 1);
    expect(hold.state.mode).toBe("held");
    await vi.advanceTimersByTimeAsync(1);
    expect(hold.state.mode).toBe("agent");
    expect(changes).toEqual(["held", "agent"]);
  });

  it("waits for the person's last input: each one starts the quiet time again", async () => {
    const hold = new PageHold();
    hold.input("wheel");
    await vi.advanceTimersByTimeAsync(3000);
    hold.input("wheel");
    await vi.advanceTimersByTimeAsync(3000);
    hold.input("key");
    expect(hold.state).toMatchObject({ mode: "held", until: Date.now() + HOLD_QUIET_MS });
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS - 1);
    expect(hold.state.mode).toBe("held");
    await vi.advanceTimersByTimeAsync(1);
    expect(hold.state.mode).toBe("agent");
  });

  it("becomes the person's when they type text or send a form", () => {
    const typed = new PageHold();
    typed.input("pointer");
    expect(typed.input("text")).toEqual({ mode: "taken", reason: "typed" });
    const sent = new PageHold();
    expect(sent.input("submit")).toEqual({ mode: "taken", reason: "submitted" });
  });

  it("becomes the person's when their input goes on without a quiet gap", async () => {
    const hold = new PageHold();
    // A click a second for the whole sustain time: the last one makes it theirs.
    for (let t = 0; t < HOLD_SUSTAIN_MS; t += 1000) {
      hold.input("pointer");
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(hold.input("pointer")).toEqual({ mode: "taken", reason: "sustained" });
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS * 2);
    expect(hold.state.mode).toBe("taken");
  });

  it("counts only input that goes on: two bursts with a quiet gap between are two touches", async () => {
    const hold = new PageHold();
    for (let i = 0; i < 6; i++) {
      hold.input("wheel");
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    expect(hold.state.mode).toBe("agent");
    for (let i = 0; i < 6; i++) {
      hold.input("wheel");
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(hold.state.mode).toBe("held");
  });

  it("«Tienila» keeps it for good, «Restituisci all'agente» gives it back at once", async () => {
    const hold = new PageHold();
    hold.input("pointer");
    hold.keep();
    expect(hold.state).toEqual({ mode: "taken", reason: "kept" });
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS * 3);
    expect(hold.state.mode).toBe("taken");
    // Input on a page that is theirs changes nothing.
    expect(hold.input("pointer").mode).toBe("taken");
    hold.handBack();
    expect(hold.state.mode).toBe("agent");
    expect(hold.note()).toBe(true);
  });

  it("is not given back while a field of the person's with text has the focus", async () => {
    let field = true;
    const hold = new PageHold({ fieldInUse: async () => field });
    hold.input("pointer");
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    expect(hold.state).toMatchObject({ mode: "held", field: true });
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS * 5);
    expect(hold.state).toMatchObject({ mode: "held", field: true });
    // They leave the field: at the next look the page goes back.
    field = false;
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    expect(hold.state.mode).toBe("agent");
  });

  it("gives it back, focused field and all, after 30 s with no input of the person's at all", async () => {
    const hold = new PageHold({ fieldInUse: async () => true });
    hold.input("pointer");
    // A click at 20 s, without typing, is still input: the 30 s start again from it.
    await vi.advanceTimersByTimeAsync(20_000);
    hold.input("pointer");
    await vi.advanceTimersByTimeAsync(HOLD_FIELD_MS - 1);
    expect(hold.state).toMatchObject({ mode: "held", field: true });
    // 30 s after their last input, with the field still focused: back to the agent, which is told.
    await vi.advanceTimersByTimeAsync(1);
    expect(hold.state.mode).toBe("agent");
    expect(hold.note()).toBe(true);
    // Typing text still makes it theirs at once.
    hold.input("pointer");
    hold.input("text");
    expect(hold.state).toMatchObject({ mode: "taken", reason: "typed" });
  });

  it("does not give the page back while the person's input arrives during the look at the page", async () => {
    let answer!: (v: boolean) => void;
    const hold = new PageHold({ fieldInUse: () => new Promise((r) => (answer = r)) });
    hold.input("pointer");
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    hold.input("key");
    answer(false);
    await settle();
    expect(hold.state.mode).toBe("held");
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    answer(false);
    await settle();
    expect(hold.state.mode).toBe("agent");
  });

  it("a page that cannot be read goes back as if no field had the focus", async () => {
    const hold = new PageHold({ fieldInUse: () => Promise.reject(new Error("gone")) });
    hold.input("pointer");
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS);
    expect(hold.state.mode).toBe("agent");
  });

  it("a new turn clears it", async () => {
    const hold = new PageHold();
    hold.input("text");
    hold.reset();
    expect(hold.state.mode).toBe("agent");
    expect(hold.note()).toBe(false);
  });
});

describe("the person's input, as the page reports it", () => {
  const theirs = () => false;
  it("tells presses, wheel turns, keys and writing apart", () => {
    expect(personInput({ type: "mouseDown", x: 1, y: 1 }, theirs)).toBe("pointer");
    expect(personInput({ type: "mouseWheel", x: 1, y: 1 }, theirs)).toBe("wheel");
    for (const key of ["a", "Z", "é", " ", "Enter", "Backspace", "Process"])
      expect(personInput({ type: "keyDown", key }, theirs)).toBe("write");
    for (const key of ["ArrowDown", "Tab", "Escape", "PageDown", "Shift", "F5"])
      expect(personInput({ type: "keyDown", key }, theirs)).toBe("key");
    expect(personInput({ type: "keyDown", key: "c", meta: true }, theirs)).toBe("key");
    expect(personInput({ type: "keyDown", key: "a", control: true }, theirs)).toBe("key");
    // Option (AltGr) producing a character writes; Alt with a key that writes nothing does not.
    expect(personInput({ type: "keyDown", key: "é", alt: true }, theirs)).toBe("write");
    expect(personInput({ type: "keyDown", key: "Dead", alt: true }, theirs)).toBe("write");
    expect(personInput({ type: "keyDown", key: "@", control: true, alt: true }, theirs)).toBe("write");
    expect(personInput({ type: "keyDown", key: "ArrowLeft", alt: true }, theirs)).toBe("key");
    // Deleting with a modifier, and the text keys of macOS fields, write when a field has the focus.
    for (const mods of [{ alt: true }, { meta: true }, { control: true }])
      for (const key of ["Backspace", "Delete"]) expect(personInput({ type: "keyDown", key, ...mods }, theirs), `${key} ${JSON.stringify(mods)}`).toBe("write");
    for (const key of ["h", "d", "k", "o", "t"]) expect(personInput({ type: "keyDown", key, control: true }, theirs), `Ctrl+${key}`).toBe("write");
    expect(personInput({ type: "keyDown", key: "k", meta: true }, theirs)).toBe("key");
    expect(personInput({ type: "mouseMove", x: 1, y: 1 }, theirs)).toBeNull();
    expect(personInput({ type: "keyUp", key: "a" }, theirs)).toBeNull();
  });

  it("classifies an edit command the same from the Edit menu and from its shortcut", () => {
    const key = (k: string, mods: Partial<PageInputEvent> = {}) => personInput({ type: "keyDown", key: k, meta: true, ...mods }, theirs);
    const menu = (command: EditCommand) => personInput({ type: "edit", command }, theirs);
    for (const [command, shortcuts] of [
      ["paste", [key("v"), key("V", { shift: true }), key("v", { shift: true, alt: true }), key("v", { meta: false, control: true }), key("v", { meta: false, control: true, shift: true })]],
      ["cut", [key("x"), key("x", { meta: false, control: true })]],
      ["undo", [key("z"), key("z", { meta: false, control: true })]],
      ["redo", [key("z", { shift: true }), key("y"), key("z", { meta: false, control: true, shift: true }), key("y", { meta: false, control: true })]],
      ["copy", [key("c"), key("c", { meta: false, control: true })]],
      ["selectAll", [key("a")]],
    ] as [EditCommand, ReturnType<typeof personInput>[]][])
      for (const shortcut of shortcuts) expect(shortcut, command).toBe(menu(command));
    expect(menu("paste")).toBe("text");
    expect(menu("copy")).toBe("key");
    // A layout without Latin letters still names the key by its code.
    expect(personInput({ type: "keyDown", key: "м", code: "KeyV", meta: true }, theirs)).toBe("text");
    // ⌘⌥V is no paste; navigation stays a brief touch.
    expect(key("v", { alt: true })).toBe("key");
    expect(key("ArrowLeft")).toBe("key");
  });

  it("never counts the agent's own input as the person's", async () => {
    // The page's own record of what the agent sent (BrowserPage.ownInput), as the host uses it.
    const contents = {
      getURL: () => "https://example.test/",
      isDestroyed: () => false,
      debugger: { sendCommand: async () => ({}) },
    } as unknown as WebContents;
    const page = new BrowserPage(contents);
    const own = (event: PageInputEvent) => page.ownInput(event);
    const hold = new PageHold();
    const signal = new AbortController().signal;
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 100, y: 200, button: "left" }, signal);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a" }, signal);
    // The page reports the agent's press and key back as native events: not the person's.
    for (const event of [{ type: "mouseDown", x: 100, y: 200 }, { type: "keyDown", key: "a" }]) {
      const kind = personInput(event, own);
      expect(kind).toBeNull();
    }
    expect(hold.state.mode).toBe("agent");
    // Recognised once: the same again, or anywhere else, is the person's.
    const theirsNow = personInput({ type: "mouseDown", x: 100, y: 200 }, own);
    expect(theirsNow).toBe("pointer");
    hold.input(theirsNow as PersonInput);
    expect(hold.state.mode).toBe("held");
  });
});

describe("the agent's commands on a held page", () => {
  it("run at once on a free page", async () => {
    const hold = new PageHold();
    await expect(hold.whenFree(new AbortController().signal)).resolves.toEqual({ waitedMs: 0 });
  });

  it("wait for the quiet time, and the first result after says to look again", async () => {
    const hold = new PageHold();
    hold.input("pointer");
    let done: { waitedMs: number } | undefined;
    void hold.whenFree(new AbortController().signal).then((r) => (done = r));
    await vi.advanceTimersByTimeAsync(HOLD_QUIET_MS - 1);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toEqual({ waitedMs: HOLD_QUIET_MS });
    expect(hold.note()).toBe(true);
    // Once.
    expect(hold.note()).toBe(false);
    expect(TOUCH_NOTE).toMatch(/fresh snapshot/);
  });

  it("fail, not retryable, when the page becomes the person's while they wait", async () => {
    const hold = new PageHold();
    hold.input("pointer");
    const waiting = hold.whenFree(new AbortController().signal).catch((e) => asBrowserError(e));
    await vi.advanceTimersByTimeAsync(1000);
    hold.input("text");
    const error = (await waiting) as BrowserError;
    expect(error).toMatchObject({ code: "InterruptedByHuman", retryable: false, details: { reason: "typed" } });
    expect(error.message).toMatch(/they typed in it.*newTab/);
  });

  it("fail with a retryable reason when the page is still held at the limit", async () => {
    const hold = new PageHold({ fieldInUse: async () => true });
    hold.input("pointer");
    const waiting = hold.whenFree(new AbortController().signal).catch((e) => asBrowserError(e));
    await vi.advanceTimersByTimeAsync(HOLD_WAIT_MS);
    const error = (await waiting) as BrowserError;
    expect(error).toMatchObject({ code: "HeldByHuman", retryable: true, details: { waitedMs: HOLD_WAIT_MS } });
    expect(error.message).toMatch(/text field focused/);
    expect(hold.state.mode).toBe("held");
  });

  it("stop waiting when the command is cancelled", async () => {
    const hold = new PageHold();
    hold.input("pointer");
    const controller = new AbortController();
    const waiting = hold.whenFree(controller.signal).catch((e) => e);
    controller.abort(new Error("Stop"));
    expect(String(await waiting)).toMatch(/Stop/);
  });

  it("an in-flight command stopped by a touch is told it can try again", () => {
    expect(touchedError()).toMatchObject({ code: "InterruptedByHuman", retryable: true });
    expect(touchedError().message).toMatch(/comes back to you by itself 4 s/);
  });
});
