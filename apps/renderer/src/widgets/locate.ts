import { useEffect } from "react";
import type { Client } from "@cadrega/client";

/**
 * «Vai alla chat»: the chat opens scrolled to the message that showed the widget. The chat's
 * page may be another page than the one that asked (the native shell's chat surface, made
 * only when the chat comes in front), so the request is left in a mailbox every page of the
 * app reads (localStorage, which tells the other pages as it changes): the chat's page, now or
 * once it shows that chat, takes it and brings the message into view. It is good for a few
 * seconds, so an old one is never acted on.
 */
const MAILBOX = "cadrega:locate";
/** The same request for the native timeline's islands: there the shell scrolls the list to the
 * block (`conversation.select` with its item), and the island's own page flashes. A box of its
 * own, since the chat's web page takes the other as soon as the chat comes in front. */
const ISLAND_MAILBOX = "cadrega:locate-island";
const FRESH_MS = 15_000;

/** In the native shell, how a chat is brought in front at a message: the shell's request with
 * the item and its turn (the surfaces register it); the web build opens the chat as it does. */
type Revealer = (conversationId: string, at: { id: string; run?: string }) => void;
let revealer: Revealer | null = null;
let revealers = 0;
export function holdChatRevealer(reveal: Revealer) {
  revealers++;
  revealer = reveal;
  return () => {
    if (--revealers === 0) revealer = null;
  };
}

interface Locate {
  conversationId: string;
  itemId: string;
  /** The block as the timeline marks it (`data-visual-board`: a board's id, a widget's hash head):
   * in the compact view a tool's own row is folded away, its block above the answer is not. */
  block?: string;
  at: number;
}

/** Leaves the request, then opens the chat (the page's own way: the app's, or the shell's,
 * which also scrolls a native timeline to the message's turn and block). */
export function goToMessage(conversationId: string, itemId: string, open: (conversationId: string) => void, block?: string, runId?: string) {
  const request: Locate = { conversationId, itemId, ...(block ? { block } : {}), at: Date.now() };
  try {
    localStorage.setItem(MAILBOX, JSON.stringify(request));
    if (itemId) localStorage.setItem(ISLAND_MAILBOX, JSON.stringify(request));
  } catch {
    /* no storage: the chat still opens */
  }
  window.dispatchEvent(new CustomEvent(MAILBOX, { detail: request }));
  if (revealer && itemId) revealer(conversationId, { id: itemId, ...(runId ? { run: runId } : {}) });
  else open(conversationId);
}

/** A request as it must be: its chat and item named, a block if any, a time between now and
 * 15 s ago. Anything else (missing, not a number, from the future, old) is not one. */
export function validLocate(value: unknown, now = Date.now()): Locate | null {
  const v = value as Partial<Locate> | null;
  if (!v || typeof v !== "object") return null;
  if (typeof v.conversationId !== "string" || !v.conversationId || v.conversationId.length > 64) return null;
  if (typeof v.itemId !== "string" || v.itemId.length > 200) return null;
  if (v.block !== undefined && (typeof v.block !== "string" || !v.block || v.block.length > 200)) return null;
  if (typeof v.at !== "number" || !Number.isFinite(v.at)) return null;
  const age = now - v.at;
  if (age < 0 || age > FRESH_MS) return null;
  return { conversationId: v.conversationId, itemId: v.itemId, ...(v.block ? { block: v.block } : {}), at: v.at };
}

/** The request for this chat, taken once; an invalid or stale one is thrown away, whoever it was for. */
function take(conversationId: string, box = MAILBOX, itemId?: string): Locate | null {
  try {
    const raw = localStorage.getItem(box);
    if (!raw) return null;
    let request: Locate | null = null;
    try {
      request = validLocate(JSON.parse(raw));
    } catch {
      request = null;
    }
    if (!request) {
      localStorage.removeItem(box);
      return null;
    }
    if (request.conversationId !== conversationId || (itemId !== undefined && request.itemId !== itemId)) return null;
    localStorage.removeItem(box);
    return request;
  } catch {
    return null;
  }
}

/** The message's row in this page's timeline, once it is there: the loaded pages first, then older ones. */
export async function locateItem(client: Client, itemId: string, block?: string) {
  const find = () =>
    document.querySelector<HTMLElement>(`.message-list [data-item-id="${CSS.escape(itemId)}"]`) ??
    (block ? document.querySelector<HTMLElement>(`.message-list .visual-block[data-visual-board="${CSS.escape(block)}"]`) : null);
  // The chat may still be coming in: its first page, then its rows.
  for (let i = 0; i < 60 && !document.querySelector(".message-list [data-item-id]"); i++) await new Promise((r) => setTimeout(r, 100));
  let row = find();
  for (let page = 0; !row && page < 40 && client.before.get() !== null; page++) {
    await client.older();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    row = find();
  }
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("is-located");
  void row.offsetWidth;
  row.classList.add("is-located");
  setTimeout(() => row?.classList.remove("is-located"), 1600);
  return true;
}

/** Mounted where a chat's timeline is: takes a request for that chat, now or when it comes. */
export function useLocateMailbox(client: Client, conversationId: string | undefined) {
  useEffect(() => {
    if (!conversationId) return;
    const check = () => {
      const request = take(conversationId);
      if (request) void locateItem(client, request.itemId, request.block);
    };
    check();
    const onStorage = (event: StorageEvent) => event.key === MAILBOX && check();
    window.addEventListener("storage", onStorage);
    window.addEventListener(MAILBOX, check);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(MAILBOX, check);
    };
  }, [client, conversationId]);
}

/** An island of the native timeline (one widget's page): it flashes when it is the block a
 * «Vai alla chat» asked for, now or once the shell has scrolled the list to it. */
export function useIslandLocate(conversationId: string, itemId: string, root: { current: HTMLElement | null }) {
  useEffect(() => {
    const check = () => {
      if (!take(conversationId, ISLAND_MAILBOX, itemId)) return;
      const el = root.current;
      if (!el) return;
      el.classList.remove("is-located");
      void el.offsetWidth;
      el.classList.add("is-located");
      setTimeout(() => el.classList.remove("is-located"), 1600);
    };
    check();
    const onStorage = (event: StorageEvent) => event.key === ISLAND_MAILBOX && check();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [conversationId, itemId, root]);
}

/** How the timeline marks a widget's block (VisualBlock's `data-visual-board`). */
export const blockOf = (entry: { visual: { board?: string; sha256: string } }) => entry.visual.board ?? entry.visual.sha256.slice(0, 12);
