/**
 * Return in the composer's page stays the real key, and the page guards it (docs/shell.md, "The
 * keyboard"). Before each Return the helper tells the page what to expect: the chat it was typed
 * for, until when, and the key's tag (`expect`, answered «expecting»); only then does it send the
 * key as it was, with any modifier, its character and its release, each carrying the tag as the
 * key event's `location` (0, 1 or 2: standard, left, right; page handlers do not read it for
 * Return, and no browser default depends on it). A listener in the capture phase of the window,
 * installed by the preload before any of the page's own, sees every trusted Return first and
 * decides in the task that handles it: through, untouched (every default of the browser as it
 * was: a send in the composer's field, a new line in another textarea, a form's own implicit
 * submission, a menu's own handler), only if its tag is the armed expectation's, it is not late,
 * the chat it names is the page's own in front now (`data-composer-front`, ComposerSurface.tsx),
 * and the focus is not in another chat's composer; its character and its release go through only
 * with the same tag while that still holds, at the element its press went to, within the bound.
 * Else it is stopped completely (no default, no other listener). A key whose tag is not the armed
 * expectation's is someone else's: stopped, and the expectation stays for its own key. The helper
 * arms one expectation at a time and never one with the tag of a key of its still on its way, so
 * a key that comes late, or after one was lost, or by the other road, never meets an expectation
 * but its own. Every trusted Return's press is said to the helper with its tag and what was done
 * with it («seen»): a key stopped shows the notice. Every trusted Return's release is said too
 * («ended»), and so is an expectation let go of a Return the helper never sent: only then is its
 * tag free for the helper again (return-tags.ts). A Return with nothing armed (one in a new
 * document) is stopped.
 *
 * Self-contained, so a test can run it on a stand-in window.
 */

/**
 * One Return the helper is about to send: the chat it was typed for, until when, its ticket, its
 * key's tag (0 when left out), and on another Computer's page with two bands (delivery 1) the band
 * generation it was made in.
 */
export type ReturnExpectation = { chat: string; until: number; ticket: number; tag?: number; band?: number };
/** The helper's word for an expectation whose Return it did not send after all, and that Return's tag. */
export type ReturnCancel = { cancel: number; tag?: number };
export type ReturnWord =
  | { kind: "expecting"; ticket: number }
  /** A trusted Return's press, with its tag: let through, or stopped and why. `ticket` names the expectation it used, if it used one. */
  | { kind: "seen"; tag: number; ticket: number | null; chat: string | null; passed: boolean; why: string | null }
  /** The end of the Return with this tag: its release seen (let through or stopped), or its expectation let go unsent (`ticket`). */
  | { kind: "ended"; tag: number; ticket: number | null; passed: boolean };

type KeyLike = {
  type: string;
  key?: string;
  code?: string;
  keyCode?: number;
  location?: number;
  isTrusted?: boolean;
  target?: unknown;
  composedPath?: () => unknown[];
  preventDefault(): void;
  stopImmediatePropagation(): void;
};
type WindowLike = {
  addEventListener(type: string, listener: (event: KeyLike) => void, capture: boolean): void;
  document: { body?: { dataset?: Record<string, string | undefined> } | null; activeElement?: unknown };
};

const isReturn = (e: KeyLike) => e.key === "Enter" || e.code === "Enter" || e.code === "NumpadEnter" || e.keyCode === 13;
const tagOf = (e: KeyLike) => e.location ?? 0;

