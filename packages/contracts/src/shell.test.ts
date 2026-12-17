import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { helperToShellSchema, shellRequestSchema, shellToHelperSchema, surfaceContextSchema, surfaceOverlaySchema, surfaceQuerySchema } from "./shell";
import { certifiedStyle, flatStyle, type StyleDoc } from "./styles";

// A schema that cannot be built (two members of a discriminated union with one tag) throws
// on its first parse: the helper would then drop every message the shell sends.
describe("the shell's protocol", () => {
  it("opens «Per dopo»'s two forms on the overlay, as «Rinomina», for one chat", () => {
    for (const kind of ["rename", "later.when", "later.note"] as const) {
      expect(surfaceOverlaySchema.parse({ kind, args: { conversationId: "c1" } })).toEqual({ kind, args: { conversationId: "c1" } });
      expect(surfaceOverlaySchema.safeParse({ kind }).success, kind).toBe(false);
    }
    expect(surfaceOverlaySchema.parse({ kind: "onboarding" })).toEqual({ kind: "onboarding" });
    expect(surfaceOverlaySchema.parse({ kind: "onboarding", args: { provider: "codex", manual: true } })).toEqual({
      kind: "onboarding",
      args: { provider: "codex", manual: true },
    });
  });

  it("reads every kind of island page and what they say", () => {
    for (const kind of ["visual", "diff", "edit"])
      expect(surfaceQuerySchema.parse({ surface: "island", kind, conversation: "c", item: "i" })).toMatchObject({ kind });
    expect(shellToHelperSchema.safeParse({ type: "surface.open", id: "composer", query: { surface: "composer" }, width: 1, height: 1 }).success).toBe(true);
    expect(shellRequestSchema.parse({ action: "island.box", rect: [1, 2, 3, 4] })).toMatchObject({ action: "island.box" });
    expect(shellRequestSchema.parse({ action: "island.box", rect: null })).toMatchObject({ rect: null });
    expect(shellRequestSchema.parse({ action: "island.shown" })).toMatchObject({ action: "island.shown" });
    expect(shellRequestSchema.parse({ action: "island.closed", sent: true })).toMatchObject({ sent: true });
  });

  it("reads the notch's page, its shape, and its context (docs/notch.md)", () => {
    expect(surfaceQuerySchema.parse({ surface: "notch" })).toEqual({ surface: "notch" });
    expect(shellToHelperSchema.safeParse({ type: "surface.open", id: "notch", query: { surface: "notch" }, width: 460, height: 300 }).success).toBe(true);
    expect(shellRequestSchema.parse({ action: "notch", shape: [10, 4, 220, 42] })).toMatchObject({ shape: [10, 4, 220, 42] });
    expect(shellRequestSchema.parse({ action: "notch", shape: null })).toMatchObject({ shape: null });
    expect(shellRequestSchema.safeParse({ action: "notch" }).success).toBe(false);
  });

  it("reads the Computers hidden from the sidebar and «Mostra» as the shell writes and reads them (fixtures/computers-hidden.json, protocol.rs)", () => {
    const doc = JSON.parse(readFileSync(new URL("./fixtures/computers-hidden.json", import.meta.url), "utf8"));
    expect(shellToHelperSchema.parse(doc.hidden)).toEqual(doc.hidden);
    expect(helperToShellSchema.parse(doc.show)).toEqual(doc.show);
    // A text that is no pin, or no list at all: the whole message is refused.
    for (const message of doc.refused) {
      const schema = message.type === "computer.show" ? helperToShellSchema : shellToHelperSchema;
      expect(schema.safeParse(message).success, JSON.stringify(message)).toBe(false);
    }
    expect(shellToHelperSchema.safeParse({ type: "computers.hidden", hidden: [] }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "computers.hidden", hidden: Array(257).fill(doc.show.computer) }).success).toBe(false);
    // «Dimentica» about to begin (protocol.rs `ComputerRelease`): a Computer's key, nothing else.
    expect(helperToShellSchema.parse({ type: "computer.release", computer: "A".repeat(43) })).toEqual({ type: "computer.release", computer: "A".repeat(43) });
    expect(helperToShellSchema.safeParse({ type: "computer.release", computer: "../x" }).success).toBe(false);
    expect(helperToShellSchema.parse({ type: "computer.release.end", computer: "A".repeat(43) })).toEqual({ type: "computer.release.end", computer: "A".repeat(43) });
    // Whether the window lists paired Computers (protocol.rs `WindowComputers`): a boolean, nothing else.
    expect(shellToHelperSchema.parse({ type: "window.computers", paired: true })).toEqual({ type: "window.computers", paired: true });
    expect(shellToHelperSchema.safeParse({ type: "window.computers", paired: "yes" }).success).toBe(false);
  });

  it("reads the launcher's «Lavora in»: a new chat on this Mac or on a Computer by its key, and the list the shell gives a page", () => {
    expect(shellRequestSchema.parse({ action: "chat.new" })).toEqual({ action: "chat.new" });
    expect(shellRequestSchema.parse({ action: "chat.new", computer: "A".repeat(43) })).toEqual({ action: "chat.new", computer: "A".repeat(43) });
    expect(shellRequestSchema.safeParse({ action: "chat.new", computer: "../x" }).success).toBe(false);
    const launcher = { here: "Portatile", computers: [{ id: "A".repeat(43), name: "Studio" }], on: "A".repeat(43) };
    expect(surfaceContextSchema.parse({ launcher }).launcher).toEqual(launcher);
    expect(surfaceContextSchema.parse({ launcher: null }).launcher).toBeNull();
    expect(surfaceContextSchema.safeParse({ launcher: { ...launcher, computers: [{ id: "../x", name: "Studio" }] } }).success).toBe(false);
  });

  it("delivery 2: the launcher's place told by the shell, and the two requests that ask to change it, with their draft and visit", () => {
    const pin = "A".repeat(43);
    // A shell before delivery 2 tells none of the new fields: read as before.
    const before = { here: "Portatile", computers: [{ id: pin, name: "Studio" }], on: pin };
    expect(surfaceContextSchema.parse({ launcher: before }).launcher).toEqual(before);
    const launcher = {
      here: "Portatile",
      hereState: "reachable",
      computers: [{ id: pin, name: "Studio", state: "unreachable", seen: 1_763_900_000_000, selectable: false }],
      on: pin,
      draft: "new",
      visit: 7,
      folder: { cwd: "/Users/studio/progetti/cadrega" },
      reason: "«Studio» non risponde: resta la cartella di prima.",
      projects: [
        { cwd: "/Users/studio/progetti/cadrega", pinned: true, branch: "main" },
        { cwd: "/Users/studio/altro", pinned: false, branch: null },
      ],
      folders: true,
      related: [{ computer: pin, complete: true, checkouts: [{ cwd: "/Users/studio/progetti/cadrega", branch: "main" }] }, { computer: null, complete: false, checkouts: [] }],
    };
    expect(surfaceContextSchema.parse({ launcher }).launcher).toEqual(launcher);
    expect(surfaceContextSchema.parse({ launcher: { ...launcher, folder: { projectless: true } } }).launcher?.folder).toEqual({ projectless: true });
    expect(surfaceContextSchema.parse({ launcher: { ...launcher, folder: null } }).launcher?.folder).toBeNull();
    expect(surfaceContextSchema.safeParse({ launcher: { ...launcher, folder: { cwd: "/a", projectless: true } } }).success).toBe(false);
    expect(surfaceContextSchema.safeParse({ launcher: { ...launcher, folder: { projectless: false } } }).success).toBe(false);
    expect(surfaceContextSchema.safeParse({ launcher: { ...launcher, hereState: "away" } }).success).toBe(false);
    expect(surfaceContextSchema.safeParse({ launcher: { ...launcher, related: [{ computer: "../x", complete: true, checkouts: [] }] } }).success).toBe(false);

    expect(shellRequestSchema.parse({ action: "chat.new", computer: pin, draft: "new", visit: 7 })).toEqual({ action: "chat.new", computer: pin, draft: "new", visit: 7 });
    const folder = { action: "launcher.folder", draft: "new", visit: 7, folder: { cwd: "/Users/studio/progetti/nuova" } };
    expect(shellRequestSchema.parse(folder)).toEqual(folder);
    expect(shellRequestSchema.parse({ ...folder, folder: { projectless: true } })).toEqual({ ...folder, folder: { projectless: true } });
    // The Computer is the page's channel's, never named; a choice is a folder or no project, never none.
    expect(shellRequestSchema.parse({ ...folder, computer: pin })).toEqual(folder);
    expect(shellRequestSchema.safeParse({ ...folder, folder: null }).success).toBe(false);
    expect(shellRequestSchema.safeParse({ action: "launcher.folder", folder: folder.folder }).success).toBe(false);
    expect(shellRequestSchema.safeParse({ ...folder, folder: { cwd: "x".repeat(4097) } }).success).toBe(false);
    expect(shellRequestSchema.parse({ action: "conversation.created", conversationId: "c1", draft: "new", visit: 7 })).toEqual({ action: "conversation.created", conversationId: "c1", draft: "new", visit: 7 });
  });
});

