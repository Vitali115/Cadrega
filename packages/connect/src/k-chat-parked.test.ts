import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { permissionModeFor, permissionModes } from "@cadrega/contracts";
import { Engine } from "../../core/src/engine";
import { Database } from "../../persistence/src/database";
import { otherComputer, undelivered } from "../../../apps/renderer/src/inWindow";
import { pickerPermissionModes } from "../../../apps/renderer/src/models";
import { chatSelection, pick, settled } from "../../../apps/renderer/src/chatModel";
import { branchProblem } from "../../../apps/renderer/src/BranchDialog";
import { between, code, component, find, localPage, studio } from "./k-chat-rig";

/**
 * A composer footer parked for another chat keeps nothing open over the page (composerSession.ts
 * `useFrontOnly`): GPT-6.2 Sol's P1 and I1 on gruppo3/azioni. The composer surface keeps chat A's
 * footer mounted, and inert, once the window brings chat B in front; what A's footer had portalled
 * to the page's body (its permission menu, the full-access confirmation, an attachment's preview)
 * stayed, and a choice in A's menu changed A while B was in front. Now, parked, each closes and
 * shows nothing; back in front it stays closed; no command leaves. The same for a pair of this
 * Mac's chats, which had it too on the line (ba312eb0), and for a pair of Studio's.
 *
 * Sol's second reading (R1–R3) found three paths outside the rule, older than this branch: the
 * branch dialog of this Mac's launcher (now closed like every other overlay; what was half-typed
 * in it goes, declared), the model picker's drag (a cancelled drag committed its effort; now only a
 * release by the footer in front, with the picker open, chooses), and the Immagini menus.
 *
 * The page's own code runs: the hook's source, Popover's, PermissionPicker's, Attachments',
 * BranchDialog's, the Immagini menu's, the picker's drag and the composer's `choose`, with stand-in
 * hooks; the footer's session is the one ComposerSurface gives (`active`: in front).
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

/** The session ComposerSurface gives A's footer: in front, then parked for B. */
const footer = { active: true, height: 800, alive() {} };

/** `useFrontOnly` as composerSession.ts has it, one instance, its effect run when its dependencies change. */
function frontOnly() {
  const refs: Array<{ current: unknown }> = [];
  let cursor = 0;
  let deps: unknown[] | undefined;
  const hook = code({
    ComposerSessionContext: null,
    useContext: () => footer,
    useRef: (current: unknown) => (refs[cursor++] ??= { current }),
    useEffect: (effect: () => void, next: unknown[]) => {
      if (!deps || next.some((d, i) => d !== deps![i])) {
        deps = next;
        effect();
      }
    },
  }, between("composerSession.ts", "function useFrontOnly(", "\n}\n") + "\n}", "useFrontOnly") as (close: () => void) => boolean;
  return (close: () => void) => {
    cursor = 0;
    return hook(close);
  };
}

const anchor = { closest: () => null, focus() {}, isConnected: true, contains: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 }) };
const catalog = new Cell({ models: [], errors: {} });
const PopoverMark = () => null;

/** A's permission control: the picker's own code, its Popover drawn by Popover's own code. */
function permissionControl(client: any, conversation: () => unknown) {
  const draw = component("PermissionPicker.tsx", "function PermissionPicker(", "  </div>;\n}", "PermissionPicker", {
    React, permissionModeFor, permissionModes, pickerPermissionModes, otherComputer, undelivered,
    modelStore: () => ({ catalog }), Popover: PopoverMark, PermissionIcon: () => null, Icon: () => null, providerLabel: (p: string) => p,
  });
  let popover: ((props: object) => any) | undefined;
  return () => {
    const tree = draw({ client, conversation: conversation(), provider: "codex", disabled: false });
    const element = find(tree, (node) => node.type === PopoverMark);
    // A Popover mounted anew when it was not there.
    if (!element) {
      popover = undefined;
      return { tree, menu: null as any };
    }
    popover ??= component("Popover.tsx", "function Popover(", "\n  );\n}", "Popover", {
      React, useLayoutEffect() {}, useFrontOnly: frontOnly(), menuBounds: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
      createPortal: (node: unknown) => node, document: { body: {} },
    });
    return { tree, menu: popover(element.props) };
  };
}

