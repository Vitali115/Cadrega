import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ArtifactReference, ModelSelection } from "@cadrega/contracts";
import { draggedArtifact, isArtifactDrag, ARTIFACT_DRAG_TYPE } from "../artifactDrag";
import { judgeArtifactDrop, mergeDraftArtifacts } from "../artifactReferences";
import { REMOTE_DROP_REFUSED } from "../chatReferences";
import { servesOtherComputer } from "../inWindow";
import { MessageQueue } from "../queue";

/**
 * Artefatti v3, the composer: an artifact dropped on it attaches its pointer (once, never as a
 * file), refused on another Computer's page; the draft's artifacts go with the message on every
 * road (run.start, queue.add / queue.edit, the stash) and come back with a restore.
 * The drop handler is the Composer's own, compiled from its source (as composerRemoteDrop.test.ts).
 */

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
const attr = (name: string) => (find(source, (n) => ts.isJsxAttribute(n) && n.name.getText(source) === name) as ts.JsxAttribute).initializer as ts.JsxExpression;

const page: ArtifactReference = { kind: "page", id: "pg_1", title: "Piano" };
const canvas: ArtifactReference = { kind: "canvas", id: "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f", title: "Onboarding" };

/** The composer's onDrop, with this test's stand-ins for what it reaches. */
function compileDrop(remote: boolean, current: ArtifactReference[] = []) {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: remote, ...(remote ? { computer: "Mac mini" } : {}) } });
  const js = ts.transpile(`const onDrop = ${attr("onDrop").expression!.getText(source)};`).replace(/;\s*$/, "");
  let draft = { text: "", files: [] as unknown[], artifacts: current };
  const update = vi.fn((change: unknown) => {
    draft = { ...draft, ...(typeof change === "function" ? change(draft) : change) };
  });
  const dropSources = vi.fn(() => ({ sources: [], folders: [], unnamedFolders: false }));
  const error = new Cell<string | null>(null);
  const focus = vi.fn();
  const onDrop = Function(
    "depth",
    "setDragging",
    "isChatDrag",
    "isArtifactDrag",
    "draggedArtifact",
    "judgeArtifactDrop",
    "mergeDraftArtifacts",
    "latest",
    "imagine",
    "servesOtherComputer",
    "client",
    "update",
    "input",
    "dropSources",
    `${js}; return onDrop;`,
  )(
    { current: 2 },
    () => {},
    (dt: DataTransfer) => dt.types.includes("application/x-cadrega-chat"),
    isArtifactDrag,
    draggedArtifact,
    judgeArtifactDrop,
    mergeDraftArtifacts,
    { get current() { return draft; } },
    undefined,
    servesOtherComputer,
    { error },
    update,
    { current: { focus } },
    dropSources,
  );
  const drop = (ref: ArtifactReference) => {
    const data = new Map([[ARTIFACT_DRAG_TYPE, JSON.stringify(ref)]]);
    onDrop({ preventDefault() {}, dataTransfer: { types: [...data.keys()], getData: (t: string) => data.get(t) ?? "", files: [] } });
  };
  return { drop, update, dropSources, error, focus, draft: () => draft };
}

afterEach(() => vi.unstubAllGlobals());

describe("an artifact dropped on a composer", () => {
  it("on this Mac: attaches its pointer once, never read as a file", () => {
    const c = compileDrop(false);
    c.drop(page);
    c.drop(canvas);
    c.drop({ ...page, title: "Piano (rinominato)" });
    expect(c.draft().artifacts).toEqual([page, canvas]);
    expect(c.update).toHaveBeenCalledTimes(2);
    expect(c.dropSources).not.toHaveBeenCalled();
    expect(c.focus).toHaveBeenCalled();
    expect(c.error.get()).toBeNull();
  });
  it("on another Computer's page: refused in the chat drag's words, nothing attached", () => {
    const c = compileDrop(true);
    c.drop(page);
    expect(c.error.get()).toBe(REMOTE_DROP_REFUSED);
    expect(c.update).not.toHaveBeenCalled();
    expect(c.dropSources).not.toHaveBeenCalled();
  });
});

describe("the draft's artifacts go with the message", () => {
  const body = (from: string, length = 900) => sourceText.slice(sourceText.indexOf(from), sourceText.indexOf(from) + length);
  it("on run.start, the queue's message, the stash; back with a restore, a fill, a queued edit", () => {
    // Well formed on the way (artifactsShellReading.test.ts).
    const sent = "...(snapshot.artifacts?.length ? { artifacts: snapshot.artifacts.map(wellFormedReference) } : {})";
    expect(body('method: "run.start",')).toContain(sent);
    expect(body("const message = {", 300)).toContain(sent);
    expect(body("await stash.add({")).toContain(sent);
    expect(body("const taken = stash.take(id);")).toContain("artifacts: mergeDraftArtifacts(now.artifacts, taken.artifacts)");
    expect(body("files: [\n          ...current.files,", 600)).toContain("artifacts: mergeDraftArtifacts(current.artifacts, message.artifacts)");
    expect(body("setEditing(message);", 600)).toContain("artifacts: servesOtherComputer() ? [] : message.artifacts");
    // Sent or emptied on this Mac: the chips go with the text (another Computer's page never holds any).
    const emptied = sourceText.match(/update\(\{ text: "", files: \[\], chats: \[\][^)]*\)/g) ?? [];
    // Imagine's, the queue's, the stash's (a send through run.start keeps what came after its snapshot,
    // a voice call keeps everything but the words: artifactsReview.test.ts).
    expect(emptied.length).toBeGreaterThanOrEqual(3);
    for (const sent of emptied) expect(sent).toContain("artifacts: []");
    // A content check counts them: a draft of artifacts alone can be sent.
    expect(sourceText).toContain("|| !!draft.artifacts?.length || keptArtifacts.length > 0,");
  });
  it("through the queue: added and edited with them; an edit without them clears them in the core", async () => {
    const request = vi.fn(async (command: Record<string, unknown>) => ({ ...command, state: "queued", revision: 2 }));
    const queue = new MessageQueue({ request, mergeQueued: () => {} } as never);
    const selection = { provider: "claude", model: "m" } as ModelSelection;
    await queue.add("chat-1", { text: "Guarda", attachments: [], artifacts: [page, canvas], selection });
    expect(request.mock.calls[0]![0]).toMatchObject({ method: "queue.add", conversationId: "chat-1", artifacts: [page, canvas] });
    await queue.edit({ id: "q1", conversationId: "chat-1", revision: 1 } as never, { text: "Guarda", attachments: [], artifacts: [page], selection });
    expect(request.mock.calls[1]![0]).toMatchObject({ method: "queue.edit", artifacts: [page] });
    await queue.edit({ id: "q1", conversationId: "chat-1", revision: 2 } as never, { text: "Guarda", attachments: [], selection });
    expect(request.mock.calls[2]![0]).not.toHaveProperty("artifacts");
    await queue.add("chat-1", { text: "Senza", attachments: [], selection });
    expect(request.mock.calls[3]![0]).not.toHaveProperty("artifacts");
  });
});
