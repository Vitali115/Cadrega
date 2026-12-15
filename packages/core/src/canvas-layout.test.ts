import { expect, it } from "vitest";
import { canvasLayoutSchema, planCanvasLayout } from "./canvas-layout";
const artifactId = "c69576e8-bc42-49ec-971e-21dd0f4c27d7";
it("uses measured heights, grid widths and an excluded relative anchor", () => {
  const measured = [
    { id: "heading", kind: "note" as const, x: 50, y: 30, w: 200, h: 80 },
    { id: "a", kind: "note" as const, x: 0, y: 0, w: 240, h: 170 },
    { id: "b", kind: "board" as const, x: 0, y: 0, w: 500, h: 100 },
    { id: "c", kind: "note" as const, x: 0, y: 0, w: 300, h: 40 },
  ];
  const options = canvasLayoutSchema.parse({
    artifactId,
    page: "p",
    columns: 2,
    gap: 20,
    after: { kind: "note", id: "heading" },
  });
  expect(
    planCanvasLayout(measured, options).map(({ id, x, y }) => ({ id, x, y })),
  ).toEqual([
    { id: "a", x: 50, y: 130 },
    { id: "b", x: 370, y: 130 },
    { id: "c", x: 50, y: 320 },
  ]);
  const taller = measured.map((e) => (e.id === "a" ? { ...e, h: 250 } : e));
  expect(planCanvasLayout(taller, options)[2]!.y).toBe(400);
});
it("rejects unknown, repeated and self-anchored selections", () => {
  const a = { id: "a", kind: "note" as const, x: 0, y: 0, w: 20, h: 20 };
  for (const extra of [
    { items: [{ kind: "note", id: "missing" }] },
    {
      items: [
        { kind: "note", id: "a" },
        { kind: "note", id: "a" },
      ],
    },
    { items: [{ kind: "note", id: "a" }], after: { kind: "note", id: "a" } },
  ]) {
    expect(() =>
      planCanvasLayout(
        [a],
        canvasLayoutSchema.parse({ artifactId, page: "p", ...extra }),
      ),
    ).toThrow();
  }
});
