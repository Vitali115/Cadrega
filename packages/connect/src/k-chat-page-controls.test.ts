import React from "react";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { t } from "@cadrega/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { inOtherWindow } from "../../../apps/renderer/src/inWindow";
import { HELPER_METHODS, HELPER_ROUTES } from "./helper-table";
import { component, find, text } from "./k-chat-rig";

/**
 * Controls of another Computer's composer page that led to a refusal, or to nothing (the sweep in
 * docs/chat-studio-azioni.md, «Cosa si può toccare nella pagina di Studio»; the conductor's
 * decisions of 22 November), each taken from its source and run in Studio's page and in this Mac's:
 * - B: a voice call held on Studio: «Invia questa richiesta», «Usa Immediato», «Ho capito» are not
 *   shown (the door refuses `voice.*`); the orb stays, as the call's state;
 * - C: an image chip opens the page's own preview, read by `attachments.file`, not the window's
 *   viewer (`overlay.open`, which the window does not serve to another Computer's page); the
 *   activity panel's media thumbnails are shown, not opened;
 * - D: the activity panel's widget cards: the poster stays, not opened (no widget viewer in the
 *   composer page; the door refuses `widgets.page`, `widgets.stream`).
 * The question card's microphone (E) is in k-chat-question.test.ts; the picker's row of a provider
 * signed out there (A) in k-chat-model.test.ts.
 */
afterEach(() => vi.unstubAllGlobals());

const studioPage = () => vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
const thisMac = () => vi.stubGlobal("window", { cadregaDesktop: {} });

/** The voice stage (VoiceStage.tsx, its own code) of a Codex chat whose call is active, with an offer held. */
function voiceStage() {
  const sent: string[] = [];
  const draw = component("voice/VoiceStage.tsx", "function VoiceStage(", "\n  );\n}", "VoiceStage", {
    React, inOtherWindow, useLayoutEffect() {},
    voiceSession: () => ({ state: new Cell({ phase: "idle" }), levels: () => [] }),
    // No floating call in this window. The active call comes from the chat.
    callStore: () => ({ hosted: false, state: new Cell({ phase: "idle" }) }),
    voiceSettings: () => ({ state: new Cell({ effortNotice: true, effortNoticeDismissed: false }), load() {}, save: () => { sent.push("voice.settings.save"); } }),
    voiceOffers: () => ({ state: new Cell({ "synthetic-chat": { id: "offer", text: "synthetic words", callId: "call" } }), send: async () => { sent.push("voice.text"); } }),
    useVoiceLook: () => ({}), VoiceOrb: () => null, BOX: 132, DOT: 59, SLOW_EFFORTS: new Set(["", "none", "minimal", "low"]),
  });
  const client = { request: async (c: { method: string }) => { sent.push(c.method); }, error: { set() {} } };
  const tree = draw({ client, conversation: { id: "synthetic-chat", provider: "codex", effort: "high", voice: "active" } });
  const button = (label: string) => find(tree, (node) => node.type === "button" && text(node) === label);
  return {
    stage: !!find(tree, (node) => typeof node.props?.className === "string" && node.props.className.startsWith("voice-stage")),
    orb: !!find(tree, (node) => node.props?.className === "voice-orb-box" && !node.props.hidden) &&
      !!find(tree, (node) => node.props?.className === "voice-orb-layer"),
    buttons: ["Invia questa richiesta", "Usa Immediato", "Ho capito"].filter((label) => button(label)),
    press: (label: string) => button(label).props.onClick(),
    sent,
  };
}

it("B: a voice call held on Studio shows its orb in Studio's page, and none of the buttons its door refuses", () => {
  studioPage();
  const v = voiceStage();
  expect(v).toMatchObject({ stage: true, orb: true, buttons: [] });
  for (const method of ["voice.text", "voice.effort", "voice.settings.save"]) expect(HELPER_METHODS[method]).toEqual({ kind: "refused", why: "voice" });
});

it("B: this Mac's voice stage keeps its three buttons, each as before", async () => {
  thisMac();
  const v = voiceStage();
  expect(v).toMatchObject({ stage: true, orb: true, buttons: ["Invia questa richiesta", "Usa Immediato", "Ho capito"] });
  v.press("Invia questa richiesta");
  v.press("Usa Immediato");
  v.press("Ho capito");
  await Promise.resolve();
  expect(v.sent).toEqual(["voice.text", "voice.effort", "voice.settings.save"]);
});

