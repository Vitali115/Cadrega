import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("keeps a native home ready for the first frame back while the tab is parked", async () => {
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("window", {});
  const { BrowserView } = await import("../BrowserView");
  const props = { acquireOwner: () => ({ conversationId: "chat", cwd: "" }), onTool: () => {}, chrome: false, hidden: true };
  const render = (overrides: Partial<ComponentProps<typeof BrowserView>> = {}) =>
    renderToStaticMarkup(createElement(BrowserView, { ...props, ...overrides }));
  const home = render({ hidden: false });
  expect(home).toContain('class="newtab"');
  expect(home).toContain("Strumenti");
  expect(render()).toBe(home);
  expect(render({ chrome: true })).toBe("");
  expect(render({ tabId: "page" })).toBe("");
  expect(render({ restoreUrl: "https://example.test/" })).toBe("");
});
