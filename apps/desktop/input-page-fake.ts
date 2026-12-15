import { vi } from "vitest";
import { installInput } from "./shell-input";

// The entire real isolated-world script runs. Only DOM controls and Chromium's actual
// insertion are simulated; no copy of field.replace, no browser or native window.
class FakeInput {
  type = "text"; shadowRoot = null;
  selectionStart: number; selectionEnd: number; selectionDirection = "none";
  constructor(public value: string) { this.selectionStart = this.selectionEnd = value.length; }
  getBoundingClientRect() { return { width: 0, height: 0 }; }
  setSelectionRange(start: number, end: number) {
    this.selectionEnd = Math.min(end >>> 0, this.value.length);
    this.selectionStart = Math.min(start >>> 0, this.selectionEnd);
  }
}
export function inputPage() {
  const window: any = {};
  // ADAPTED (25b31b3b review): the composer's page marks the chat it has in front (ComposerSurface.tsx
  // `data-composer-front`), which a replacement named for a chat is checked against (shell-input.ts).
  const document: any = { activeElement: null, designMode: "off", addEventListener() {}, body: { dataset: { composerFront: "A" } } };
  const insert = (text: string) => {
    const e = document.activeElement as FakeInput | null;
    if (!e) return false;
    e.value = e.value.slice(0, e.selectionStart) + text + e.value.slice(e.selectionEnd);
    e.selectionStart = e.selectionEnd = e.selectionStart + text.length;
    return true;
  };
  document.execCommand = (name: string, _ui: boolean, text: string) => {
    if (name !== "insertText") throw new Error("unsupported command");
    return insert(text);
  };
  for (const [name, value] of Object.entries({ window, document, HTMLInputElement: FakeInput,
    HTMLTextAreaElement: class {}, HTMLElement: class {}, addEventListener() {} })) vi.stubGlobal(name, value);
  installInput();
  const field = window.__cadrega.field;
  return {
    field, insert,
    add: (value: string) => new FakeInput(value),
    focus: (e: FakeInput) => { document.activeElement = e; },
    execute: (code: string) => {
      const prefix = "window.__cadrega.field.replace(";
      if (!code.startsWith(prefix)) throw new Error(`unexpected isolated call: ${code}`);
      return field.replace(JSON.parse(code.slice(prefix.length, -1)));
    },
  };
}
