import { afterEach, describe, expect, it, vi } from "vitest";
import { ARTIFACT_DRAG_MIME, MAX_ARTIFACT_ATTACHMENTS, type ArtifactReference } from "@cadrega/contracts";
import {
  ARTIFACT_DRAG_TYPE,
  DRAG_GHOST_MAX,
  draggedArtifact,
  ghostScale,
  isArtifactDrag,
  onAttachArtifactRequest,
  requestAttachArtifact,
  startArtifactDrag,
  untilDragEnds,
} from "../artifactDrag";
import {
  ARTIFACT_DROP_HINT,
  artifactGlyph,
  artifactKindLabel,
  artifactTitle,
  judgeArtifactDrop,
  MAX_ARTIFACTS_REACHED,
  mergeDraftArtifacts,
  removeDraftArtifact,
} from "../artifactReferences";
import { REMOTE_DROP_REFUSED } from "../chatReferences";

/**
 * Artefatti v3: an artifact dragged out of a gallery travels as one JSON reference under its own
 * type (never as text, never as a file), with a smaller copy of its card in hand; a composer
 * judges the drop as it judges a chat's.
 */

const CANVAS = "4f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
const page: ArtifactReference = { kind: "page", id: "pg_1", title: "Piano di lancio", project: "/Users/me/app" };
const canvas: ArtifactReference = { kind: "canvas", id: CANVAS, title: "Onboarding", pages: 2, boards: 9 };
const board: ArtifactReference = { kind: "canvas", id: CANVAS, title: "Onboarding", pageId: "p2", boardId: "b7", boardTitle: "Login" };
const widget: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "item-9", title: "Vendite", sha256: "a".repeat(64), visualKind: "widget" };
const media: ArtifactReference = { kind: "media", id: "0b9c4a3e-5d6f-4a1b-8c2d-3e4f5a6b7c8d", name: "screen.png", mimeType: "image/png" };

/** A DataTransfer as the browser gives one to `dragstart`: what is set, kept by type. */
function transfer(withImage = true) {
  const data = new Map<string, string>();
  const dt = {
    data,
    effectAllowed: "uninitialized",
    get types() {
      return [...data.keys()];
    },
    setData: vi.fn((type: string, value: string) => void data.set(type, value)),
    getData: (type: string) => data.get(type) ?? "",
    ...(withImage ? { setDragImage: vi.fn() } : {}),
  };
  return dt;
}
const dragEvent = (dt: ReturnType<typeof transfer>) => ({ dataTransfer: dt }) as never;

/** Just enough of a page for the copy in hand: a body that takes it, elements that keep their style. */
function fakePage() {
  const appended: { style: { cssText: string }; remove: () => void; removed: boolean; children: unknown[] }[] = [];
  const element = () => {
    const el = {
      className: "",
      style: { cssText: "" },
      children: [] as unknown[],
      removed: false,
      attrs: new Map<string, string>(),
      setAttribute(k: string, v: string) {
        el.attrs.set(k, v);
      },
      append(child: unknown) {
        el.children.push(child);
      },
      remove() {
        el.removed = true;
      },
    };
    return el;
  };
  vi.stubGlobal("document", {
    body: { append: (node: (typeof appended)[number]) => void appended.push(node) },
    createElement: () => element(),
  });
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => frames.push(fn));
  const source = {
    getBoundingClientRect: () => ({ width: 320, height: 240 }),
    cloneNode: () => ({ ...element(), removeAttribute() {} }),
  };
  return { appended, frames, source: source as unknown as HTMLElement };
}

afterEach(() => vi.unstubAllGlobals());

