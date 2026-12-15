import type { ComposerContext } from "@cadrega/contracts";

/**
 * The composer's page of another Computer with two bands (delivery 1, the shell's contract «Due
 * bande, un documento e due lettori»): a chat of that Computer shown BESIDE its parent is a second
 * band of the same page (`composer@<pin>`), the same document and so the same holder of that
 * Computer's typed drafts (surfaces/memory.ts, apps/desktop/drafts-store.ts), never a page of its
 * own. The shell says in `context.composer`:
 * - `front`: the parent, first of the at most two `chats`;
 * - `side: true` on the chat shown beside it (the second entry of a switch has no `side`: it is the
 *   chat arriving, laid out out of the person's reach as before);
 * - `keyboard`: the band with the keys, or null (none); absent on a page told before two bands, the
 *   chat in front, as always;
 * - `bandGeneration`: a number that changes whenever the band with the keys, the pair shown, a
 *   disappearance or the document's new life changes; the keyboard's input names it, and input
 *   named for another is dropped and said (shell-host.ts, shell-input.ts, return-guard.ts);
 * - `summaryPinned` on each chat: its Riepilogo pinned in THIS window (remoteWindow.ts).
 * On this Mac's pages none of these is told: the band with the keys and the one band shown are the
 * chat in front, and everything is as before.
 */
export type Band = ComposerContext["chats"][number] & { side?: boolean; summaryPinned?: boolean };
export type Bands = Omit<ComposerContext, "chats"> & { chats: Band[]; keyboard?: string | null; bandGeneration?: number };

/** The band with the keys: the shell's `keyboard` (null: none); told none, the chat in front. */
export function keysOf(layout: ComposerContext): string | null {
  const keyboard = (layout as Bands).keyboard;
  return keyboard === undefined ? layout.front : keyboard;
}

/**
 * The chat shown in a side band (`side: true`), if the shell says one: either a second band beside
 * `front` on the same page, or the sole right-hand band of a Job page (`front === side`).
 */
export function sideOf(layout: ComposerContext): string | null {
  return (layout as Bands).chats.find((chat) => !!chat.side)?.conversation ?? null;
}

/**
 * Whether `conversation` is drawn as a side band (`side: true`): true both when shown beside its
 * parent on the same page (two bands) and when shown as the sole right-hand band on its own page
 * (a delegated job beside an asking chat on another Computer: t4-guscio-disegno.md §5).
 */
export function isSideBand(layout: ComposerContext, conversation: string): boolean {
  return (layout as Bands).chats.some((chat) => chat.conversation === conversation && !!chat.side);
}

/**
 * The chats this page SHOWS for the person's gestures (a press, a card's answer, a send): the chat
 * in front, and the chat beside it; never the second entry of a switch.
 */
export function liveOf(layout: ComposerContext): Set<string> {
  const side = sideOf(layout);
  return new Set(side ? [layout.front, side] : [layout.front]);
}

/** The band generation the shell numbered this layout with, if it numbers bands. */
export function bandOf(layout: ComposerContext): number | undefined {
  const band = (layout as Bands).bandGeneration;
  return typeof band === "number" && Number.isSafeInteger(band) && band > 0 ? band : undefined;
}
