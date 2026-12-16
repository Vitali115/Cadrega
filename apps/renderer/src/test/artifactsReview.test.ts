import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { MAX_ARTIFACT_ATTACHMENTS, type ArtifactReference, type ChatReference, type SpazioPageSummary } from "@cadrega/contracts";
import { ARTIFACT_DRAG_TYPE, draggedArtifact, isArtifactDrag, onAttachArtifactRequest, requestAttachArtifact, startArtifactDrag } from "../artifactDrag";
import { artifactsLeftOut, artifactsOver, judgeArtifactDrop, leftAfterSend, MAX_ARTIFACTS_REACHED, mergeDraftArtifacts } from "../artifactReferences";
import { REMOTE_DROP_REFUSED } from "../chatReferences";
import { inOtherWindow, servesOtherComputer } from "../inWindow";
import { PagingUntilShown } from "../artifacts/artifactData";

/**
 * Artefatti v3, the independent reading of the first round: the «Apri» window serving another
 * Computer, «Tutti» paging on through pages of board widgets, the cap of twelve on a restore and a
 * fill, a drop while a send is on its way, an edit's end, a voice call, a page that cannot be read.
 * The Composer's own pieces are compiled from its source (as composerRemoteDrop.test.ts does).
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
const text = (n: ts.Node) => n.getText(source);
/** A `const name = …` of Composer.tsx (the first, or the first whose value holds `holding`), run with `scope`. */
function constant(name: string, scope: Record<string, unknown>, holding?: string) {
  const decl = find(source, (n) => ts.isVariableDeclaration(n) && text(n.name) === name && (!holding || text(n).includes(holding))) as ts.VariableDeclaration;
  return run(`const ${name} = ${text(decl.initializer!)}; return ${name};`, scope);
}
function declared(name: string, scope: Record<string, unknown>) {
  const decl = find(source, (n) => ts.isFunctionDeclaration(n) && n.name?.text === name)!;
  return run(`${text(decl)}; return ${name};`, scope);
}
function run(code: string, scope: Record<string, unknown>) {
  const js = ts.transpile(code, { target: ts.ScriptTarget.ES2022 });
  return Function(...Object.keys(scope), js)(...Object.values(scope));
}

const page = (n: number): ArtifactReference => ({ kind: "page", id: `p${n}`, title: `Pagina ${n}` });
const pages = (from: number, count: number) => Array.from({ length: count }, (_, i) => page(from + i));
const chat = (id: string): ChatReference => ({ id, title: id });
/** The «Apri» window on another Computer: its helper names that Computer; it is not a page inside this window. */
const apriWindow = () => vi.stubGlobal("window", Object.assign(new EventTarget(), { cadregaDesktop: { computer: "Mac mini", inWindow: false } }));
const thisMac = () => vi.stubGlobal("window", Object.assign(new EventTarget(), { cadregaDesktop: {} }));

afterEach(() => vi.unstubAllGlobals());

