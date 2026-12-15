import type { Client } from "@cadrega/client";
import { canvasArtifactSchema } from "@cadrega/contracts";
import type {
  CanvasArtifactDetail,
  CanvasArtifactSummary,
  CanvasPreviewState,
  CanvasUi,
  Push,
} from "@cadrega/contracts";
import type { CanvasBackend } from "./canvasApp";
import { t } from "../i18n";

/**
 * A canvas is data until its schema says it is one (docs/connect.md, «Dove un dato diventa
 * attivo nelle pagine»). The one acceptance for every way a canvas reaches the editor from a
 * core, maybe another Computer's (canvas.get, canvas.create, canvas.duplicate): the artifact's
 * own schema, the one the core writes with, and its sources' list. What fails is not opened and
 * never reaches the editor's cache or its drawing.
 */
function accepted(detail: unknown): CanvasArtifactDetail {
  const unreadable = () => new Error(t("canvas.error.unreadable"));
  if (!detail || typeof detail !== "object" || !canvasArtifactSchema.safeParse(detail).success) throw unreadable();
  const { path, assets } = detail as { path?: unknown; assets?: unknown };
  if (typeof path !== "string" || !assets || typeof assets !== "object" || Array.isArray(assets)) throw unreadable();
  for (const asset of Object.values(assets as Record<string, unknown>)) {
    const { kind, updatedAt } = (asset ?? {}) as { kind?: unknown; updatedAt?: unknown };
    if ((kind !== "html" && kind !== "image") || !Number.isFinite(updatedAt)) throw unreadable();
  }
  return detail as CanvasArtifactDetail;
}

/** The editor's view of the core: RPC for documents, HTTP for board sources. */
export async function createCanvasBackend(
  client: Client,
): Promise<CanvasBackend> {
  const { key } = await client.request<{ key: string | null }>({
    method: "canvas.access",
  });
  const transport = client.transport;
  const assetURL = (id: string, board: string) =>
    transport.canvasAssetURL?.(id, board, key ?? "") ?? "";
  return {
    list: () =>
      client.request<CanvasArtifactSummary[]>({ method: "canvas.list" }),
    get: async (id) => {
      const detail = await client.request<unknown>({ method: "canvas.get", id });
      return detail == null ? null : accepted(detail);
    },
    create: async (input) =>
      accepted(
        await client.request<unknown>({
          method: "canvas.create",
          title: input.title,
          config: input.config as Record<string, unknown> | undefined,
        }),
      ),
    save: (id, input) =>
      client.request<{ revision: number }>({
        method: "canvas.save",
        id,
        config: input.config as Record<string, unknown>,
        ui: input.ui as CanvasUi | undefined,
        pinned: input.pinned,
        baseRevision: input.baseRevision,
      }),
    duplicate: async (id, title) =>
      accepted(
        await client.request<unknown>({
          method: "canvas.duplicate",
          id,
          title,
        }),
      ),
    async delete(id) {
      await client.request({ method: "canvas.delete", id });
    },
    assetURL,
    async putAsset(id, board, data) {
      if (!transport.putCanvasAsset)
        throw new Error(t("canvas.error.sourcesUnavailable"));
      await transport.putCanvasAsset(id, board, data);
    },
    async copyAsset(id, from, to) {
      const response = await fetch(assetURL(id, from));
      if (!response.ok || !transport.putCanvasAsset) return false;
      await transport.putCanvasAsset(id, to, await response.blob());
      return true;
    },
    previews: (id, boards, urgent) =>
      client.request<Record<string, CanvasPreviewState | null>>({
        method: "canvas.previews",
        id,
        boards,
        urgent,
      }),
    previewURL: (id, file, board) =>
      transport.canvasPreviewURL?.(id, file, key ?? "", board) ?? "",
    subscribe(listener) {
      const fn = (push: Push) => {
        if (push.type === "canvas") listener(push);
      };
      client.pushes.add(fn);
      return () => {
        client.pushes.delete(fn);
      };
    },
  };
}
