import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ArtifactReference, CanvasArtifactDetail, CanvasAsset } from "@cadrega/contracts";
import { formatNumber, t, tPlural, useT } from "../i18n";
import { useCell } from "../ui";
import { useKeptState } from "../tabView";
import { Gallery } from "../gallery/Gallery";
import type { GalleryAction, GalleryInfo } from "../gallery/types";
import { useAssetKey } from "../widgets/widgetData";
import { useDetailPage } from "../widgets/useDetailPage";
import { visualGate, type VisualHost } from "../visual/visualGate";
import { openArtifact } from "./openArtifact";
import { albumBoards, canvasList, previewURL, useMadePreviews, useCanvasDetail, warmPreviews, type BoardItem } from "./artifactData";
import { boardActions } from "./artifactActions";
import { artifactPins } from "./pins";
import { BoardSketch } from "./CanvasStackThumb";

const ALL_PAGES = "all";

/** A board as an artifact reference: its canvas, its page and its id. */
export function boardReference(detail: Pick<CanvasArtifactDetail, "id" | "config">, board: BoardItem): ArtifactReference {
  return {
    kind: "canvas",
    id: detail.id,
    title: detail.config.title || t("artifacts.kind.canvas"),
    pages: detail.config.pages.length,
    boards: Object.keys(detail.config.boards).length,
    pageId: board.page,
    boardId: board.board,
    ...(board.data.title ? { boardTitle: board.data.title } : {}),
  };
}

/**
 * A canvas's album (Artefatti v3), in the same gallery as every artifact: its boards at their own
 * proportions, by page (one segment a page when it has several), each its preview or, until there
 * is one, a frame at its size with its title. «←» and Escape go back to every artifact, where the
 * grid was left. «Apri nel canvas» opens the canvas at the page shown; a board opens in the detail,
 * zoomable, and drags out as a pointer to that board.
 */
export function CanvasAlbum({
  client,
  canvasId,
  keep,
  owner,
  onBack,
  onAttach,
  onOpenChat,
}: {
  client: Client;
  canvasId: string;
  keep: string;
  /** The chat whose panel the canvas opens in; none, whatever is in front. */
  owner?: string;
  onBack: () => void;
  onAttach?: (ref: ArtifactReference) => void;
  onOpenChat?: (conversationId: string) => void;
}) {
  const t = useT();
  const detail = useCanvasDetail(client, canvasId);
  const summary = useCell(canvasList(client).list)?.find((c) => c.id === canvasId);
  const key = useAssetKey(client);
  const [page, setPage] = useKeptState(keep, "page", ALL_PAGES, (v): v is string => typeof v === "string");
  const boards = useMemo(() => (detail ? albumBoards(detail) : []), [detail, t]);
  const pages = detail?.config.pages ?? [];
  const activePage = page !== ALL_PAGES && pages.some((p) => p.id === page) ? page : ALL_PAGES;
  const items = useMemo(() => (activePage === ALL_PAGES ? boards : boards.filter((b) => b.page === activePage)), [boards, activePage]);
  const previews = useMadePreviews(client, canvasId);
  const warm = useCallback(
    (visible: readonly BoardItem[]) => {
      if (!detail) return;
      const ids = visible.filter((b) => !b.data.blank && detail.assets[b.board]).map((b) => b.board);
      for (let i = 0; i < ids.length; i += 500) void warmPreviews(client, canvasId, ids.slice(i, i + 500), detail.revision);
    },
    [client, canvasId, detail],
  );
  const title = detail?.config.title || summary?.title || t("artifacts.kind.canvas");
  const openCanvas = useCallback(
    (pageId?: string) => openArtifact(client, { kind: "canvas", id: canvasId, title, ...(pageId ? { pageId } : {}) }, owner),
    [client, canvasId, title, owner],
  );
  const src = useCallback((b: BoardItem) => previewURL(client, key, canvasId, previews?.get(b.board) ?? summary?.cover?.find((c) => c.id === b.board)?.preview, b.board), [client, key, canvasId, previews, summary]);
  const thumb = useCallback((b: BoardItem) => <BoardThumb board={b} src={src(b)} />, [src]);
  const pins = artifactPins(client);
  // ONE list for a board (artifactActions.ts): its right-click menu, the capsule, «⋯».
  const actions = useCallback(
    (b: BoardItem): GalleryAction[] =>
      detail
        ? boardActions(
            { canvasId, pageId: b.page, ref: boardReference(detail, b), title: b.title, ...(src(b) ? { previewSrc: src(b)! } : {}) },
            { client, ...(owner ? { owner } : {}), onOpenChat: onOpenChat ?? (() => {}), ...(onAttach ? { onAttach } : {}), pins, pinned: false, assetKey: key },
          ).map((a) => (a.id === "open" ? { ...a, onSelect: () => openCanvas(b.page) } : a))
        : [],
    [detail, canvasId, src, client, owner, onOpenChat, onAttach, pins, key, openCanvas, t],
  );
  const info = useCallback(
    (b: BoardItem): GalleryInfo => ({
      name: b.title,
      kind: t("artifacts.kind.board"),
      detail: title,
      facts: [`${Math.round(b.width ?? 0)} × ${Math.round(b.height ?? 0)}`],
      rows: [
        { label: t("artifacts.kind.canvas"), value: title },
        ...(pages.length > 1 ? [{ label: t("artifacts.kind.page"), value: b.pageName }] : []),
      ],
    }),
    [title, pages.length, t],
  );
  const detailSpec = useMemo(
    () => ({
      zoom: true,
      heading: (b: BoardItem) => ({ title: b.title }),
      render: (b: BoardItem, { settled }: { settled: boolean }) => (
        <BoardDetail client={client} board={b} asset={detail?.assets[b.board]} src={src(b)} settled={settled} />
      ),
    }),
    [client, detail, src],
  );
  const drag = useCallback((b: BoardItem) => (detail ? { ref: boardReference(detail, b) } : undefined), [detail]);
  const count = (n: number) => tPlural("artifacts.unit.boards", n, { count: formatNumber(n) });
  const gone = detail === undefined;
  return (
    <Gallery<BoardItem>
      label={t("artifacts.album.label", { title })}
      title={title}
      {...(detail
        ? {
            subtitle: t("artifacts.album.subtitle", {
              pages: tPlural("artifacts.unit.pages", pages.length),
              boards: tPlural("artifacts.unit.boards", boards.length),
            }),
          }
        : {})}
      keep={keep}
      items={detail === null ? null : items}
      thumb={thumb}
      onVisible={warm}
      caption={(b) => ({ primary: b.title, secondary: `${pages.length > 1 ? `${b.pageName} · ` : ""}${Math.round(b.width ?? 0)} × ${Math.round(b.height ?? 0)}` })}
      {...(pages.length > 1
        ? {
            segments: {
              label: t("artifacts.album.pagesLabel"),
              // Many pages, or long names: one capsule with a menu whatever the room. Otherwise the row folds by its own measure.
              ...(pages.length > 3 || pages.some((p) => p.name?.length > 10) ? { menuBelow: Infinity } : {}),
              value: activePage,
              onChange: setPage,
              options: [
                { value: ALL_PAGES, label: t("artifacts.album.allPages"), count: boards.length },
                ...pages.map((p, i) => ({ value: p.id, label: p.name || t("artifacts.album.pageFallback", { number: i + 1 }), count: boards.filter((b) => b.page === p.id).length })),
              ],
            },
          }
        : {})}
      actions={actions}
      info={info}
      detail={detailSpec}
      drag={drag}
      onBack={{ label: t("artifacts.album.back"), onSelect: onBack }}
      primaryAction={{ label: t("artifacts.actions.openInCanvas"), icon: "codexWriting", disabled: gone, onSelect: () => openCanvas(activePage !== ALL_PAGES ? activePage : undefined) }}
      empty={
        gone
          ? { icon: "codexCanvas", title: t("artifacts.album.empty.goneTitle"), text: t("artifacts.album.empty.goneText") }
          : { icon: "codexCanvas", title: t("artifacts.album.empty.title"), filtered: t("artifacts.album.empty.filtered"), text: t("artifacts.album.empty.text") }
      }
      narrowed={activePage !== ALL_PAGES}
      count={count}
    />
  );
}

