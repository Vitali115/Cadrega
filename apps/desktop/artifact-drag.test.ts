import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ARTIFACT_DRAG_MAX, ARTIFACT_DRAG_TYPE, carriesArtifact, ghostScale, shrunkRect, withArtifact } from "./artifact-drag";
import { ARTIFACT_DRAG_MIME } from "../../packages/contracts/src/artifact-references";

const ref = JSON.stringify({ kind: "canvas", id: "c1", title: "Tavole", pageId: "p1", boardId: "b1" });
const drag = (items: Array<{ mimeType: string; data: string }>) => ({ items, dragOperationsMask: 1 });

describe("an artifact's drag through the helper (Artefatti v3)", () => {
  it("travels under the contracts' type", () => {
    expect(ARTIFACT_DRAG_TYPE).toBe(ARTIFACT_DRAG_MIME);
  });

  it("is added to the items when Chromium kept it among the page's custom data", () => {
    const custom = drag([{ mimeType: "chromium/x-web-custom-data", data: "…" }]);
    const carried = withArtifact(custom, ref);
    expect(carried.items).toEqual([...custom.items, { mimeType: ARTIFACT_DRAG_TYPE, data: ref }]);
    expect(carriesArtifact(carried)).toBe(true);
    // The intercepted drag itself is left as it came (it is what a cancel hands back).
    expect(custom.items).toHaveLength(1);
  });

  it("is only ever the one the page's document wrote: Chromium's own item is replaced, or dropped", () => {
    // A frame inside the page (an agent's widget) wrote its own: the captured one takes its place.
    const framed = drag([{ mimeType: "text/plain", data: "x" }, { mimeType: ARTIFACT_DRAG_TYPE, data: JSON.stringify({ kind: "page", id: "forged", title: "F" }) }]);
    expect(withArtifact(framed, ref).items).toEqual([{ mimeType: "text/plain", data: "x" }, { mimeType: ARTIFACT_DRAG_TYPE, data: ref }]);
    // Nothing captured (a drag from the frame alone, a browser tab): none at all.
    expect(withArtifact(framed, undefined).items).toEqual([{ mimeType: "text/plain", data: "x" }]);
    expect(withArtifact(framed, "x".repeat(ARTIFACT_DRAG_MAX + 1)).items).toEqual([{ mimeType: "text/plain", data: "x" }]);
  });

  it("adds nothing without a reference, or with one past the limit", () => {
    const plain = drag([{ mimeType: "text/plain", data: "hello" }]);
    expect(withArtifact(plain, undefined)).toBe(plain);
    expect(withArtifact(plain, "")).toBe(plain);
    expect(withArtifact(plain, "x".repeat(ARTIFACT_DRAG_MAX + 1))).toBe(plain);
    expect(carriesArtifact(plain)).toBe(false);
  });

  it("is held smaller, centred on the pointer, never tiny and never enlarged", () => {
    // A gallery card: 0.68 of it, its longest side at most 136.
    expect(ghostScale(160, 120)).toBeCloseTo(0.68);
    expect(ghostScale(400, 300)).toBeCloseTo(136 / 400);
    // A small one keeps the floor of 72, and a smaller one its own size.
    expect(ghostScale(90, 40)).toBeCloseTo(72 / 90);
    expect(ghostScale(50, 30)).toBe(1);
    const [x, y, w, h] = shrunkRect([100, 200, 400, 300], [300, 340]);
    expect(w).toBeCloseTo(136);
    expect(h).toBeCloseTo(102);
    expect(x + w / 2).toBeCloseTo(300);
    expect(y + h / 2).toBeCloseTo(340);
  });

  it("is read in the page after its handlers wrote it, and forgotten by the next drag and at the end", () => {
    const source = readFileSync(join(__dirname, "shell-input.ts"), "utf8");
    // The bubble phase at the window (no third argument): after React's root listener.
    expect(source).toMatch(/addEventListener\("dragstart", \(event\) => \{\s*let artifact = "";/);
    expect(source).toContain('getData("application/x-cadrega-artifact")');
    expect(source).toContain("artifact.length <= 16_384");
    expect(source).toMatch(/"dragend",\s*\(\) => \{\s*if \(started\) delete started\.artifact;/);
  });

  it("is carried only from the app's own pages, and only it shrinks the picture", () => {
    const host = readFileSync(join(__dirname, "shell-host.ts"), "utf8");
    expect(host).toContain('const data = withArtifact(intercepted, surface.kind === "page" ? started?.artifact : undefined);');
    expect(host).toContain('"window.__cadrega.drag.take()"');
    expect(host).toContain("carriesArtifact(data) ? shrunkRect(rect,");
    // A cancel hands Chromium back the drag it intercepted, not the one the shell carried.
    expect(host).toContain("if (surface.dragOut !== intercepted) return this.unpicture(surface);");
  });
});
