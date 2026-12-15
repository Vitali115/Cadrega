import { expect, it } from "vitest";
import fixtures from "./fixtures/peer.json";
import { chatAddressSchema, peerAnswerSchema, peerCallSchema, peerCatalogSchema, peerDefaultSelectionSchema, peerPushSchema, peerReachSchema } from "./index";

/** Delivery 4: the road's envelope, refusals, pushes, reach and peer.catalog (peer.ts) against their fixtures. */
it("a call's envelope is exact: a field more, a verb that is not peer.*, no id: refused", () => {
  expect(peerCallSchema.safeParse(fixtures.call).success).toBe(true);
  for (const [name, call] of Object.entries(fixtures.refused)) expect(peerCallSchema.safeParse(call).success, name).toBe(false);
});
it("answers, refusals, pushes, reach, an address and the catalog", () => {
  for (const answer of Object.values(fixtures.answers)) peerAnswerSchema.parse(answer);
  peerPushSchema.parse(fixtures.push);
  peerPushSchema.parse(fixtures.pushAfterDrops);
  peerReachSchema.parse(fixtures.reach);
  chatAddressSchema.parse(fixtures.address);
  expect(chatAddressSchema.safeParse({ ...fixtures.address, computerPin: "Mac mini" }).success).toBe(false);
  peerCatalogSchema.parse(fixtures.catalog);
  expect(peerCatalogSchema.safeParse({ ...fixtures.catalog, extra: 1 }).success).toBe(false);
  // A verb's own reason: a short lowercase word; its detail: an object within its bound.
  const own = fixtures.answers.verbsOwn;
  expect(peerAnswerSchema.safeParse({ ...own, refusal: { ...own.refusal, reason: "Selection!" } }).success).toBe(false);
  expect(peerAnswerSchema.safeParse({ ...own, refusal: { ...own.refusal, detail: { x: "y".repeat(40_000) } } }).success).toBe(false);
  expect(peerAnswerSchema.safeParse({ ...own, refusal: { ...own.refusal, detail: ["a"] } }).success).toBe(false);
});

it("the saved default has ONE representation each: no model named, the key absent; no effort named, null; never an empty string", () => {
  expect(peerDefaultSelectionSchema.safeParse({ provider: "demo", effort: null }).success).toBe(true);
  expect(peerDefaultSelectionSchema.safeParse({ provider: "codex", model: "gpt-6.2-sol", effort: "high" }).success).toBe(true);
  expect(peerDefaultSelectionSchema.safeParse({ provider: "demo", model: "", effort: null }).success).toBe(false);
  expect(peerDefaultSelectionSchema.safeParse({ provider: "demo", effort: "" }).success).toBe(false);
  expect(peerDefaultSelectionSchema.safeParse({ provider: "demo" }).success).toBe(false);
});
