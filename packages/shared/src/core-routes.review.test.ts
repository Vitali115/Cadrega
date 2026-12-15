import { it, expect } from "vitest";
import { CORE_ROUTES } from "./core-routes";

// GPT-6.2 Astra's A2 (review-tests/app-boundaries.test.ts, review of 9831d712), as written: a
// window on another Mac sends a file's bytes; importing a file by its path on the core's Mac is
// this Mac's own (docs/connect.md, «Chi chiede: questo Mac o un altro Mac»).
it("A2 the remote registry excludes a local path-based attachment import", () => {
  expect(CORE_ROUTES.find(r => r.id === "attachments.import")?.remote).toBe(false);
});