/** Presses A's menu row for `mode` if a menu is still there: what the person would do. */
function pressIfThere(view: { menu: any }, mode: string) {
  const row = view.menu && find(view.menu, (node) => node.props?.["data-mode"] === mode && node.props?.role === "menuitemradio");
  row?.props.onClick();
  const enable = view.menu && find(view.menu, (node) => !!node.props?.["data-danger"]);
  enable?.props.onClick();
  return !!(row || enable);
}

async function parkedMenu(client: any, conversation: () => any, commands: () => any[], levelOfA: () => unknown) {
  // In front: A's menu opens, rows to choose.
  footer.active = true;
  const control = permissionControl(client, conversation);
  find(control().tree, (node) => node.props?.className === "permission-mode-button").props.onClick({ currentTarget: anchor });
  expect(find(control().menu, (node) => node.props?.["data-mode"] === "auto")).toBeDefined();
  // The window brings B in front: A's footer is parked. Its menu closes and shows nothing.
  footer.active = false;
  const parked = control();
  expect(parked.menu, "the menu, while A is parked").toBeNull();
  expect(control().menu, "the menu's owner closed it").toBeNull();
  expect(pressIfThere(parked, "auto")).toBe(false);
  // The full-access confirmation alike: opened in front, gone once parked.
  footer.active = true;
  find(control().tree, (node) => node.props?.className === "permission-mode-button").props.onClick({ currentTarget: anchor });
  find(control().menu, (node) => node.props?.["data-mode"] === "fullAccess").props.onClick();
  expect(find(control().menu, (node) => !!node.props?.["data-danger"])).toBeDefined();
  footer.active = false;
  const confirm = control();
  expect(confirm.menu).toBeNull();
  expect(pressIfThere(confirm, "fullAccess")).toBe(false);
  // Back in front, it stays closed; nothing left for A.
  footer.active = true;
  expect(control().menu).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(commands().filter((c) => c.method === "permissions.configure")).toEqual([]);
  expect(levelOfA()).toBeUndefined();
}

/** A's attachments (Attachments.tsx, its own code): `file` pressed, then A parked. */
function parkedPreview(file: { id: string; name: string; type: string; size: number }) {
  footer.active = true;
  const viewer: unknown[] = [];
  const draw = component("Attachments.tsx", "function Attachments(", "\n  );\n}", "Attachments", {
    React, useFrontOnly: frontOnly(), openImage: (request: unknown) => viewer.push(request),
    createPortal: (node: unknown) => node, document: { body: {}, activeElement: null },
    Icon: () => null, fileSize: () => "1 KB", isViewable: (type: string) => /^image\//.test(type),
    inOtherWindow: () => (globalThis as any).window?.cadregaDesktop?.inWindow === true,
  });
  const props = { files: [file], client: { transport: { attachmentURL: (id: string) => `/attachments/${id}` } } };
  const lightbox = () => find(draw(props), (node) => node.props?.className === "attachment-lightbox");
  const chip = find(draw(props), (node) => node.props?.className === "attachment-preview" || node.props?.className === "attachment-file");
  chip.props.onClick({ currentTarget: { querySelector: () => null } });
  const inFront = lightbox();
  footer.active = false;
  const parked = lightbox();
  footer.active = true;
  return { inFront: !!inFront, parked: !!parked, again: !!lightbox(), viewer };
}

it("a pair of Studio's chats: A's permission menu and confirmation close once A is parked, and nothing reaches Studio", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const a = await w.create();
  await w.create();
  await parkedMenu(client, () => w.engine.conversations.get(a.id), () => w.commands, () => w.engine.conversations.get(a.id)?.permissions?.codex);
});

it("a pair of Studio's chats: A's image preview closes once A is parked, and stays closed", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  expect(parkedPreview({ id: "synthetic-a", name: "A.png", type: "image/png", size: 1024 })).toEqual({ inFront: true, parked: false, again: false, viewer: [] });
});

