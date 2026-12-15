import type { CanvasArtifactDetail } from "../../contracts/src/canvas";

/** A board check observes HTML/image content at an explicit viewport, not the
 * surrounding page, its notes or organizational metadata. */
export function staleCanvasBoards(
  snapshot: CanvasArtifactDetail,
  current: CanvasArtifactDetail | null | undefined,
  ids: string[],
) {
  const source = (a: CanvasArtifactDetail, id: string) =>
    a.assets[id]?.sha256 ?? a.assets[id]?.updatedAt ?? null;
  return ids.filter(
    (id) =>
      !current?.config.boards[id] ||
      source(snapshot, id) !== source(current, id),
  );
}
