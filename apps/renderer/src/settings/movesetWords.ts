/** What Settings › Moveset needs of the window: whether it lists paired Computers' chats (its
 * shell's `window.computers`, through the helper), and its changes. */
export interface PairedComputersBridge {
  pairedComputers?(): Promise<boolean>;
  onPairedComputers?(listener: (paired: boolean) => void): () => void;
}

/** Follows whether this window lists paired Computers' chats: asked once, then each change
 * (a pairing forgotten with the page open). Asks nothing of the Computers' view. Returns the stop. */
export function followPairedComputers(bridge: PairedComputersBridge | undefined, set: (paired: boolean) => void) {
  let live = true;
  // A change heard before the first answer is newer than it.
  let heard = false;
  const stop = bridge?.onPairedComputers?.((paired) => {
    heard = true;
    if (live) set(paired);
  });
  void bridge?.pairedComputers?.().then((paired) => live && !heard && set(paired), () => {});
  return () => {
    live = false;
    stop?.();
  };
}

/** The «active» walk's words: with other Computers' chats in this window (the single-window switch
 * on, a Computer paired) it says it walks this Mac's alone; else the main line's words. */
export function walkWords(otherComputers: boolean) {
  return otherComputers
    ? {
        active: "Attive su questo Mac",
        description: "Left and right, and ⌃⌘← ⌃⌘→, walk only this Mac's active chats: Richiede input, In corso, Completate and the Bots at work, as before. Your other Computers' chats are walked only with Sidebar.",
      }
    : {
        active: "Active only",
        description: "Left and right, and ⌃⌘← ⌃⌘→, walk only the active chats: Richiede input, In corso, Completate and the Bots at work, as before.",
      };
}