describe("1. the «Apri» window serving another Computer", () => {
  it("is a window serving another Computer that is not a page inside this one", () => {
    apriWindow();
    expect(servesOtherComputer()).toBe(true);
    expect(inOtherWindow()).toBe(false);
  });
  it("starts no artifact drag, and its gallery tiles are not draggable", async () => {
    apriWindow();
    const data = new Map<string, string>();
    const dt = { setData: (t: string, v: string) => void data.set(t, v), effectAllowed: "", types: [] as string[] };
    expect(startArtifactDrag({ dataTransfer: dt } as never, page(1))).toBe(false);
    expect(data.size).toBe(0);
    const { GalleryGrid } = await import("../gallery/GalleryGrid");
    const { arrange } = await import("../gallery/layout");
    const items = [{ id: "a", title: "A", width: 100, height: 100 }];
    const grid = () =>
      renderToStaticMarkup(
        createElement(GalleryGrid, {
          label: "Artefatti",
          items,
          arrangement: arrange(800, 4, "fit", false, 1),
          viewport: 600,
          thumb: () => null,
          aspect: () => 1,
          selected: -1,
          onSelect: () => {},
          onStep: () => {},
          onSize: () => {},
          drag: () => ({ ref: page(1) }),
        } as never) as ReactElement,
      );
    expect(grid()).not.toContain('draggable="true"');
    thisMac();
    expect(grid()).toContain('draggable="true"');
  });
  it("refuses an artifact drag over its composer in the other-Computer page's words and cue; a chat drag there is as before", () => {
    apriWindow();
    const isChatDrag = (dt: { types: string[] }) => dt.types.includes("application/x-cadrega-chat");
    const scope = { isChatDrag, isArtifactDrag, imagine: undefined, inOtherWindow, servesOtherComputer };
    const droppable = constant("droppable", scope);
    const refused = constant("refusedChatDrag", scope);
    const artifact = { types: [ARTIFACT_DRAG_TYPE] };
    expect(droppable(artifact)).toBe(false);
    expect(refused(artifact)).toBe(true);
    expect(droppable({ types: ["application/x-cadrega-chat"] })).toBe(true);
    // Dropped anyway: refused in words, nothing attached.
    const update = vi.fn();
    const error = new Cell<string | null>(null);
    const decl = find(source, (n) => ts.isJsxAttribute(n) && text(n.name) === "onDrop") as ts.JsxAttribute;
    const onDrop = run(`const onDrop = ${text((decl.initializer as ts.JsxExpression).expression!)}; return onDrop;`, {
      depth: { current: 1 },
      setDragging: () => {},
      isChatDrag,
      isArtifactDrag,
      draggedArtifact,
      judgeArtifactDrop,
      mergeDraftArtifacts,
      latest: { current: { artifacts: [] } },
      imagine: undefined,
      servesOtherComputer,
      client: { error },
      update,
      input: { current: null },
      dropSources: () => {
        throw new Error("read as files");
      },
    });
    const data = new Map([[ARTIFACT_DRAG_TYPE, JSON.stringify(page(1))]]);
    onDrop({ preventDefault() {}, dataTransfer: { types: [...data.keys()], getData: (t: string) => data.get(t) ?? "" } });
    expect(error.get()).toBe(REMOTE_DROP_REFUSED);
    expect(update).not.toHaveBeenCalled();
  });
  it("does not take «Allega alla chat» there; this Mac's composer does", () => {
    const effectCall = find(source, (n) => ts.isCallExpression(n) && text(n.expression) === "useEffect" && text(n.arguments[0]!).includes("onAttachArtifactRequest(")) as ts.CallExpression;
    const effect = (owner: { update: ReturnType<typeof vi.fn> }) =>
      run(`return ${text(effectCall.arguments[0]!)};`, {
        edit: undefined,
        imagine: undefined,
        toOther: false,
        servesOtherComputer,
        onAttachArtifactRequest,
        attachedConversation: "chat-1",
        judgeArtifactDrop,
        latest: { current: { artifacts: [] } },
        client: { error: new Cell(null) },
        owner,
        mergeDraftArtifacts,
      });
    apriWindow();
    const there = { update: vi.fn() };
    expect(effect(there)()).toBeUndefined();
    expect(requestAttachArtifact(page(1), "chat-1")).toBe(false);
    expect(there.update).not.toHaveBeenCalled();
    thisMac();
    const here = { update: vi.fn() };
    const off = effect(here)();
    expect(requestAttachArtifact(page(1), "chat-1")).toBe(true);
    expect(here.update).toHaveBeenCalledOnce();
    off();
  });
});

describe("2. «Tutti» pages on through pages it shows nothing of", () => {
  it("after the grid's ask, a page of board widgets alone asks the next one, until one shows something or none is left", () => {
    const paging = new PagingUntilShown();
    // Nothing asked: nothing to do, whatever comes.
    expect(paging.seen({ entries: 60, shown: 8, done: false })).toBe(false);
    paging.ask(60, 8);
    // The page has not come yet.
    expect(paging.seen({ entries: 60, shown: 8, done: false })).toBe(false);
    // 60 boards, hidden in «Tutti»: shown did not grow, the grid would never ask again.
    expect(paging.seen({ entries: 120, shown: 8, done: false })).toBe(true);
    expect(paging.seen({ entries: 180, shown: 8, done: false })).toBe(true);
    // A page that shows something: the grid takes over.
    expect(paging.seen({ entries: 240, shown: 11, done: false })).toBe(false);
    expect(paging.waiting).toBe(false);
    expect(paging.seen({ entries: 300, shown: 11, done: false })).toBe(false);
    // None left: the ask ends.
    paging.ask(300, 11);
    expect(paging.seen({ entries: 330, shown: 11, done: true })).toBe(false);
    expect(paging.waiting).toBe(false);
  });
  it("is the view's own, given to the gallery in place of the widgets' `more`", () => {
    const view = readFileSync(new URL("../artifacts/ArtifactsView.tsx", import.meta.url), "utf8");
    expect(view).toContain('paging: { done: widgets.done, more: moreWidgets, loading: t("artifacts.view.loadingMore") }');
    const itWorkspace = JSON.parse(readFileSync(new URL("../../../../packages/i18n/locales/it/workspace.json", import.meta.url), "utf8"));
    expect(itWorkspace["artifacts.view.loadingMore"]).toBe("Carico altri artefatti…");
    expect(view).toContain("if (paging.current.seen({ entries: widgets.entries.length, shown: items.length, done: widgets.done || !withWidgets })) widgets.more();");
  });
});