export function installReturnGuard(win: WindowLike, say: (word: ReturnWord) => void, now: () => number = Date.now) {
  // The one Return the helper has armed, waiting for its own key.
  let armed: ReturnExpectation | null = null;
  // The ticket of each tag the helper told of, until that Return ends: a key carries only its
  // tag, and its end is said with the ticket that reserved it (return-tags.ts).
  const told = new Map<number, number>();
  // The Return being handled, from its press to its release, by its tag: let through for an
  // expectation (its chat, its bound, the element its press went to, checked again on its
  // character and release), or stopped.
  let handling: { tag: number; through: boolean; exp: ReturnExpectation | null; at: unknown } | null = null;
  const front = () => win.document.body?.dataset?.composerFront;
  const targetOf = (e: KeyLike) => e.composedPath?.()[0] ?? e.target ?? win.document.activeElement ?? null;
  /** The chat whose composer the key is in, if any, and whether it is inert. */
  const boxOf = (at: unknown) => {
    const el = at as { closest?: (s: string) => unknown } | null;
    const box = el && typeof el.closest === "function" ? (el.closest("[data-composer-chat]") as { getAttribute(n: string): string | null; hasAttribute(n: string): boolean } | null) : null;
    return box ? { chat: box.getAttribute("data-composer-chat"), inert: box.hasAttribute("inert") } : null;
  };
  /** Why a key for `exp` may not act where it is now, or null. */
  const against = (exp: ReturnExpectation, at: unknown) => {
    if (now() > exp.until) return "late";
    if (front() !== exp.chat) return `${front() ?? "no chat"} in front`;
    // Made for a band generation the page has left (the band with the keys changed, A → B → A).
    if (exp.band !== undefined && win.document.body?.dataset?.composerBand !== String(exp.band)) return "the bands changed";
    // The composer of the chat in front not meant to show (a card the person minimised): no
    // Return sends from a field nobody sees (column.rs `Told::hidden`).
    if (win.document.body?.dataset?.composerHidden === "1") return "its composer is not shown";
    const box = boxOf(at);
    if (box && (box.chat !== exp.chat || box.inert)) return `the focus in ${box.chat}'s composer`;
    return null;
  };
  const stop = (e: KeyLike) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  win.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || !isReturn(e)) return;
      const tag = tagOf(e);
      const at = targetOf(e);
      // Another key's tag: someone else's Return (one still on its way, or by the other road).
      // Stopped, and the armed expectation stays for its own key.
      if (!armed || (armed.tag ?? 0) !== tag) {
        handling = { tag, through: false, exp: null, at };
        stop(e);
        return say({ kind: "seen", tag, ticket: null, chat: null, passed: false, why: armed ? "another Return's key" : "none expected" });
      }
      // Its own key: the expectation is used, whatever comes of it.
      const exp = armed;
      armed = null;
      const why = against(exp, at);
      handling = { tag, through: !why, exp, at };
      if (why) stop(e);
      say({ kind: "seen", tag, ticket: exp.ticket, chat: exp.chat, passed: !why, why });
    },
    true,
  );
  for (const type of ["keypress", "keyup"]) {
    win.addEventListener(
      type,
      (e) => {
        if (!e.isTrusted || !isReturn(e)) return;
        const tag = tagOf(e);
        // The rest of the Return being handled has its tag; another tag's character or release is
        // someone else's, stopped, and the one being handled goes on.
        const own = handling !== null && handling.tag === tag ? handling : null;
        let passed = false;
        if (own?.through) {
          // Let through only with its tag, where its press went, for its chat, in time.
          const at = targetOf(e);
          const why = at !== own.at ? "the focus moved" : own.exp ? against(own.exp, at) : "none expected";
          if (why) own.through = false;
          else passed = true;
        }
        if (!passed) stop(e);
        if (type !== "keyup") return;
        // Its release: the end of that Return, whatever was done with it.
        if (own) handling = null;
        const ticket = told.get(tag) ?? null;
        told.delete(tag);
        say({ kind: "ended", tag, ticket, passed });
      },
      true,
    );
  }
  return {
    /** What the helper says before a Return: armed, in place of any before it, answered once it is. */
    expect(exp: ReturnExpectation) {
      armed = exp;
      told.set(exp.tag ?? 0, exp.ticket);
      say({ kind: "expecting", ticket: exp.ticket });
    },
    /** A Return the helper did not send after all: its expectation goes, and its end is said (no key of it is on its way). */
    cancel(ticket: number, tag?: number) {
      if (armed?.ticket === ticket) armed = null;
      if (tag === undefined) return;
      if (told.get(tag) === ticket) told.delete(tag);
      say({ kind: "ended", tag, ticket, passed: false });
    },
  };
}
