import { expect, it } from "vitest";
import { servedPairings } from "./broker";
import { MAX_COMPUTERS, fromBrokerSchema, parseLine } from "./control-protocol";

/**
 * The broker serves at most MAX_COMPUTERS Computers, the earliest paired, so the `computers` frame is
 * never one the shell's schema refuses whole (broker-seguito's last open point).
 */
const pin = (n: number) => `${"A".repeat(40)}${String(n).padStart(3, "0")}`;
const found = (count: number) => new Map(Array.from({ length: count }, (_, n) => [pin(n), { incarnation: `1:${n}:${1_000 + ((n * 37) % count)}` }]));

it("up to the bound, every pairing is served", () => {
  expect(servedPairings(found(MAX_COMPUTERS))).toMatchObject({ left: 0 });
  expect(servedPairings(found(MAX_COMPUTERS)).served.size).toBe(MAX_COMPUTERS);
});

it("past it, the earliest paired by their file's birth, the same at every reading", () => {
  const all = found(MAX_COMPUTERS + 6);
  const { served, left } = servedPairings(all);
  expect(left).toBe(6);
  expect(served.size).toBe(MAX_COMPUTERS);
  const births = [...all.values()].map((v) => BigInt(v.incarnation.split(":")[2]!)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cut = births[MAX_COMPUTERS - 1]!;
  for (const v of served.values()) expect(BigInt(v.incarnation.split(":")[2]!) <= cut).toBe(true);
  expect([...servedPairings(new Map([...all].reverse())).served.keys()].sort()).toEqual([...served.keys()].sort());
});

it("the frame of the served list is one the shell reads, and one past the bound is not", () => {
  const status = { reach: { state: "unknown" }, access: { state: "unknown" }, version: { state: "unknown", here: "x" } };
  const entry = (n: number) => ({ computer: pin(n), name: `Mac ${n}`, incarnation: `1:${n}:${n}`, status });
  const frame = (count: number) => JSON.stringify({ type: "computers", list: Array.from({ length: count }, (_, n) => entry(n)) });
  expect(parseLine(fromBrokerSchema, frame(MAX_COMPUTERS))).not.toBeNull();
  expect(parseLine(fromBrokerSchema, frame(MAX_COMPUTERS + 1))).toBeNull();
});
