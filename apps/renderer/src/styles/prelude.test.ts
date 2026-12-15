/**
 * The renderer's stylesheets after its modes became on-demand (6da150134): the modules' sheets
 * load with the first page, ahead of design.css and shapes.css, in the order they had when
 * main.tsx imported every mode (styles/prelude.ts). Without it the composer surface lost
 * floating-chat.css (a new chat's tray unstyled, the floating row broken in two), the Activity
 * surface lost workspace-panel.css (the card's popover drew a menu's surface around it), and on
 * every other page these sheets came after shapes.css and the light theme, cascade reversed.
 * `node scripts/check-css-order.mjs` checks the same on Vite's real build.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const styles = dirname(fileURLToPath(import.meta.url));
const src = resolve(styles, "..");
const read = (file: string) => readFileSync(file, "utf8");

/** Stylesheets that come with their lazy module, after the first page's. */
const ON_DEMAND = [
  "code/code.css",
  "code/diff-preview.css",
  "code/files-tab.css",
  "code/review-tab.css",
  "device/device.css",
  "settings/appearance.css",
  "settings/apps.css",
  "settings/bots-settings.css",
  "settings/computer-settings.css",
  "settings/history.css",
  "settings/import.css",
  // Notification preferences load with Settings; the notch's styles are in the prelude.
  "settings/notification-settings.css",
  "settings/orchestra-constellation.css",
  "settings/orchestra-resonance.css",
  "settings/orchestra-settings.css",
  "settings/panoramica.css",
  "settings/provider-cards.css",
  "settings/settings.css",
  "settings/styles.css",
  "settings/wallet.css",
  "store/apps/apps-store.css",
  "store/store.css",
  "terminal.css",
  "voice/voice-settings.css",
  "wallet/card-deck.css",
  "@xterm/xterm/css/xterm.css",
];
/** main.tsx's own sheets, after the prelude, in this order. */
const MAIN = [
  "fonts/inter.css",
  "design.css",
  "runtime.css",
  "theme-light.generated.css",
  "theme.css",
  "bots/bots.css",
  "model-picker.css",
  "voice/voice.css",
  "styles/shapes.css",
];

/** Every module of the renderer (tests aside). */
function modules(dir = src): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : modules(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
/** A module's stylesheet imports (side-effect imports of a .css, no query), as paths under src or bare names. */
function sheetsOf(file: string) {
  return [...read(file).matchAll(/^\s*import\s+["']([^"'?]+\.css)["'];?/gm)].map(([, spec]) =>
    spec!.startsWith(".") ? relative(src, resolve(dirname(file), spec!)) : spec!,
  );
}
const prelude = sheetsOf(join(styles, "prelude.ts"));
const imported = new Map<string, string[]>();
for (const file of modules())
  for (const sheet of sheetsOf(file)) imported.set(sheet, [...(imported.get(sheet) ?? []), relative(src, file)]);

describe("the first page's stylesheets", () => {
  it("are imported by main.tsx first, before its own, with no code", () => {
    const main = read(join(src, "main.tsx"));
    const statements = [...main.matchAll(/^import\s.*$/gm)].map(([line]) => line);
    expect(statements[0]).toBe('import "./styles/prelude";');
    expect(sheetsOf(join(src, "main.tsx"))).toEqual(MAIN);
    // The prelude is stylesheets only: nothing of a mode's code comes into the first chunk with it.
    const code = read(join(styles, "prelude.ts"))
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//"));
    for (const line of code) expect(line).toMatch(/^import "[^"]+\.css";$/);
  });

  it("hold every module's stylesheet once, none of main's and none of the ones always on demand", () => {
    expect(new Set(prelude).size).toBe(prelude.length);
    for (const sheet of prelude) {
      expect(existsSync(join(src, sheet)), sheet).toBe(true);
      expect(MAIN, sheet).not.toContain(sheet);
      expect(ON_DEMAND, sheet).not.toContain(sheet);
      // Still a module's: a sheet no module imports any more leaves the prelude too.
      expect((imported.get(sheet) ?? []).filter((by) => by !== "styles/prelude.ts"), `${sheet}: no module imports it`).not.toHaveLength(0);
    }
  });

  it("leave no stylesheet to arrive late: each one is in the prelude, main's, or one that was always on demand", () => {
    const stray = [...imported.keys()].filter((sheet) => !prelude.includes(sheet) && !MAIN.includes(sheet) && !ON_DEMAND.includes(sheet));
    // A new stylesheet goes into styles/prelude.ts where Vite puts it (scripts/check-css-order.mjs says where),
    // or into ON_DEMAND when its module was never part of the first page.
    expect(stray, `imported by ${stray.map((s) => `${s} (${imported.get(s)!.join(", ")})`).join("; ")}`).toEqual([]);
    for (const sheet of ON_DEMAND) expect(imported.has(sheet), sheet).toBe(true);
  });

  it("bring back what the composer and Activity surfaces lost, in Vite's order", () => {
    for (const sheet of ["floating-chat.css", "workspace-panel.css", "chrome.css", "surfaces/surfaces.css", "permissions.css", "stash.css"])
      expect(prelude, sheet).toContain(sheet);
    // Vite's order: the tray's own rules, then the chrome, then the surfaces' (which restyle the tray on the card).
    expect(prelude.indexOf("floating-chat.css")).toBeLessThan(prelude.indexOf("chrome.css"));
    expect(prelude.indexOf("chrome.css")).toBeLessThan(prelude.indexOf("surfaces/surfaces.css"));
    // The rules themselves.
    expect(read(join(src, "floating-chat.css"))).toMatch(/^\.fc-tray \{/m);
    expect(read(join(src, "workspace-panel.css"))).toMatch(/^\.menu\.activity-popover \{/m);
  });

  it("are said by the pages that need them, never left to App.tsx", () => {
    expect(sheetsOf(join(src, "surfaces/ComposerSurface.tsx"))).toContain("floating-chat.css");
    expect(sheetsOf(join(src, "ContextBar.tsx"))).toContain("floating-chat.css");
    expect(sheetsOf(join(src, "surfaces/ActivitySurface.tsx"))).toContain("workspace-panel.css");
  });
});
