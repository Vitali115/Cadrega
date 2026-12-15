/**
 * What the helper reads and does in a surface's page for the shell's text input and drags
 * (docs/shell.md, "Text input" and "Drag and drop"). It runs in the helper's isolated world,
 * so the page's own scripts neither see it nor answer for it, and it is the same for the
 * app's pages and for browser tabs. `INPUT_SCRIPT` is its source; the helper calls what it
 * puts on `window.__cadrega` with `executeJavaScriptInIsolatedWorld`.
 *
 * - `field.next(version)`: the field being written in (its text around the selection, the
 *   selection, the caret), as soon as it differs from `version`: the helper waits on it
 *   while the surface has the keyboard, which is how the page tells the shell of every
 *   change without a channel of its own.
 * - `field.now()`: the field as it is now.
 * - `field.select(element, start, end)`: selects a range of that field.
 * - `field.replace({ element, start, end, was, text, until })`: a replacement in one step, the
 *   range checked, selected and replaced by `text` in the same call (only selected, for a
 *   composition to take, when `text` is null); nothing when the field, the range's text or the
 *   time it was asked for are no longer what the call names.
 *   With `chat` (the composer's page), also nothing unless that chat is the page's own in front
 *   and the focus is not in another chat's composer, checked in the same call.
 * - `field.insert({ chat, text })` and `field.edit({ chat, action })`: text typed, and Undo, Redo or
 *   Select All, for the composer's page: applied as the browser's own edit (`insertText`, its
 *   command), at the caret, joining the Undo history, only if `chat` is the page's own in front
 *   and the focus is not in another chat's composer, checked in the same call; else "refused".
 *   Text for a read-only field (the composer's while a message goes): "read-only"; on what is no
 *   field: "not a field"; with the focus on nothing: "nothing" (lost, and said by the helper);
 *   with no composer meant to show (column.rs `Told::hidden`): "hidden", nothing and no word.
 * - `field.delete({ chat, key, direction, granularity })`: a key that deletes text, the same
 *   checks; the page's handlers hear the key first, then the page's own delete applies it.
 * - `field.chars(length, caret)`: where each code unit of the composition is drawn.
 * - `drag.effect(x, y)`: what the page decided for the drag under (x, y), once its
 *   handlers have all had the event there.
 * - `drag.started`: what the page's last drag started from, for its picture, and the artifact
 *   it carries (Artefatti v3: `application/x-cadrega-artifact`), as the page wrote it.
 * - `drag.take()`: the same, once, for the drag the helper just intercepted: read, it is gone;
 *   its artifact only if its `dragstart` was at most `ARTIFACT_FRESH` ms ago (a drag that never
 *   began, a drag from a frame, which the window never hears, do not inherit it).
 *
 * Offsets are UTF-16 code units, as macOS's text input counts. An input's or a textarea's
 * are its value's. An editable element's text is read here: its text nodes, a line break
 * for a <br> and between blocks. That is not exactly Blink's own count, so nothing is ever
 * handed to Chromium as an offset of an editable element: a range is selected here, from
 * the same reading, and Chromium replaces the selection.
 *
 * The function is injected by its source: it must stay self-contained (no imports, nothing
 * from this module's scope), and it is typed loosely where the isolated world's DOM is.
 */
