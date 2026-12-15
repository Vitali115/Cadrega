import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";

/**
 * Artefatti v3, where it is reached from: the sidebar's row under New Chat, ⌥⌘A, ⌘K, the
 * header's switch, the native shell's new chat page (its context's `artifacts`), and the panel's
 * «Artefatti» tool. The pages' own wiring is read in their source, as the sidebar's tests do.
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { Sidebar } = await import("../Sidebar");
const { searchItems } = await import("../searchItems");
const { isArtifactsShortcut, ARTIFACTS_HINT, ARTIFACTS_KEY } = await import("../artifacts/shortcut");
const { surfaceContextSchema } = await import("@cadrega/contracts");
const { TOOLS, TOOL_CARDS } = await import("../workspaceState");

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const noop = () => {};

describe("no Artefatti row in the sidebar (round two: «il bottone sotto New Chat non mi serve»)", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const render = (extra: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(Sidebar, {
        client,
        conversations: [],
        selected: "",
        open: true,
        directory: "",
        connected: true,
        onSelect: noop,
        onNewChat: noop,
        onNewRecent: noop,
        onNewBot: noop,
        onBotSettings: noop,
        creatingBot: false,
        onToggle: noop,
        onAddProject: noop,
        onSettings: noop,
        onConnect: noop,
        onSearch: noop,
        imagine: false,
        onImagine: noop,
        ...extra,
      } as any),
    );
  const nav = (html: string) => html.slice(html.indexOf('<nav class="sb-nav">'), html.indexOf("</nav>"));
  it("the nav holds New Chat alone, with ⌘N; Immagini stays in the footer, Connect after it", () => {
    const whole = render();
    const html = nav(whole);
    expect(html).toContain("New Chat");
    expect(html).toContain("<kbd>⌘</kbd><kbd>N</kbd>");
    expect(html).not.toContain("Artefatti");
    expect(html).not.toContain("sb-artifacts");
    expect(whole).not.toContain("sb-artifacts");
    const footer = whole.slice(whole.indexOf('<div class="sb-footer">'));
    expect(footer.indexOf('aria-label="Immagini"')).toBeGreaterThan(0);
    expect(footer.indexOf("sb-connect")).toBeGreaterThan(footer.indexOf('aria-label="Immagini"'));
  });
  it("while Artefatti is in front New Chat is not the page in front (the header's switch says Artefatti)", () => {
    const on = nav(render({ artifacts: true }));
    expect(on).toMatch(/class="sb-row sb-primary "/);
    expect(on).not.toContain("is-active");
    expect(read("../Sidebar.tsx")).not.toContain("onArtifacts");
    expect(read("../sidebar.css")).not.toContain("sb-artifacts");
  });
});

describe("⌥⌘A and ⌘K", () => {
  // On macOS ⌥A writes «å»: the key is matched by its place.
  const press = (over: Partial<KeyboardEvent>) => ({ metaKey: true, ctrlKey: false, shiftKey: false, altKey: true, key: "å", code: "KeyA", ...over }) as KeyboardEvent;
  it("⌥⌘A by the key's place, Ctrl+Alt+A on Windows and Linux; never with ⇧ (⇧⌘A archives)", () => {
    expect(ARTIFACTS_HINT).toBe("⌥⌘A");
    expect(isArtifactsShortcut(press({}))).toBe(true);
    expect(isArtifactsShortcut(press({ metaKey: false, ctrlKey: true, key: "a" }))).toBe(true);
    expect(isArtifactsShortcut(press({ shiftKey: true, key: "Å" }))).toBe(false);
    expect(isArtifactsShortcut(press({ altKey: false, shiftKey: true, key: "A" }))).toBe(false);
    expect(isArtifactsShortcut(press({ altKey: false, key: "a" }))).toBe(false);
    expect(isArtifactsShortcut(press({ ctrlKey: true }))).toBe(false);
    expect(isArtifactsShortcut(press({ code: "KeyQ", key: "œ" }))).toBe(false);
  });
  it("«Apri Artefatti» in the palette, with its key", () => {
    const openArtifacts = vi.fn();
    const items = searchItems({ conversations: [], media: true, pillShown: false, actions: { openArtifacts } as any });
    const item = items.find((i) => i.id === "open-artifacts")!;
    expect(item).toMatchObject({ label: "Apri Artefatti", shortcut: ["⌥", "⌘", "A"] });
    item.run();
    expect(openArtifacts).toHaveBeenCalledOnce();
  });
  it("the window, the floating chat and the native overlay reach it; ⇧⌘A stays «Archivia la chat» alone", () => {
    const app = read("../App.tsx");
    expect(app).toContain('(event.shiftKey && !event.altKey && event.code === "KeyA"))');
    expect(app).toContain("if (isArtifactsShortcut(event)) {");
    // The floating chat's view hands ⌥⌘A on before the rule that drops every ⌥ key.
    const overlay = read("../ChatOverlayApp.tsx");
    expect(overlay.indexOf("if (isArtifactsShortcut(event)")).toBeLessThan(overlay.indexOf("if ((!event.metaKey && !event.ctrlKey) || event.altKey) return;"));
    expect(app).toContain('if (event.key === "a") toggleArtifacts();');
    expect(app).toMatch(/<button type="button" aria-pressed=\{artifacts\}[^>]*onClick=\{openArtifacts\}>\s+\{t\("chat\.shared\.artifacts"\)\}/);
    expect(JSON.parse(read("../../../../packages/i18n/locales/it/chat.json"))["chat.shared.artifacts"]).toBe("Artefatti");
    // The header's text switch, ⌘K and ⌥⌘A stay; the sidebar has no handler of its own any more.
    expect(app).toContain("artifacts={artifacts}\n        />");
    expect(app).not.toContain("onArtifacts={openArtifacts}");
    expect(read("../ChatOverlayApp.tsx")).toContain('void bridge.emit({ type: "shortcut", key: "a" });');
    expect(read("../surfaces/OverlaySurface.tsx")).toContain('openArtifacts: () => void shell.request({ action: "shortcut", key: "artifacts.open", meta: false, shift: false, alt: false, ctrl: false }).catch(() => {})');
    // The shell's ⌥⌘A shortcut stays alt-cmd-a (toggles), while ⌘K «Apri Artefatti» uses idempotent artifacts.open.
    expect(ARTIFACTS_KEY).toMatchObject({ key: "a", alt: true, shift: false });
  });
});

describe("the native shell's new chat page", () => {
  it("reads `artifacts` from the parsed context, beside `imagine`", () => {
    expect(surfaceContextSchema.parse({ directory: "/p", imagine: false, artifacts: true })).toMatchObject({ artifacts: true });
    expect(read("../surfaces/ChatSurface.tsx")).toContain('artifacts={conversationId === "new" && !!context.artifacts}');
    expect(read("../surfaces/ComposerSurface.tsx")).toContain("entry.conversation === NEW_CHAT && context.artifacts ? (");
    expect(read("../surfaces/protocol.ts")).toContain("if (parsed.success) listener(parsed.data);");
  });
});

describe("the panel's tool", () => {
  it("is a tool and a card of Nuova scheda, with its icon", () => {
    expect(TOOLS.find((t) => t.type === "artifacts")).toEqual({ type: "artifacts", label: "Artefatti", icon: "artifacts" });
    expect(TOOL_CARDS.find((t) => t.type === "artifacts")).toMatchObject({ label: "Artefatti", icon: "artifacts" });
    expect(TOOL_CARDS.find((t) => t.type === "artifacts")).not.toHaveProperty("chat");
    expect(read("../WorkspacePanel.tsx")).toContain('<ArtifactsView key={tab.id} client={client} mode="panel"');
  });
});
