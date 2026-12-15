import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inOtherWindow, servesOtherComputer } from "../inWindow";
import { judgeChatDrop, REMOTE_DROP_REFUSED } from "../chatReferences";

const composerPath = new URL("../Composer.tsx", import.meta.url);
const sourceText = readFileSync(composerPath, "utf8");
const source = ts.createSourceFile("Composer.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function find(node: ts.Node, test: (n: ts.Node) => boolean): ts.Node | undefined {
  if (test(node)) return node;
  let found: ts.Node | undefined;
  node.forEachChild((c) => {
    found ??= find(c, test);
  });
  return found;
}

function compileDragHandlers(remote: boolean) {
  // Another Computer's page inside this window: its helper says so, and names that Computer (preload `computer`).
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: remote, ...(remote ? { computer: "Mac mini" } : {}) } });
  const droppableDecl = find(source, (n) => ts.isVariableDeclaration(n) && n.name.getText(source) === "droppable") as ts.VariableDeclaration;
  const refusedDecl = find(source, (n) => ts.isVariableDeclaration(n) && n.name.getText(source) === "refusedChatDrag") as ts.VariableDeclaration;
  const attr = (name: string) =>
    (find(source, (n) => ts.isJsxAttribute(n) && n.name.getText(source) === name) as ts.JsxAttribute).initializer as ts.JsxExpression;
  const onEnterJs = ts.transpile(`const onDragEnter = ${attr("onDragEnter").expression!.getText(source)};`).replace(/;\s*$/, "");
  const onOverJs = ts.transpile(`const onDragOver = ${attr("onDragOver").expression!.getText(source)};`).replace(/;\s*$/, "");
  const onLeaveJs = ts.transpile(`const onDragLeave = ${attr("onDragLeave").expression!.getText(source)};`).replace(/;\s*$/, "");
  const droppableJs = ts.transpile(`const droppable = ${droppableDecl.initializer!.getText(source)};`).replace(/;\s*$/, "");
  const refusedJs = ts.transpile(`const refusedChatDrag = ${refusedDecl.initializer!.getText(source)};`).replace(/;\s*$/, "");

  const depth = { current: 0 };
  let dragging: string | null = null;
  const setDragging = (next: string | null) => {
    dragging = next;
  };
  const isChatDrag = (dt: { types: string[] }) => dt.types.includes("application/x-cadrega-chat");
  // Artefatti v3: an artifact is judged as a chat is (a pointer for this Mac's chats only).
  const isArtifactDrag = (dt: { types: string[] }) => dt.types.includes("application/x-cadrega-artifact");

  const built = Function(
    "isChatDrag",
    "isArtifactDrag",
    "imagine",
    "inOtherWindow",
    "servesOtherComputer",
    "depth",
    "setDragging",
    `${droppableJs}; ${refusedJs}; ${onEnterJs}; ${onOverJs}; ${onLeaveJs}; return { droppable, refusedChatDrag, onDragEnter, onDragOver, onDragLeave };`,
  )(isChatDrag, isArtifactDrag, false, inOtherWindow, servesOtherComputer, depth, setDragging);

  return {
    ...built,
    getDragging: () => dragging,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Composer chat drag on another Computer's page vs this Mac's page", () => {
  it("over another Computer's page: chat drag is NOT accepted (no preventDefault), shows muted refusal words while over, and clears on leave", () => {
    const h = compileDragHandlers(true);
    const dataTransfer = { types: ["application/x-cadrega-chat"] };

    expect(h.droppable(dataTransfer)).toBe(false);
    expect(h.refusedChatDrag(dataTransfer)).toBe(true);

    const enterPrevent = vi.fn();
    h.onDragEnter({ dataTransfer, preventDefault: enterPrevent });
    expect(enterPrevent).not.toHaveBeenCalled();
    expect(h.getDragging()).toBe("chat-refused");

    const overPrevent = vi.fn();
    h.onDragOver({ dataTransfer, preventDefault: overPrevent });
    expect(overPrevent).not.toHaveBeenCalled();

    // Nested child enter/leave preserves depth counter, final leave clears the muted hint.
    h.onDragEnter({ dataTransfer, preventDefault: enterPrevent });
    h.onDragLeave();
    expect(h.getDragging()).toBe("chat-refused");
    h.onDragLeave();
    expect(h.getDragging()).toBeNull();

    // Overlay renders the exact refusal sentence in muted form (is-refused) and judgeChatDrop keeps the second door.
    expect(sourceText).toContain('dragging === "chat-refused" ? " is-refused" : ""');
    expect(sourceText).toContain("REMOTE_DROP_REFUSED");
    expect(judgeChatDrop({ chat: { id: "c1", title: "Analisi" }, remote: true })).toEqual({
      kind: "refuse",
      words: REMOTE_DROP_REFUSED,
    });
  });

  it("over this Mac's page: chat drag is accepted (preventDefault called) and shows the attach hint as before", () => {
    const h = compileDragHandlers(false);
    const dataTransfer = { types: ["application/x-cadrega-chat"] };

    expect(h.droppable(dataTransfer)).toBe(true);
    expect(h.refusedChatDrag(dataTransfer)).toBe(false);

    const enterPrevent = vi.fn();
    h.onDragEnter({ dataTransfer, preventDefault: enterPrevent });
    expect(enterPrevent).toHaveBeenCalledOnce();
    expect(h.getDragging()).toBe("chat");

    const overPrevent = vi.fn();
    h.onDragOver({ dataTransfer, preventDefault: overPrevent });
    expect(overPrevent).toHaveBeenCalledOnce();

    h.onDragLeave();
    expect(h.getDragging()).toBeNull();
  });

  it("an artifact drag: refused in the same muted words over another Computer's page, accepted as «artifact» on this Mac's", () => {
    const dataTransfer = { types: ["application/x-cadrega-artifact"] };
    const remote = compileDragHandlers(true);
    expect(remote.droppable(dataTransfer)).toBe(false);
    expect(remote.refusedChatDrag(dataTransfer)).toBe(true);
    const enterPrevent = vi.fn();
    remote.onDragEnter({ dataTransfer, preventDefault: enterPrevent });
    expect(enterPrevent).not.toHaveBeenCalled();
    expect(remote.getDragging()).toBe("chat-refused");
    remote.onDragLeave();
    vi.unstubAllGlobals();
    const local = compileDragHandlers(false);
    expect(local.droppable(dataTransfer)).toBe(true);
    const prevent = vi.fn();
    local.onDragEnter({ dataTransfer, preventDefault: prevent });
    expect(prevent).toHaveBeenCalledOnce();
    expect(local.getDragging()).toBe("artifact");
    // Never taken for files: an artifact drag carries no "Files".
    expect(local.droppable({ types: ["Files"] })).toBe(true);
    expect(sourceText).toContain('dragging === "artifact"');
    expect(sourceText).toContain("ARTIFACT_DROP_HINT");
  });
});
