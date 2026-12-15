import { useMemo } from "react";
import type { Client } from "@cadrega/client";
import type { ArtifactReference } from "@cadrega/contracts";
import { artifactsHere, requestAttachArtifact } from "../artifactDrag";
import { t } from "../i18n";

/** A page of the native shell: a tab there is a page of its own, with no composer in it. */
export const shellPage = () => typeof window !== "undefined" && !!window.cadregaDesktop?.shell?.query;

/**
 * «Allega alla chat» from a gallery (Artefatti, Media, Widget): the caller's own, or the composer of
 * the tab's chat in this same page (the new chat's when the tab is a new chat's page). Not offered
 * where no composer shares the page (a native shell's tab page, the window-wide Artefatti) nor in a
 * page or a window serving another Computer.
 */
export function useAttachOffer(client: Client, input: { panel: boolean; conversationId?: string; onAttach?: (ref: ArtifactReference) => void }) {
  const { panel, conversationId, onAttach } = input;
  return useMemo(() => {
    if (!artifactsHere()) return undefined;
    if (onAttach) return onAttach;
    if (!panel || shellPage()) return undefined;
    return (ref: ArtifactReference) => {
      if (!requestAttachArtifact(ref, conversationId)) client.error.set(t("artifacts.attach.dragHint"));
    };
  }, [client, panel, conversationId, onAttach]);
}
