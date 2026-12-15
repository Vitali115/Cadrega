/**
 * The hover preview's size and place (video-card-hover.md §4), apart from the
 * component so it can be tested without a DOM or a worker pool.
 */
import type { FileDiffMetadata } from "@pierre/diffs";
import { CODE_METRICS } from "./pierre";

/** Geometry measured on the 14.22.48 recording, in Cadrega px (§4). */
export const PREVIEW_GEOMETRY = {
  /** The header band, outside the scroller. */
  header: 40.5,
  /** Its bottom rule and the popover's border. */
  rule: 1,
  border: 1,
  /** Header included: 1008 px at 2×. */
  maxHeight: 480,
  /** Between the popover's edge and the row it belongs to. */
  offset: 1.9,
  /** Wider than the card on each side. */
  overhang: 48,
  /** Kept free at the window's edges. */
  margin: 8,
} as const;

/**
 * The height CodeView gives a diff with simple separators and no padding:
 * its rows, a band between hunks, and Git's "no newline" notes. Pierre's own
 * estimate is not exported; this follows computeEstimatedDiffHeights for a
 * partial diff (a patch), which never shows collapsed regions.
 */
export function previewBodyHeight(fileDiff: FileDiffMetadata | null): number {
  if (!fileDiff) return CODE_METRICS.lineHeight;
  let rows = 0;
  for (const hunk of fileDiff.hunks) {
    rows += hunk.unifiedLineCount;
    const last = hunk.hunkContent.at(-1);
    if (!last) continue;
    if (last.type === "context") {
      if ((hunk.noEOFCRAdditions || hunk.noEOFCRDeletions) && last.lines > 0) rows++;
    } else {
      if (last.deletions > 0 && hunk.noEOFCRDeletions) rows++;
      if (last.additions > 0 && hunk.noEOFCRAdditions) rows++;
    }
  }
  return (
    rows * CODE_METRICS.lineHeight +
    Math.max(0, fileDiff.hunks.length - 1) * CODE_METRICS.simpleSeparator
  );
}

/**
 * Where the popover goes: above the row, centred on the card, inside `bounds`
 * (the window, less an open tool panel, across; the window down). Card width
 * plus 48 px a side while that fits; near an edge it narrows around the
 * card's centre instead of sliding off it, so it stays centred on the card
 * and never reaches a tool panel.
 */
export function placePreview(
  card: { left: number; width: number },
  row: { top: number; bottom: number },
  bodyHeight: number,
  bounds: { left: number; right: number; height: number },
) {
  const g = PREVIEW_GEOMETRY;
  const chrome = g.border * 2 + g.header + g.rule;
  const centre = card.left + card.width / 2;
  const half = Math.min(centre - bounds.left, bounds.right - centre) - g.margin;
  const width = Math.max(0, Math.min(card.width + g.overhang * 2, half * 2));
  const left = centre - width / 2;
  const wanted = Math.min(g.maxHeight, chrome + bodyHeight);
  const above = row.top - g.offset - g.margin,
    below = bounds.height - g.margin - (row.bottom + g.offset);
  // Above as Codex does; below only when it does not fit above and fits
  // better there; shorter (scrolling) when neither side has the room.
  const up = wanted <= above || above >= below;
  const height = Math.max(chrome + CODE_METRICS.lineHeight, Math.min(wanted, up ? above : below));
  const top = up ? row.top - g.offset - height : row.bottom + g.offset;
  return { left, top, width, height, side: up ? ("top" as const) : ("bottom" as const) };
}

/**
 * Changed and context lines the preview parses and highlights at most. The
 * popover shows about 17 of them; a whole large file (a lock file of 30 000
 * lines) would take the main thread for hundreds of milliseconds to parse,
 * and a worker's result as large, for rows nobody scrolls to. Revisione shows
 * the rest.
 */
export const PREVIEW_MAX_LINES = 400;

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/**
 * The first `maxLines` rows of a one-file Git patch, still a valid patch: it
 * ends at a hunk boundary when one is near, otherwise inside the hunk, whose
 * header then counts only the rows kept. Only the kept part of the text is
 * scanned, so a huge patch costs no more than a small one. The text itself
 * when it is short enough.
 */
export function slicePatch(text: string, maxLines = PREVIEW_MAX_LINES): { text: string; sliced: boolean } {
  let pos = text.startsWith("@@") ? 0 : text.indexOf("\n@@") + 1;
  if (pos <= 0 && !text.startsWith("@@")) return { text, sliced: false };
  let rows = 0,
    header = -1,
    headerEnd = -1,
    oldRows = 0,
    newRows = 0;
  while (pos < text.length) {
    const end = text.indexOf("\n", pos),
      next = end < 0 ? text.length : end + 1,
      first = text.charCodeAt(pos);
    if (first === 64 /* @ */ && text.startsWith("@@", pos)) {
      // A whole number of hunks already fills the preview: stop before this one.
      if (rows >= maxLines) return { text: text.slice(0, pos), sliced: true };
      header = pos;
      headerEnd = end < 0 ? text.length : end;
      oldRows = newRows = 0;
    } else if (header >= 0 && (first === 32 || first === 43 || first === 45)) {
      if (rows >= maxLines) {
        const match = HUNK_HEADER.exec(text.slice(header, headerEnd));
        if (!match) return { text: text.slice(0, header), sliced: true };
        const counted = `@@ -${match[1]},${oldRows} +${match[2]},${newRows} @@${match[3]}`;
        return { text: text.slice(0, header) + counted + text.slice(headerEnd, pos), sliced: true };
      }
      rows++;
      if (first !== 43) oldRows++;
      if (first !== 45) newRows++;
    }
    pos = next;
  }
  return { text, sliced: false };
}
