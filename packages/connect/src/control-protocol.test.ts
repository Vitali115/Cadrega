import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fromBrokerSchema, fromShellSchema, parseLine } from "./control-protocol";

/**
 * The control protocol's shared messages (fixtures/control-messages.json): the shell's Rust mirror
 * reads the same file and must give the same verdicts.
 */
const doc = JSON.parse(readFileSync(new URL("../fixtures/control-messages.json", import.meta.url), "utf8")) as {
  fromShell: { valid: unknown[]; invalid: unknown[] };
  fromBroker: { valid: unknown[]; invalid: unknown[] };
};

it("every message the shell may send is read, every other refused", () => {
  for (const m of doc.fromShell.valid) expect(parseLine(fromShellSchema, JSON.stringify(m)), JSON.stringify(m)).not.toBeNull();
  for (const m of doc.fromShell.invalid) expect(parseLine(fromShellSchema, JSON.stringify(m)), JSON.stringify(m)).toBeNull();
});

it("every message the broker may send is read, every other refused", () => {
  for (const m of doc.fromBroker.valid) expect(parseLine(fromBrokerSchema, JSON.stringify(m)), JSON.stringify(m)).not.toBeNull();
  for (const m of doc.fromBroker.invalid) expect(parseLine(fromBrokerSchema, JSON.stringify(m)), JSON.stringify(m)).toBeNull();
});

it("a line that is not one JSON object of the protocol is nothing", () => {
  expect(parseLine(fromShellSchema, "")).toBeNull();
  expect(parseLine(fromShellSchema, "{")).toBeNull();
  expect(parseLine(fromShellSchema, "[]")).toBeNull();
});

it("rows keep the fields the allow-list passes and are bounded", () => {
  const catalog = doc.fromBroker.valid.find((m) => (m as { type: string }).type === "catalog") as { rows: Array<Record<string, unknown>> };
  const parsed = parseLine(fromBrokerSchema, JSON.stringify(catalog));
  expect(parsed?.type).toBe("catalog");
  if (parsed?.type === "catalog") expect(parsed.rows[0]).toMatchObject({ createdAt: 1763540000000, readAt: 1763549000000 });
});
