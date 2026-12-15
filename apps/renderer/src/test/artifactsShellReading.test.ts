import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArtifactReference, ModelSelection } from "@cadrega/contracts";

/**
 * Artefatti v3, the independent reading of the shell side, the renderer's part: every string of a
 * reference well formed (the native shell's serde_json refuses a lone surrogate, and with it a drop or
 * a whole queued row), and a queued row of another Computer's chat edited from its page or an «Apri»
 * window, whose artifacts stay with the row there.
 */
const shown = vi.hoisted(() => ({ pages: [] as unknown[][] }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => ({ showSpazioPage: (...args: unknown[]) => void shown.pages.push(args), showCanvas: () => {} }) }));

const { ARTIFACT_DRAG_TYPE, draggedArtifact, onAttachArtifactRequest, requestAttachArtifact, startArtifactDrag } = await import("../artifactDrag");
const { clipWords, mergeDraftArtifacts, wellFormed, wellFormedReference, REFERENCE_WORDS_MAX } = await import("../artifactReferences");
const { MessageQueue } = await import("../queue");
const { openArtifact } = await import("../artifacts/openArtifact");
const { ArtifactTile } = await import("../ArtifactTile");
const { servesOtherComputer } = await import("../inWindow");

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const wellFormedEverywhere = (value: unknown): boolean =>
  typeof value === "string" ? !LONE.test(value) : Array.isArray(value) ? value.every(wellFormedEverywhere) : value && typeof value === "object" ? Object.values(value).every(wellFormedEverywhere) : true;
const CANVAS = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
/** 499 letters then an emoji: 501 UTF-16 units, the cut at 500 falls inside the emoji. */
const long = "a".repeat(499) + "😀";
const broken = "Piano \ud83d lancio";

afterEach(() => vi.unstubAllGlobals());

describe("1. a reference's strings, well formed", () => {
  it("are cut between two characters, never inside one, within 500 UTF-16 units", () => {
    expect(long.length).toBe(501);
    expect(long.slice(0, 500)).toMatch(LONE);
    const cut = clipWords(long);
    expect(cut).not.toMatch(LONE);
    expect(cut).toBe("a".repeat(499));
    expect(clipWords("a".repeat(498) + "😀😀")).toBe("a".repeat(498) + "😀");
    expect(clipWords("😀".repeat(300)).length).toBeLessThanOrEqual(REFERENCE_WORDS_MAX);
    expect(clipWords("😀".repeat(300))).not.toMatch(LONE);
  });
  it("lose a lone surrogate the source already had, in any of their strings", () => {
    expect(wellFormed(broken)).toBe("Piano � lancio");
    expect(wellFormed("\udc00 coda")).toBe("� coda");
    expect(wellFormed("😀 intero")).toBe("😀 intero");
    const ref = wellFormedReference({ kind: "canvas", id: CANVAS, title: long, boardTitle: broken, pageId: "p\ud83d" } as ArtifactReference);
    expect(wellFormedEverywhere(ref)).toBe(true);
    expect(ref).toMatchObject({ title: "a".repeat(499), boardTitle: "Piano � lancio", pageId: "p�" });
  });
  it("in what a drag carries, from any tile (canvas, board, page, widget, media)", () => {
    const refs: ArtifactReference[] = [
      { kind: "canvas", id: CANVAS, title: long },
      { kind: "canvas", id: CANVAS, title: broken, pageId: "p1", boardId: "b1", boardTitle: long },
      { kind: "page", id: "pg_1", title: broken, project: "/Users/me/\ud83dprogetto" },
      { kind: "widget", conversationId: "c", itemId: "i", title: long, sha256: "a".repeat(64) },
      { kind: "media", id: "m1", name: long },
    ];
    for (const ref of refs) {
      const data = new Map<string, string>();
      const dt = { setData: (t: string, v: string) => void data.set(t, v), effectAllowed: "", types: [] as string[] };
      expect(startArtifactDrag({ dataTransfer: dt } as never, ref)).toBe(true);
      const sent = JSON.parse(data.get(ARTIFACT_DRAG_TYPE)!);
      expect(wellFormedEverywhere(sent), JSON.stringify(sent).slice(0, 60)).toBe(true);
      for (const key of ["title", "name", "boardTitle"]) if (typeof sent[key] === "string") expect(sent[key].length).toBeLessThanOrEqual(500);
    }
  });
  it("in what another page dropped, «Allega alla chat», a draft, and what the queue sends", async () => {
    const foreign = new Map([[ARTIFACT_DRAG_TYPE, JSON.stringify({ kind: "page", id: "pg_1", title: broken })]]);
    expect(draggedArtifact({ getData: (t: string) => foreign.get(t) ?? "" })).toEqual({ kind: "page", id: "pg_1", title: "Piano � lancio" });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { cadregaDesktop: {} }));
    const taken = vi.fn();
    const off = onAttachArtifactRequest(() => true, taken);
    requestAttachArtifact({ kind: "media", id: "m1", name: long }, "chat-1");
    off();
    expect(wellFormedEverywhere(taken.mock.calls[0]![0])).toBe(true);
    expect(wellFormedEverywhere(mergeDraftArtifacts([{ kind: "page", id: "a", title: broken }], [{ kind: "media", id: "m", name: long }]))).toBe(true);
    const request = vi.fn(async (command: Record<string, unknown>) => ({ ...command, state: "queued", revision: 2 }));
    const queue = new MessageQueue({ request, mergeQueued: () => {} } as never);
    const selection = { provider: "claude", model: "m" } as ModelSelection;
    // A reference stored before (a message reopened, a queued row) is sent well formed too.
    await queue.add("chat-1", { text: "x", attachments: [], artifacts: [{ kind: "page", id: "a", title: broken }], selection });
    await queue.edit({ id: "q", conversationId: "chat-1", revision: 1 } as never, { text: "x", attachments: [], artifacts: [{ kind: "page", id: "a", title: broken }], selection });
    for (const [command] of request.mock.calls) expect(wellFormedEverywhere(command)).toBe(true);
    // A pill opening a page names its tab well formed (the workspace's document is the shell's to read too).
    openArtifact({} as never, { kind: "page", id: "pg_1", title: broken });
    expect(shown.pages.at(-1)![1]).toBe("Piano � lancio");
  });
  it("on every road the Composer sends them: run.start, the queue, the stash", () => {
    const composer = readFileSync(new URL("../Composer.tsx", import.meta.url), "utf8");
    expect(composer.match(/artifacts: snapshot\.artifacts\.map\(wellFormedReference\)/g)).toHaveLength(3);
    expect(composer).not.toMatch(/\{ artifacts: snapshot\.artifacts \}/);
  });
});