it("a pair of this Mac's chats: A's permission menu and confirmation close once A is parked, and the level stays", async () => {
  const db = new Database(":memory:");
  const storage = new Proxy({} as any, { get: (_t, k) => async (...args: unknown[]) => (db as any)[k](...args) });
  const engine = new Engine(storage, {}, { defaultCwd: "/tmp", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const client = localPage(engine);
  const asked: any[] = [];
  const request = client.request;
  client.request = (cmd: any) => { asked.push(cmd); return request(cmd); };
  const a = await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" }) as any;
  await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" });
  await parkedMenu(client, () => engine.conversations.get(a.id), () => asked, () => engine.conversations.get(a.id)?.permissions?.codex);
});

it("a pair of this Mac's chats: A's file preview closes once A is parked; an image opens the window's viewer as before", () => {
  vi.stubGlobal("window", { cadregaDesktop: {} });
  expect(parkedPreview({ id: "synthetic-a", name: "A.txt", type: "text/plain", size: 1024 })).toEqual({ inFront: true, parked: false, again: false, viewer: [] });
  const image = parkedPreview({ id: "synthetic-b", name: "B.png", type: "image/png", size: 1024 });
  expect(image).toMatchObject({ inFront: false, parked: false });
  expect(image.viewer).toHaveLength(1);
});

it("the app's window, with no composer surface: an overlay is never closed by this rule", () => {
  const hook = code({
    ComposerSessionContext: null, useContext: () => null, useRef: (current: unknown) => ({ current }),
    useEffect: (effect: () => void) => effect(),
  }, between("composerSession.ts", "function useFrontOnly(", "\n}\n") + "\n}", "useFrontOnly") as (close: () => void) => boolean;
  const closed: string[] = [];
  expect(hook(() => closed.push("closed"))).toBe(true);
  expect(closed).toEqual([]);
});

/**
 * The picker's effort dragged to «high» in A, then ended one way or another: the picker's own
 * `stopDrag` and `commit`, and the composer's own `choose` (which sends `conversation.configure`).
 */
function effortDrag(client: any, conversation: any) {
  // The composer's `choose`, as the footer of `conversation` has it.
  const c: any = {
    conversation, client, edit: null, picked: { current: null }, touched: { current: false },
    chatNow: { current: chatSelection(conversation) }, configuring: { current: null },
    latest: { current: { text: "", files: [], chats: [], selection: chatSelection(conversation) } },
    pick, settled, chatModelOf: chatSelection,
    update(change: object) { c.latest.current = { ...c.latest.current, ...change }; },
    modelState: () => ({ selection: c.latest.current.selection, picked: c.picked.current, touched: c.touched.current }),
  };
  const choose = code(c, between("Composer.tsx", "  const choose = ", "  useEffect(") , "choose");
  const dragged = { provider: "codex", model: conversation.model ?? "studio-codex", effort: "high", fast: false };
  const p: any = {
    front: true, open: true, selection: chatSelection(conversation), session: { memory: {} }, storeSoon() {}, repaint() {},
    catalogSelection: (_m: unknown, v: typeof dragged) => ({ provider: v.provider, model: v.model, effort: v.effort, fast: v.fast }),
    sameSelection: (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b),
    onChange: choose,
    e: { dragging: false, motion: { position: {}, coverage: {} }, syncGeometry() {} },
    slider: { current: { classList: { remove() {} } } },
    range: { current: { hasPointerCapture: () => true, releasePointerCapture() {} } },
    pointerID: { current: null }, dragRect: { current: null }, dragPick: { current: null },
    live: { current: null },
  };
  p.setDrag = (value: unknown) => { p.dragPick.current = value; };
  p.commit = code(p, between("ModelPicker.tsx", "  function commit(next: Visual, nextModel: Model) {", "  function setDrag(") , "commit");
  const stopDrag = code(p, between("ModelPicker.tsx", "  function stopDrag(", "  function onKey("), "stopDrag");
  // The picker's own effect when `open` changes: closing drops a drag still held.
  const openEffect = between("ModelPicker.tsx", "    e.setOpen(open);\n", "  }, [open]);");
  const setOpen = (open: boolean) => {
    p.open = open;
    code({ e: { setOpen() {} }, open, headBtn: { current: null }, handlers: { current: { stopDrag } } }, openEffect, "0");
  };
  /** A drag under way to «high», as the slider's pointerdown and moves leave it. */
  const start = () => {
    Object.assign(p.e, { dragging: true });
    p.pointerID.current = 1;
    p.dragPick.current = { effort: "high", model: dragged.model };
    p.live.current = { visual: dragged, model: { model: dragged.model } };
  };
  return {
    cancel: () => { start(); stopDrag({ pointerId: 1 }); },
    lostCapture: () => { start(); stopDrag({ pointerId: 1 }); },
    blur: () => { start(); stopDrag(); },
    release: (front: boolean) => { start(); p.front = front; stopDrag({ pointerId: 1 }, true); p.front = true; },
    /** Held, the picker closed (Escape, or the composer on a park), maybe opened again, then let go. */
    releaseAfterClose: (reopen: boolean) => { start(); setOpen(false); if (reopen) setOpen(true); stopDrag({ pointerId: 1 }, true); p.open = true; },
  };
}

async function dragPair(client: any, chatA: () => any, commands: () => any[]) {
  const drag = effortDrag(client, chatA());
  const configures = () => commands().filter((c) => c.method === "conversation.configure");
  // Cancelled, the capture lost, the window's focus gone: nothing chosen, whether in front or not.
  drag.cancel();
  drag.lostCapture();
  drag.blur();
  // Released by a footer parked meanwhile (B came in front during the drag): nothing chosen.
  drag.release(false);
  // The picker closed while the drag was held (Escape with A in front), then let go: nothing.
  drag.releaseAfterClose(false);
  // A → B → A: the composer closed the picker on the park; A in front again, the picker open
  // again, then let go: the drag was dropped when it closed, nothing.
  drag.releaseAfterClose(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(configures()).toEqual([]);
  expect(chatA().effort ?? "").not.toBe("high");
  // Released by the footer in front: chosen, once.
  drag.release(true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(configures()).toHaveLength(1);
  expect(configures()[0]).toMatchObject({ conversationId: chatA().id, effort: "high" });
}

it("a pair of Studio's chats: a drag of A's effort cancelled, or released once A is parked, sends nothing; released in front, it chooses", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const a = await w.create();
  await w.create();
  await dragPair(client, () => w.engine.conversations.get(a.id), () => w.commands);
});

it("a pair of this Mac's chats: the same, a cancelled drag no longer chooses (it did on the line)", async () => {
  const db = new Database(":memory:");
  const storage = new Proxy({} as any, { get: (_t, k) => async (...args: unknown[]) => (db as any)[k](...args) });
  const engine = new Engine(storage, {}, { defaultCwd: "/tmp", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const client = localPage(engine);
  const asked: any[] = [];
  const request = client.request;
  client.request = (cmd: any) => { asked.push(cmd); return request(cmd); };
  const a = await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" }) as any;
  await engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" });
  await dragPair(client, () => engine.conversations.get(a.id), () => asked);
});

it("this Mac's launcher: the branch dialog closes once its chat is parked, submits nothing, and stays closed; the half-typed name goes", () => {
  footer.active = true;
  const created: string[] = [];
  let open = true;
  const draw = component("BranchDialog.tsx", "function BranchDialog(", "\n  );\n}", "BranchDialog", {
    React, branchProblem, useFrontOnly: frontOnly(), Icon: () => null,
    createPortal: (node: unknown) => node, document: { body: {} },
  });
  const props = { current: "main", onClose: () => { open = false; }, onCreate: async (name: string) => { created.push(name); } };
  const input = (tree: any) => find(tree, (node) => node.type === "input");
  input(draw(props)).props.onChange({ target: { value: "feature/half" } });
  expect(input(draw(props)).props.value).toBe("feature/half");
  // B comes in front: A's dialog is closed by its owner, and draws nothing meanwhile.
  footer.active = false;
  expect(draw(props)).toBeNull();
  expect(open).toBe(false);
  expect(created).toEqual([]);
  footer.active = true;
});

it("this Mac's Immagini: a menu of A closes once A is parked, hears no key, and stays closed", () => {
  footer.active = true;
  const picked: string[] = [];
  const listeners: string[] = [];
  let open = true;
  const draw = component("imagine/ImagineControls.tsx", "function Menu(", "\n  );\n}", "Menu", {
    React, useFrontOnly: frontOnly(), glyphs: new Proxy({}, { get: () => null }), menuBounds: () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }),
    createPortal: (node: unknown) => node, addEventListener() {}, removeEventListener() {},
    // Effects run as React would after each draw (layout ones without dependencies, each time).
    useLayoutEffect: (effect: () => void) => { effect(); },
    document: { addEventListener: (type: string) => listeners.push(type), removeEventListener() {} },
  });
  const props = {
    anchor, items: [{ value: "1:1", label: "1:1" }, { value: "16:9", label: "16:9" }], value: "1:1", label: "Formato",
    onPick: (v: string) => picked.push(v), onClose: () => { open = false; },
  };
  expect(draw(props)).not.toBeNull();
  expect(listeners).toContain("keydown");
  listeners.length = 0;
  footer.active = false;
  expect(draw(props)).toBeNull();
  expect(listeners, "no key or pointer heard while parked").toEqual([]);
  expect(open, "closed by its owner").toBe(false);
  expect(picked).toEqual([]);
  footer.active = true;
});