/** The current source of this board, distinct from a chat's immutable snapshot. */
export function BoardDetail({ client, board, asset, src, settled }: {
  client: Client;
  board: BoardItem;
  asset?: CanvasAsset;
  src?: string;
  settled: boolean;
}) {
  const key = useAssetKey(client);
  const html = asset?.kind === "html";
  const granted = useDetailPage(html && !board.data.blank);
  const cover = <BoardThumb board={board} src={src} large />;
  if (!settled || !asset || board.data.blank || !key || (html && !granted)) return cover;
  const url = client.transport.canvasAssetURL?.(board.canvas, board.board, key, html ? { bridge: true } : undefined);
  if (!url) return cover;
  const source = `${url}&v=${asset.sha256 ?? asset.updatedAt}`;
  if (html) return <LiveBoard key={`${source}:${board.data.w}x${board.data.h}`} board={board} source={source} src={src} />;
  return <BoardImage key={source} board={board} source={source} src={src} />;
}

type BoardSource = { board: BoardItem; source: string; src?: string };

function BoardImage({ board, source, src }: BoardSource) {
  const [ready, setReady] = useState(false);
  return (
    <div className="ar-original">
      {!ready && <BoardThumb board={board} src={src} large />}
      <img src={source} alt={board.title} hidden={!ready} onLoad={() => setReady(true)} draggable={false} />
    </div>
  );
}

/** Mount exactly one sandboxed page. A late thumbnail must never restart it. */
function LiveBoard({ board, source, src }: BoardSource) {
  const frame = useRef<HTMLDivElement>(null);
  const { w, h } = board.data;
  useLayoutEffect(() => {
    const host: VisualHost = {
      element: frame.current!, src: source, width: w, height: h,
      fixedViewport: true, title: board.title, still: !!src,
    };
    visualGate.add(host);
    visualGate.wake(host);
    return () => visualGate.remove(host);
  }, [source, w, h, board.title]);
  return (
    <div className="visual-frame ar-board-live" ref={frame}>
      {src
        ? <picture><img className="visual-still" src={src} alt={board.title} draggable={false} /></picture>
        : <div className="visual-placeholder" role="status">{board.title}</div>}
    </div>
  );
}

/** A board's picture: its preview, or a frame at its proportions with its title and size. */
function BoardThumb({ board, src, large }: { board: BoardItem; src: string | undefined; large?: boolean }) {
  if (src) return <img className="ar-board-img" src={src} alt={large ? board.title : ""} loading={large ? undefined : "lazy"} decoding="async" draggable={false} />;
  return (
    <span className={`ar-board-frame ${large ? "is-large" : ""}`}>
      <BoardSketch board={{ w: board.width ?? 0, h: board.height ?? 0, title: board.title }} title />
    </span>
  );
}
