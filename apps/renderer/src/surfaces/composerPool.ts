/**
 * Which chats' footers the composer surface keeps, and where each is drawn (docs/shell.md,
 * "The timeline: the composer apart"). Pure, so it reads the same in a test as in the page.
 *
 * A chat's footer stays mounted from the first time it is shown until it is the least
 * recently shown of more than `size`: what is being written (the text, the caret and the
 * selection, uploads, a dictation) is the component's own, so keeping it mounted keeps all of
 * it. A footer with something alive in it (an upload, a dictation, a send on its way) is pinned:
 * it is never let go. One let go keeps its draft as the web build does (Composer's drafts), and
 * the caret where it was.
 *
 * The page has two slots, one above the other, each as tall as the workspace: a chat on
 * screen keeps its slot while it stays on screen, and a chat coming takes the slot the other
 * one does not hold, so neither footer moves while a switch crosses between them.
 */

export interface PoolChat {
  conversation: string;
  /** Its column, in CSS pixels, as the shell last said it. */
  width: number;
  height: number;
  /** It floats over a tab of the full view (floating.rs): no activity panel. */
  floating?: boolean;
  /** Its column is the floating card itself: the card's ground, the card's composer. */
  card?: boolean;
}

export interface Entry extends PoolChat {
  /** When it was last on screen (a counter, not a clock). */
  shown: number;
  /** Something alive in it: never let go. */
  pinned: boolean;
  /** Its slot while on screen, 0 or 1; null out of sight. */
  slot: 0 | 1 | null;
}

export class ComposerPool {
  private entries = new Map<string, Entry>();
  private clock = 0;
  constructor(readonly size = 8) {}

  /** The chats on screen now: they take or keep their slots, the others leave theirs. Returns the chats let go. */
  show(chats: readonly PoolChat[]): string[] {
    const tick = ++this.clock;
    const on = new Set(chats.map((c) => c.conversation));
    for (const entry of this.entries.values()) if (!on.has(entry.conversation)) entry.slot = null;
    const held = new Set(chats.map((c) => this.entries.get(c.conversation)?.slot).filter((s): s is 0 | 1 => s === 0 || s === 1));
    for (const chat of chats) {
      const entry = this.entries.get(chat.conversation) ?? { ...chat, shown: tick, pinned: false, slot: null };
      Object.assign(entry, { width: chat.width, height: chat.height, floating: chat.floating ?? false, card: chat.card ?? false, shown: tick });
      if (entry.slot === null) {
        entry.slot = held.has(0) ? 1 : 0;
        held.add(entry.slot);
      }
      this.entries.set(chat.conversation, entry);
    }
    return this.trim();
  }

  /** Something alive in a chat's footer, or no longer: a pinned one is never let go. */
  pin(conversation: string, pinned: boolean): string[] {
    const entry = this.entries.get(conversation);
    if (!entry || entry.pinned === pinned) return [];
    entry.pinned = pinned;
    return this.trim();
  }

  get(conversation: string) {
    return this.entries.get(conversation);
  }

  /** Every footer kept, in a stable order (the order they came), so none is mounted again. */
  list(): Entry[] {
    return [...this.entries.values()];
  }

  /** Past the size, the least recently shown that is neither on screen nor pinned goes. */
  private trim(): string[] {
    const gone: string[] = [];
    while (this.entries.size > this.size) {
      const candidates = [...this.entries.values()].filter((e) => e.slot === null && !e.pinned).sort((a, b) => a.shown - b.shown);
      const oldest = candidates[0];
      if (!oldest) break;
      this.entries.delete(oldest.conversation);
      gone.push(oldest.conversation);
    }
    return gone;
  }
}

/** The page's size for a workspace: as wide, and two slots as tall. */
export const pageSize = (workspace: { width: number; height: number }) => ({ width: workspace.width, height: workspace.height * 2 });
