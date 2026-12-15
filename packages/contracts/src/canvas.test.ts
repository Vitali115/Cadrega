import { describe, expect, it } from "vitest";
import quota from "./fixtures/quota-canvas.json";
import {
  canvasAssetType,
  canvasConfigSchema,
  normalizeCanvasConfig,
  noteSizeValue,
} from "./canvas";

describe("canvas.json v3", () => {
  it("accepts a complete Files export unchanged, named sizes included", () => {
    const config = canvasConfigSchema.parse(quota);
    expect(config.pages.map((p) => p.id)).toContain("stampa");
    expect(Object.keys(config.boards)).toHaveLength(23);
    expect(config.order).toEqual(quota.order);
    expect(config.notes.leggi?.size).toBe("l");
    expect(noteSizeValue(config.notes.leggi?.size, 14)).toBe(40);
    expect(config.createdOnFiles).toEqual(quota.createdOnFiles);
    expect(config.boards["Stampa-Guida.dc.html"]?.print).toBe("flow");
    expect(JSON.parse(JSON.stringify(config))).toMatchObject(quota);
  });
  it("rejects references to pages that do not exist and duplicated order entries", () => {
    const broken = structuredClone(quota) as any;
    broken.boards["Main.dc.html"].page = "nowhere";
    expect(() => canvasConfigSchema.parse(broken)).toThrow(/Unknown page/);
    const twice = structuredClone(quota) as any;
    twice.order.push("Main.dc.html");
    expect(() => canvasConfigSchema.parse(twice)).toThrow(/twice/);
    const missing = structuredClone(quota) as any;
    missing.order.push("Ghost.dc.html");
    expect(() => canvasConfigSchema.parse(missing)).toThrow(/missing board/);
  });
  it("rejects identifiers that could escape the assets folder", () => {
    expect(() =>
      canvasConfigSchema.parse({
        pages: [{ id: "p", name: "P" }],
        boards: { "../x.html": { x: 0, y: 0, w: 1, h: 1, page: "p" } },
      }),
    ).toThrow();
    expect(() =>
      canvasConfigSchema.parse({
        pages: [{ id: "p", name: "P" }],
        boards: { "a/b.html": { x: 0, y: 0, w: 1, h: 1, page: "p" } },
      }),
    ).toThrow();
  });
  it("normalizes what an agent hands over: missing order entries, dropped boards, a stale launch page", () => {
    const config = normalizeCanvasConfig({
      title: "Prova",
      launch: { view: "canvas", page: "gone" },
      pages: [{ id: "uno", name: "Uno" }],
      boards: {
        "B.dc.html": { x: 0, y: 0, w: 10, h: 10, page: "uno" },
        "A.dc.html": { x: 0, y: 0, w: 10, h: 10, page: "uno" },
      },
      order: ["A.dc.html", "Old.dc.html"],
    });
    expect(config.order).toEqual(["A.dc.html", "B.dc.html"]);
    expect(config.launch?.page).toBe("uno");
    expect(config.v).toBe(3);
    expect(config.notes).toEqual({});
  });
  it("derives a board's source kind from its id", () => {
    expect(canvasAssetType("Main.dc.html")?.kind).toBe("html");
    expect(canvasAssetType("photo.PNG")?.type).toBe("image/png");
    expect(canvasAssetType("Artboard-1")).toBeUndefined();
  });
});
