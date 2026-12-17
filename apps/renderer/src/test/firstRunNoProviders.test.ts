import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { ModelCatalog, ModelSelection } from "@cadrega/contracts";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { modelLabelParts, placeholder } = await import("../ModelPicker");
const { ModelTrigger } = await import("../ModelTrigger");
const { connectProvider, noProvidersReady, NewChatBody } = await import("../ChatColumn");
const { modelStore } = await import("../models");
const { setSettingsOpener } = await import("../settings/settingsOpener");
const { setOnboardingOpener } = await import("../onboarding/onboardingOpener");

const fallbackSelection: ModelSelection = { provider: "codex", model: "", effort: "", fast: false };

describe("first-run with CADREGA_DEMO off and 0 CLI providers installed", () => {
  it("distinguishes loading catalog from loaded empty catalog in placeholder", () => {
    expect(placeholder([], fallbackSelection, false).label).toBe("Catalogo in caricamento…");
    expect(placeholder([], fallbackSelection, true).label).toBe("Nessun provider pronto");
  });

  it("shows a clear setup label and tooltip on ModelTrigger when no providers are available", () => {
    expect(modelLabelParts(fallbackSelection, undefined, false, true)).toEqual({
      name: "Collega un provider",
      effort: "",
    });
    const html = renderToStaticMarkup(
      createElement(ModelTrigger, {
        selection: fallbackSelection,
        noProviders: true,
        open: false,
        fit: "full",
        onClick: () => {},
      }),
    );
    expect(html).toContain("Collega un provider");
    expect(html).toContain("Nessun provider CLI configurato");
    expect(html).toContain("Impostazioni › Provider");
  });

  it("noProvidersReady triggers only on local first-run after catalog read finishes with 0 models", () => {
    const empty: ModelCatalog = { models: [], errors: { codex: "CLI non trovata" } };
    const nonEmpty: ModelCatalog = {
      models: [{ provider: "claude", model: "claude-sonnet-4-6", label: "Sonnet", description: "", efforts: [], effort: "", fast: false, isDefault: true }],
      errors: {},
    };
    expect(noProvidersReady("reading", empty, false)).toBe(false);
    expect(noProvidersReady("failed", empty, false)).toBe(false);
    expect(noProvidersReady("read", empty, false)).toBe(true);
    expect(noProvidersReady("read", empty, true)).toBe(false);
    expect(noProvidersReady("read", nonEmpty, false)).toBe(false);
    // The demo is Cadrega's own stand-in: with nothing else, no provider is ready.
    const demoOnly: ModelCatalog = { models: [{ ...nonEmpty.models[0]!, provider: "demo", model: "demo", label: "Demo" }], errors: {} };
    expect(noProvidersReady("read", demoOnly, false)).toBe(true);
    expect(noProvidersReady("read", { ...demoOnly, models: [...demoOnly.models, ...nonEmpty.models] }, false)).toBe(false);
  });

  it("says «Collega un provider» on the model button where no real provider is ready, never a provider's name with nothing behind it", () => {
    const entry = (id: string, ready: boolean) => ({ id, provider: id.split(":")[0], name: id, hidden: false, disabled: false, ready }) as never;
    const trigger = (entries: unknown[], model?: unknown) =>
      renderToStaticMarkup(createElement(ModelTrigger, { selection: fallbackSelection, entries, model, open: false, fit: "full", onClick: () => {} } as never));
    // Only the demo lists models, and the chat's selection is a Codex that is not there.
    const none = trigger([entry("demo:default", true), entry("codex:default", false)]);
    expect(none).toContain("Collega un provider");
    expect(none).toContain('data-none="true"');
    expect(none).not.toMatch(/<span class="model-name">Codex<\/span>/);
    // A real provider ready, or a model the catalog lists for this chat: the button names it as before.
    expect(trigger([entry("demo:default", true), entry("claude:default", true)])).not.toContain("Collega un provider");
    const demo = { provider: "demo", model: "demo", label: "Demo", description: "", efforts: [], effort: "", fast: false, isDefault: true };
    expect(trigger([entry("demo:default", true)], demo)).toContain('<span class="model-name">Demo</span>');
    // Before the catalog has said anything there is nothing to conclude from.
    expect(trigger([])).not.toContain("Collega un provider");
  });

  it("opens the welcome on the provider named, and falls back to Settings › Provider where there is none", () => {
    const welcome = vi.fn(), settings = vi.fn();
    const connect = connectProvider(welcome, settings);
    connect();
    connect("claude");
    // Always as something asked for (it closes freely), never as a first run.
    expect(welcome.mock.calls).toEqual([[{ manual: true }], [{ manual: true, provider: "claude" }]]);
    expect(settings).not.toHaveBeenCalled();
    connectProvider(undefined, settings)("codex");
    expect(settings).toHaveBeenCalledWith("providers");
    // A page with neither has nothing to open, and does not throw.
    expect(() => connectProvider(undefined, undefined)()).not.toThrow();
  });

  it("draws the invitation over the composer with one action, and nothing at all once a provider is connected", () => {
    const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
    const store = modelStore(client);
    store.catalog.set({ models: [], errors: { codex: "Catalogo Codex non disponibile." } });
    store.readState.set("read");
    const open = vi.fn();
    let clear = setSettingsOpener(open);
    const draw = () =>
      renderToStaticMarkup(
        createElement(NewChatBody, {
          client,
          covered: true,
          directory: "/tmp/project",
          projects: ["/tmp/project"],
          onDirectory: () => {},
          onNewProject: () => {},
          onCreated: async () => {},
        }),
      );
    try {
      const html = draw();
      const zero = html.slice(html.indexOf('<div class="nc-zero"'), html.indexOf('<div class="composer-attempt-slot"'));
      expect(zero).toMatch(/^<div class="nc-zero" role="status" data-first-run-no-providers="1">/);
      // The invitation comes before the composer's place.
      expect(html.indexOf("nc-zero")).toBeLessThan(html.indexOf("composer-attempt-slot"));
      // The drawing: the orbit, the three reliefs, the cord and its plug, the sparks. On a 300 × 164
      // grid, for the eye only, the three pictures shipped with the app.
      expect(zero).toMatch(/<svg class="nc-zero-art" viewBox="0 0 300 164"[^>]*aria-hidden="true"/);
      expect([...zero.matchAll(/<g class="(nc-zero-[a-z]+)"/g)].map((m) => m[1])).toEqual(["nc-zero-orbit", "nc-zero-emblems", "nc-zero-cloud", "nc-zero-crab", "nc-zero-arch", "nc-zero-cord", "nc-zero-plug", "nc-zero-sparks"]);
      const pictures = [...zero.matchAll(/<image[^>]*href="([^"]+)"/g)].map((m) => m[1]!);
      expect(pictures.map((src) => src.match(/(codex|claude|gemini)[^/]*\.png/)?.[1])).toEqual(["codex", "claude", "gemini"]);
      for (const src of pictures) expect(src).not.toMatch(/^(?:https?:)?\/\//);
      // Every ink is the page's own, mixed from its text and its ground: nothing painted for one theme.
      const inks = [...zero.matchAll(/(?:stroke|fill):([^;"]+)/g)].map((m) => m[1]!);
      expect(inks.length).toBeGreaterThan(15);
      for (const ink of inks) expect(ink).toMatch(/^(?:color-mix\(in srgb, var\(--text\) \d+%, var\(--s-page-solid, var\(--bg\)\)\)|var\(--s-page-solid, var\(--bg\)\))$/);
      // What cuts the cord and the plug out is the page's ground, never a black of its own.
      expect(zero.match(/stroke:var\(--s-page-solid, var\(--bg\)\)/g)!.length).toBeGreaterThanOrEqual(4);
      expect(zero).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
      // Its name, two lines about it, and one action.
      expect(zero).toContain("<strong>Nessun provider collegato</strong>");
      expect(zero).toContain("<p>Per iniziare una chat, usa l’account che hai già con ChatGPT, Claude o Google.</p>");
      expect(zero.match(/<button/g)).toHaveLength(1);
      expect(zero).toMatch(/<button type="button" class="nc-zero-button" data-action="connect-provider">Collega un provider<svg data-icon="forward"/);
      // What the page no longer draws: the way to Settings beside it, the chips that named a subscription, the flat marks.
      for (const gone of ['data-action="provider-settings"', "Impostazioni › Provider", "data-have=", "nc-zero-chip", "nc-zero-marks", "provider-mark", "Ho ChatGPT", "abbonamenti"]) expect(zero, gone).not.toContain(gone);

      // Without a welcome to open the action still has somewhere to go: Settings › Provider.
      connectProvider(undefined, open)();
      expect(open).toHaveBeenCalledWith("providers");
      // Where the welcome can be shown the invitation is the same: one action, which opens it.
      const clearWelcome = setOnboardingOpener(() => {});
      try {
        const withWelcome = draw();
        expect(withWelcome.slice(withWelcome.indexOf('<div class="nc-zero"'), withWelcome.indexOf('<div class="composer-attempt-slot"'))).toBe(zero);
      } finally {
        clearWelcome();
      }
      // A page with neither has nothing to open: the words stay, the action is not drawn.
      clear();
      const bare = draw();
      expect(bare).toContain("Nessun provider collegato");
      expect(bare).not.toContain('data-action="connect-provider"');
      clear = setSettingsOpener(open);

      // Once at least one model is available, the first-run guidance disappears.
      store.catalog.set({
        models: [{ provider: "codex", model: "gpt-5.4", label: "GPT-5.4", description: "", efforts: [], effort: "", fast: false, isDefault: true }],
        errors: {},
      });
      const readyHtml = renderToStaticMarkup(
        createElement(NewChatBody, {
          client,
          covered: true,
          directory: "/tmp/project",
          projects: ["/tmp/project"],
          onDirectory: () => {},
          onNewProject: () => {},
          onCreated: async () => {},
        }),
      );
      expect(readyHtml).not.toContain('data-first-run-no-providers="1"');
      // The empty new chat is clean: nothing of the invitation is left over the composer.
      expect(readyHtml).not.toMatch(/nc-zero|Collega un provider|Nessun provider/);
      expect(readyHtml).toMatch(/<div class="new-agent-wrap"><div class="composer-attempt-slot"><\/div>/);
    } finally {
      clear();
    }
  });
});
