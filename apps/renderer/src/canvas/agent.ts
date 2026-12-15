import { mountCanvas, type CanvasBackend } from "./canvasApp.js";
import type { CanvasArtifactDetail } from "@cadrega/contracts";
/** Read-only snapshot: the verification window cannot save or select user tabs. */
(window as any).canvasAgent = async (input: {
  artifact: CanvasArtifactDetail;
  page: string;
  theme: "dark" | "light";
  origin: string;
  assetKey: string;
}) => {
  const a = input.artifact;
  const deny = async () => {
    throw new Error("Verification snapshots are read-only");
  };
  const backend: CanvasBackend = {
    list: async () => [
      {
        id: a.id,
        title: a.config.title,
        pages: a.config.pages.length,
        boards: Object.keys(a.config.boards).length,
        notes: Object.keys(a.config.notes).length,
        pinned: a.pinned,
        origin: a.origin,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        revision: a.revision,
        // The read-only snapshot draws no gallery: no cover to list.
        cover: [],
      },
    ],
    get: async () => a,
    create: deny,
    save: async () => ({ revision: a.revision }),
    duplicate: deny,
    delete: deny,
    putAsset: deny,
    copyAsset: deny,
    subscribe: () => () => {},
    assetURL: (_id, board) =>
      `${input.origin}/canvas/${a.id}/assets/${encodeURIComponent(board)}?key=${input.assetKey}${a.assets[board]?.sha256 ? "&hash=" + a.assets[board]!.sha256 : ""}`,
  };
  const mounted = mountCanvas(document.getElementById("canvas-host")!, {
    backend,
    artifactId: a.id,
    page: input.page,
    theme: input.theme,
  });
  await mounted.api.ready();
  await document.fonts.ready;
  return mounted.api.captureSnapshot();
};
