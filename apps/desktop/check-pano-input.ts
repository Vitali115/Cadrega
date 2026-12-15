/** Installed in the check preload of primary composer pages, before their first document.
 * Both helpers use the same listener. Never export the draft, selected text or pressed key. */
export type MeasuredInput = { at_ms: number; wall_ms: number; chat: string; front: string; shown: boolean };

export function observeComposerInput(doc: Document, report: (sample: MeasuredInput) => void) {
  const before = new WeakMap<HTMLTextAreaElement, string>();
  const field = (e: Event) => e.target instanceof HTMLTextAreaElement && e.target.matches("textarea.composer-input") ? e.target : null;
  const remember = (e: Event) => {
    const f = field(e);
    if (f) before.set(f, f.value);
  };
  // A native edit can have beforeinput. Chromium's execCommand("insertText") can have input alone.
  for (const name of ["focusin", "keydown", "beforeinput"]) doc.addEventListener(name, remember, true);
  doc.addEventListener("input", (e) => {
    const at_ms = performance.timeOrigin + performance.now();
    const wall_ms = Date.now();
    const f = field(e);
    if (!f) return;
    const previous = before.get(f);
    before.set(f, f.value);
    const input = e as InputEvent;
    if (!input.isTrusted || input.inputType !== "insertText" || !input.data || [...input.data].length !== 1 ||
        previous === undefined || previous === f.value) return;
    const box = f.closest<HTMLElement>("[data-composer-chat]");
    const chat = box?.dataset.composerChat;
    const front = doc.body?.dataset.composerFront;
    if (!box || !chat || !front) return;
    report({ at_ms, wall_ms, chat, front, shown: doc.activeElement === f && !box.hasAttribute("inert") &&
      !box.hasAttribute("aria-hidden") && box.dataset.slot !== "none" });
  }, true);
}

/** The page identifies only its raw chat. Its Computer belongs to the surface the shell opened. */
export function composerInputReporter(wireId: string) {
  const match = /^composer(?:@([\w-]{43}))?(?:#\d+)?$/.exec(wireId);
  if (!match) return;
  const pin = match[1];
  const name = (id: string) => !pin ? id : id === "new" ? `${pin}/new` : `${pin}/chat/${id}`;
  const safeChat = (id: unknown) => typeof id === "string" && /^(?:[A-Za-z0-9_-]{1,128}|new:\d+)$/.test(id);
  return (sample: MeasuredInput) => {
    if (!sample || !Number.isFinite(sample.at_ms) || !Number.isSafeInteger(sample.wall_ms) ||
        typeof sample.shown !== "boolean" || !safeChat(sample.chat) || !safeChat(sample.front)) return;
    return { v: 1, event: "input", at_ms: sample.at_ms, wall_ms: sample.wall_ms,
      field: name(sample.chat), front: name(sample.front), shown: sample.shown };
  };
}
