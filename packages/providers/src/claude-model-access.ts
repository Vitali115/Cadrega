import { z } from "zod";
import type { ModelDescriptor } from "@cadrega/contracts";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_MODELS = 1_000;
const TIMEOUT_MS = 20_000;
const READ_ERROR = "Could not verify available Claude API models.";
const modelPage = z.object({
  data: z
    .array(
      z.object({
        id: z.string().min(1).max(1_024),
        type: z.string().optional(),
        lifecycle: z.string().optional(),
      }),
    )
    .max(MAX_MODELS),
  has_more: z.boolean(),
  last_id: z.string().min(1).max(1_024).nullable(),
});

/**
 * Read this key's API catalogue without starting an inference request. The
 * default API list includes active and deprecated models, but excludes retired
 * models: https://platform.claude.com/docs/en/api/models/list.
 * A failed or incomplete read must never become a successful partial catalogue.
 */
export async function readClaudeApiModels(
  apiKey: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Set<string>> {
  if (!apiKey.trim() || signal?.aborted) throw new Error(READ_ERROR);
  const controller = new AbortController();
  let cancel!: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    cancel = () => {
      controller.abort();
      reject(new Error(READ_ERROR));
    };
  });
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, TIMEOUT_MS);
  try {
    return await Promise.race([
      (async () => {
        const available = new Set<string>();
        const cursors = new Set<string>();
        let after: string | undefined;
        let count = 0;
        for (let page = 0; page < MAX_PAGES; page++) {
          controller.signal.throwIfAborted();
          const url = new URL("https://api.anthropic.com/v1/models");
          url.searchParams.set("limit", String(PAGE_SIZE));
          if (after) url.searchParams.set("after_id", after);
          const response = await fetcher(url, {
            method: "GET",
            headers: {
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
            },
            signal: controller.signal,
            redirect: "error",
          });
          if (!response.ok) throw new Error(READ_ERROR);
          const parsed = modelPage.parse(await response.json());
          count += parsed.data.length;
          if (count > MAX_MODELS) throw new Error(READ_ERROR);
          for (const model of parsed.data) {
            if (model.type !== undefined && model.type !== "model") continue;
            if (
              model.lifecycle !== undefined &&
              !["active", "deprecated"].includes(model.lifecycle)
            )
              continue;
            available.add(model.id);
          }
          if (!parsed.has_more) return available;
          if (
            !parsed.data.length ||
            !parsed.last_id ||
            cursors.has(parsed.last_id)
          )
            throw new Error(READ_ERROR);
          cursors.add(parsed.last_id);
          after = parsed.last_id;
        }
        throw new Error(READ_ERROR);
      })(),
      cancellation,
    ]);
  } catch {
    // Fetch and validation errors can contain the request key or a response
    // body. Only this public, credential-free error crosses the boundary.
    throw new Error(READ_ERROR);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.abort();
  }
}

function canonicalModel(id: string): string {
  return id.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
}

/** Intersect native SDK models with proven API access; never add an API row. */
export function filterClaudeApiModels(
  models: ModelDescriptor[],
  available: Set<string>,
): ModelDescriptor[] {
  const allowed = new Set([...available].map(canonicalModel));
  return models.filter(
    (model) =>
      model.provider === "claude" &&
      [model.resolvedModel, ...(model.aliases ?? []), model.model].some(
        (id) => id !== undefined && allowed.has(canonicalModel(id)),
      ),
  );
}