describe("contract T1: this window's style, told to a page of another Computer", () => {
  const fume = certifiedStyle("fume")!;
  const custom: StyleDoc = { ...fume, id: "custom-notte", name: "Notte", kind: "custom", basedOn: "fume", revision: 4, updatedBy: { kind: "person" } };

  it("carries a certified style, a custom one and none (Flat), whole", () => {
    expect(surfaceContextSchema.parse({ theme: "dark", style: fume }).style).toEqual(fume);
    expect(surfaceContextSchema.parse({ style: custom }).style).toEqual(custom);
    expect(surfaceContextSchema.parse({ style: flatStyle() }).style).toEqual(flatStyle());
    expect(surfaceContextSchema.parse({ theme: "light", style: null }).style).toBeNull();
  });

  it("an older shell says no style: the context is read as before", () => {
    const parsed = surfaceContextSchema.parse({ visible: true, theme: "dark" });
    expect(parsed).toEqual({ visible: true, theme: "dark" });
    expect("style" in parsed).toBe(false);
  });

  it("a style this renderer cannot read is Flat (null), never a refusal of the rest of the context", () => {
    const bad = [
      { ...fume, materials: { ...fume.materials, page: { ...fume.materials.page, fill: { top: "red" } } } },
      { ...fume, format: 2 },
      { ...fume, id: "../x" },
      { ...fume, extra: true },
      "fume",
      42,
    ];
    for (const style of bad) {
      const parsed = surfaceContextSchema.safeParse({ visible: true, theme: "dark", style });
      expect(parsed.success, JSON.stringify(style).slice(0, 80)).toBe(true);
      expect(parsed.data).toEqual({ visible: true, theme: "dark", style: null });
    }
  });
});

