import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { canvasConfigSchema } from "@cadrega/contracts";
import { createCanvasBackend } from "./backend";

/**
 * From GPT-6 Astra's third reading (D1, review-tests/third-data.review.test.ts): a canvas that came
 * by canvas.create or canvas.duplicate skipped the check only canvas.get made, and markup in a
 * shape's strokeWidth reached renderWorld's innerHTML. Adapted: the editor's real methods are
 * extracted from canvasApp.js as Astra did (helpers inlined here); the refusal surfaces as a
 * rejected boot/duplicate, which is caught, and the editor's cache is checked to be empty too;
 * shapeSVG and renderWorld are bound to `num` and `clamp`, which they use now.
 */
const file = "apps/renderer/src/canvas/canvasApp.js";
const parsed = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
const compile = (text: string, bindings: Record<string, unknown> = {}) =>
  new Function(...Object.keys(bindings), "return " + ts.transpileModule("(" + text + ")", { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)(...Object.values(bindings));
function method(name: string, bindings: Record<string, unknown> = {}) {
  let found: ts.MethodDeclaration | undefined;
  const visit = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && node.name.getText(parsed) === name) found = node;
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!found?.body) throw new Error(name);
  const async = found.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  return compile(`${async}function(${found.parameters.map((p) => p.getText(parsed)).join(",")}) ${found.body.getText(parsed)}`, bindings);
}
function variable(name: string, bindings: Record<string, unknown> = {}) {
  let text = "";
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === name && node.initializer) text = node.initializer.getText(parsed);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  if (!text) throw new Error(name);
  return compile(text, bindings);
}

const esc = variable("esc");
const cssColor = variable("cssColor", { COLOR: variable("COLOR") });
const num = variable("num");
const clamp = variable("clamp");
const round = variable("round");
const INJECTED = "<style data-review-injected>";

function detail() {
  return {
    id: "fixture",
    title: "Fixture",
    ui: { pageId: "p" },
    revision: 1,
    config: { v: 3, title: "Fixture", pages: [{ id: "p", name: "Page" }], boards: {}, notes: {}, order: ["s"], shapes: { s: { page: "p", type: "rectangle", x: 0, y: 0, w: 30, h: 30, strokeWidth: '3"><style data-review-injected>body { display: none }</style><g data-x="' } } },
  };
}

function editor(backend: unknown) {
  const html: string[] = [];
  const world = { children: [] as unknown[], firstElementChild: null, insertBefore: (el: unknown) => world.children.push(el), querySelectorAll: () => [] };
  const document = { createElement: () => ({ dataset: {}, style: {}, className: "", set innerHTML(v: string) { html.push(v); } }) };
  const e: Record<string, any> = {
    backend, loaded: new Map(), selection: new Set(), world, options: {}, $: () => ({}),
    finishEdit() {}, rememberCamera() {}, closeMenus() {}, restoreCamera() {}, renderHeader() {}, renderLabels() {}, renderSelection() {}, renderFormat() {}, toast() {}, updateEmpty() {},
    flush: async () => {}, pageBoards: () => [], pageNotes: () => [], allKeys: () => ["s"],
    pageShapes() { return Object.entries(this.config.shapes); },
  };
  Object.defineProperty(e, "config", { get() { return e.artifact.config; } });
  for (const name of ["refreshList", "summaryOf", "load", "switchArtifact", "boot", "duplicateArtifact"]) e[name] = method(name).bind(e);
  e.shapeSVG = method("shapeSVG", { esc, cssColor, round, num, clamp }).bind(e);
  e.render = method("renderWorld", { esc, document, num }).bind(e);
  return { e, html };
}

it.each(["create", "duplicate"])("D1: a canvas that canvas.%s brings is accepted as canvas.get's is, before the cache and the drawing", async (operation) => {
  const bad = detail();
  expect(canvasConfigSchema.safeParse(bad.config).success).toBe(false);
  const requests: string[] = [];
  const client = {
    transport: {},
    request: async (q: { method: string }) => {
      requests.push(q.method);
      if (q.method === "canvas.access") return { key: null };
      if (q.method === "canvas.list") return [];
      return bad;
    },
  };
  const backend = await createCanvasBackend(client as never);
  await expect(backend.get("fixture")).rejects.toThrow("non è leggibile");
  requests.length = 0;
  const { e, html } = editor(backend);
  if (operation === "create") await e.boot().catch(() => {});
  else {
    e.activeId = "original";
    e.artifact = { title: "Original" };
    await e.duplicateArtifact().catch(() => {});
  }
  expect(requests).not.toContain("canvas.get");
  expect(e.loaded.size).toBe(0);
  expect(html.join("")).not.toContain(INJECTED);
});

it("D1: the drawing takes only numbers made here from a shape, whatever reached it", () => {
  const { e, html } = editor(undefined);
  e.artifact = detail();
  e.render();
  expect(html.join("")).not.toContain(INJECTED);
  expect(html.join("")).toContain('stroke-width="3"');
  const pen = e.shapeSVG({ type: "pen", w: "1\"><x", h: 10, points: [["<b>", 1], [2, 3]] });
  expect(pen).not.toMatch(/<b>|<x/);
});

it("control: a canvas's text is escaped and its colours cannot add CSS declarations", () => {
  expect(esc("<img src=x onerror=alert(1)>")).toBe("&lt;img src=x onerror=alert(1)&gt;");
  expect(cssColor("red;position:fixed;inset:0", "none")).toBe("none");
});

it("D4 (canvas): an inherited key is not an ink or a size", () => {
  const own = variable("own");
  const INKS = variable("INKS");
  const NAMED_SIZES = variable("NAMED_SIZES");
  for (const key of ["__proto__", "constructor", "toString"]) {
    expect(own(INKS, key)).toBeUndefined();
    expect(own(NAMED_SIZES, key)).toBeUndefined();
  }
  expect(own(INKS, "red")).toBe(INKS.red);
});
