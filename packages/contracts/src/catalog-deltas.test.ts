import { expect, it } from "vitest";
import { fromBrokerSchema, parseLine } from "../../connect/src/control-protocol";
import vectors from "./fixtures/catalog-deltas.json";

it.each(vectors)("$name", ({ frames, verdict, rows: expected }) => {
  let rows = new Map<string, string>();
  for (const [i, line] of frames.entries()) {
    const before = [...rows];
    const frame = parseLine(fromBrokerSchema, line);
    if (frame?.type === "catalog") rows = new Map(frame.rows.map((r) => [r.id, r.title]));
    if (frame?.type === "rows") {
      for (const row of frame.upsert) rows.set(row.id, row.title);
      for (const id of frame.remove ?? []) rows.delete(id);
    }
    if (verdict === "refuse" && i === frames.length - 1) {
      expect(frame).toBeNull();
      expect([...rows]).toEqual(before);
      return;
    }
    expect(frame?.type).toMatch(/^(catalog|rows)$/);
  }
  expect([...rows].sort().map(([id, title]) => ({ id, title }))).toEqual(expected);
});
