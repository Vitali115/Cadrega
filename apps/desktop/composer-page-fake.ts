import { installReturnGuard, type ReturnWord } from "./return-guard";

/**
 * The composer's page for the helper's tests: the real Return guard (return-guard.ts) over a
 * stand-in window whose chat in front is `front()`, its focus in no chat's composer unless `focus`
 * names one. `key` gives it a key event as Chromium would, and says whether the page's own
 * listeners get it (false: the guard stopped it).
 */
export function guardedPage(front: () => string | undefined, word: (w: ReturnWord) => void, focus: () => string | null = () => null, hidden: () => boolean = () => false) {
  const listeners: Array<{ type: string; fn: (e: any) => void }> = [];
  const box = (chat: string) => ({ getAttribute: () => chat, hasAttribute: () => false });
  // One element per place the focus can be, the same object each time it is asked for (as the DOM's).
  const elements = new Map<string | null, { closest: () => unknown }>();
  const elementAt = (chat: string | null) => {
    if (!elements.has(chat)) elements.set(chat, { closest: () => (chat ? box(chat) : null) });
    return elements.get(chat)!;
  };
  const win = {
    addEventListener: (type: string, fn: (e: any) => void) => listeners.push({ type, fn }),
    document: {
      get body() {
        return { dataset: { composerFront: front(), composerHidden: hidden() ? "1" : "" } };
      },
      get activeElement() {
        return elementAt(focus());
      },
    },
  };
  const guard = installReturnGuard(win, word);
  const key = (type: "keydown" | "keypress" | "keyup", name = "Enter", mods = 0, location = 0) => {
    let stopped = false;
    const event = { type, key: name, code: name, keyCode: name === "Enter" ? 13 : 0, location, altKey: !!(mods & 1), ctrlKey: !!(mods & 2), metaKey: !!(mods & 4), shiftKey: !!(mods & 8), isTrusted: true, preventDefault() {}, stopImmediatePropagation: () => (stopped = true) };
    for (const l of listeners) if (l.type === type && !stopped) l.fn(event);
    return !stopped;
  };
  /**
   * A key as the helper sends it (sendInputEvent's or the protocol's type, its modifiers as either
   * gives them: names, or the protocol's bits; its side as the input event's `left` or `right`
   * modifier, or the protocol's `location`): whether the page gets it.
   */
  const given = (type: string, keyCode: unknown, modifiers?: unknown, location?: number) => {
    const dom = ({ rawKeyDown: "keydown", keyDown: "keydown", char: "keypress", keyUp: "keyup" } as Record<string, "keydown" | "keypress" | "keyup">)[type];
    const enter = /^(Enter|Return|\r)$/.test(String(keyCode));
    const has = (n: string) => Array.isArray(modifiers) && modifiers.includes(n);
    const mods = typeof modifiers === "number" ? modifiers : (has("alt") ? 1 : 0) | (has("control") ? 2 : 0) | (has("meta") ? 4 : 0) | (has("shift") ? 8 : 0);
    const side = location ?? (has("left") ? 1 : has("right") ? 2 : 0);
    return !dom || !enter || key(dom, "Enter", mods, side);
  };
  return { guard, key, given };
}

/**
 * The composer page's answer to a text or an Edit command named for a chat (shell-input.ts
 * `field.insert`, `field.edit`), checked against its chat in front when it runs: applied there
 * (`apply`) if that is the chat named, else "refused". Null for any other question.
 */
export function pageEdit(code: string, front: string | undefined, apply: (what: string) => void): string | null {
  const call = /window\.__cadrega\.field\.(insert|edit|delete)\((.*)\)$/.exec(code);
  if (!call) return null;
  const a = JSON.parse(call[2]) as { chat: string; text?: string; action?: string; key?: string; direction?: string; granularity?: string | null };
  if (a.chat !== front) return "refused";
  apply(call[1] === "insert" ? `insertText ${a.text}` : call[1] === "delete" ? `delete ${a.direction}${a.granularity ? ` ${a.granularity}` : ""}` : String(a.action));
  return "applied";
}
