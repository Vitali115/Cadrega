import { expect, it, vi } from "vitest";
import { httpTransport } from "@cadrega/client";
import { buildBotCreatePayload, loadVisitAttempt, runBotCreateAttempt } from "./botCreateAttempt";

const computer = "M".repeat(43);
const computerName = "Mac mini";
const visit = 42;
const payload = buildBotCreatePayload({
  createId: "11111111-2222-4333-8444-555555555555",
  name: "Ada",
  description: "Read summaries",
  shape: "star",
  color: "cyan",
  selection: { provider: "codex", model: "synthetic", effort: "medium", fast: false },
});

it("a retry that never reached the owner preserves the first unresolved create and its stored payload", async () => {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
  const request = vi.fn()
    .mockRejectedValueOnce(Object.assign(new Error("answer lost after commit"), { status: 502 }))
    .mockRejectedValueOnce(Object.assign(new Error("retry never sent"), { status: 503 }));
  const options = { request, computer, computerName, remote: true, visit, storage };
  const first = await runBotCreateAttempt({ ...options, payload });
  expect(first.state).toBe("unknown");
  const retry = await runBotCreateAttempt({ ...options, payload: first.pending! });

  expect(request.mock.calls).toEqual([[payload], [payload]]);
  expect({
    state: retry.state,
    pending: retry.pending,
    reloaded: loadVisitAttempt(visit, computer, computerName, storage)?.pending,
  }).toEqual({ state: "unknown", pending: payload, reloaded: payload });
});

it.each([502, 504])("HTTP %i remains an ambiguous create when the response body cannot be decoded", async (status) => {
  vi.stubGlobal("location", { hash: "" });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status })));
  try {
    const transport = httpTransport();
    const outcome = await runBotCreateAttempt({
      request: (command) => transport.request<{ id: string }>(command),
      payload, computer, computerName, remote: true, visit, storage: null,
    });
    expect(outcome.state).toBe("unknown");
  } finally {
    vi.unstubAllGlobals();
  }
});