const sourceText = readFileSync(new URL("../Composer.tsx", import.meta.url), "utf8");
const source = ts.createSourceFile("Composer.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const find = (node: ts.Node, test: (n: ts.Node) => boolean): ts.Node | undefined => {
  if (test(node)) return node;
  let found: ts.Node | undefined;
  node.forEachChild((c) => {
    found ??= find(c, test);
  });
  return found;
};
const text = (n: ts.Node) => n.getText(source);
const run = (code: string, scope: Record<string, unknown>) => Function(...Object.keys(scope), ts.transpile(code, { target: ts.ScriptTarget.ES2022 }))(...Object.values(scope));
const constant = (name: string, scope: Record<string, unknown>) => {
  const decl = find(source, (n) => ts.isVariableDeclaration(n) && text(n.name) === name) as ts.VariableDeclaration;
  return run(`return ${text(decl.initializer!)};`, scope);
};

describe("2. another Computer's queued row, edited from its page or an «Apri» window", () => {
  const row = { id: "q1", conversationId: "chat", revision: 1, text: "rivedi", attachments: [], chats: [], artifacts: [{ kind: "page", id: "pg_1", title: "Piano" }], selection: { provider: "codex" } };
  const apri = () => vi.stubGlobal("window", { cadregaDesktop: { computer: "Mac mini" } });
  it("loads its words to edit, its artifacts not in the draft (never sent); on this Mac as before", () => {
    const attr = find(source, (n) => ts.isJsxAttribute(n) && text(n.name) === "onEdit") as ts.JsxAttribute;
    const onEdit = (update: ReturnType<typeof vi.fn>) =>
      run(`return ${text((attr.initializer as ts.JsxExpression).expression!)};`, {
        toOther: false,
        isLocked: () => false,
        key: "chat",
        beforeEdit: { current: null },
        latest: { current: {} },
        setEditing: () => {},
        update,
        servesOtherComputer,
        input: { current: null },
      });
    apri();
    const there = vi.fn();
    onEdit(there)(row);
    expect(there.mock.calls[0]![0]).toMatchObject({ text: "rivedi", artifacts: [] });
    vi.unstubAllGlobals();
    const here = vi.fn();
    onEdit(here)(row);
    expect(here.mock.calls[0]![0]).toMatchObject({ text: "rivedi", artifacts: row.artifacts });
  });
  it("shows them beside the field, read-only: no ×, said to stay with the row", () => {
    apri();
    expect(constant("keptArtifacts", { editing: row, servesOtherComputer })).toEqual(row.artifacts);
    expect(constant("keptArtifacts", { editing: null, servesOtherComputer })).toEqual([]);
    vi.unstubAllGlobals();
    expect(constant("keptArtifacts", { editing: row, servesOtherComputer })).toEqual([]);
    const chip = renderToStaticMarkup(createElement(ArtifactTile, { client: { request: async () => ({ key: "k" }), pushes: new Set(), transport: {} } as never, artifact: row.artifacts[0] as ArtifactReference, place: "composer", kept: true, onRemove: () => {} }));
    expect(chip).not.toContain("<button");
    expect(chip).toContain("data-artifact-kept");
    expect(chip).toContain('title="Pagina: Piano — resta allegato al messaggio in coda"');
    expect(sourceText).toContain('<ArtifactTile key={`kept:${artifactReferenceKey(artifact)}`} client={client} artifact={artifact} place="composer" kept />');
  });
  it("a row of artifacts alone is not an empty edit: saving does not delete it", () => {
    const hasContent = (kept: unknown[]) => constant("hasContent", { draft: { text: "", files: [], chats: [], artifacts: [] }, keptArtifacts: kept });
    expect(hasContent([])).toBe(false);
    expect(hasContent(row.artifacts)).toBe(true);
  });
  it("a sent message edited again there goes without them, and offers none", () => {
    expect(sourceText).toContain("artifacts: servesOtherComputer() ? undefined : edit?.artifacts,");
  });
});
