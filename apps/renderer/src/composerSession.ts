import { createContext, useContext, useEffect, useRef } from "react";

/**
 * A composer kept by the native shell's composer surface among other chats' (docs/shell.md,
 * "The timeline: the composer apart"). Absent in the app's window, where the composer is the
 * one chat's and behaves as it always has.
 */
export interface ComposerSession {
  /** The chat in front: its shortcuts are its own and its menus may stay open. */
  active: boolean;
  /**
   * The band with the keyboard (another Computer's page with a chat shown beside its parent: both
   * bands are `active`, one has the keys): its shortcuts are its own. Absent: `active`.
   */
  keys?: boolean;
  /**
   * The chat's column height, as the shell gives it: the text's room is taken from it, as
   * the web build takes it from the column it sits in.
   */
  height: number;
  /** Something alive in the composer (an upload, a dictation, a send on its way), or no longer: the page pins it. */
  alive(key: string, alive: boolean): void;
}

export const ComposerSessionContext = createContext<ComposerSession | null>(null);

/**
 * What a composer's footer opens over the page (a menu, a confirmation, a preview, a dialog) lives
 * only while that footer is in front. The surface makes a footer out of front inert (ComposerSurface's
 * `ChatBox`), but what the footer portals to the page's body is outside its box: without this, a
 * menu opened in chat A stayed open once the window brought chat B in front (from its sidebar or a
 * shortcut, with no press in this page), and a choice in it changed A (GPT-6.2 Sol's reading of
 * gruppo3/azioni, P1 and I1; this Mac's chats as another Computer's). One rule, one way: once the
 * footer is parked, every overlay it owns is closed, through its owner's own `close`, renders
 * nothing and adds no listener of its own meanwhile (the return value), and stays closed when its
 * chat comes in front again. Nothing is kept mounted and hidden: a node that is there but not
 * shown still counts for whatever asks «is something open» (the page's style sheet, the layer
 * detectors of chatOverlay.ts and emptyClick.ts, the shortcuts), and made the chat in front behave
 * as covered (the conductor's decision, 22 November). What was half-typed inside an overlay (a
 * branch's name, a tag's, a search) goes with it.
 * Every portal and page listener a footer can reach goes through here, or says why not
 * (surfaces/frontOnly.test.ts). Outside a composer surface (the app's window) nothing changes.
 * Returns whether the overlay may show and listen now.
 */
export function useFrontOnly(close: () => void): boolean {
  const session = useContext(ComposerSessionContext);
  const parked = !!session && !session.active;
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (parked) latest.current();
  }, [parked]);
  return !parked;
}