describe("contract T1: this window's appearance (palette, font, glass), told to a page of another Computer", () => {
  // As the shell writes it (Rust `cadrega_core_client::Appearance`, the look's fields alone): a palette set by hand.
  const told = {
    sidebar: { enabled: false, intensity: 100 },
    center: { enabled: false, intensity: 100 },
    panels: { enabled: false, intensity: 100 },
    menus: { enabled: true, intensity: 50 },
    font: "inter",
    themes: {
      dark: { preset: "custom", accent: "#339cff", surface: "#0d0d0d", ink: "#dedede", contrast: 50 },
      light: { preset: "vercel", accent: "#006aff", surface: "#ffffff", ink: "#171717", contrast: 40 },
    },
    timelineIcons: false,
  };

  it("carries the look whole, part of it, or none (null)", () => {
    expect(surfaceContextSchema.parse({ theme: "dark", appearance: told }).appearance).toEqual(told);
    expect(surfaceContextSchema.parse({ appearance: { themes: { dark: told.themes.dark } } }).appearance).toEqual({ themes: { dark: told.themes.dark } });
    expect(surfaceContextSchema.parse({ appearance: null }).appearance).toBeNull();
  });

  it("an older shell says no appearance: the context is read as before", () => {
    const parsed = surfaceContextSchema.parse({ visible: true, theme: "dark", style: null });
    expect("appearance" in parsed).toBe(false);
  });

  it("an appearance this renderer cannot read is none (null), never a refusal of the rest of the context", () => {
    const bad = [
      { ...told, themes: { dark: { ...told.themes.dark, surface: "black" } } },
      { ...told, font: "comic" },
      { ...told, menus: { enabled: true, intensity: 300 } },
      "notte",
      7,
    ];
    for (const appearance of bad) {
      const parsed = surfaceContextSchema.safeParse({ visible: true, theme: "dark", appearance });
      expect(parsed.success, JSON.stringify(appearance).slice(0, 80)).toBe(true);
      expect(parsed.data).toEqual({ visible: true, theme: "dark", appearance: null });
    }
  });

  it("what the look does not carry is left out, never taken from the page's own: the views, the providers", () => {
    const parsed = surfaceContextSchema.parse({ appearance: { ...told, transcriptView: "detailed", providers: { order: ["x"] } } });
    expect(parsed.appearance).toEqual(told);
  });
});

