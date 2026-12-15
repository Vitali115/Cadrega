import { browserKeyCommands, type BrowserInput } from "../../contracts/src/browser-remote";

/**
 * Delivery 3, the holder's input from a window elsewhere, as Chromium's DevTools protocol applies it
 * on the page (as the agent's own input goes: browser-page.ts), in this Computer's CSS pixels. The
 * page reports it as trusted input, as it reports the agent's: `expect` says what to recognise, so
 * that this Computer's own hold never takes it for the person here (hold.ts `personInput`).
 */
export interface CdpCall {
  method: string;
  params: Record<string, unknown>;
}
export interface RemoteInputPlan {
  calls: CdpCall[];
  /** What the page will report, for the hold to recognise as not the person here's. */
  expect?: { kind: "mouseDown" | "mouseWheel" | "keyDown"; x?: number; y?: number; key?: string };
  /** An edit command the page's own contents runs (copy, cut, select all, undo, redo; paste comes with its text). */
  edit?: "undo" | "redo" | "cut" | "copy" | "selectAll" | "delete";
}

const MODIFIERS = { alt: 1, control: 2, meta: 4, shift: 8 } as const;
const bits = (modifiers: readonly (keyof typeof MODIFIERS)[]) => modifiers.reduce((n, m) => n | MODIFIERS[m], 0);
const MOUSE = { mouseDown: "mousePressed", mouseUp: "mouseReleased", mouseMove: "mouseMoved" } as const;

export function remoteInput(input: BrowserInput): RemoteInputPlan {
  switch (input.kind) {
    case "mouse":
      return {
        calls: [{ method: "Input.dispatchMouseEvent", params: { type: MOUSE[input.type], x: input.x, y: input.y, button: input.button, buttons: input.type === "mouseUp" || input.button === "none" ? 0 : input.button === "left" ? 1 : input.button === "right" ? 2 : 4, clickCount: input.clickCount, modifiers: bits(input.modifiers) } }],
        ...(input.type === "mouseDown" ? { expect: { kind: "mouseDown" as const, x: input.x, y: input.y } } : {}),
      };
    case "wheel":
      return {
        calls: [{ method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: input.x, y: input.y, deltaX: input.deltaX, deltaY: input.deltaY, modifiers: bits(input.modifiers) } }],
        expect: { kind: "mouseWheel", x: input.x, y: input.y },
      };
    case "key": {
      // Only the allowed editing commands, whoever made the input (the schema keeps only them too):
      // never a paste, a copy or a cut, which would run on this Computer's clipboard.
      const commands = browserKeyCommands(input.commands);
      return {
        calls: [
          {
            method: "Input.dispatchKeyEvent",
            params: {
              type: input.type === "keyDown" ? "rawKeyDown" : "keyUp",
              key: input.key,
              code: input.code,
              windowsVirtualKeyCode: input.keyCode,
              modifiers: bits(input.modifiers),
              ...(input.type === "keyDown" && commands.length ? { commands } : {}),
            },
          },
        ],
        ...(input.type === "keyDown" ? { expect: { kind: "keyDown" as const, key: input.key } } : {}),
      };
    }
    case "text":
    case "commit":
      return { calls: [{ method: "Input.insertText", params: { text: input.text } }] };
    case "compose":
      return { calls: [{ method: "Input.imeSetComposition", params: { text: input.text, selectionStart: input.start, selectionEnd: input.end } }] };
    case "edit":
      // Paste carries the holder's clipboard text by its own command (`paste`): never this Computer's clipboard.
      return input.command === "paste" ? { calls: [] } : { calls: [], edit: input.command };
  }
}
