import { Cell } from "@cadrega/client";
import type { VisualRef, WidgetEntry } from "@cadrega/contracts";
import { setVisualViewer, type VisualOpen } from "../visual/viewer";

/**
 * «Open this widget in the viewer», by the widget's identity: the item that showed it, in
 * its chat. One call for every place that opens one: the Widget panel's cards, the activity
 * summary, and the chat's timeline («Apri» on a visual block). In the web build the viewer is
 * a layer of the window (WidgetViewer.tsx, mounted in App.tsx); in the native shell a surface
 * hands it to the overlay surface (`overlay.open` kind `widget`, useWidgetViewerInOverlay),
 * which draws the same layer over the whole window.
 *
 *   openWidget({ conversationId: item.conversationId, itemId: item.id })
 *
 * Without `list`, ← and → move through that chat's widgets; the panel passes its own search
 * and filter, so they move through what it shows. A page that cannot import this module (a
 * frame, another bundle) dispatches the same request as a window event:
 *
 *   window.dispatchEvent(new CustomEvent("cadrega:open-widget", { detail: { conversationId, itemId } }))
 *
 * The timeline's «Apri» (visual/viewer.ts) has the page, not its item: `viewVisual` opens it by
 * its sha256 (a canvas page by its board) among that chat's widgets, and shows it alone when the
 * list does not have it (a sub-agent's, which the listing leaves out). Every page that can show
 * the viewer registers it (`holdVisualViewer`), so «Apri» comes here instead of the canvas.
 */
export interface WidgetListQuery {
  search?: string;
  conversationId?: string;
  cwd?: string;
}
export interface WidgetRequest {
  /** The chat that showed it; "" when the opener does not know. */
  conversationId: string;
  /** The item that showed it, when the opener has it (the panel, the summary). */
  itemId?: string;
  /** The page itself, when it is opened by it (the timeline's «Apri»). */
  visual?: VisualRef;
  /** The list ← and → move through; that chat's widgets when absent. */
  list?: WidgetListQuery;
  /** What the opener already holds: shown at once, before the list is read. */
  entries?: WidgetEntry[];
  /** The cursor of what comes after `entries` (the grid's own), or `done` when nothing does.
   * Neither: the viewer reads on from the last of `entries`. */
  next?: string;
  done?: boolean;
  /** The chat whose panel «Apri nel canvas» opens the canvas in: the one in front. */
  owner?: string;
}

/** The open viewer, one for the whole window. */
export const widgetViewer = new Cell<WidgetRequest | null>(null);
export const OPEN_WIDGET_EVENT = "cadrega:open-widget";

export function openWidget(request: WidgetRequest) {
  widgetViewer.set({ ...request, list: request.list ?? (request.conversationId ? { conversationId: request.conversationId } : {}) });
}
export const closeWidget = () => widgetViewer.set(null);

/** Whether an entry of the list is the widget asked for: by its item, else by its page. */
export function isAsked(entry: WidgetEntry, request: Pick<WidgetRequest, "conversationId" | "itemId" | "visual">) {
  if (request.itemId) return entry.itemId === request.itemId && entry.conversationId === request.conversationId;
  const v = request.visual;
  if (!v || (request.conversationId && entry.conversationId !== request.conversationId)) return false;
  return v.kind === "board" ? entry.visual.board === v.board && entry.visual.artifactId === v.artifactId : entry.visual.kind === "widget" && entry.visual.sha256 === v.sha256;
}

/** «Apri» on a page of the timeline: the viewer takes widgets and canvas pages, the canvas the rest. */
export function viewVisual(open: VisualOpen): boolean {
  const { visual } = open;
  if ((visual.kind !== "widget" && visual.kind !== "board") || visual.empty) return false;
  openWidget({ conversationId: open.conversationId ?? "", visual });
  return true;
}

let holders = 0;
/** The viewer registered for «Apri» while a page that shows it is mounted (counted: one page may mount it twice). */
export function holdVisualViewer() {
  if (holders++ === 0) setVisualViewer(viewVisual);
  return () => {
    if (--holders === 0) setVisualViewer(undefined);
  };
}

/** The window event, for an opener that cannot import openWidget: every page that can show
 * the viewer, or hand it to the overlay, listens (counted: one listener a page however many
 * mount it). Only this page's own scripts reach it: a widget's frame has an origin of its own. */
let listeners = 0;
let listener: ((event: Event) => void) | null = null;
export function listenForWidgetRequests() {
  if (listeners++ === 0) {
    listener = (event: Event) => {
      const detail = (event as CustomEvent<Partial<WidgetRequest>>).detail;
      if (typeof detail?.conversationId === "string" && detail.conversationId && typeof detail.itemId === "string" && detail.itemId)
        openWidget({ conversationId: detail.conversationId, itemId: detail.itemId, ...(detail.list ? { list: detail.list } : {}) });
    };
    window.addEventListener(OPEN_WIDGET_EVENT, listener);
  }
  return () => {
    if (--listeners === 0 && listener) {
      window.removeEventListener(OPEN_WIDGET_EVENT, listener);
      listener = null;
    }
  };
}