describe("contract T1: a page of another Computer and its panel", () => {
  const panel = { owner: "m1", exposure: 3, executionId: null };

  it("the context says the panel a page is shown for, and null when it stops being shown", () => {
    expect(surfaceContextSchema.parse({ remotePanel: panel }).remotePanel).toEqual(panel);
    expect(surfaceContextSchema.parse({ remotePanel: { ...panel, executionId: "e1" } }).remotePanel?.executionId).toBe("e1");
    expect(surfaceContextSchema.parse({ visible: false, remotePanel: null }).remotePanel).toBeNull();
    for (const bad of [{ ...panel, exposure: 0 }, { ...panel, exposure: 1.5 }, { ...panel, owner: "" }, { owner: "m1", exposure: 3 }, { ...panel, executionId: "" }])
      expect(surfaceContextSchema.safeParse({ remotePanel: bad }).success, JSON.stringify(bad)).toBe(false);
  });

  it("the composer's context says, per chat, its Riepilogo pinned here and the chat beside; and the bands' keyboard and generation", () => {
    const composer = {
      generation: 1,
      front: "m1",
      chats: [
        { conversation: "m1", width: 600, height: 800, summaryPinned: true },
        { conversation: "c1", width: 474, height: 800, side: true, summaryPinned: false },
      ],
      zoom: 1,
      keyboard: "c1",
      bandGeneration: 2,
    };
    const parsed = surfaceContextSchema.parse({ composer }).composer!;
    expect(parsed.chats.map((c) => [c.summaryPinned, c.side])).toEqual([[true, undefined], [false, true]]);
    expect([parsed.keyboard, parsed.bandGeneration]).toEqual(["c1", 2]);
    // An older shell says none of it: the existing rule (the chat in front) holds.
    const old = surfaceContextSchema.parse({ composer: { generation: 1, front: "m1", chats: [{ conversation: "m1", width: 600, height: 800 }], zoom: 1 } }).composer!;
    expect([old.keyboard, old.bandGeneration, old.chats[0]!.summaryPinned]).toEqual([undefined, undefined, undefined]);
    expect(surfaceContextSchema.safeParse({ composer: { ...composer, keyboard: null } }).success).toBe(true);
    expect(surfaceContextSchema.safeParse({ composer: { ...composer, bandGeneration: 0 } }).success).toBe(false);
  });

  it("remote.panel asks for a child beside its mother or a lane of Subagenti, with what was drawn", () => {
    const base = { action: "remote.panel", owner: "m1", exposure: 3 };
    for (const ok of [
      { ...base, op: "child", child: "c1" },
      { ...base, op: "child", child: "c1", source: "m1" },
      { ...base, op: "agents", executionId: "e1" },
      { ...base, op: "agents", executionId: null },
    ])
      expect(shellRequestSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [
      { ...base, op: "child" },
      { ...base, op: "child", child: "c1", executionId: "e1" },
      { ...base, op: "agents" },
      { ...base, op: "agents", executionId: null, child: "c1" },
      { ...base, op: "close", child: "c1" },
      { ...base, exposure: 0, op: "child", child: "c1" },
      { action: "remote.panel", exposure: 3, op: "child", child: "c1" },
      { ...base, op: "child", child: "c1", source: "" },
    ])
      expect(shellRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it("the Riepilogo's popover of another Computer's chat names its chat; this Mac's names none", () => {
    expect(surfaceQuerySchema.parse({ surface: "activity", conversation: "m1" })).toEqual({ surface: "activity", conversation: "m1" });
    expect(surfaceQuerySchema.parse({ surface: "activity" })).toEqual({ surface: "activity" });
    expect(surfaceQuerySchema.safeParse({ surface: "activity", conversation: "" }).success).toBe(false);
  });

  it("the popover's height names the opening it is for; the local page's form without it still passes", () => {
    expect(shellRequestSchema.safeParse({ action: "activity", height: 120, opened: 4 }).success).toBe(true);
    expect(shellRequestSchema.safeParse({ action: "activity", height: null }).success).toBe(true);
    expect(shellRequestSchema.safeParse({ action: "activity", height: 120, opened: -1 }).success).toBe(false);
  });
});

describe("contract T3: the browser of another Computer, between the shell, the helper and the viewer page", () => {
  const target = { exposure: 2, pageId: "p1", pageLife: 1, document: 3, geometry: 1, controlGeneration: 4 };

  it("the shell observes a chat's tabs (owner null unmounts) and commands a tab as its bar drew it", () => {
    expect(shellToHelperSchema.safeParse({ type: "browser.observe", owner: "m1", watch: 1 }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "browser.observe", owner: null, watch: 2 }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "browser.observe", owner: "m1", watch: 0 }).success).toBe(false);
    for (const op of ["take", "release", "back", "forward", "reload", "close"])
      expect(shellToHelperSchema.safeParse({ type: "browser.control", owner: "m1", watch: 1, id: "t1", op, target }).success, op).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "browser.control", owner: "m1", watch: 1, id: "t1", op: "navigate", target, url: "https://example.com" }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "browser.control", owner: "m1", watch: 1, id: "t1", op: "paste", target }).success).toBe(false);
    expect(shellToHelperSchema.safeParse({ type: "browser.control", owner: "m1", watch: 1, id: "t1", op: "take", target: { ...target, exposure: 0 } }).success).toBe(false);
  });

  it("the viewer's input carries where it was aimed, captured at its origin", () => {
    expect(shellToHelperSchema.safeParse({ type: "surface.input", id: "tab@x#1", event: { type: "mouseDown" }, browserTarget: target }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "surface.scroll", id: "tab@x#1", phase: 1, momentum: 0, dx: 0, dy: 4, x: 1, y: 2, browserTarget: target }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "surface.commit", id: "tab@x#1", text: "a", browserTarget: target }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "surface.input", id: "tab@x#1", event: { type: "mouseDown" }, browserTarget: { ...target, pageId: "" } }).success).toBe(false);
  });

  it("the helper answers with the tabs, a tab's state and a refusal, owner and watch always in them", () => {
    const row = { id: "t1", tabOwner: "m1", pageChat: "m1", pageId: "p1", pinned: false, title: "Contatore", url: "http://localhost:5173/" };
    expect(helperToShellSchema.safeParse({ type: "browser.tabs", owner: "m1", watch: 1, revision: 9, access: "on", rows: [row, { ...row, id: "t2", pageId: null, url: null }] }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "browser.tabs", owner: "m1", watch: 1, revision: 9, access: "maybe", rows: [] }).success).toBe(false);
    expect(helperToShellSchema.safeParse({ type: "browser.tabs", owner: "m1", watch: 1, revision: 0, access: "on", rows: [] }).success).toBe(false);
    const state = { type: "browser.state", owner: "m1", watch: 1, revision: 10, id: "t1", pageId: "p1", pageLife: 1, document: 3, geometry: 1, controlGeneration: 4, controlling: false, held: null, takenOver: false, agentWaiting: true, back: true, forward: false, loading: false };
    for (const holder of [{ kind: "agent" }, { kind: "local" }, { kind: "remote", computer: "K".repeat(43), window: "w1" }])
      expect(helperToShellSchema.safeParse({ ...state, holder }).success, holder.kind).toBe(true);
    // LB-6: a page held by ANOTHER window comes bare (who holds it is not told to every window), and still reaches the shell.
    expect(helperToShellSchema.safeParse({ ...state, holder: { kind: "remote" } }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ ...state, holder: { kind: "remote", computer: "K".repeat(43) } }).success).toBe(false);
    const { controlling: _c, ...noFact } = state;
    expect(helperToShellSchema.safeParse({ ...noFact, holder: { kind: "agent" } }).success).toBe(false);
    expect(helperToShellSchema.safeParse({ type: "browser.refused", owner: "m1", watch: 1, id: "t1", op: "take", reason: "busy" }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "browser.refused", owner: "m1", watch: 1, id: "t1", op: "take", reason: "held" }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "browser.refused", owner: "m1", watch: 1, id: "t1", op: "take", reason: "nope" }).success).toBe(false);
  });

  it("the held page's field and caret reach the shell for the viewer with the aimable frame and hold they are said for", () => {
    const browserTarget = { exposure: 4, pageId: "p1", pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    const field = { element: 7, text: "", offset: 0, start: 0, end: 0, backward: false, caret: [1, 2, 3, 4] };
    expect(helperToShellSchema.safeParse({ type: "surface.field", id: "v", seq: 11, field, browserTarget }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "surface.field", id: "v", seq: 11, field: null, browserTarget }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "surface.caret", id: "v", rect: [1, 2, 3, 4], chars: [[1, 2, 3, 4]], browserTarget }).success).toBe(true);
    // As before for every other page.
    expect(helperToShellSchema.safeParse({ type: "surface.field", id: "c", seq: 1, field }).success).toBe(true);
    // A password field: named, its text never crosses.
    expect(helperToShellSchema.safeParse({ type: "surface.field", id: "v", seq: 1, field: { ...field, secret: true }, browserTarget }).success).toBe(true);
    expect(helperToShellSchema.safeParse({ type: "surface.field", id: "v", seq: 1, field: { ...field, secret: false }, browserTarget }).success).toBe(false);
    expect(helperToShellSchema.safeParse({ type: "surface.caret", id: "v", rect: null, browserTarget: { ...browserTarget, exposure: 0 } }).success).toBe(false);
  });

  it("the viewer page says a frame drawn after drawing it, and selects a tab «Apri» opened; its context says what the shell knows", () => {
    expect(shellRequestSchema.safeParse({ action: "browser.presented", exposure: 5, presented: { pageId: "p1", pageLife: 1, document: 3, geometry: 1 } }).success).toBe(true);
    // The visit at the outer level, on the frame and on the interruption alike.
    expect(shellRequestSchema.safeParse({ action: "browser.presented", exposure: 5, presented: null }).success).toBe(true);
    expect(shellRequestSchema.safeParse({ action: "browser.presented", presented: { exposure: 5, pageId: "p1", pageLife: 1, document: 3, geometry: 1 } }).success).toBe(false);
    expect(shellRequestSchema.safeParse({ action: "browser.presented", exposure: 0, presented: null }).success).toBe(false);
    // The visit that drew it is named: an old presented never aims a new visit.
    expect(shellRequestSchema.safeParse({ action: "browser.presented", presented: { pageId: "p1", pageLife: 1, document: 3, geometry: 1 } }).success).toBe(false);
    // A two-finger wheel with a modifier held (optional: an older envelope means none).
    expect(shellToHelperSchema.safeParse({ type: "surface.scroll", id: "s", phase: 1, momentum: 0, dx: 0, dy: 1, x: 1, y: 1, modifiers: ["shift"] }).success).toBe(true);
    expect(shellToHelperSchema.safeParse({ type: "surface.scroll", id: "s", phase: 1, momentum: 0, dx: 0, dy: 1, x: 1, y: 1, modifiers: ["hyper"] }).success).toBe(false);
    // Nothing aimable now: only the picture fell.
    expect(shellRequestSchema.safeParse({ action: "browser.presented", presented: null }).success).toBe(false);
    expect(shellRequestSchema.safeParse({ action: "browser.presented", pageId: "p1", pageLife: 1, document: 3, geometry: 1 }).success).toBe(false);
    expect(shellRequestSchema.safeParse({ action: "remote.panel", owner: "m1", exposure: 2, op: "browser", id: "t1", requestId: "r1" }).success).toBe(true);
    for (const bad of [
      { action: "remote.panel", owner: "m1", exposure: 2, op: "browser", id: "t1" },
      { action: "remote.panel", owner: "m1", exposure: 2, op: "browser", requestId: "r1" },
      { action: "remote.panel", owner: "m1", exposure: 2, op: "child", child: "c1", id: "t1" },
    ])
      expect(shellRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    const viewer = { id: "t1", pageId: "p1", pageLife: 1, document: 3, geometry: 1, controlGeneration: 4, controlling: false, agentWaiting: false, card: null, paused: false };
    expect(surfaceContextSchema.parse({ remoteBrowser: viewer }).remoteBrowser).toEqual(viewer);
    for (const card of ["off", "old", "saved", "closed"]) expect(surfaceContextSchema.safeParse({ remoteBrowser: { ...viewer, pageId: null, card } }).success, card).toBe(true);
    expect(surfaceContextSchema.safeParse({ remoteBrowser: { ...viewer, card: "gone" } }).success).toBe(false);
  });
});

