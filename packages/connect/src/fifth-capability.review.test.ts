import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { describedQuery, describeRequest, describeResource, readCapability, type CapabilityRoute, type ReadElement } from "../../contracts/src/read-capability";

/**
 * GPT-6.2 Astra's fifth reading of 3835ca12 (review-tests/fifth-capability.controls.test.ts), two
 * controls. The first compiled the shell's signer (crates/core-client/src/capability.rs) with rustc
 * at test time beside the page's over 48 resources; here the same 48 (six routes, both revisions,
 * both bridges, separators, escapes, Unicode) are a file both runtimes read and match
 * (crates/core-client/tests/capability-vectors.json; the Rust side: `the_shared_vectors_of_all_six_routes`):
 * no compiler at test time. Each description also survives its own query, as she checked. The
 * second control as she wrote it, only the import path moved here.
 */
const vectors = JSON.parse(readFileSync("crates/core-client/tests/capability-vectors.json", "utf8")) as Array<{
  secret: string;
  element: ReadElement;
  route: CapabilityRoute;
  params: [string, string][];
  selectors: [string, string][];
  expected: string;
}>;

it("all six resource families: the page signs the 48 shared resources as the shell does, and each description survives its own query", () => {
  expect(vectors).toHaveLength(48);
  for (const v of vectors) {
    const params = Object.fromEntries(v.params);
    const asked = Object.fromEntries(v.selectors);
    const description = describeResource(v.element, v.route, params, { bridge: asked.bridge, hash: asked.hash === "current" ? undefined : asked.hash })!;
    expect(Object.entries(description.selectors)).toEqual(v.selectors);
    expect(readCapability(v.secret, description), JSON.stringify(v)).toBe(v.expected);
    expect(describeRequest(v.element, v.route, params, new URLSearchParams(describedQuery(description)))).toEqual(description);
  }
});

const canvas = "00000000-0000-0000-0000-000000000001",
  sha = "a1".repeat(32);
it("query spelling and order normalize only equivalent selectors; duplicate and empty selectors fail", () => {
  const el = { kind: "board" as const, canvas, board: "A.html" },
    params = { id: canvas, name: "A.html" };
  const desc = (q: string) => describeRequest(el, "canvas.assets", params, new URLSearchParams(q));
  expect(desc("hash=current&%62ridge=0")).toEqual(desc(""));
  expect(desc("bridge=1&hash=" + sha)).toEqual(desc("hash=" + sha + "&bridge=1"));
  expect(desc("bridge=1")).not.toEqual(desc("Bridge=1"));
  for (const q of ["hash=", "bridge=", "hash=" + sha.toUpperCase(), "bridge=1&%62ridge=1", "hash=current&hash=current"]) expect(desc(q)).toBeUndefined();
});