describe("3. the cap of twelve on a restore and on a message put back", () => {
  it("a stash entry that would go over stays in the stash, said; one that fits comes back whole", () => {
    const restore = (current: ArtifactReference[], entryArtifacts: ArtifactReference[]) => {
      const entry = { id: "s1", text: "", attachments: [], artifacts: entryArtifacts };
      const take = vi.fn(() => entry);
      const error = new Cell<string | null>(null);
      let draft = { text: "", files: [] as unknown[], chats: [] as ChatReference[], artifacts: current };
      const fn = declared("restoreStash", {
        toOther: false,
        isLocked: () => false,
        key: "chat-1",
        whenUnlocked: () => {},
        latest: { current: draft },
        stash: { entries: new Cell([entry]), take },
        busy: false,
        MAX_ATTACHMENTS: 10,
        client: { error },
        totalSize: () => 0,
        MAX_MESSAGE_ATTACHMENT_BYTES: 1,
        ATTACHMENT_LIMITS: "",
        artifactsOver,
        MAX_ARTIFACTS_REACHED,
        flushSync: (f: () => void) => f(),
        update: (change: (d: typeof draft) => Partial<typeof draft>) => (draft = { ...draft, ...change(draft) }),
        withChats: (a: unknown) => a,
        conversation: { id: "chat-1" },
        mergeDraftArtifacts,
        setStashAnchor: () => {},
        input: { current: null },
      });
      fn("s1", new Set());
      return { take, error: error.get(), artifacts: draft.artifacts };
    };
    const over = restore(pages(0, 10), pages(100, 5));
    expect(over.take).not.toHaveBeenCalled();
    expect(over.error).toBe(MAX_ARTIFACTS_REACHED);
    expect(over.artifacts).toHaveLength(10);
    // The same artifact twice counts once.
    const fits = restore(pages(0, 10), [page(0), page(1), page(100), page(101)]);
    expect(fits.take).toHaveBeenCalledOnce();
    expect(fits.error).toBeNull();
    expect(fits.artifacts).toHaveLength(MAX_ARTIFACT_ATTACHMENTS);
  });
  it("a message put back (a steer taken back, a fork) comes back with what fits, and says how many did not", () => {
    const error = new Cell<string | null>(null);
    let draft = { text: "già scritto", files: [] as unknown[], chats: [] as ChatReference[], artifacts: pages(0, 10) };
    const fills = new Map([["chat-1", { text: "ripreso", files: [], artifacts: pages(100, 5) }]]);
    const take = constant(
      "take",
      {
        key: "chat-1",
        fills,
        toOther: false,
        isLocked: () => false,
        latest: { current: draft },
        update: (change: Partial<typeof draft>) => (draft = { ...draft, ...change }),
        withChats: (a: unknown) => a,
        conversation: { id: "chat-1" },
        mergeDraftArtifacts,
        artifactsOver,
        artifactsLeftOut,
        client: { error },
        input: { current: null },
      },
      "fills.get(target)",
    );
    take("chat-1");
    expect(draft.text).toBe("già scritto\n\nripreso");
    expect(draft.artifacts).toHaveLength(MAX_ARTIFACT_ATTACHMENTS);
    expect(error.get()).toBe(artifactsLeftOut(3));
    expect(error.get()).toBe("3 artefatti non sono stati rimessi nel messaggio: un messaggio ne allega al massimo 12.");
  });
});

