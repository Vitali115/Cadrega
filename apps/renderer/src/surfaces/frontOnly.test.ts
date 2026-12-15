import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * The rule of composerSession.ts `useFrontOnly`, held for what a composer footer can render: what
 * the footer draws over the page (a portal to the page's body) and the listeners it adds to the
 * document or the window go through the hook, so a footer parked for another chat keeps nothing
 * open and acts on nothing. A new overlay or page listener that does not use the hook fails here,
 * unless the line above it (or one of the three above) says why it is outside the rule with the
 * words «Outside the front-only rule:».
 *
 * What the walk follows, and so what it can promise, from what ComposerSurface renders for a
 * chat's footer (ChatBox, its guard and fallback, ChatFooter, NewChatBody, ImaginePage,
 * ActivityPanel):
 * - the components drawn by name (`<Name …>`), function or class, and the hooks called
 *   (`useName(…)`), file to file through their imports;
 * - the classes made with `new Name(…)` there, every method;
 * - in each, a portal to `document.body`; a listener added to `document`, `window` or the visual
 *   viewport, or to the window bare (`addEventListener(…)`); and a listener added through a local
 *   wrapper (a function that calls `addEventListener` on one of its own parameters, in whatever
 *   place) given one of those targets in that place.
 * What it does not follow: a component passed around as a value and drawn under another name,
 * modules imported but neither drawn nor called. And it trusts a component or hook that calls
 * `useFrontOnly` to honour it in its own listeners; the primitives' own tests check that.
 */
const SRC = resolve("apps/renderer/src");
const ROOTS: Array<[string, string]> = [
  ["surfaces/ComposerSurface.tsx", "ChatBox"],
  ["surfaces/ComposerSurface.tsx", "Broken"],
  ["surfaces/guard.tsx", "SurfaceGuard"],
  ["ChatColumn.tsx", "ChatFooter"],
  ["ChatColumn.tsx", "NewChatBody"],
  ["imagine/ImaginePage.tsx", "ImaginePage"],
  ["ActivityPanel.tsx", "ActivityPanel"],
];
const EXCEPTION = "Outside the front-only rule:";
const PAGE = new Set(["document", "window", "window.visualViewport", "visualViewport"]);

type Source = { file: string; sf: ts.SourceFile; text: string; functions: Map<string, ts.Node>; imports: Map<string, { from: string; name: string }>; exports: Map<string, string> };

function fileOf(from: string, spec: string) {
  if (!spec.startsWith(".")) return undefined;
  const base = resolve(dirname(from), spec);
  return [base, `${base}.tsx`, `${base}.ts`, join(base, "index.tsx"), join(base, "index.ts")].find((c) => existsSync(c) && /\.tsx?$/.test(c) && !/\.test\.tsx?$/.test(c));
}

