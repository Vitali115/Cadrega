import { useCallback, useRef, useState, type CSSProperties } from "react";
import type { Client } from "@cadrega/client";
import { PAGE_THUMB_SIZE, type ArtifactReference } from "@cadrega/contracts";
import { useT } from "./i18n";
import { Icon } from "./ui";
import { artifactGlyph, artifactKindLabel, artifactReferenceKey, artifactTitle } from "./artifactReferences";
import { artifactThumbs, thumbSrc, useArtifactThumb, useInView, usePageAppearance, type ArtifactThumb } from "./artifacts/thumbs";
import { useAssetKey } from "./widgets/widgetData";
import "./artifact-tile.css";

export type ArtifactTilePlace = "composer" | "queue" | "message";

/** A tile's proportions: wide boards and tall pages alike, never a sliver. */
export const TILE_ASPECT_MIN = 0.55;
export const TILE_ASPECT_MAX = 2.2;
/** Before its thumb says otherwise, the core's own fallbacks: a page's sheet, a canvas's or board's 800×600, a widget at 16:10, a picture's square. */
export function defaultAspect(ref: ArtifactReference) {
  if (ref.kind === "page") return PAGE_THUMB_SIZE.w / PAGE_THUMB_SIZE.h;
  if (ref.kind === "media") return 1;
  if (ref.kind === "widget") return 16 / 10;
  return 800 / 600;
}
/**
 * The tile's proportions, clamped: the thumb's size; for a media the loaded picture's own (`natural`),
 * since the core answers 512×512 for a picture whose size it does not know.
 */
export function tileAspect(ref: ArtifactReference, thumb: Pick<ArtifactThumb, "w" | "h"> | null | undefined, natural?: { w: number; h: number } | null) {
  const size = ref.kind === "media" && natural && natural.w > 0 && natural.h > 0 ? natural : thumb;
  const ratio = size && size.w > 0 && size.h > 0 ? size.w / size.h : defaultAspect(ref);
  return Math.min(TILE_ASPECT_MAX, Math.max(TILE_ASPECT_MIN, ratio));
}

/** The pictures the window's image viewer shows (Attachments.tsx, the core's `image`). */
const IMAGE_TYPE = /^image\/(png|jpeg|gif|webp)$/;
/**
 * A media's picture: the core's when its thumb says the file is an image the UI can show (`image`:
 * png, jpeg, gif, webp); a video or another file has none, its tile draws its frame. When nothing
 * could be asked (a page serving another Computer, or the asks are over) the reference's own type
 * decides, as an attachment's does; while it is being asked, nothing yet.
 */
export function mediaPicture(ref: Extract<ArtifactReference, { kind: "media" }>, thumb: ArtifactThumb | null | undefined) {
  if (thumb) return thumb.image ? thumb.url : undefined;
  return thumb === null && ref.mimeType && IMAGE_TYPE.test(ref.mimeType) ? `/attachments/${ref.id}` : undefined;
}
/** Whether a tile opens what it points to: a media only when the core says it is an image (its viewer shows nothing else). */
export const tileOpens = (ref: ArtifactReference, thumb: ArtifactThumb | null | undefined) => ref.kind !== "media" || thumb?.image === true;

/**
 * An artifact attached to a message (Artefatti v3, second round), drawn with the shape of the thing,
 * beside the image attachments and at their height: its own proportions, its real picture (a deck
 * of its boards for a whole canvas, a sheet with its title for a page), a neutral frame with its
 * title while its picture is being made or when it has none, and its kind's glyph in a corner, so
 * it never reads as a plain image. The title on hover; in a draft a × takes it off; on a sent
 * message a click opens it (a media only when it is an image the viewer shows); beside another
 * Computer's queued row it stays, read-only (`kept`).
 */
