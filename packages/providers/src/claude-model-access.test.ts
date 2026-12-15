import { afterEach, expect, it, vi } from "vitest";
import type { ModelDescriptor } from "@cadrega/contracts";
import {
  filterClaudeApiModels,
  readClaudeApiModels,
} from "./claude-model-access";

const API_KEY = "sk-ant-test-model-catalog";
const readError = "Could not verify available Claude API models.";
const page = (
  data: object[],
  has_more = false,
  last_id: string | null = null,
) => Response.json({ data, has_more, last_id });
const descriptor = (
  model: string,
  extra: Partial<ModelDescriptor> = {},
): ModelDescriptor => ({
  provider: "claude",
  model,
  label: model,
  description: "",
  efforts: [],
  effort: "",
  fast: false,
  isDefault: false,
  ...extra,
});

afterEach(() => vi.useRealTimers());

it("reads authenticated API pages, retaining active and deprecated model ids only", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      page(
        [
          { id: "claude-opus-5-5", type: "model", lifecycle: "active" },
          { id: "claude-opus-5", type: "model", lifecycle: "retired" },
          { id: "cursor-only", type: "other", lifecycle: "active" },
        ],
        true,
        "cursor-only",
      ),
    )
    .mockResolvedValueOnce(
      page([
        { id: "claude-sonnet-4-6", type: "model", lifecycle: "deprecated" },
        { id: "claude-haiku-4-5-20251001" },
        { id: "future-state", lifecycle: "unavailable" },
      ]),
    );
  expect(await readClaudeApiModels(API_KEY, fetcher)).toEqual(
    new Set([
      "claude-opus-5-5",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ]),
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(String(fetcher.mock.calls[0]![0])).toBe(
    "https://api.anthropic.com/v1/models?limit=100",
  );
  expect(String(fetcher.mock.calls[1]![0])).toBe(
    "https://api.anthropic.com/v1/models?limit=100&after_id=cursor-only",
  );
  expect(fetcher.mock.calls[0]![1]).toMatchObject({
    method: "GET",
    redirect: "error",
    headers: { "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    signal: expect.any(AbortSignal),
  });
});

it("returns a generic error without reading unsuccessful response bodies or exposing fetch errors", async () => {
  const response = new Response(API_KEY, { status: 403 });
  const json = vi.spyOn(response, "json");
  await expect(
    readClaudeApiModels(
      API_KEY,
      vi.fn<typeof fetch>().mockResolvedValue(response),
    ),
  ).rejects.toThrow(readError);
  expect(json).not.toHaveBeenCalled();
  await expect(
    readClaudeApiModels(
      API_KEY,
      vi.fn<typeof fetch>().mockRejectedValue(new Error(API_KEY)),
    ),
  ).rejects.toThrow(readError);
});

it.each([
  { data: [{ id: "valid" }, { id: 12 }], has_more: false, last_id: null },
  { data: [{ id: "valid", lifecycle: 12 }], has_more: false, last_id: null },
  { data: [{ id: "valid" }], has_more: "false", last_id: null },
  { data: [], has_more: true, last_id: "cursor" },
  { data: [{ id: "valid" }], has_more: true, last_id: null },
  { data: [{ id: "valid" }], has_more: true, last_id: "x".repeat(1_025) },
])(
  "rejects malformed or incomplete catalogues without returning partial results (%#)",
  async (body) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(body));
    await expect(readClaudeApiModels(API_KEY, fetcher)).rejects.toThrow(
      readError,
    );
  },
);

it("bounds repeated cursors, page count, and total model count", async () => {
  const repeated = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => page([{ id: "one" }], true, "one"));
  await expect(readClaudeApiModels(API_KEY, repeated)).rejects.toThrow(
    readError,
  );
  expect(repeated).toHaveBeenCalledTimes(2);
  const manyPages = vi
    .fn<typeof fetch>()
    .mockImplementation(async () =>
      page(
        [{ id: `row-${manyPages.mock.calls.length}` }],
        true,
        `cursor-${manyPages.mock.calls.length}`,
      ),
    );
  await expect(readClaudeApiModels(API_KEY, manyPages)).rejects.toThrow(
    readError,
  );
  expect(manyPages).toHaveBeenCalledTimes(10);
  const manyRows = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      page(
        Array.from({ length: 1_000 }, (_, id) => ({ id: `row-${id}` })),
        true,
        "row-999",
      ),
    )
    .mockResolvedValueOnce(page([{ id: "row-1000" }]));
  await expect(readClaudeApiModels(API_KEY, manyRows)).rejects.toThrow(
    readError,
  );
});

it("cancels requests within the overall deadline even if a fetcher ignores the abort signal", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => new Promise(() => {}));
  const pending = expect(readClaudeApiModels(API_KEY, fetcher)).rejects.toThrow(
    readError,
  );
  await vi.advanceTimersByTimeAsync(20_000);
  await pending;
  expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("honors external cancellation and rejects empty credentials without a request", async () => {
  const controller = new AbortController();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => new Promise(() => {}));
  const pending = expect(
    readClaudeApiModels(API_KEY, fetcher, controller.signal),
  ).rejects.toThrow(readError);
  controller.abort();
  await pending;
  expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  const untouched = vi.fn<typeof fetch>();
  await expect(
    readClaudeApiModels(API_KEY, untouched, controller.signal),
  ).rejects.toThrow(readError);
  await expect(readClaudeApiModels(" ", untouched)).rejects.toThrow(readError);
  expect(untouched).not.toHaveBeenCalled();
});

it("matches explicit canonical ids, aliases, dated snapshots, and context suffixes", () => {
  const rows = [
    descriptor("opus", { resolvedModel: "claude-opus-5-5" }),
    descriptor("sonnet", { aliases: ["claude-sonnet-4-6"] }),
    descriptor("claude-haiku-4-5-20251001[1m]"),
    descriptor("unlisted"),
  ];
  const filtered = filterClaudeApiModels(
    rows,
    new Set([
      "claude-opus-5-5-20260921",
      "claude-sonnet-4-6[1m]",
      "claude-haiku-4-5",
      "api-only-model",
    ]),
  );
  expect(filtered).toEqual(rows.slice(0, 3));
  expect(filtered[0]).toBe(rows[0]);
});

it("does not infer model families, generations, arbitrary suffixes, or a replacement default", () => {
  const rows = [
    descriptor("default", { isDefault: true, resolvedModel: "claude-opus-5" }),
    descriptor("opus"),
    descriptor("claude-opus-5-5-latest"),
    descriptor("claude-opus-5-5-2026"),
    descriptor("claude-opus-5-5"),
    descriptor("claude-opus-5-5", { provider: "grok" }),
  ];
  expect(filterClaudeApiModels(rows, new Set(["claude-opus-5-5"]))).toEqual([
    rows[4],
  ]);
  expect(rows[4]!.isDefault).toBe(false);
  expect(filterClaudeApiModels(rows, new Set())).toEqual([]);
});