/** The walk, over the files on disk, or with some of them replaced (`planted`: the scan's own checks). */
function scan(planted: Record<string, string> = {}) {
  const sources = new Map<string, Source | null>();
  function load(file: string): Source | null {
    if (sources.has(file)) return sources.get(file)!;
    if (!file.startsWith(SRC)) return sources.set(file, null), null;
    const text = planted[relative(SRC, file)] ?? readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const functions = new Map<string, ts.Node>(), imports = new Map<string, { from: string; name: string }>(), exports = new Map<string, string>();
    for (const st of sf.statements) {
      if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) functions.set(st.name.text, st);
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer) continue;
          let init: ts.Node = d.initializer;
          // `memo(function X…)`, `forwardRef((…) => …)`: the function inside.
          if (ts.isCallExpression(init)) init = init.arguments.find((a) => ts.isFunctionExpression(a) || ts.isArrowFunction(a)) ?? init;
          if (ts.isFunctionExpression(init) || ts.isArrowFunction(init) || ts.isClassExpression(init)) functions.set(d.name.text, init);
        }
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
        const from = fileOf(file, st.moduleSpecifier.text);
        const clause = st.importClause;
        if (!from || !clause) continue;
        if (clause.name) imports.set(clause.name.text, { from, name: "default" });
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings))
          for (const el of clause.namedBindings.elements) imports.set(el.name.text, { from, name: (el.propertyName ?? el.name).text });
      }
      if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const from = fileOf(file, st.moduleSpecifier.text);
        if (from) for (const el of st.exportClause.elements) exports.set(el.name.text, `${from}#${(el.propertyName ?? el.name).text}`);
      }
    }
    const source = { file, sf, text, functions, imports, exports };
    sources.set(file, source);
    return source;
  }

  /** The function or class a name designates in a file: declared there, imported, or re-exported. */
  function lookup(file: string, name: string, depth = 0): { source: Source; name: string; node: ts.Node } | undefined {
    const source = load(file);
    if (!source || depth > 5) return undefined;
    const node = source.functions.get(name);
    if (node) return { source, name, node };
    const imported = source.imports.get(name);
    if (imported) return lookup(imported.from, imported.name, depth + 1);
    const again = source.exports.get(name);
    if (again) {
      const [from, original] = again.split("#");
      return lookup(from!, original!, depth + 1);
    }
    return undefined;
  }

  const seen = new Set<string>();
  const queue: Array<ReturnType<typeof lookup>> = ROOTS.map(([file, name]) => lookup(join(SRC, file), name)!);
  const findings: string[] = [];
  const reached: string[] = [];
  while (queue.length) {
    const fn = queue.shift();
    if (!fn) continue;
    const key = `${fn.source.file}#${fn.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reached.push(`${relative(SRC, fn.source.file)} ${fn.name}`);
    const { sf, text } = fn.source;
    const usesHook = fn.node.getText(sf).includes("useFrontOnly(");
    const say = (node: ts.Node, what: string) => {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      const above = text.split("\n").slice(Math.max(0, line - 3), line + 1).join("\n");
      if (!usesHook && !above.includes(EXCEPTION)) findings.push(`${relative(SRC, fn.source.file)}:${line + 1} ${fn.name}: ${what}`);
    };
    // Local wrappers of `addEventListener`: a function that adds a listener to one of its own
    // parameters, whichever its place; each with the places of those parameters.
    const wrappers = new Map<string, number[]>();
    const findWrappers = (node: ts.Node): void => {
      const named =
        ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
          ? { name: node.name.text, fn: node.initializer }
          : ts.isFunctionDeclaration(node) && node.name ? { name: node.name.text, fn: node } : undefined;
      if (named) {
        const body = named.fn.body?.getText(sf) ?? "";
        const places = named.fn.parameters.flatMap((p, i) => (body.includes(`${p.name.getText(sf)}.addEventListener(`) ? [i] : []));
        if (places.length) wrappers.set(named.name, places);
      }
      ts.forEachChild(node, findWrappers);
    };
    findWrappers(fn.node);
    const walk = (node: ts.Node) => {
      // What it draws, the hooks it calls and the classes it makes, followed.
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf);
        if (/^[A-Z]/.test(tag)) queue.push(lookup(fn.source.file, tag));
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) queue.push(lookup(fn.source.file, node.expression.text));
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        if (/^use[A-Z]/.test(callee)) queue.push(lookup(fn.source.file, callee));
        if (callee === "createPortal" && node.arguments[1]?.getText(sf).includes("document.body")) say(node, "a portal to the page's body");
        if (callee === "addEventListener") say(node, "a listener on the window");
        for (const i of wrappers.get(callee) ?? []) {
          const target = node.arguments[i]?.getText(sf) ?? "";
          if (PAGE.has(target)) say(node, `a listener on the ${target}, through ${callee}`);
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "addEventListener") {
        const target = node.expression.expression.getText(sf);
        if (PAGE.has(target)) say(node, `a listener on the ${target}`);
      }
      ts.forEachChild(node, walk);
    };
    walk(fn.node);
  }
  return { findings, reached };
}

it("every portal and page listener a composer footer can reach goes through useFrontOnly, or says why not", () => {
  const { findings, reached } = scan();
  // The walk reaches the footer's parts (a check on the walk itself).
  for (const part of [
    "surfaces/ComposerSurface.tsx ChatBox", "surfaces/ComposerSurface.tsx Broken", "surfaces/guard.tsx SurfaceGuard",
    "Composer.tsx Composer", "PermissionPicker.tsx PermissionPicker", "Popover.tsx Popover", "CxMenu.tsx CxMenu",
    "Attachments.tsx Attachments", "ModelPicker.tsx ModelPicker", "ModelPicker.tsx Engine", "BranchDialog.tsx BranchDialog",
  ])
    expect(reached, part).toContain(part);
  expect(findings, "an overlay or a page listener outside useFrontOnly: use the hook, or say why on the line above").toEqual([]);
});

/** A source of the renderer with `insert` put after the first `after`: the scan's own checks. */
function plant(file: string, after: string, insert: string) {
  const text = readFileSync(join(SRC, file), "utf8");
  const at = text.indexOf(after);
  if (at < 0) throw new Error(`${file} no longer has ${after}`);
  return { [file]: text.slice(0, at + after.length) + insert + text.slice(at + after.length) };
}

it("the scan finds a listener planted in a footer's fallback, in a class the picker makes, and through a wrapper whatever the target's place", () => {
  // In the fallback ComposerSurface draws for a footer that broke.
  const fallback = scan(plant("surfaces/ComposerSurface.tsx", "function Broken({ retry }: { retry: () => void }) {", '\n  document.addEventListener("keydown", retry);'));
  expect(fallback.findings.some((f) => f.startsWith("surfaces/ComposerSurface.tsx:") && f.includes("Broken: a listener on the document"))).toBe(true);
  // In the model picker's Engine, through its `listen` wrapper, without a word.
  const wrapped = scan(plant("ModelPicker.tsx", "    listen(reducedQuery, \"change\", this.syncMotionPreference);", '\n    listen(window, "keydown", () => {});'));
  expect(wrapped.findings.some((f) => f.includes("ModelPicker.tsx:") && f.includes("Engine: a listener on the window, through listen"))).toBe(true);
  // Through a wrapper that takes its target second, in a component the footer draws.
  const second = scan(plant("PermissionPicker.tsx", "  const locked = useRef(false);", '\n  const on = (type: string, target: EventTarget) => target.addEventListener(type, () => {});\n  on("keydown", document);'));
  expect(second.findings.some((f) => f.includes("PermissionPicker: a listener on the document, through on"))).toBe(true);
  // Directly on the visual viewport, in a component the footer draws.
  const viewport = scan(plant("PermissionPicker.tsx", "  const locked = useRef(false);", '\n  window.visualViewport?.addEventListener("resize", () => {});'));
  expect(viewport.findings.some((f) => f.includes("PermissionPicker: a listener on the window.visualViewport"))).toBe(true);
});