export function ArtifactTile({
  client,
  artifact,
  place,
  onRemove,
  onOpen,
  kept,
}: {
  client: Client;
  artifact: ArtifactReference;
  place: ArtifactTilePlace;
  onRemove?: (ref: ArtifactReference) => void;
  onOpen?: (ref: ArtifactReference) => void;
  kept?: boolean;
}) {
  const t = useT();
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const inView = useInView(element);
  const thumb = useArtifactThumb(client, artifact, inView);
  const key = useAssetKey(client);
  const appearance = usePageAppearance();
  // A picture that does not load (an old preview's name, gone): the tile draws its frame and asks the core once more.
  const reasked = useRef(false);
  const onBroken = useCallback(() => {
    if (reasked.current) return;
    reasked.current = true;
    artifactThumbs(client).forget(artifact, appearance);
  }, [client, artifact, appearance]);
  const kind = artifactKindLabel(artifact),
    title = artifactTitle(artifact),
    label = t("artifacts.tile.label", { kind, title }),
    tip = kept ? t("artifacts.tile.keptTip", { kind, title }) : label;
  const style = { aspectRatio: String(tileAspect(artifact, thumb, natural)) } as CSSProperties;
  const marks = {
    "data-artifact-chip": artifactReferenceKey(artifact),
    "data-artifact-kind": artifact.kind,
    "data-chip-place": place,
    ...(kept ? { "data-artifact-kept": "" } : {}),
    ...(thumb?.pending || thumb === undefined ? { "data-pending": "" } : {}),
  };
  const face = (
    <>
      <TileFace client={client} assetKey={key} artifact={artifact} thumb={thumb} title={title} onBroken={onBroken} onNatural={artifact.kind === "media" ? setNatural : undefined} />
      <span className="artifact-tile-badge" aria-hidden="true">
        <Icon name={artifactGlyph(artifact)} />
      </span>
    </>
  );
  if (onOpen && !kept && !onRemove && tileOpens(artifact, thumb))
    return (
      <div className="attachment-card artifact-card" ref={setElement}>
        <button
          type="button"
          className={`artifact-tile is-${artifact.kind}`}
          style={style}
          title={tip}
          aria-label={t("artifacts.tile.openAria", { kind: kind.toLowerCase(), title })}
          {...marks}
          onClick={(event) => {
            // The message around it opens its editor on a click.
            event.stopPropagation();
            onOpen(artifact);
          }}
        >
          {face}
        </button>
      </div>
    );
  return (
    <div className="attachment-card artifact-card" ref={setElement}>
      <span className={`artifact-tile is-${artifact.kind}`} style={style} title={tip} role="img" aria-label={label} {...marks}>
        {face}
      </span>
      {onRemove && !kept && (
        <button type="button" className="attachment-remove" aria-label={t("artifacts.tile.removeAria", { kind: kind.toLowerCase(), title })} onMouseDown={(event) => event.preventDefault()} onClick={() => onRemove(artifact)}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

/** The tile's picture: a deck, a sheet, a picture, or a frame with the title. */
function TileFace({
  client,
  assetKey,
  artifact,
  thumb,
  title,
  onBroken,
  onNatural,
}: {
  client: Client;
  assetKey: string | null;
  artifact: ArtifactReference;
  thumb: ArtifactThumb | null | undefined;
  title: string;
  /** A picture did not load: the frame is drawn, and the core asked once more. */
  onBroken?: () => void;
  /** A media's picture loaded: its own size, the tile's shape. */
  onNatural?: (size: { w: number; h: number }) => void;
}) {
  // What did not load, by its address: another picture (the thumb asked again) draws again.
  const [broken, setBroken] = useState<string | null>(null);
  const fail = (what: string) => {
    setBroken(what);
    onBroken?.();
  };
  if (artifact.kind === "page")
    return (
      <span className="artifact-tile-sheet">
        <span className="artifact-tile-sheet-title">{title}</span>
        <span className="artifact-tile-sheet-lines" aria-hidden="true" />
      </span>
    );
  const stack = artifact.kind === "canvas" && !artifact.boardId ? (thumb?.stack ?? []).map((p) => thumbSrc(client, assetKey, artifact, p.url)).filter((s): s is string => !!s) : [];
  const deck = stack.join("\n");
  if (stack.length && broken !== deck)
    return (
      <span className={`artifact-tile-deck is-${Math.min(3, stack.length)}`}>
        {stack
          .slice(0, 3)
          .reverse()
          .map((src, i, all) => (
            <span key={src} className={`artifact-tile-card is-${all.length - 1 - i}`}>
              <img src={src} alt="" draggable={false} decoding="async" onError={() => fail(deck)} />
            </span>
          ))}
      </span>
    );
  const found = thumbSrc(client, assetKey, artifact, artifact.kind === "media" ? mediaPicture(artifact, thumb) : thumb?.url);
  const src = found && broken !== found ? found : undefined;
  if (src)
    return (
      <img
        className="artifact-tile-img"
        src={src}
        alt=""
        draggable={false}
        decoding="async"
        onError={() => fail(src)}
        onLoad={(event) => {
          const img = event.currentTarget;
          if (img.naturalWidth && img.naturalHeight) onNatural?.({ w: img.naturalWidth, h: img.naturalHeight });
        }}
      />
    );
  return (
    <span className="artifact-tile-sketch">
      <span className="artifact-tile-sketch-title">{title}</span>
    </span>
  );
}