describe("an artifact in hand", () => {
  it("travels as its compact JSON reference under its own type, copy only, nothing as plain text", () => {
    expect(ARTIFACT_DRAG_TYPE).toBe(ARTIFACT_DRAG_MIME);
    expect(ARTIFACT_DRAG_TYPE).toBe("application/x-cadrega-artifact");
    for (const ref of [page, canvas, board, widget, media]) {
      const dt = transfer();
      expect(startArtifactDrag(dragEvent(dt), ref)).toBe(true);
      expect(dt.types).toEqual([ARTIFACT_DRAG_TYPE]);
      expect(dt.types).not.toContain("text/plain");
      expect(dt.effectAllowed).toBe("copy");
      expect(JSON.parse(dt.data.get(ARTIFACT_DRAG_TYPE)!)).toEqual(ref);
      expect(isArtifactDrag(dt)).toBe(true);
      expect(draggedArtifact(dt)).toEqual(ref);
    }
  });
  it("drops what its schema does not know, cuts long words to size, and refuses what is not a reference", () => {
    const dt = transfer();
    startArtifactDrag(dragEvent(dt), { ...page, title: "x".repeat(900), extra: "<html>" } as never);
    const sent = JSON.parse(dt.data.get(ARTIFACT_DRAG_TYPE)!);
    expect(sent.title).toHaveLength(500);
    expect(sent).not.toHaveProperty("extra");
    const bad = transfer();
    expect(startArtifactDrag(dragEvent(bad), { kind: "page", id: "not a page id!", title: "x" } as never)).toBe(false);
    expect(bad.types).toEqual([]);
  });
  it("does not start on another Computer's page: a reference names no Computer", () => {
    vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Mac mini" } });
    const dt = transfer();
    expect(startArtifactDrag(dragEvent(dt), page)).toBe(false);
    expect(dt.types).toEqual([]);
  });
  it("is not read from another drag, nor from a broken or foreign payload", () => {
    const chat = transfer();
    chat.setData("application/x-cadrega-chat", JSON.stringify({ id: "c", title: "t" }));
    expect(isArtifactDrag(chat)).toBe(false);
    expect(draggedArtifact(chat)).toBeNull();
    const broken = transfer();
    broken.setData(ARTIFACT_DRAG_TYPE, "{nope");
    expect(draggedArtifact(broken)).toBeNull();
    const foreign = transfer();
    foreign.setData(ARTIFACT_DRAG_TYPE, JSON.stringify({ kind: "file", path: "/etc/passwd" }));
    expect(draggedArtifact(foreign)).toBeNull();
  });
});

describe("the copy in hand", () => {
  it("is smaller than the card: at most 0.68 of it and 136 px on its longest side, never under 72", () => {
    expect(ghostScale(100, 80)).toBeCloseTo(0.72, 5);
    expect(ghostScale(320, 240)).toBeCloseTo(DRAG_GHOST_MAX / 320, 5);
    expect(320 * ghostScale(320, 240)).toBeLessThanOrEqual(DRAG_GHOST_MAX);
    expect(150 * ghostScale(150, 100)).toBeCloseTo(102, 0);
    expect(ghostScale(40, 30)).toBe(1);
  });
  it("is a scaled, rounded, lifted copy of the card set as the drag picture at its centre, gone on the next frame", () => {
    const { appended, frames, source } = fakePage();
    const dt = transfer();
    startArtifactDrag(dragEvent(dt), canvas, source);
    expect(appended).toHaveLength(1);
    const ghost = appended[0]!;
    expect(ghost.style.cssText).toMatch(/width:136px;height:102px/);
    expect(ghost.style.cssText).toMatch(/border-radius:10px/);
    expect(ghost.style.cssText).toMatch(/box-shadow:/);
    expect(ghost.style.cssText).toMatch(/top:-10000px/);
    expect(dt.setDragImage).toHaveBeenCalledWith(ghost, 68, 51);
    const copy = ghost.children[0] as { style: { cssText: string } };
    expect(copy.style.cssText).toMatch(/transform:scale\(0\.425\)/);
    expect(ghost.removed).toBe(false);
    frames.forEach((f) => f());
    expect(ghost.removed).toBe(true);
  });
  it("leaves the browser's own picture where there is no setDragImage, the data still set", () => {
    const { appended, source } = fakePage();
    const dt = transfer(false);
    expect(startArtifactDrag(dragEvent(dt), page, source)).toBe(true);
    expect(appended).toHaveLength(0);
    expect(draggedArtifact(dt)).toEqual(page);
  });
});

describe("a composer's verdict on a dropped artifact", () => {
  it("attaches on this Mac, once by its key, and refuses another Computer's page in the chat drag's words", () => {
    expect(judgeArtifactDrop({ ref: page, current: [], remote: false })).toEqual({ kind: "attach", artifacts: [page] });
    expect(judgeArtifactDrop({ ref: { ...page, title: "Renamed" }, current: [page], remote: false })).toEqual({ kind: "duplicate" });
    // A board and its whole canvas are two pointers.
    expect(judgeArtifactDrop({ ref: board, current: [canvas], remote: false })).toEqual({ kind: "attach", artifacts: [canvas, board] });
    expect(judgeArtifactDrop({ ref: page, current: [], remote: true })).toEqual({ kind: "refuse", words: REMOTE_DROP_REFUSED });
    expect(judgeArtifactDrop({ ref: page, current: [], remote: false, imagine: true })).toEqual({ kind: "ignore" });
    expect(judgeArtifactDrop({ ref: null, current: [], remote: false })).toEqual({ kind: "ignore" });
    const full = Array.from({ length: MAX_ARTIFACT_ATTACHMENTS }, (_, i): ArtifactReference => ({ kind: "page", id: `p${i}`, title: `P${i}` }));
    expect(judgeArtifactDrop({ ref: page, current: full, remote: false })).toEqual({ kind: "refuse", words: MAX_ARTIFACTS_REACHED });
  });
  it("merges and removes by key only, capped", () => {
    expect(mergeDraftArtifacts([page, canvas], [canvas, widget])).toEqual([page, canvas, widget]);
    expect(removeDraftArtifact([page, canvas, board], board)).toEqual([page, canvas]);
    const many = Array.from({ length: 20 }, (_, i): ArtifactReference => ({ kind: "page", id: `p${i}`, title: `P${i}` }));
    expect(mergeDraftArtifacts(undefined, many)).toHaveLength(MAX_ARTIFACT_ATTACHMENTS);
  });
  it("names each kind for its chip", () => {
    expect([page, canvas, board, widget, media].map(artifactKindLabel)).toEqual(["Pagina", "Canvas", "Tavola", "Widget", "Media"]);
    expect([page, canvas, board, widget, media].map(artifactGlyph)).toEqual(["codexPage", "codexCanvas", "cxArtboard", "codexWidget", "image"]);
    expect(artifactTitle(board)).toBe("Login · Onboarding");
    expect(artifactTitle(media)).toBe("screen.png");
    expect(ARTIFACT_DROP_HINT).toBe("Rilascia per allegare il riferimento");
  });
});

