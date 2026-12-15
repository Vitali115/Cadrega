import type { Client } from "@cadrega/client";
import type { ArtifactReference, CanvasArtifactSummary, SpazioPageSummary, WidgetEntry } from "@cadrega/contracts";
import type { GalleryAction } from "../gallery/types";
import { artifactsHere } from "../artifactDrag";
import { clipWords } from "../artifactReferences";
import { t } from "../i18n";
import { spazioStore } from "../spazio/store";
import { mediaActions } from "../media/mediaActions";
import { widgetActions } from "../widgets/WidgetsTab";
import { openArtifact } from "./openArtifact";
import { pinnable, type ArtifactPins } from "./pins";
export { entryOfReference } from "./artifactData";

/**
 * What can be done with an artifact (Artefatti v3, second round): ONE list per kind, the same in the
 * tile's right-click menu, the toolbar's capsule (its `primary` ones) and its «⋯»; in a sensible
 * order, in groups a hairline apart (`group`). Only what really works: each road is the app's own
 * (the canvas app's duplicate and its delete with the canvas app's words, Spazio's «Elimina» to the
 * Cestino and its Markdown, the Media tab's «Scarica»), and what this page cannot do is not offered
 * (no pin nor attach from a page serving another Computer).
 */

/** A question to confirm before a road that cannot be undone. */
export interface ConfirmAsk {
  title: string;
  body: string;
  action: string;
  onConfirm: () => Promise<void> | void;
}
export interface ArtifactActionContext {
  client: Client;
  /** The chat whose panel a canvas or a page opens in; none, whatever is in front. */
  owner?: string;
  onOpenChat: (conversationId: string) => void;
  /** «Allega alla chat», where a composer shares the page. */
  onAttach?: (ref: ArtifactReference) => void;
  pins: ArtifactPins;
  /** Whether it is pinned now. */
  pinned: boolean;
  /** A canvas's album (Artefatti), where there is one. */
  onExplore?: (canvasId: string) => void;
  /** The confirmation a road asks for; absent, that road is not offered. */
  ask?: (question: ConfirmAsk) => void;
  /** The asset key the pictures are read with (useAssetKey). */
  assetKey?: string | null;
}

const OPEN = "open",
  KEEP = "keep",
  CHAT = "chat",
  FILE = "file",
  DANGER = "danger";

function pinAction(ref: ArtifactReference, ctx: ArtifactActionContext): GalleryAction[] {
  if (!pinnable(ref) || !artifactsHere()) return [];
  return [
    ctx.pinned
      ? { id: "unpin", label: t("artifacts.actions.unpin"), icon: "pin", group: KEEP, onSelect: () => void ctx.pins.pin(ref, false) }
      : { id: "pin", label: t("artifacts.actions.pin"), icon: "pin", group: KEEP, onSelect: () => void ctx.pins.pin(ref, true) },
  ];
}
const attachAction = (ref: ArtifactReference, ctx: ArtifactActionContext, label = t("artifacts.actions.attachToChat")): GalleryAction[] =>
  ctx.onAttach && artifactsHere() ? [{ id: "attach", label, icon: "link", group: CHAT, onSelect: () => ctx.onAttach!(ref) }] : [];
const chatAction = (conversationId: string | undefined, ctx: ArtifactActionContext): GalleryAction[] =>
  conversationId ? [{ id: "chat", label: t("artifacts.actions.goToChat"), icon: "chatBubble", primary: true, group: CHAT, onSelect: () => ctx.onOpenChat(conversationId) }] : [];

/** A file name from a title: what the save panel proposes. */
export const fileName = (title: string, extension: string) => `${(clipWords(title, 120).trim() || t("artifacts.untitled.page")).replace(/[\\/:*?"<>|]+/g, "-")}.${extension}`;

/**
 * Saves a file of the core's as `name`, as the Media tab's «Scarica» does in a page: a link with
 * `download`, clicked (the desktop app saves it). Nothing to save, nothing done but saying so.
 */
