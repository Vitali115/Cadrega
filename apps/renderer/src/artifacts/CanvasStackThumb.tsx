import { useEffect, useState, type CSSProperties } from "react";
import type { Client } from "@cadrega/client";
import type { CanvasArtifactSummary, CanvasCoverBoard } from "@cadrega/contracts";
import { useT } from "../i18n";
import { Icon } from "../ui";
import { useAssetKey } from "../widgets/widgetData";
import { previewURL, useMadePreviews, warmPreviews } from "./artifactData";


/**
 * A canvas as a tile (Artefatti v3, second round): the deck IS the tile. Up to three of its boards,
 * the front one filling the tile's width, the ones behind set back above it, smaller; no backing
 * panel and no uniform border: each card's hairline fades from its top edge to its bottom, depth
 * from the cards behind and a soft shadow only. Its size is said in the caption («Mostra metadati»),
 * never on the picture. A board whose preview is not on disk yet is a sketch at its proportions with
 * its title, until the preview the tile asked for arrives. One board: a single card with one edge
 * behind it; none: an empty frame. On hover the cards behind rise a little (not with reduced motion).
 */
export function CanvasStackThumb({ client, canvas }: { client: Client; canvas: CanvasArtifactSummary }) {
  const key = useAssetKey(client);
  const made = useMadePreviews(client, canvas.id);
  const cover = canvas.cover ?? [];
  // Only the front needs a capture. The other cards use existing previews
  // or their sketches until the person enters the album.
  const frontId = cover[0]?.id;
  const missing = frontId && !cover[0]?.preview && !made?.has(frontId) ? frontId : undefined;
  useEffect(() => {
    if (!missing) return;
    const timer = setTimeout(() => void warmPreviews(client, canvas.id, [missing], canvas.revision), 150);
    return () => clearTimeout(timer);
  }, [client, canvas.id, canvas.revision, missing]);
  const shown = cover.slice(0, 3);
  const url = (b: CanvasCoverBoard) => previewURL(client, key, canvas.id, made?.get(b.id) ?? b.preview, b.id);
  if (!shown.length)
    return (
      <span className="ar-stack is-empty" data-boards="0">
        <span className="ar-card is-front">
          <span className="ar-empty-canvas">
            <Icon name="codexCanvas" />
          </span>
        </span>
      </span>
    );
  const [front, ...behind] = shown;
  return (
    <span className={`ar-stack ${shown.length === 1 ? "is-single" : ""}`} data-boards={canvas.boards}>
      {shown.length === 1 ? (
        <span className="ar-card is-back is-edge" aria-hidden="true" />
      ) : (
        behind
          .slice()
          .reverse()
          .map((b, i, list) => <CoverCard key={b.id} board={b} url={url(b)} className={`is-back is-back-${list.length - i}`} />)
      )}
      <CoverCard board={front!} url={url(front!)} className="is-front" title />
    </span>
  );
}

function CoverCard({ board, url, className, title }: { board: CanvasCoverBoard; url: string | undefined; className: string; title?: boolean }) {
  // A preview that does not load (its old name, gone while the list is read again): the sketch, until the next one.
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={`ar-card ${className}`} aria-hidden={className.includes("is-back") || undefined}>
      {url && broken !== url ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(url)} /> : <BoardSketch board={board} title={title} />}
    </span>
  );
}

/** A board with no preview yet: a frame at its proportions, its title and size inside. */
export function BoardSketch({ board, title }: { board: Pick<CanvasCoverBoard, "w" | "h" | "title">; title?: boolean }) {
  const t = useT();
  const ratio = board.w > 0 && board.h > 0 ? board.w / board.h : 4 / 3;
  return (
    <span className="ar-sketch">
      <span className="ar-sketch-frame" style={{ aspectRatio: String(ratio), ...(ratio >= 1 ? { width: "78%" } : { height: "78%" }) } as CSSProperties}>
        {title && <span className="ar-sketch-title">{board.title || t("artifacts.kind.board")}</span>}
        {title && (
          <span className="ar-sketch-size">
            {Math.round(board.w)} × {Math.round(board.h)}
          </span>
        )}
      </span>
    </span>
  );
}
