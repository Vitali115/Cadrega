import type { BrowserField, BrowserRect } from "../../packages/contracts/src/browser-remote";

/**
 * Delivery 3, THE FIELD OF A PAGE HELD FROM ELSEWHERE, for that window's input method (the IME road):
 * the field being written in, its caret, where a composition's characters are drawn, and a replacement
 * checked and applied in one step. Read by the same script this Computer's shell reads its own pages'
 * fields with (shell-input.ts `installInput`), in an isolated world of its own (`REMOTE_FIELD_WORLD`:
 * neither the page's scripts nor the shell's own reading of the same page share it). What leaves the
 * page is cut there: a password field's text never (named, its text "", `secret`), any field's text at
 * most the bound around its caret. The calls below are the page-side code; the helper runs them
 * (browser-remote-host.ts `field.run`), installing the script first on a document that has none.
 */
export const REMOTE_FIELD_WORLD = 1209;

/** The field as shell-input.ts reads it: rectangles as [x, y, width, height]. */
export interface RawField {
  element: number;
  text: string;
  offset: number;
  start: number;
  end: number;
  backward: boolean;
  caret: [number, number, number, number] | null;
  secret?: true;
}

/** When the field changed: its version only (nothing of the field leaves the page this way). */
export const fieldSignal = (version: number) => `Promise.resolve(window.__cadrega.field.next(${Math.trunc(version)})).then((r) => r[0])`;

/**
 * The field now, read in one task of the page: a password field's text blanked, a text longer than
 * `max` cut to `max` code units centred on the caret. Self-contained (injected by its source).
 */
export function readField(max: number): RawField | null {
  const f = (window as unknown as { __cadrega: { field: { now(): RawField | null } } }).__cadrega.field.now();
  if (!f) return null;
  let e: Element | null = document.activeElement;
  while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
  if (e instanceof HTMLInputElement && e.type === "password") return { ...f, text: "", offset: 0, secret: true };
  if (f.text.length <= max) return f;
  const focus = f.backward ? f.start : f.end;
  const from = Math.max(f.offset, Math.min(focus - Math.floor(max / 2), f.offset + f.text.length - max));
  const cut = f.text.slice(from - f.offset, from - f.offset + max) as string & { toWellFormed?: () => string };
  return { ...f, text: typeof cut.toWellFormed === "function" ? cut.toWellFormed() : cut, offset: from };
}
export const fieldRead = (max: number) => `(${readField.toString()})(${Math.trunc(max)})`;
/** The caret alone (nothing of the text leaves the page). */
export const fieldCaret = `(() => { const f = window.__cadrega.field.now(); return f ? f.caret : null; })()`;
/** Where each of a composition's `length` code units is drawn, the caret `caret` units into it. */
export const fieldChars = (length: number, caret: number) => `window.__cadrega.field.chars(${Math.trunc(length)}, ${Math.trunc(caret)})`;
/**
 * A replacement in one step (shell-input.ts `field.replace`): if the focused field is `element` and
 * [start, end) still holds `was`, that range is selected and replaced by `text` as typing does; else
 * nothing, and false. `until`: by the page's clock, a call it runs later changes nothing.
 */
export const fieldReplace = (call: { element: number; start: number; end: number; was: string; text: string; until: number }) =>
  // `afar`: in the same step the page refuses a password field, whose text must never be confirmed to a guess.
  `window.__cadrega.field.replace(${JSON.stringify({ ...call, afar: true })})`;

/** A rectangle of the page in the frame's pixels (the page's CSS pixels at its zoom), or null. */
export function toRect(r: unknown, zoom: number): BrowserRect | null {
  if (!Array.isArray(r) || r.length !== 4 || !r.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const [x, y, width, height] = r as number[];
  return { x: x! * zoom, y: y! * zoom, width: width! * zoom, height: height! * zoom };
}

/** The page's reading as the stream says it, checked again here (the text bound, the numbers). */
export function toField(raw: unknown, zoom: number, max: number): BrowserField | null {
  const f = raw as RawField | null;
  if (!f || typeof f !== "object") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
  const element = n(f.element),
    offset = n(f.offset),
    start = n(f.start),
    end = n(f.end);
  if (!element || offset === null || start === null || end === null || typeof f.text !== "string") return null;
  const secret = f.secret === true;
  return {
    element,
    text: secret ? "" : f.text.slice(0, max),
    offset: secret ? 0 : offset,
    start,
    end,
    backward: f.backward === true,
    caret: toRect(f.caret, zoom),
    ...(secret ? { secret: true as const } : {}),
  };
}