describe("4. a drop while a send is on its way", () => {
  it("keeps what was attached after the snapshot, chats and artifacts alike, never what was sent", () => {
    const sent = { chats: [chat("a")], artifacts: [page(1)] };
    expect(leftAfterSend({ chats: [chat("a"), chat("b")], artifacts: [page(1), page(2)] }, sent)).toEqual({ chats: [chat("b")], artifacts: [page(2)] });
    expect(leftAfterSend({ chats: [chat("a")], artifacts: [page(1)] }, sent)).toEqual({ chats: [], artifacts: [] });
  });
  it("in this chat's draft; from a new chat's page, into the chat its message made", () => {
    const after = sourceText.slice(sourceText.indexOf('method: "run.start",'), sourceText.indexOf("await onCreated(c.id, undefined, placeVisit);"));
    expect(after).toContain("const left = leftAfterSend(latest.current, snapshot);");
    expect(after).toContain('update(conversation ? { text: "", modes: undefined, files: [], ...left } : { text: "", files: [], chats: [], artifacts: [], modes: undefined });');
    expect(after).toContain("keepDraft(c.id, { ...into, chats: withChats(into.chats, left.chats, c.id), artifacts: mergeDraftArtifacts(into.artifacts, left.artifacts) });");
    expect(after).not.toContain('update({ text: "", files: [], chats: [], artifacts: [] });\n      edit?.onClose(true);');
  });
});

describe("5. the end of a queued row's edit", () => {
  it("gives back the draft from before it, with none of the row's chats or artifacts when that draft had none", () => {
    const run5 = (previous: unknown) => {
      const update = vi.fn();
      const finishEdit = constant("finishEdit", { beforeEdit: { current: previous }, setEditing: () => {}, update });
      finishEdit();
      return update.mock.calls[0]![0];
    };
    // A new chat's draft (Composer's own, after a first message) has no chats nor artifacts key.
    expect(run5({ text: "", files: [], selection: { provider: "codex" } })).toEqual({ text: "", files: [], selection: { provider: "codex" }, chats: [], artifacts: [] });
    expect(run5({ text: "x", files: [], artifacts: [page(1)], chats: [chat("a")] })).toMatchObject({ artifacts: [page(1)], chats: [chat("a")] });
    expect(run5(null)).toEqual({ text: "", files: [], chats: [], artifacts: [] });
  });
});

describe("6. a voice call", () => {
  it("sends the words only and keeps what is attached in the draft", async () => {
    const update = vi.fn();
    const said = vi.fn(async () => {});
    const sendToVoice = constant("sendToVoice", {
      latest: { current: { text: "  guarda questo  ", files: [{ id: "f" }], chats: [chat("a")], artifacts: [page(1)] } },
      voiceSession: () => ({ text: said }),
      update,
      client: { error: new Cell(null) },
    });
    await sendToVoice();
    expect(said).toHaveBeenCalledWith("guarda questo");
    expect(update).toHaveBeenCalledWith({ text: "" });
  });
  it("offers no send for what is attached alone: the call's own button instead", () => {
    const action = (draftText: string) =>
      constant("action", {
        inOtherWindow: () => false,
        inCall: true,
        callElsewhere: false,
        hasContent: true,
        draft: { text: draftText },
        call: { phase: "active" },
        dictating: false,
        editing: null,
        stoppable: false,
        resumable: false,
        realtime: true,
      });
    expect(action("")).toBe("voiceEnd");
    expect(action("ciao")).toBe("voiceSend");
  });
});

describe("7. a page that cannot be read", () => {
  it("shows «Pagina non disponibile» under its title instead of a sheet loading for ever; gone pages too", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    const { spazioStore } = await import("../spazio/store");
    const { PagePreview } = await import("../artifacts/PagePreview");
    const summary: SpazioPageSummary = { id: "pg_x", title: "Piano", createdAt: 1, updatedAt: 2, updatedBy: { kind: "user" }, revision: 1, blocks: 3, preview: [{ type: "text", text: "riga" }] };
    const failing = { request: vi.fn(async () => Promise.reject(new Error("no core"))), pushes: new Set() } as never;
    spazioStore(failing).doc("pg_x");
    await new Promise((r) => setTimeout(r, 0));
    const html = renderToStaticMarkup(createElement(PagePreview, { client: failing, page: summary, settled: true }));
    expect(html).toContain("Pagina non disponibile");
    expect(html).toContain('<h1 class="ar-page-title">Piano</h1>');
    expect(html).not.toContain("ar-sheet");
    const gone = { request: vi.fn(async () => null), pushes: new Set() } as never;
    spazioStore(gone).doc("pg_x");
    await new Promise((r) => setTimeout(r, 0));
    expect(renderToStaticMarkup(createElement(PagePreview, { client: gone, page: summary, settled: true }))).toContain("Pagina non disponibile");
    // While it is being read: its sheet.
    const slow = { request: vi.fn(() => new Promise(() => {})), pushes: new Set() } as never;
    expect(renderToStaticMarkup(createElement(PagePreview, { client: slow, page: summary, settled: true }))).toContain("ar-sheet");
  });
});
