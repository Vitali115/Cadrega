import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CERTIFIED_APPS, type AppEntry } from "@cadrega/contracts";
import { buildStoreCatalog } from "../store/apps/appsCatalog";

/**
 * Connect e App draws the included apps as themselves: their own pictures (the PNGs of
 * store/apps/icons, which the catalog gives as `iconUrl`), in the rows of «Incluse in Cadrega»
 * and in the grid of the hero, and their glyphs where an app has no picture.
 */
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window ??= globalThis;
});
// The marks and the Wallet's cards touch the page on import; the icons do not depend on them.
vi.mock("../EventIcons", () => ({ CadregaMcpActivityGlyph: () => null }));

const { AppArt } = await import("./ConnectAppsSettings");

const certified: AppEntry[] = CERTIFIED_APPS.map((app) => ({
  id: app.id,
  name: app.name,
  description: app.description,
  tier: "certified",
  enabled: true,
  ...(app.off ? { off: app.off } : {}),
  ...(app.managedIn ? { managedIn: app.managedIn } : {}),
  surfaces: app.surfaces,
  opensAs: app.surfaces.tab ? "tab" : app.surfaces.chat ? "chat" : app.agent.mcp || app.agent.cli ? "agents" : "none",
  agent: { ...app.agent },
  needs: app.needs,
  providers: app.providers,
}));
const { included } = buildStoreCatalog(certified);

describe("an included app in Connect e App", () => {
  it("is drawn with its own picture", () => {
    expect(included.length).toBeGreaterThan(0);
    for (const app of included) {
      expect(app.iconUrl, app.id).toBeTruthy();
      // (React also asks the page to preload it.)
      expect(renderToStaticMarkup(createElement(AppArt, { app })), app.id).toContain(`<img src="${app.iconUrl}" alt="" draggable="false"/>`);
      expect(app.iconUrl, app.id).toMatch(new RegExp(`/icons/${app.id}(-[\\w-]+)?\\.png$`));
    }
  });

  it("falls back to its glyph when it has no picture", () => {
    const html = renderToStaticMarkup(createElement(AppArt, { app: { glyph: "stApps" } }));
    expect(html).not.toContain("<img");
    expect(html).toContain("<svg");
  });

  it("is drawn by `AppArt` in the rows and in the hero's grid, and the picture's load failing brings the glyph back", () => {
    const source = readFileSync(new URL("./ConnectAppsSettings.tsx", import.meta.url), "utf8");
    // Both places, and no bare glyph of an app left in either.
    expect(source.match(/<AppArt app=\{app\} \/>/g)).toHaveLength(2);
    expect(source).not.toMatch(/<Icon name=\{(app\.)?glyph\} \/><\/span>/);
    expect(source).toContain("onError={() => setBroken(true)}");
    expect(source).toMatch(/className=\{`cn-tile is-app\$\{entry\.enabled \? "" : " is-off"\}`\}/);
  });

  it("holds a picture without a ring or a ground of its own, grey when the app is off", () => {
    const css = readFileSync(new URL("./apps.css", import.meta.url), "utf8");
    const rule = (selector: string) => {
      const at = css.search(new RegExp(`(?<!,)\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`));
      expect(at, selector).toBeGreaterThan(-1);
      return css.slice(at, css.indexOf("}", at));
    };
    expect(rule(".cn-included div button > img,\n.cn-tile.is-app > img")).toMatch(/width: 100%;\s+height: 100%;\s+border-radius: 22\.27%;/);
    expect(rule(".cn-included div button:has(> img)")).toContain("box-shadow: none");
    expect(rule(".cn-tile.is-app:has(> img)")).toContain("background: none");
    expect(rule(".cn-included button.is-off:has(> img)")).toContain("filter: grayscale(1)");
    expect(rule(".cn-tile.is-app.is-off:has(> img)")).toContain("filter: grayscale(1)");
    // The glyph's tile and button are as they were.
    expect(rule(".cn-tile.is-app")).toContain("background: color-mix(in srgb, var(--cn-tint) 15%, transparent)");
    expect(rule(".cn-included div button")).toContain("box-shadow: inset 0 0 0 1px rgba(var(--hero-ink-rgb), 0.12)");
  });
});