// The life of the pages nobody sees (docs/shell.md, «Pages at rest»): one level per page, one policy.
describe("a page's sight and the surface policy", () => {
  it("reads the shell's level for a page, and the old rest word", () => {
    for (const sight of ["shown", "near", "away"])
      expect(shellToHelperSchema.parse({ type: "surface.sight", id: "island:x#3", sight })).toMatchObject({ sight });
    expect(shellToHelperSchema.safeParse({ type: "surface.sight", id: "island:x#3", sight: "hidden" }).success).toBe(false);
    expect(shellToHelperSchema.parse({ type: "surface.rest", id: "tab:t#1", rest: true })).toMatchObject({ rest: true });
    expect(surfaceContextSchema.parse({ sight: "near" })).toEqual({ sight: "near" });
  });

  it("has every delay with its reason in one file, which the shell reads too", async () => {
    const { SURFACE_POLICY, CLOSABLE_TAB_KINDS, surfaceDelay } = await import("./shell");
    const raw = JSON.parse(readFileSync(new URL("./surface-policy.json", import.meta.url), "utf8"));
    expect(Object.keys(raw.delays).sort()).toEqual(["agentTouch", "browserAway", "diffAway", "pinAway", "restAfter", "settingsAway", "tabAway"]);
    for (const [name, d] of Object.entries(SURFACE_POLICY.delays)) {
      expect(d.why.length, name).toBeGreaterThan(20);
      expect(surfaceDelay(name as keyof typeof SURFACE_POLICY.delays)).toBe(d.ms);
    }
    // The conductor's numbers (2026-11-26).
    expect(SURFACE_POLICY.delays.pinAway.ms).toBe(30 * 60_000);
    expect(SURFACE_POLICY.delays.settingsAway.ms).toBe(5 * 60_000);
    expect(SURFACE_POLICY.delays.diffAway.ms).toBe(60_000);
    expect(SURFACE_POLICY.delays.tabAway.ms).toBe(10 * 60_000);
    expect(SURFACE_POLICY.delays.browserAway.ms).toBe(30 * 60_000);
    expect(SURFACE_POLICY.browserKept.count).toBe(4);
    // The browser's discard behind one declared switch, on by default (the conductor decides at the integration).
    expect(SURFACE_POLICY.browserDiscard.on).toBe(true);
    // Every close the shell sends is answered within this, by the helper itself if the page does not.
    expect(SURFACE_POLICY.closeAnswer.ms).toBe(4000);
    expect(SURFACE_POLICY.closeAnswer.why).toMatch(/save question/);
    expect(SURFACE_POLICY.browserDiscard.why).toMatch(/helper/);
    // A check's cap shortens, never lengthens; nothing or nonsense leaves the delay as it is.
    expect(surfaceDelay("pinAway", 2000)).toBe(2000);
    expect(surfaceDelay("restAfter", 60_000)).toBe(10_000);
    expect(surfaceDelay("tabAway", Number.NaN)).toBe(600_000);
    expect(surfaceDelay("tabAway", 0)).toBe(600_000);
    // Only the kinds proved to come back as left (2026-11-26: the browser's, Media and Widget).
    expect([...CLOSABLE_TAB_KINDS]).toEqual(["browser", "launcher", "media", "widgets"]);
    // Every closable kind is a tool kind of the workspace.
    for (const kind of CLOSABLE_TAB_KINDS) expect(["canvas", "files", "agents", "media", "terminal", "review", "page", "app", "chat", "widgets", "device", "browser", "launcher"]).toContain(kind);
    // Dispositivo is not among them: its page holds a live stream and is not proved to come back as left.
    expect(CLOSABLE_TAB_KINDS).not.toContain("device");
  });
});
