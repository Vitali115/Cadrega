/**
 * Delivery 3, WHAT THE PAGE ITSELF COPIED while a window elsewhere holds it (the reading of 24 Nov,
 * LB-3): the only text this Computer offers to that window's clipboard. A watch in an isolated world
 * of its own (`COPY_WORLD`, set by the helper in the page's document while it is streamed and again in
 * each new document before the holder's next gesture: browser-stream.ts `ensureCopyWatch`; the page's
 * scripts neither see it nor call its binding) hears the page's `copy` and `cut` events, only
 * TRUSTED ones (dispatched by Chromium itself: a copy or a cut the holder made, through `edit`, or a
 * «Copy» button of the page that runs `document.execCommand("copy")` under the holder's press; a
 * synthetic `dispatchEvent` is not trusted and says nothing), and says the text that copy puts on the
 * pasteboard: the page's own data when its handler set it (`clipboardData`, the event cancelled),
 * else the selection's text (a password field's never). It says it after the event, once Chromium has
 * written it; the helper offers it only if this Computer's pasteboard then holds that text (line ends
 * and no-break spaces as Chromium writes them; browser-stream.ts `pageCopied`). Nothing else of the pasteboard is ever read for a window elsewhere.
 * Not seen, so never offered: a page that writes with the asynchronous clipboard API
 * (`navigator.clipboard.writeText`), which fires no event (it could be seen only by trusting the
 * page's own word); a copy in a frame of another site (its own process).
 *
 * The function is injected by its source: it must stay self-contained (no imports, nothing from this
 * module's scope).
 */
export function installCopyWatch(binding: string) {
  const w = globalThis as unknown as Record<string, unknown>;
  if (w.__cadregaCopyWatch) return true;
  w.__cadregaCopyWatch = true;
  /** The longest text said (the core keeps a copy for its holder up to this too). */
  const MAX = 1_000_000;
  const focused = () => {
    let e = document.activeElement;
    while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
    return e;
  };
  const selected = () => {
    const e = focused();
    if (e instanceof HTMLInputElement) return e.type === "password" ? "" : e.value.slice(e.selectionStart ?? 0, e.selectionEnd ?? 0);
    if (e instanceof HTMLTextAreaElement) return e.value.slice(e.selectionStart ?? 0, e.selectionEnd ?? 0);
    const selection = getSelection();
    return selection ? String(selection) : "";
  };
  const heard = (event: Event) => {
    if (!event.isTrusted) return;
    let text = "";
    try {
      text = event.defaultPrevented ? ((event as ClipboardEvent).clipboardData?.getData("text/plain") ?? "") : selected();
    } catch {
      text = "";
    }
    if (!text) return;
    text = text.slice(0, MAX);
    // After the event: Chromium writes the pasteboard when the page's handlers are done.
    setTimeout(() => {
      const say = w[binding];
      if (typeof say === "function") say(JSON.stringify({ text }));
    });
  };
  addEventListener("copy", heard);
  addEventListener("cut", heard);
  return true;
}

/** The isolated world of the watch, and its binding (Runtime.addBinding, exposed there only). */
export const COPY_WORLD = "cadrega-copy";
export const COPY_BINDING = "__cadregaCopied";
export const COPY_SCRIPT = `(${installCopyWatch.toString()})(${JSON.stringify(COPY_BINDING)})`;
/** How long the pasteboard has to come to hold what the page copied: read at once, then at these delays. */
export const COPY_CONFIRM_MS = [0, 50, 150] as const;
/** How long one read of the pasteboard is waited for (a read that does not answer is not counted). */
export const COPY_READ_MS = 1000;