/** A draft's image chip (Attachments.tsx, its own code): pressed, what opens. */
function imageChip() {
  const viewer: unknown[] = [];
  const draw = component("Attachments.tsx", "function Attachments(", "\n  );\n}", "Attachments", {
    React, inOtherWindow, openImage: (request: unknown) => viewer.push(request), useFrontOnly: () => true,
    createPortal: (node: unknown) => node, document: { body: {}, activeElement: null },
    Icon: () => null, fileSize: () => "1 KB", isViewable: (type: string) => /^image\//.test(type),
  });
  const props = {
    files: [{ id: "synthetic-image", name: "synthetic.png", type: "image/png", size: 1024 }],
    client: { transport: { attachmentURL: (id: string) => `/attachments/${id}` } },
  };
  find(draw(props), (node) => node.props?.className === "attachment-preview").props.onClick({ currentTarget: { querySelector: () => null } });
  const lightbox = find(draw(props), (node) => node.props?.className === "attachment-lightbox");
  return { viewer, lightbox: lightbox ? find(lightbox, (node) => node.type === "img")?.props.src : undefined };
}

it("C: an image chip in Studio's page opens the page's own preview, read by attachments.file", () => {
  studioPage();
  expect(imageChip()).toEqual({ viewer: [], lightbox: "/attachments/synthetic-image" });
  expect(HELPER_ROUTES["attachments.file"]).toEqual({ kind: "read" });
});

it("C: an image chip on this Mac opens the window's viewer, as before", () => {
  thisMac();
  const chip = imageChip();
  expect(chip.lightbox).toBeUndefined();
  expect(chip.viewer).toHaveLength(1);
});

/**
 * An attribute of the strip button whose `onClick` is `press`, in `file`, read from its source and
 * evaluated with `names` (`inOtherWindow` always among them); undefined when it has none.
 */
function stripAttribute(file: string, press: string, attributeName: string, names: Record<string, unknown> = {}) {
  const path = "apps/renderer/src/" + file;
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let button: ts.JsxOpeningElement | undefined;
  const walk = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) && node.attributes.properties.some((a) => a.getText(source) === `onClick={${press}}`)) button = node;
    if (!button) ts.forEachChild(node, walk);
  };
  walk(source);
  if (!button) throw new Error(`${file} has no button that presses ${press}`);
  const attribute = button.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText(source) === attributeName) as ts.JsxAttribute | undefined;
  if (!attribute) return undefined;
  const all = { inOtherWindow, t, ...names };
  return Function(...Object.keys(all), "return (" + (attribute.initializer as ts.JsxExpression).expression!.getText(source) + ")")(...Object.values(all));
}
const stripDisabled = (file: string, press: string) => !!stripAttribute(file, press, "disabled");

it("C, D: the activity panel's media thumbnails and widget cards are shown, not opened, in Studio's page; opened on this Mac", () => {
  const media = () => stripDisabled("media/MediaSection.tsx", "(event) => open(m, event.currentTarget)");
  const widget = () => stripDisabled("widgets/WidgetSection.tsx", "() => open(entry)");
  studioPage();
  expect({ media: media(), widget: widget() }).toEqual({ media: true, widget: true });
  for (const method of ["widgets.page", "widgets.stream"]) expect(HELPER_ROUTES[method as keyof typeof HELPER_ROUTES]).toEqual({ kind: "refused", why: "not-asked" });
  thisMac();
  expect({ media: media(), widget: widget() }).toEqual({ media: false, widget: false });
});

it("C, D: in Studio's page a thumbnail and a widget card are named for what they show, not «Apri»; on this Mac as before", () => {
  const names = () => ({
    media: stripAttribute("media/MediaSection.tsx", "(event) => open(m, event.currentTarget)", "aria-label", { m: { name: "synthetic.png" } }),
    widget: stripAttribute("widgets/WidgetSection.tsx", "() => open(entry)", "aria-label", { entry: { visual: { title: "Synthetic chart" } } }),
  });
  studioPage();
  expect(names()).toEqual({ media: "synthetic.png", widget: "Synthetic chart" });
  thisMac();
  expect(names()).toEqual({ media: "Apri synthetic.png", widget: "Apri Synthetic chart" });
});
