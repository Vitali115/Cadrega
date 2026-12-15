import type { Client } from "@cadrega/client";
import type { WidgetEntry } from "@cadrega/contracts";
import { t } from "../i18n";
import { workspaceStore } from "../workspaceState";

/**
 * «Apri nel canvas» for one widget: what canvas_add_widgets does for it (visual.toCanvas: a
 * board of its chat's canvas «Visivi della chat», found again if it is already there), then
 * the canvas opens, in the panel of the chat in front. A board (canvas_show) is in its canvas
 * already: that opens.
 */
export async function openInCanvas(client: Client, entry: WidgetEntry, owner?: string) {
  const v = entry.visual;
  const store = workspaceStore(client);
  try {
    if (v.kind === "board" && v.artifactId) {
      store.showCanvas(v.artifactId, undefined, owner);
      return true;
    }
    const { artifactId } = await client.request<{ artifactId: string; board: string }>({
      method: "visual.toCanvas",
      conversationId: entry.conversationId,
      sha256: v.sha256,
      ...(v.title ? { title: v.title } : {}),
    });
    store.showCanvas(artifactId, undefined, owner);
    return true;
  } catch (error) {
    client.error.set(t("widgets.errors.toCanvasFailed", { error: String(error) }));
    return false;
  }
}