describe("«Allega alla chat» in the same page", () => {
  it("goes to the composer of the chat it names, once", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const mine = vi.fn(),
      other = vi.fn();
    const offOther = onAttachArtifactRequest((id) => id === "other", other);
    const offMine = onAttachArtifactRequest((id) => id === "chat-1", mine);
    expect(requestAttachArtifact(page, "chat-1")).toBe(true);
    expect(mine).toHaveBeenCalledWith(page);
    expect(other).not.toHaveBeenCalled();
    offMine();
    expect(requestAttachArtifact(page, "chat-1")).toBe(false);
    offOther();
  });
});

describe("the dimmed card in hand", () => {
  /** A window's events, and the frame the pointer's watch waits for. */
  const setup = () => {
    const target = new EventTarget();
    let frame: (() => void) | null = null;
    const ended = vi.fn();
    const stop = untilDragEnds(target, ended, (fn) => {
      frame = fn;
      return () => (frame = null);
    });
    return { target, ended, stop, frame: () => frame?.() };
  };
  it("comes back at the drag's end or a drop in the page, once", () => {
    const a = setup();
    a.target.dispatchEvent(new Event("dragend"));
    a.target.dispatchEvent(new Event("drop"));
    expect(a.ended).toHaveBeenCalledOnce();
    const b = setup();
    b.target.dispatchEvent(new Event("drop"));
    expect(b.ended).toHaveBeenCalledOnce();
  });
  it("comes back at the first pointer move after the drag when its tile left the page (no dragend), never on the press that began it", () => {
    const c = setup();
    c.target.dispatchEvent(new Event("pointermove"));
    expect(c.ended).not.toHaveBeenCalled();
    c.frame();
    c.target.dispatchEvent(new Event("mousemove"));
    expect(c.ended).toHaveBeenCalledOnce();
  });
  it("stops watching when the drag is over by other means", () => {
    const d = setup();
    d.stop();
    d.frame();
    d.target.dispatchEvent(new Event("dragend"));
    d.target.dispatchEvent(new Event("pointerdown"));
    expect(d.ended).not.toHaveBeenCalled();
  });
});

describe("a media pill on a sent message", () => {
  it("opens the picture in the window's viewer by its attachment id, as a message's attachment does; nothing for a file it cannot show", async () => {
    // No thumbnail of it in view: the viewer simply appears (media/viewer.ts `openImage`).
    vi.stubGlobal("document", { querySelectorAll: () => [] });
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    const { openArtifact, artifactOpens } = await import("../artifacts/openArtifact");
    const { viewer } = await import("../media/viewer");
    const client = {} as never;
    expect(artifactOpens(media)).toBe(true);
    expect(openArtifact(client, { ...media, conversationId: "chat-1" })).toBe(true);
    expect(viewer.get()).toEqual({ conversationId: "chat-1", images: [{ id: media.id, name: "screen.png", size: 0, type: "image/png" }], index: 0 });
    viewer.set(null);
    const pdf: ArtifactReference = { kind: "media", id: "x1", name: "report.pdf", mimeType: "application/pdf" };
    expect(artifactOpens(pdf)).toBe(false);
    expect(openArtifact(client, pdf)).toBe(false);
    expect(viewer.get()).toBeNull();
    // Another Computer's page: its window's viewer is not opened for it (Attachments.tsx).
    vi.stubGlobal("window", { cadregaDesktop: { inWindow: true } });
    expect(artifactOpens(media)).toBe(false);
    expect(artifactOpens(page)).toBe(true);
  });
});
