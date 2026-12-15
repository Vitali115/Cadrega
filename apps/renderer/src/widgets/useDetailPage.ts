import { useEffect } from "react";
import { surfaceContext } from "../surfaces/context";
import { useCell } from "../ui";

/** Hovering or focusing “A tutto schermo” can load the empty overlay shell
 * while the person is still using the detail. The click alone opens it. */
export function prepareWidgetViewer() {
  const shell = window.cadregaDesktop?.shell;
  if (shell?.query) void shell.request?.({ action: "artifact.prepareViewer" }).catch(() => {});
}

/** The native detail and the full-window viewer share one of the shell's live
 * pages. Ask on the way in, but never start a frame before the grant arrives.
 * The host acknowledges revocation after committing, even back on the grid. */
export function useDetailPage(active: boolean) {
  const context = useCell(surfaceContext);
  const shell = typeof window !== "undefined" ? window.cadregaDesktop?.shell : undefined;
  const ask = active && !!shell?.query && context.visible !== false;
  useEffect(() => {
    if (!ask || !shell?.request) return;
    const preview = (active: boolean) => void shell.request({ action: "artifact.preview", active }).catch(() => {});
    preview(true);
    return () => preview(false);
  }, [ask, shell]);
  return active && (!shell?.query || (ask && context.viewer?.layer === 0));
}