export function installInput() {
  type Rect = [number, number, number, number];
  type Field = { element: number; text: string; offset: number; start: number; end: number; backward: boolean; caret: Rect | null };
  type Point = [Node, number];
  /** A text node from `start`, or a line break at `at` (where a point starts to count it). */
  type Atom = { node: Text; start: number } | { at: Point; start: number };
  const w = window as unknown as { __cadrega?: unknown };
  if (w.__cadrega) return true;

  /** Code units of the field's text sent on each side of the selection. */
  const AROUND = 2000;
  const TEXT_TYPES = new Set(["text", "search", "url", "tel", "password"]);
  const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;
  const SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/;

  const ids = new WeakMap<Node, number>();
  let nextId = 1;
  const idOf = (node: Node) => {
    let id = ids.get(node);
    if (!id) ids.set(node, (id = nextId++));
    return id;
  };
  const rectOf = (r: DOMRect | null | undefined): Rect | null => (r ? [r.x, r.y, r.width, r.height] : null);

  /** The composer of the chat in front is not meant to show (a card the person minimised: column.rs `Told::hidden`). */
  function hidden() {
    return !!document.body && document.body.dataset.composerHidden === "1";
  }
  /** The focus is somewhere that takes text: a text field or an editable element. */
  function takesText(e: Element | null) {
    return control(e) || (!!e && (e as HTMLElement).isContentEditable === true);
  }

  /**
   * The composer's page has `chat` in front, and the focus is not in another chat's composer
   * (nor in an inert one): a field it reaches is that chat's.
   */
  function forChat(e: Element | null, chat: string, band?: number) {
    if (hidden()) return false;
    // Made for a band generation the page has left (delivery 1: two bands, A → B → A): not this field's.
    if (band !== undefined && (document.body ? document.body.dataset.composerBand : undefined) !== String(band)) return false;
    const front = document.body ? document.body.dataset.composerFront : undefined;
    const box = e && e.closest ? e.closest("[data-composer-chat]") : null;
    return front === chat && (!box || (box.getAttribute("data-composer-chat") === chat && !box.hasAttribute("inert")));
  }
  /** The element with the focus, through open shadow roots. */
  function focused(): Element | null {
    let e = document.activeElement;
    while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement;
    return e;
  }
  function control(e: Element | null): e is HTMLInputElement | HTMLTextAreaElement {
    return e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && TEXT_TYPES.has(e.type));
  }
  /** The editing host the focus is in: the outermost editable element around it. */
  function host(e: Element | null): HTMLElement | null {
    if (document.designMode === "on") return document.body;
    if (!(e instanceof HTMLElement) || !e.isContentEditable) return null;
    let h = e;
    while (h.parentElement?.isContentEditable) h = h.parentElement;
    return h;
  }
  /** The selection of the tree the host is in (a shadow root has its own in Chromium). */
  function selectionOf(root: Node): Selection | null {
    const tree = root.getRootNode() as Document & { getSelection?: () => Selection | null };
    return typeof tree.getSelection === "function" ? tree.getSelection() : getSelection();
  }

  /** An editable element's text, as the atoms that make it. */
  function atoms(root: Element) {
    const list: Atom[] = [];
    let text = "";
    // A block ended: the next text starts on a line of its own.
    let ended = false;
    const lineBreak = (at: Point) => {
      if (!text || text.endsWith("\n")) return;
      list.push({ at, start: text.length });
      text += "\n";
    };
    const visit = (parent: Node) => {
      parent.childNodes.forEach((child, index) => {
        if (child instanceof Text) {
          if (!child.data) return;
          if (ended) lineBreak([child, 0]);
          ended = false;
          list.push({ node: child, start: text.length });
          text += child.data;
        } else if (child instanceof Element) {
          if (SKIP.test(child.tagName)) return;
          if (child.tagName === "BR") {
            list.push({ at: [parent, index + 1], start: text.length });
            text += "\n";
            ended = false;
            return;
          }
          const block = BLOCK.test(child.tagName);
          if (block || ended) lineBreak([child, 0]);
          ended = false;
          visit(child);
          if (block) ended = true;
        }
      });
    };
    visit(root);
    return { text, list };
  }
  /** Where a point of the DOM falls in that text. */
  function offsetOf(list: Atom[], node: Node, offset: number): number {
    const point = document.createRange();
    try {
      point.setStart(node, offset);
    } catch {
      return 0;
    }
    let at = 0;
    for (const atom of list) {
      if ("node" in atom) {
        if (atom.node === node) return atom.start + Math.min(offset, atom.node.data.length);
        if (point.comparePoint(atom.node, 0) >= 0) return at;
        at = atom.start + atom.node.data.length;
      } else {
        if (point.comparePoint(atom.at[0], atom.at[1]) > 0) return at;
        at = atom.start + 1;
      }
    }
    return at;
  }
  /** Where an offset of that text is in the DOM: in a text node when one holds it. */
  function pointAt(list: Atom[], root: Element, offset: number): Point {
    let point: Point = [root, 0];
    for (const atom of list) {
      if (atom.start > offset) break;
      if ("node" in atom) {
        if (offset <= atom.start + atom.node.data.length) return [atom.node, offset - atom.start];
        point = [atom.node, atom.node.data.length];
      } else if (offset > atom.start) point = atom.at;
    }
    return point;
  }

  /**
   * Where the code units [from, to) of an input or a textarea are drawn, then the caret at
   * `to`: a copy of the field laid out alike, measured, and taken away at once.
   */
  function controlBoxes(e: HTMLInputElement | HTMLTextAreaElement, from: number, to: number): Rect[] {
    const box = e.getBoundingClientRect();
    if (!box.width && !box.height) return [];
    const style = getComputedStyle(e);
    const copy = document.createElement("div");
    for (const name of [
      "boxSizing", "width", "height", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "borderStyle",
      "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontStyle", "fontVariant", "fontWeight", "fontStretch",
      "fontSize", "lineHeight", "fontFamily", "fontFeatureSettings", "textAlign", "textTransform", "textIndent", "letterSpacing",
      "wordSpacing", "tabSize", "direction", "overflowWrap", "wordBreak",
    ] as const)
      (copy.style as unknown as Record<string, string>)[name] = style[name] as string;
    Object.assign(copy.style, { position: "fixed", left: "0", top: "0", visibility: "hidden", overflow: "hidden" });
    const textarea = e instanceof HTMLTextAreaElement;
    copy.style.whiteSpace = textarea ? "pre-wrap" : "pre";
    const value = e instanceof HTMLInputElement && e.type === "password" ? "•".repeat(e.value.length) : e.value;
    copy.append(value.slice(0, from));
    const marks: HTMLSpanElement[] = [];
    for (let i = from; i <= to; i++) {
      const mark = document.createElement("span");
      // The last mark is the caret's: what follows it, or a stand-in to measure.
      mark.textContent = i < to ? value[i]! : value.slice(to) || ".";
      marks.push(mark);
    }
    copy.append(...marks);
    document.documentElement.append(copy);
    const left = box.x + (parseFloat(style.borderLeftWidth) || 0) - e.scrollLeft,
      top = box.y + (parseFloat(style.borderTopWidth) || 0) - e.scrollTop,
      line = parseFloat(style.lineHeight) || marks[0]!.offsetHeight;
    const rects = marks.map((mark, i): Rect => {
      const x = Math.min(Math.max(left + mark.offsetLeft, box.x), box.right - 1);
      // An input draws its one line in the middle of its box.
      const y = textarea ? Math.min(Math.max(top + mark.offsetTop, box.y), box.bottom - 1) : box.y + (box.height - line) / 2;
      return [x, y, i < marks.length - 1 ? mark.offsetWidth : 1, line];
    });
    copy.remove();
    return rects;
  }
  const controlCaret = (e: HTMLInputElement | HTMLTextAreaElement, offset: number): Rect | null => controlBoxes(e, offset, offset)[0] ?? null;
  /** The caret at a point of an editable element. */
  function rangeCaret(node: Node, offset: number): Rect | null {
    const range = document.createRange();
    try {
      range.setStart(node, offset);
    } catch {
      return null;
    }
    const rects = range.getClientRects();
    if (rects.length) return rectOf(rects[0]);
    const element = node instanceof Element ? node : node.parentElement;
    const box = element?.getBoundingClientRect();
    if (!box) return null;
    return [box.x, box.y, 1, Math.min(box.height, parseFloat(getComputedStyle(element!).lineHeight) || box.height)];
  }

  /**
   * A cut of the field's text as the shell can read it. A cut through an emoji leaves half
   * of it (and a page may hold such a half itself): a lone surrogate, which is not JSON for
   * the shell, so the whole report of the field was dropped there. Each becomes U+FFFD, one
   * code unit for one: the offsets hold.
   */
  const whole = (text: string) => (text as unknown as { toWellFormed(): string }).toWellFormed();
  /** The field being written in, or null. */
  function read(): Field | null {
    const e = focused();
    if (control(e)) {
      const value = e.value,
        start = e.selectionStart ?? value.length,
        end = e.selectionEnd ?? start,
        backward = e.selectionDirection === "backward",
        from = Math.max(0, start - AROUND),
        to = Math.min(value.length, end + AROUND);
      return { element: idOf(e), text: whole(value.slice(from, to)), offset: from, start, end, backward, caret: controlCaret(e, backward ? start : end) };
    }
    const root = host(e);
    if (!root) return null;
    const selection = selectionOf(root);
    const { text, list } = atoms(root);
    if (!selection?.anchorNode || !selection.focusNode || !root.contains(selection.anchorNode))
      return { element: idOf(root), text: whole(text.slice(0, AROUND)), offset: 0, start: 0, end: 0, backward: false, caret: null };
    const anchor = offsetOf(list, selection.anchorNode, selection.anchorOffset),
      focus = offsetOf(list, selection.focusNode, selection.focusOffset),
      start = Math.min(anchor, focus),
      end = Math.max(anchor, focus),
      from = Math.max(0, start - AROUND),
      to = Math.min(text.length, end + AROUND);
    return {
      element: idOf(root),
      text: whole(text.slice(from, to)),
      offset: from,
      start,
      end,
      backward: focus < anchor,
      caret: rangeCaret(selection.focusNode, selection.focusOffset),
    };
  }

  /**
   * Delivery 4 (`ac46b1cd`): the composer band stamped on `document.body.dataset` at the exact
   * moment the field or caret is read (`composerFront` and `composerBand`), so the helper can
   * verify it again before publishing `surface.field` or `surface.caret` and never deliver a
   * stale reply across A → B → A.
   */
  function composerStamp(): { chat: string | null; bandGeneration: number | null } {
    const ds = document.body?.dataset;
    const chat = ds?.composerFront || null;
    const raw = ds?.composerBand;
    const parsed = raw ? Number(raw) : NaN;
    const bandGeneration = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
    return { chat, bandGeneration };
  }
  type Stamped = { field: Field | null; chat: string | null; bandGeneration: number | null };
  const readStamped = (): Stamped => ({ field: read(), ...composerStamp() });

  // The field, watched: one waiter at a time (the helper's), woken by any change. Versions
  // start anywhere, so a page that navigated is never taken for the one before.
  let version = 1 + Math.floor(Math.random() * 2 ** 30),
    primed = false,
    said = "null",
    state: Stamped = { field: null, chat: null, bandGeneration: null },
    waiter: (() => void) | null = null,
    pending = false;
  const changed = () => {
    if (pending) return;
    pending = true;
    // After the page's own handlers, which may change the field again.
    setTimeout(() => {
      pending = false;
      const next = readStamped(),
        line = JSON.stringify(next);
      if (line === said) return;
      said = line;
      state = next;
      version += 1;
      const wake = waiter;
      waiter = null;
      wake?.();
    });
  };
  for (const type of ["selectionchange", "input", "focusin", "focusout", "compositionend", "keyup", "mouseup"])
    document.addEventListener(type, changed, true);
  addEventListener("resize", changed);
  if (typeof MutationObserver === "function" && document.body) {
    new MutationObserver(changed).observe(document.body, {
      attributes: true,
      attributeFilter: ["data-composer-front", "data-composer-band"],
    });
  }

  // The drag over the page: what its handlers decided about the last event of each of the
  // helper's dispatches (an enter or a move may fire dragenter and dragover both), once
  // they have all had it, and where that was.
  let effect = "none",
    judged: [number, number] = [NaN, NaN],
    last: { event: DragEvent; text: boolean; field: boolean } | null = null;
  const wakers = new Set<() => void>();
  const editable = (target: EventTarget | null) => {
    const e = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
    return !!e && ((e instanceof HTMLElement && e.isContentEditable) || (control(e) && !e.readOnly && !e.disabled));
  };
  /** Chromium's operation for a drag a page took without saying which: by what the source allows. */
  const allowed = (effectAllowed: string) =>
    /copy|all|uninitialized/i.test(effectAllowed) ? "copy" : /move/i.test(effectAllowed) ? "move" : /link/i.test(effectAllowed) ? "link" : "none";
  const judge = (event: DragEvent) => {
    // Types can be read only while the event is dispatched; what was prevented, after.
    const types = [...(event.dataTransfer?.types ?? [])];
    const pending = !!last;
    last = { event, text: types.some((type) => type === "text/plain" || type === "text/uri-list"), field: editable(event.target) };
    if (pending) return;
    setTimeout(() => {
      const { event, text, field } = last!;
      last = null;
      const said = event.dataTransfer?.dropEffect ?? "none";
      // A script reads "none" for a drop effect nobody set: Chromium then uses its default.
      // An editable field takes text it is not told otherwise about.
      effect = event.defaultPrevented ? (said !== "none" ? said : allowed(event.dataTransfer?.effectAllowed ?? "")) : field && text ? "copy" : "none";
      judged = [event.clientX, event.clientY];
      for (const wake of wakers) wake();
    });
  };
  addEventListener("dragenter", judge, true);
  addEventListener("dragover", judge, true);
  let started: { rect: Rect; at: [number, number]; time: number; artifact?: string } | null = null;
  /** How long after its `dragstart` an artifact still belongs to the drag the helper intercepts. */
  const ARTIFACT_FRESH = 2000;
  addEventListener(
    "dragstart",
    (event) => {
      const at: [number, number] = [event.clientX, event.clientY];
      const selection = getSelection();
      const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
      const box = range && selection!.containsNode(event.target as Node, true) ? range.getBoundingClientRect() : (event.target as Element)?.getBoundingClientRect?.();
      // A new drag: nothing of the one before goes with it (its artifact least of all).
      started = box ? { rect: [box.x, box.y, box.width, box.height], at, time: Date.now() } : null;
    },
    true,
  );
  // The artifact the page wrote in its own `dragstart` (Artefatti v3), read once its handlers
  // have run: on the way back up, at the window, after React's own listener at its root.
  // Chromium may keep the type among the page's custom data, out of the protocol's items: the
  // helper adds it back (artifact-drag.ts `withArtifact`). A reference, never content: at most
  // 16 KB (ARTIFACT_DRAG_MAX), else none.
  addEventListener("dragstart", (event) => {
    let artifact = "";
    try {
      artifact = event.dataTransfer?.getData("application/x-cadrega-artifact") ?? "";
    } catch {
      artifact = "";
    }
    // A drag the page cancelled never begins: it leaves nothing for one that does.
    if (started && artifact && artifact.length <= 16_384 && !event.defaultPrevented) started.artifact = artifact;
    else if (started) delete started.artifact;
  });
  // Over, it leaves nothing for a drag that comes later.
  addEventListener(
    "dragend",
    () => {
      if (started) delete started.artifact;
    },
    true,
  );

  w.__cadrega = {
    field: {
      next(known: number) {
        if (!primed) {
          primed = true;
          state = readStamped();
          said = JSON.stringify(state);
        }
        if (version !== known) return [version, state.field];
        // There is only ever one question: the one before is answered as it is. And each
        // is answered within seconds anyway, so none is left waiting forever.
        waiter?.();
        return new Promise((done) => {
          const answer = () => {
            if (waiter === answer) waiter = null;
            clearTimeout(timer);
            done([version, state.field]);
          };
          const timer = setTimeout(answer, 3000);
          waiter = answer;
        });
      },
      /** Like `next`, also returning the composer's `(chat, bandGeneration)` captured at read time. */
      nextStamped(known: number) {
        if (!primed) {
          primed = true;
          state = readStamped();
          said = JSON.stringify(state);
        }
        if (version !== known) return [version, state.field, state.chat, state.bandGeneration];
        waiter?.();
        return new Promise((done) => {
          const answer = () => {
            if (waiter === answer) waiter = null;
            clearTimeout(timer);
            done([version, state.field, state.chat, state.bandGeneration]);
          };
          const timer = setTimeout(answer, 3000);
          waiter = answer;
        });
      },
      /** The field as it is now. */
      now: () => read(),
      /** The caret rect together with the composer's `(chat, bandGeneration)` captured at read time. */
      caretStamped: () => ({ caret: read()?.caret ?? null, ...composerStamp() }),
      select(element: number, start: number, end: number) {
        const e = focused();
        if (control(e)) {
          if (idOf(e) !== element) return false;
          e.setSelectionRange(start, end);
          return true;
        }
        const root = host(e);
        if (!root || idOf(root) !== element) return false;
        const selection = selectionOf(root);
        if (!selection) return false;
        const { list } = atoms(root);
        const [a, b] = [pointAt(list, root, start), pointAt(list, root, end)];
        selection.setBaseAndExtent(a[0], a[1], b[0], b[1]);
        return true;
      },
      /**
       * A replacement in one step (shell-host.ts, `surface.commit` with a range): if the field
       * with the focus is `element` (0: whichever it is), the range [start, end) still holds `was`
       * (when the shell knew it) and the helper still waits for this answer (`until`, by its
       * clock: a page that runs this late changes nothing), the range is selected and replaced by
       * `text` as typing does (`insertText`), or only selected for a composition to take (`text`
       * null). Else nothing, and false.
       */
      replace(a: { element: number; start: number; end: number; was: string | null; text: string | null; until: number; chat?: string; band?: number; afar?: boolean }) {
        if (Date.now() > a.until || a.start > a.end) return false;
        const e = focused();
        if (a.chat !== undefined && !forChat(e, a.chat, a.band)) return false;
        if (control(e)) {
          if (a.element && idOf(e) !== a.element) return false;
          // Asked for a window on another Computer (`afar`): a password is never compared with a guess.
          // A replacement told right or wrong would read it out one character at a time, while every
          // reading of that field crosses blank. (Input methods are off in a secure field anyway.)
          if (a.afar && e instanceof HTMLInputElement && e.type === "password") return false;
          const value = e.value;
          if (a.end > value.length || (a.was !== null && whole(value.slice(a.start, a.end)) !== a.was)) return false;
          e.setSelectionRange(a.start, a.end);
        } else {
          const root = host(e);
          if (!root || (a.element && idOf(root) !== a.element)) return false;
          const selection = selectionOf(root);
          if (!selection) return false;
          const { text, list } = atoms(root);
          if (a.end > text.length || (a.was !== null && whole(text.slice(a.start, a.end)) !== a.was)) return false;
          const [p, q] = [pointAt(list, root, a.start), pointAt(list, root, a.end)];
          selection.setBaseAndExtent(p[0], p[1], q[0], q[1]);
        }
        return a.text === null ? true : document.execCommand("insertText", false, a.text);
      },
      /**
       * Text typed for `chat`, applied here or not at all (see above). A field that is read-only
       * (the composer's while a message goes) takes nothing, as one disabled took none; nor does
       * what is no field (a button the person pressed), as in a browser. Text with the focus on
       * nothing at all (the field it was in let go of it) is lost: "nothing", which the helper says.
       */
      markStart(chat: string) {
        const e = focused();
        if (!(e instanceof HTMLTextAreaElement) || !e.matches("textarea.composer-input")
          || e.closest("[data-composer-chat]")?.getAttribute("data-composer-chat") !== chat) return null;
        return { start: e.selectionStart, end: e.selectionEnd, before: e.value };
      },
      insert(a: { chat: string; band?: number; text: string; draft?: boolean; mark?: { start: number; end: number; before: string; text: string } }) {
        const e = focused();
        if (a.draft) {
          const field = e?.matches?.("textarea.composer-input") && e.closest("[data-composer-chat]");
          if (field && field.getAttribute("data-composer-chat") === a.chat) {
            if (control(e) && e.readOnly) return "read-only";
            if (!a.mark && forChat(e, a.chat, a.band) && document.execCommand("insertText", false, a.text)) return "applied";
          }
          // Focus may have moved. The mounted editor answers synchronously, including
          // when it is busy. Only a listener that has not mounted yet waits for ready.
          const commit = () => {
            let readOnly = false;
            const refused = () => { readOnly = true; };
            document.addEventListener("cadrega-draft-readonly", refused);
            try {
              const applied = !document.dispatchEvent(new CustomEvent("cadrega-draft-commit", {
                detail: JSON.stringify({ chat: a.chat, text: a.text, mark: a.mark }), cancelable: true,
              }));
              return applied ? "applied" : readOnly ? "read-only" : undefined;
            } finally { document.removeEventListener("cadrega-draft-readonly", refused); }
          };
          return commit() ?? new Promise<string>(resolve => document.addEventListener("cadrega-draft-ready", () => {
            resolve(commit() ?? "refused");
          }, { once: true }));
        }
        // No composer meant to show: no text target, nothing typed and nothing said.
        if (hidden()) return "hidden";
        if (!forChat(e, a.chat, a.band)) return "refused";
        if (control(e) && e.readOnly) return "read-only";
        if (document.execCommand("insertText", false, a.text)) return "applied";
        return e && e !== document.body ? "not a field" : "nothing";
      },
      /** An Edit command for `chat` that changes or selects its text (from the menu or its shortcut), applied here or not at all. */
      edit(a: { chat: string; band?: number; action: "undo" | "redo" | "selectAll" }) {
        if (hidden()) return "hidden";
        if (!forChat(focused(), a.chat, a.band)) return "refused";
        // Nothing to undo is no loss: said only when the focus is on nothing at all.
        if (document.execCommand(a.action)) return "applied";
        const e = focused();
        return e && e !== document.body ? "applied" : "nothing";
      },
      /**
       * A key that deletes text (Backspace, Delete, and their word and line variants) for `chat`,
       * applied here or not at all, checked as text is. The page's handlers hear it first as the
       * key (a keydown: the composer's Backspace before the first character takes the last chat
       * attached); none taking it, the page's own delete applies, of the selection, else of the
       * selection extended by `granularity` — as the key does, one step of Undo (measured
       * 2026-11-18 in a hidden page against the keys with macOS's commands: 54 of 54 alike).
       */
      delete(a: { chat: string; band?: number; key: string; direction: "backward" | "forward"; granularity: "word" | "lineboundary" | "paragraphboundary" | null; alt?: boolean; meta?: boolean; ctrl?: boolean; shift?: boolean }) {
        if (hidden()) return "hidden";
        const e = focused();
        if (!forChat(e, a.chat, a.band)) return "refused";
        if (!e || e === document.body) return "nothing";
        if (control(e) && e.readOnly) return "read-only";
        const down = new KeyboardEvent("keydown", { key: a.key, code: a.key, altKey: !!a.alt, metaKey: !!a.meta, ctrlKey: !!a.ctrl, shiftKey: !!a.shift, bubbles: true, cancelable: true, composed: true });
        if (!e.dispatchEvent(down)) return "applied";
        // A handler of the page heard the key and may have moved the focus or the chat in front:
        // the delete is for the element and the chat that were checked, or for nothing.
        if (hidden()) return "hidden";
        if (focused() !== e || !forChat(e, a.chat, a.band)) return "refused";
        if (control(e) && e.readOnly) return "read-only";
        if (!takesText(e)) return "not a field";
        const s = window.getSelection();
        const collapsed = control(e) ? e.selectionStart === e.selectionEnd : !!s && s.isCollapsed;
        if (collapsed && a.granularity && s) s.modify("extend", a.direction, a.granularity);
        document.execCommand(a.direction === "backward" ? "delete" : "forwardDelete");
        return "applied";
      },
      chars(length: number, caret: number) {
        const e = focused();
        const out: Array<Rect | null> = [];
        if (control(e)) {
          const from = Math.max(0, (e.selectionStart ?? 0) - caret);
          return controlBoxes(e, from, from + length).slice(0, length);
        }
        const root = host(e),
          selection = root && selectionOf(root);
        if (!root || !selection?.focusNode) return out;
        const { list } = atoms(root);
        const from = Math.max(0, offsetOf(list, selection.focusNode, selection.focusOffset) - caret);
        for (let i = 0; i < length; i++) {
          const range = document.createRange();
          const [a, b] = [pointAt(list, root, from + i), pointAt(list, root, from + i + 1)];
          try {
            range.setStart(a[0], a[1]);
            range.setEnd(b[0], b[1]);
            out.push(rectOf(range.getClientRects()[0]) ?? rangeCaret(a[0], a[1]));
          } catch {
            out.push(null);
          }
        }
        return out;
      },
    },
    drag: {
      get started() {
        return started;
      },
      /** What the drag just intercepted started from, once: its artifact only while fresh. */
      take() {
        const taken = started;
        started = null;
        if (taken?.artifact !== undefined && !(Date.now() - taken.time <= ARTIFACT_FRESH)) delete taken.artifact;
        return taken;
      },
      /** The effect once the drag event at (x, y) was judged, or at most 150 ms on. */
      effect(x: number, y: number) {
        const here = () => Math.abs(judged[0] - x) <= 1 && Math.abs(judged[1] - y) <= 1;
        const answer = () => {
          // A frame's page has its drags to itself: let the drop through to it.
          const under = document.elementFromPoint(x, y);
          return !here() && !!under && /^(IFRAME|FRAME|EMBED|OBJECT)$/.test(under.tagName) ? "copy" : effect;
        };
        if (here() && !last) return answer();
        return new Promise((done) => {
          const wake = () => {
            if (!here()) return;
            wakers.delete(wake);
            clearTimeout(timer);
            done(answer());
          };
          const timer = setTimeout(() => {
            wakers.delete(wake);
            done(answer());
          }, 150);
          wakers.add(wake);
        });
      },
    },
  };
  return true;
}

export const INPUT_SCRIPT = `(${installInput.toString()})()`;