export function downloadLink(client: Client, url: string | undefined, name: string) {
  if (!url) return client.error.set(t("artifacts.actions.fileUnavailable"));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

/**
 * The core's export of an artifact (`/canvas/<id>/export.zip`, `/spazio/<id>/export.md`), saved as
 * `downloadLink` saves it once the core said yes. A refusal comes before the export's first byte,
 * as an answer with its words (a canvas too big to export: 413 with `{ error }`), which a link
 * saved by `download` cannot show: the person would get a broken download and no reason. So the
 * export is asked first and let go at its headers (what the core does before them is reading the
 * canvas and the size of each source; the route takes no HEAD), its words shown when it refuses,
 * and only then saved.
 */
export async function exportDownload(client: Client, url: string | undefined, name: string) {
  if (!url) return client.error.set(t("artifacts.actions.fileUnavailable"));
  const stop = new AbortController();
  try {
    const answer = await fetch(url, { signal: stop.signal, cache: "no-store" });
    if (!answer.ok) {
      const said = await answer
        .json()
        .then((body: unknown) => (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : null))
        .catch(() => null);
      return client.error.set(said || t("artifacts.actions.exportFailedStatus", { status: answer.status }));
    }
  } catch {
    return client.error.set(t("artifacts.actions.exportFailedNoCore"));
  } finally {
    stop.abort();
  }
  downloadLink(client, url, name);
}

export function canvasActions(canvas: CanvasArtifactSummary, ref: ArtifactReference, ctx: ArtifactActionContext): GalleryAction[] {
  const { client } = ctx;
  return [
    { id: "open", label: t("artifacts.actions.openInCanvas"), icon: "codexWriting", primary: true, group: OPEN, onSelect: () => void openArtifact(client, ref, ctx.owner) },
    ...(ctx.onExplore ? [{ id: "explore", label: t("artifacts.actions.explore"), icon: "layers", group: OPEN, onSelect: () => ctx.onExplore!(canvas.id) }] : []),
    ...pinAction(ref, ctx),
    ...attachAction(ref, ctx),
    ...chatAction(canvas.conversationId, ctx),
    ...(artifactsHere()
      ? [
          {
            id: "duplicate",
            label: t("artifacts.actions.duplicate"),
            icon: "cxDuplicate",
            group: FILE,
            onSelect: () => void client.request({ method: "canvas.duplicate", id: canvas.id }).catch((error) => client.error.set(String(error))),
          },
        ]
      : []),
    // The core's zip of the canvas (`/canvas/<id>/export.zip`, read with the page's token): this Mac's own.
    ...(artifactsHere() && client.transport.canvasExportURL
      ? [{ id: "zip", label: t("artifacts.actions.exportZip"), icon: "download", group: FILE, onSelect: () => void exportDownload(client, client.transport.canvasExportURL?.(canvas.id), fileName(canvas.title, "zip")) }]
      : []),
    // The canvas app's own delete, with its words (canvasApp.js `deleteArtifact`): never a silent one.
    ...(ctx.ask && artifactsHere()
      ? [
          {
            id: "delete",
            label: t("common.delete"),
            icon: "trash",
            group: DANGER,
            onSelect: () =>
              ctx.ask!({
                title: t("artifacts.actions.deleteCanvasTitle"),
                body: t("artifacts.actions.deleteCanvasBody", { title: canvas.title || t("artifacts.kind.canvas") }),
                action: t("common.delete"),
                onConfirm: async () => {
                  await client.request({ method: "canvas.delete", id: canvas.id });
                },
              }),
          },
        ]
      : []),
  ];
}

export function pageActions(page: SpazioPageSummary, ref: ArtifactReference, ctx: ArtifactActionContext): GalleryAction[] {
  const { client } = ctx;
  return [
    { id: "open", label: t("artifacts.actions.openPage"), icon: "codexPage", primary: true, group: OPEN, onSelect: () => void openArtifact(client, ref, ctx.owner) },
    ...pinAction(ref, ctx),
    ...attachAction(ref, ctx),
    ...chatAction(page.conversationId, ctx),
    // The core's Markdown of the page (`/spazio/<id>/export.md`): one road, the native shell's too. This Mac's own.
    ...(artifactsHere() && client.transport.pageExportURL
      ? [{ id: "markdown", label: t("artifacts.actions.downloadMarkdown"), icon: "download", group: FILE, onSelect: () => void exportDownload(client, client.transport.pageExportURL?.(page.id), fileName(page.title, "md")) }]
      : []),
    // Spazio's own «Elimina»: to the Cestino, where it can be restored (PageTab.tsx).
    ...(artifactsHere() ? [{ id: "trash", label: t("common.delete"), icon: "trash", group: DANGER, onSelect: () => void spazioStore(client).trash(page.id).catch((error) => client.error.set(String(error))) }] : []),
  ];
}

/** Save the version shown in the message, without the viewer bridge. A canvas_show board
 * lives in its canvas's sources, even when it appears in the widget gallery. */
export function widgetHtmlURL(client: Client, visual: WidgetEntry["visual"], key: string | null | undefined) {
  if (!key) return undefined;
  if (visual.kind === "board") {
    if (!visual.artifactId || !visual.board) return undefined;
    return client.transport.canvasAssetURL?.(visual.artifactId, visual.board, key, { hash: visual.sha256 });
  }
  return client.transport.widgetURL?.(`${visual.sha256}.html`, key);
}

export function widgetItemActions(entry: WidgetEntry, ref: ArtifactReference, ctx: ArtifactActionContext): GalleryAction[] {
  const { client } = ctx;
  return [
    ...widgetActions(entry, { client, ...(ctx.owner ? { owner: ctx.owner } : {}), onOpenChat: ctx.onOpenChat }).map((a) => ({ ...a, group: a.id === "chat" ? CHAT : OPEN })),
    ...pinAction(ref, ctx),
    ...attachAction(ref, ctx),
    { id: "html", label: t("artifacts.actions.downloadHtml"), icon: "download", group: FILE, onSelect: () => downloadLink(client, widgetHtmlURL(client, entry.visual, ctx.assetKey), fileName(entry.visual.title || t("artifacts.kind.widget"), "html")) },
  ].sort((a, b) => GROUPS.indexOf(a.group ?? OPEN) - GROUPS.indexOf(b.group ?? OPEN));
}
const GROUPS = [OPEN, KEEP, CHAT, FILE, DANGER];
/** A media's own chat, after its file. */
const GO = "go";

export function mediaItemActions(media: { id: string; name: string; type?: string; conversationId?: string }, ref: ArtifactReference, ctx: ArtifactActionContext & { showInChat?: () => void }): GalleryAction[] {
  const { client } = ctx;
  const file = { id: media.id, name: media.name, size: 0, type: media.type ?? "" };
  // Pin, attach, the file, then its chat (the capsule keeps «Scarica» before «Mostra nella chat», as the Media tab had them).
  return [
    ...pinAction(ref, ctx),
    ...attachAction(ref, ctx),
    { id: "download", label: t("artifacts.actions.download"), icon: "download", primary: true, group: FILE, onSelect: () => void mediaActions.download(client, file) },
    { id: "path", label: t("artifacts.actions.copyPath"), icon: "copy", group: FILE, onSelect: () => void mediaActions.copyPath(client, file) },
    ...(ctx.showInChat
      ? [{ id: "chat", label: t("artifacts.actions.showInChat"), icon: "chatBubble", primary: true, group: GO, onSelect: ctx.showInChat }]
      : chatAction(media.conversationId, ctx).map((a) => ({ ...a, group: GO }))),
  ];
}

/** A board's preview as a file, when it has one. */
export function boardActions(input: { canvasId: string; pageId: string; ref: ArtifactReference; title: string; previewSrc?: string }, ctx: ArtifactActionContext): GalleryAction[] {
  const { client } = ctx;
  return [
    {
      id: "open",
      label: t("artifacts.actions.openInCanvas"),
      icon: "codexWriting",
      primary: true,
      group: OPEN,
      onSelect: () => void openArtifact(client, { kind: "canvas", id: input.canvasId, title: input.title, pageId: input.pageId }, ctx.owner),
    },
    ...attachAction(input.ref, ctx, t("artifacts.actions.attachBoardToChat")),
    ...(input.previewSrc ? [{ id: "image", label: t("artifacts.actions.downloadImage"), icon: "download", group: FILE, onSelect: () => downloadLink(client, input.previewSrc, fileName(input.title, imageExtension(input.previewSrc!))) }] : []),
  ];
}
const imageExtension = (src: string) => (/\.(png|jpe?g|webp)(\?|$)/i.exec(src.split("?")[0]! + "?")?.[1]?.toLowerCase().replace("jpeg", "jpg") ?? "jpg");
