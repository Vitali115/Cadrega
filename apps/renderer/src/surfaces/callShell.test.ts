/**
 * The `call` surface and the native shell (Voce & Chiamate 3.5), word for word as the shell
 * reads them: the page's address, the three requests it sends (`call.takes`, `call.state`,
 * `call.openChat`; never `call.openPanel`: nothing opens a tab beside the chat), the context
 * it hears (`context.call`), what the page says of the call's state, and that the call's end
 * is said after the pill has left.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { mergeContext, parseSurface, shellBridge, type DesktopShell } from "./protocol";
import { clearClasses } from "./guard";
import { CALL_ASK_FRESH_MS, callAsk, callAskOptions, callShellKey, callShellState, callTakes, freshCallAsk, resetCallAsks, waitsForExit } from "./callShell";
import { CALL_IDLE, type CallUiState } from "../voice/callStore";
import { PILL_EXIT_MS, takenRects } from "../voice/callFormat";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

beforeEach(resetCallAsks);

describe("the page", () => {
  it("is mounted for /?surface=call, clear over the window", () => {
    expect(parseSurface("?surface=call")).toEqual({ surface: "call" });
    expect(clearClasses(parseSurface("?surface=call"))).toEqual(["surface-call"]);
  });
});

describe("what it asks the shell", () => {
  const desktop = () => {
    const sent: unknown[] = [];
    const shell: DesktopShell = { onContext: () => () => {}, request: async (r) => void sent.push(r) };
    return { bridge: shellBridge(shell, () => {}), sent };
  };
  it("the pointer it takes: the pill's and its open pieces' boxes, none when nothing shows", async () => {
    const { bridge, sent } = desktop();
    await bridge.request(callTakes(takenRects([{ left: 470.4, top: 58, width: 340.2, height: 48 }, null, { left: 466, top: 114, width: 348, height: 320 }])));
    await bridge.request(callTakes([]));
    expect(sent).toEqual([
      { action: "call.takes", rects: [[470, 58, 341, 48], [466, 114, 348, 320]] },
      { action: "call.takes", rects: [] },
    ]);
  });
  it("how the call stands, and where to send the person", async () => {
    const { bridge, sent } = desktop();
    await bridge.request({ action: "call.state", active: true, phase: "live", conversationId: "chat-1", callId: "call-1", docked: false, error: null });
    await bridge.request({ action: "call.state", active: false, phase: "failed", error: "Il microfono non è consentito" });
    await bridge.request({ action: "call.openChat", conversationId: "chat-1" });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({ action: "call.openChat", conversationId: "chat-1" });
    await expect(bridge.request({ action: "call.takes" } as never)).rejects.toThrow();
  });
  it("never a panel: no page asks the shell for the chat's «Voce» tab", () => {
    for (const file of ["./hooks.ts", "./CallSurface.tsx", "./callShell.ts", "../voice/callNav.ts", "../voice/FloatingCallPill.tsx"]) expect(read(file), file).not.toContain("call.openPanel");
    expect(read("./hooks.ts")).toContain('action: "call.openChat"');
  });
});

describe("what it hears", () => {
  it("a call to start, kept with the rest of the context; a `dock` the shell still says is not read", () => {
    let heard: any = null;
    const shell: DesktopShell = { onContext: (listener) => (listener({ call: { start: { n: 3, at: 1000, conversationId: "chat-1", mode: "linked", video: true, newLinked: true, engine: "grok", voice: "liora" }, dock: { n: 1, docked: true }, front: "chat-1", theme: "light" } }), () => {}), request: async () => {} };
    shellBridge(shell, () => {}).onContext((context) => (heard = context));
    expect(heard.call.start).toMatchObject({ n: 3, conversationId: "chat-1", mode: "linked" });
    expect(mergeContext({ theme: "dark", visible: true }, heard)).toMatchObject({ theme: "dark", visible: true, call: { dock: { n: 1, docked: true } } });
    // The pill is the call's one face: the page has no way to put it away.
    expect(read("./CallSurface.tsx")).not.toMatch(/call\?\.dock|store\.dock/);
  });
  it("starts each ask once, as it was asked", () => {
    expect(freshCallAsk({ n: 1, at: 1000 }, 1500)).toBe(true);
    // The context said again: not started twice.
    expect(freshCallAsk({ n: 1, at: 1000 }, 1600)).toBe(false);
    expect(callAsk({ n: 1, at: 1000 }, 1600)).toBe("done");
    // Too old to start: answered as failed, so the shell lets it go, and never started later.
    expect(callAsk({ n: 2, at: 1000 }, 1000 + CALL_ASK_FRESH_MS + 1)).toBe("expired");
    expect(callAsk({ n: 2, at: 1000 }, 1000 + CALL_ASK_FRESH_MS + 2)).toBe("done");
    expect(callAsk({ n: 3, at: 5000 }, 5200)).toBe("start");
  });
  it("on its chat, or a new one in a folder or with no project; an engine it does not know is left to the core", () => {
    expect(callAskOptions({ n: 1, at: 0, conversationId: "chat-1", cwd: "/work", mode: "bot", engine: "grok", voice: "ara" })).toEqual({ conversationId: "chat-1", mode: "bot", engine: "grok", voice: "ara" });
    expect(callAskOptions({ n: 1, at: 0, conversationId: null, cwd: "/work", selection: { provider: "claude", model: "" } })).toEqual({ cwd: "/work", selection: { provider: "claude", model: "" } });
    expect(callAskOptions({ n: 1, at: 0, engine: "whisper" })).toEqual({});
  });
  it("a call is voice alone, in the chat it is asked on: an ask for video, or for a linked side chat, starts a plain call", () => {
    expect(callAskOptions({ n: 1, at: 0, conversationId: "chat-1", mode: "linked", video: true, newLinked: true })).toEqual({ conversationId: "chat-1" });
    expect(callAskOptions({ n: 1, at: 0, conversationId: "chat-1", mode: "inline", video: true })).toEqual({ conversationId: "chat-1", mode: "inline" });
  });
});

describe("what it says of the call", () => {
  const state = (patch: Partial<CallUiState>): CallUiState => ({ ...CALL_IDLE, ...patch });
  const call = { id: "call-1", conversationId: "chat-1" } as CallUiState["call"];
  it("on from the press, with its chat; its record once the core gave it", () => {
    expect(callShellState(state({ phase: "connecting", conversationId: "chat-1" }))).toEqual({ action: "call.state", active: true, phase: "connecting", conversationId: "chat-1", callId: null, docked: false, error: null });
    // `docked` stays in the word for the shell's contract, and is never true: nothing puts the pill away.
    expect(callShellState(state({ phase: "live", conversationId: "chat-1", call }))).toMatchObject({ active: true, phase: "live", callId: "call-1", docked: false });
  });
  it("a failure is never silent: not active, failed, with why", () => {
    expect(callShellState(state({ phase: "failed", conversationId: "chat-1", error: { kind: "microphone", message: "Il microfono non è consentito" } }))).toMatchObject({ active: false, phase: "failed", error: "Il microfono non è consentito", callId: null });
    expect(callShellState(state({ phase: "failed" })).error).toBeTruthy();
  });
  it("a Bot ringing is a call on, of that Bot; at rest nothing is", () => {
    expect(callShellState(state({ phase: "ringing", ringing: { callId: "ring-1", conversationId: "bot-1", botName: "Ada", at: 1 } }))).toMatchObject({ active: true, phase: "ringing", conversationId: "bot-1", callId: "ring-1" });
    expect(callShellState(CALL_IDLE)).toMatchObject({ active: false, phase: "idle", callId: null, error: null });
  });
  it("is said again only when it changes", () => {
    const a = callShellState(state({ phase: "live", conversationId: "chat-1", call }));
    expect(callShellKey(a)).toBe(callShellKey(callShellState(state({ phase: "live", conversationId: "chat-1", call, muted: true }))));
    expect(callShellKey(a)).not.toBe(callShellKey(callShellState(state({ phase: "ending", conversationId: "chat-1", call }))));
  });
  it("the call's end waits for the pill to leave; a failure, and anything while a call is on, is said at once", () => {
    const idle = callShellState(CALL_IDLE);
    expect(waitsForExit(true, idle)).toBe(true);
    // Nothing was on: nothing to wait for.
    expect(waitsForExit(false, idle)).toBe(false);
    expect(waitsForExit(true, callShellState(state({ phase: "failed", error: { kind: "connection", message: "x" } })))).toBe(false);
    expect(waitsForExit(true, callShellState(state({ phase: "ending", conversationId: "chat-1", call })))).toBe(false);
    // The page holds its word for the pill's exit and a little more, then says it (after `call.takes: []`).
    const surface = read("./CallSurface.tsx");
    expect(surface).toContain("setTimeout(say, PILL_EXIT_MS + 40)");
    expect(surface).toContain('matchMedia("(prefers-reduced-motion: reduce)").matches) return say();');
    expect(PILL_EXIT_MS).toBe(200);
  });
});
