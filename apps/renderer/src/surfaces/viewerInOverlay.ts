import { useEffect } from "react";
import { viewer } from "../media/viewer";
import { shell } from "./bridge";

/** The image viewer covers the window: from a surface it opens in the overlay, not here. */
export function useViewerInOverlay() {
  useEffect(
    () =>
      viewer.subscribe(() => {
        const request = viewer.get();
        if (!request) return;
        queueMicrotask(() => viewer.set(null));
        void shell
          .request({
            action: "overlay.open",
            kind: "image",
            args: {
              ...(request.conversationId ? { conversationId: request.conversationId } : {}),
              images: request.images,
              index: request.index,
            },
          })
          .catch(() => {});
      }),
    [],
  );
}
