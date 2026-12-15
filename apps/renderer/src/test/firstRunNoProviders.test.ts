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
const { noProvidersReady, NewChatBody } = await import("../ChatColumn");
const { modelStore } = await import("../models");
const { setSettingsOpener } = await import("../settings/settingsOpener");

const fallbackSelection: ModelSelection = { provider: "codex", model: "", effort: "", fast: false };

describe("first-run with CADREGA_DEMO off and 0 CLI providers installed", () => {
  it("distinguishes loading catalog from loaded empty catalog in placeholder", () => {
    expect(placeholder([], fallbackSelection, false).label).toBe("Catalogo in caricamento…");
    expect(placeholder([], fallbackSelection, true).label).toBe("Nessun provider pronto");
  });

  it("shows a clear setup label and tooltip on ModelTrigger when no providers are available", () => {
    expect(modelLabelParts(fallbackSelection, undefined, false, true)).toEqual({
      name: "Configura provider",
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
    expect(html).toContain("Configura provider");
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
  });

  it("renders first-run guidance with an Impostazioni › Provider button in NewChatBody when 0 providers are installed", () => {
    const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
    const store = modelStore(client);
    store.catalog.set({ models: [], errors: { codex: "Catalogo Codex non disponibile." } });
    store.readState.set("read");
    const open = vi.fn();
    const clear = setSettingsOpener(open);
    try {
      const html = renderToStaticMarkup(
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
      expect(html).toContain('data-first-run-no-providers="1"');
      expect(html).toContain("Nessun provider CLI collegato");
      expect(html).toContain("Apri Impostazioni › Provider");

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
    } finally {
      clear();
    }
  });
});
