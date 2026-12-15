import type { Client } from "@cadrega/client";
import type { ArtifactReference } from "@cadrega/contracts";
import { workspaceStore } from "../workspaceState";
import { t } from "../i18n";
import { openWidget } from "../widgets/openWidget";
import { openImage } from "../media/viewer";
import { inOtherWindow } from "../inWindow";
import { clipWords } from "../artifactReferences";

/** The pictures the window's viewer shows (Attachments.tsx `isViewable`); none named: a media tile's picture. */
const viewable = (type: string | undefined) => !type || /^image\/(png|jpeg|gif|webp)$/.test(type);

/** Whether a reference opens anything from here (a pill on a sent message is a button then; a media's tile also waits for its thumb's `image`, ArtifactTile `tileOpens`). */
export function artifactOpens(ref: ArtifactReference) {
  return ref.kind !== "media" || (viewable(ref.mimeType) && !inOtherWindow());
}

/**
 * Opens what an artifact reference points to, the way the rest of the app opens it: a canvas (at
 * a page, for a board) in a Canvas tab, a Spazio page in a Pagina tab, a widget in the window-wide
 * viewer, a media picture in the window's image viewer by its attachment's id, as a message's
 * attachment opens (Attachments.tsx; the native shell's pages hand it to the overlay). `owner`:
 * the chat whose panel takes the tab (as the Widget panel's «Apri nel canvas» passes it); none, the
 * panel of whatever is in front (a new chat's page included). False when nothing opens: a media
 * file that is not a picture the viewer shows, or another Computer's page (whose viewer the window
 * does not open, Attachments.tsx).
 */
export function openArtifact(client: Client, ref: ArtifactReference, owner?: string): boolean {
  switch (ref.kind) {
    case "canvas":
      workspaceStore(client).showCanvas(ref.id, ref.pageId, owner);
      return true;
    case "page":
      // The tab's title goes into the workspace's document, which the native shell reads too: well formed.
      workspaceStore(client).showSpazioPage(ref.id, clipWords(ref.title) || t("artifacts.untitled.page"), owner);
      return true;
    case "widget":
      openWidget({ conversationId: ref.conversationId, itemId: ref.itemId, ...(owner ? { owner } : {}) });
      return true;
    case "media":
      if (!artifactOpens(ref)) return false;
      openImage({
        ...(ref.conversationId ? { conversationId: ref.conversationId } : {}),
        // A reference carries no size: the viewer reads the picture by its id and draws no size.
        images: [{ id: ref.id, name: ref.name, size: 0, type: ref.mimeType ?? "" }],
        index: 0,
      });
      return true;
  }
}
