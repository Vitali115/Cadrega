import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Delivery 3, the viewer of a browser tab of another Computer (BrowserViewer.tsx), before any window:
 * what it shows from the shell's word alone (cards, watching, holding, the pause), how it fits the
 * picture (the margins outside it), and what it says of the roads and of an input not arrived. Its
 * drawing and acknowledgements are a window's (Chromium's decode and rendering step): the scenes'.
 */
vi.mock("../inWindow", () => ({ otherComputer: () => "Mac mini", inOtherWindow: () => true }));
vi.mock("./bridge", () => ({ shell: { request: async () => {} } }));
vi.mock("./computerPage", () => ({ useWindowLook: () => {} }));
vi.mock("./hooks", () => ({ useSurfaceContext: () => ({}) }));

const { BrowserViewer, COMPUTER_BROWSER_VIEW, cardWords, droppedWords, fitBox, presentedRequest, roadWords, viewerState, waitingShown, wantsPicture } = await import("./BrowserViewer");
const { shellRequestSchema } = await import("@cadrega/contracts");

const ROW = "3f2c1e9a-0b4d-4c8e-9f7a-1d2e3c4b5a69";
const shown = (over: Record<string, unknown> = {}) => ({
  id: ROW,
  pageId: "p1",
  pageLife: 1,
  document: 2,
  geometry: 1,
  controlGeneration: 3,
  controlling: false,
  agentWaiting: false,
  card: null,
  paused: false,
  ...over,
}) as Parameters<typeof viewerState>[0];
const draw = (s: ReturnType<typeof shown> | null, visible = true, initialWaiting: "picture" | "none" | null = null) =>
  renderToStaticMarkup(createElement(BrowserViewer, { row: ROW, shown: s, visible, road: { send: () => {}, on: () => () => {} }, present: () => {}, name: "Mac mini", initialWaiting }));

describe("the viewer, from the shell's word alone", () => {
  it("is the tab `browser/<row id>` and nothing else", () => {
    expect(COMPUTER_BROWSER_VIEW.exec(`browser/${ROW}`)?.[1]).toBe(ROW);
    expect(COMPUTER_BROWSER_VIEW.test("browser/x")).toBe(false);
    expect(COMPUTER_BROWSER_VIEW.test(`browser/${ROW}/more`)).toBe(false);
  });

  it("a card in place of the picture: the switch off says where it is turned on; the others say why; no picture is wanted", () => {
    const off = draw(shown({ card: "off" }));
    expect(off).toContain('data-viewer-state="card"');
    expect(off).toContain("Impostazioni › Computer › Browser da altri Computer");
    expect(off).toContain("Mac mini");
    expect(off).toContain('style="display:none"');
    expect(cardWords("old", "Mac mini")).toContain("versione");
    expect(cardWords("saved", "Mac mini")).toContain("indirizzo salvato");
    expect(cardWords("closed", "Mac mini")).toContain("chiusa");
    for (const card of ["off", "old", "saved", "closed"] as const) expect(wantsPicture(shown({ card }), true)).toBe(false);
  });

  it("watching, holding, the pause: the state the readers see; the picture wanted only when shown, live and not paused", () => {
    expect(draw(shown())).toContain('data-viewer-state="watching"');
    expect(draw(shown({ controlling: true }))).toContain('data-viewer-state="controlling"');
    expect(draw(shown({ paused: true }))).toContain('data-viewer-state="paused"');
    expect(draw(null)).toContain('data-viewer-state="none"');
    expect(wantsPicture(shown(), true)).toBe(true);
    expect(wantsPicture(shown(), false)).toBe(false);
    expect(wantsPicture(shown({ paused: true }), true)).toBe(false);
    expect(wantsPicture(shown({ pageId: null }), true)).toBe(false);
    expect(wantsPicture(null, true)).toBe(false);
  });

  it("says what is aimable with the visit beside the action, on a frame and on the interruption, as the contract reads it", () => {
    const frame = presentedRequest(4, { pageId: "p1", pageLife: 1, document: 2, geometry: 1 });
    expect(frame).toEqual({ action: "browser.presented", exposure: 4, presented: { pageId: "p1", pageLife: 1, document: 2, geometry: 1 } });
    expect(shellRequestSchema.safeParse(frame).success).toBe(true);
    expect(shellRequestSchema.safeParse(presentedRequest(4, null)).success).toBe(true);
  });

  it("fits the picture whole and centred: the margins are outside it", () => {
    expect(fitBox({ width: 800, height: 600 }, { width: 1600, height: 800 })).toEqual({ x: 0, y: 100, width: 800, height: 400 });
    expect(fitBox({ width: 800, height: 600 }, { width: 600, height: 900 })).toEqual({ x: 200, y: 0, width: 400, height: 600 });
    expect(fitBox({ width: 0, height: 600 }, { width: 600, height: 900 })).toBeNull();
  });

  it("says the roads: the picture's down, the commands' down, a refusal; and an input not arrived", () => {
    expect(roadWords("interrupted", undefined, "Mac mini")).toBe("Immagine interrotta");
    expect(roadWords("closed", "commands", "Mac mini")).toContain("non risponde");
    expect(roadWords("refused", "busy", "Mac mini")).toContain("riprovo");
    expect(roadWords("open", undefined, "Mac mini")).toBeNull();
    expect(roadWords("closed", "off", "Mac mini")).toBeNull();
    expect(droppedWords("stale")).toBe("Gesto non arrivato: la pagina è cambiata.");
    expect(droppedWords("notHolder")).toContain("controllo");
    expect(droppedWords("large")).toContain("lungo");
    expect(droppedWords("empty")).toBeNull();
  });
});

describe("never an empty panel: the waiting words in place of a picture that has not come", () => {
  it("say by name that it waits, then that none comes, with «Riprova» and, while holding, «Ricarica»; readable by the reader", () => {
    const slow = draw(shown({ controlling: true }), true, "picture");
    expect(slow).toContain('data-viewer-waiting="picture"');
    expect(slow).toContain("In attesa dell&#x27;immagine da «Mac mini»…");
    expect(slow).not.toContain("data-viewer-retry");
    const none = draw(shown({ controlling: true }), true, "none");
    expect(none).toContain('data-viewer-waiting="none"');
    expect(none).toContain("Da «Mac mini» non arriva l&#x27;immagine.");
    expect(none).toContain("data-viewer-retry");
    expect(none).toContain("data-viewer-reload");
    // Watching: no reload of a page this window does not hold.
    expect(draw(shown(), true, "none")).not.toContain("data-viewer-reload");
  });

  it("never under a card, nor when the picture is not wanted", () => {
    expect(draw(shown({ card: "off" }), true, "none")).not.toContain("data-viewer-waiting-words");
    expect(draw(shown({ card: "off" }), true, "none")).toContain('data-viewer-waiting=""');
    expect(draw(shown({ paused: true }), true, "none")).not.toContain("data-viewer-waiting-words");
    expect(waitingShown("none", "closed", true)).toBeNull();
    expect(waitingShown("picture", null, false)).toBeNull();
    expect(waitingShown("picture", null, true)).toBe("picture");
  });
});
