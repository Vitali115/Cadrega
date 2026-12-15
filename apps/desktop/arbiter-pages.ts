import { randomUUID } from "node:crypto";

/** What the registry needs of a page's webContents (Electron's, or a test's). */
export interface PageContents {
  id: number;
  on(event: "destroyed" | "render-process-gone" | "did-start-navigation", listener: (...args: any[]) => void): unknown;
}

/**
 * The documents of the pages that may ask the arbiter (stage 3, the cut, version 2): a grant is bound
 * to the DOCUMENT that made it, and a reload or a navigation is a new document even in the same
 * webContents. A document's token is minted when its preload says hello at its start, ONE exact
 * moment per document; the document before it in that webContents, if still current, is gone then.
 * A main-frame navigation that leaves the document (not one inside it), the webContents destroyed or
 * its renderer gone: the document is gone (`onGone`, so its grants die), and a call naming it is
 * refused. A navigation started and then abandoned leaves the page without a current document: its
 * next gesture asks for a new one (its earlier grants stay dead).
 */
export function pageDocuments(onGone: (doc: string) => void) {
  const current = new Map<number, string>();
  const watched = new Set<number>();
  const leave = (id: number) => {
    const doc = current.get(id);
    if (doc === undefined) return;
    current.delete(id);
    onGone(doc);
  };
  return {
    hello(contents: PageContents): string {
      leave(contents.id);
      const doc = randomUUID();
      current.set(contents.id, doc);
      if (!watched.has(contents.id)) {
        watched.add(contents.id);
        contents.on("destroyed", () => {
          leave(contents.id);
          watched.delete(contents.id);
        });
        contents.on("render-process-gone", () => leave(contents.id));
        contents.on("did-start-navigation", (...args: any[]) => {
          // Electron gives the details on the event (and, for a while, as arguments too).
          const details = args[0] ?? {};
          const mainFrame = details.isMainFrame ?? args[3];
          const sameDocument = details.isSameDocument ?? args[2];
          if (mainFrame && !sameDocument) leave(contents.id);
        });
      }
      return doc;
    },
    /** Whether `doc` is the document live now in that webContents. */
    current(id: number, doc: unknown): doc is string {
      return typeof doc === "string" && current.get(id) === doc;
    },
  };
}
