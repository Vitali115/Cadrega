import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// The web's sub-agent marks beside the native timeline's, for one account (docs/settings.md,
// Settings › Providers): the same sub-agents (grafite.json, written by agenti-tinta.mjs
// `scene=grafite`), drawn by the renderer's own `AgentAvatar` with its own CSS, still and at work,
// next to the native picture's row of them, in the dark and in the light.
//
//   node scripts/shell/agenti-tinta.mjs scene=grafite out=<dir>
//   node scripts/shell/agenti-tinta-web.mjs <dir> [crop=x,y,w,h]
//
// Writes <dir>/grafite-affiancati-{scuro,chiaro}.png. Run with node, it starts Electron on itself
// (without ELECTRON_RUN_AS_NODE) with a temporary folder for the page and the window's data, and
// removes it once Electron has gone: Chromium writes its profile while it quits. The page is
// bundled with esbuild, the started chats' mark left out (it reads the page's models on import;
// it is not what is compared). The window is offscreen: never shown, never the focus.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (!process.versions.electron) {
  const work = mkdtempSync(join(tmpdir(), "agenti-tinta-web-"));
  const env = { ...process.env, AGENTI_TINTA_WORK: work };
  delete env.ELECTRON_RUN_AS_NODE;
  const electron = resolve("node_modules/.bin/electron");
  const r = spawnSync(electron, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { env, stdio: "inherit" });
  rmSync(work, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow, nativeImage } = await import("electron");
const { build } = await import("esbuild");

const args = process.argv.slice(2).filter((a) => a !== "--");
const dir = resolve(args.find((a) => !a.includes("=")) ?? ".test-data/agenti-tinta");
// The native picture's row of marks, in its pixels (the window at 2×).
const [cx, cy, cw, ch] = (args.find((a) => a.startsWith("crop="))?.slice(5) ?? "100,420,260,70").split(",").map(Number);
const scene = JSON.parse(readFileSync(join(dir, "grafite.json"), "utf8"));
const root = resolve(".");
const work = process.env.AGENTI_TINTA_WORK;
app.setPath("userData", join(work, "data"));
// No Dock icon, never the active app.
app.setActivationPolicy?.("accessory");

const entry = join(work, "entry.tsx");
writeFileSync(
  entry,
  `import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { AgentAvatar } from ${JSON.stringify(join(root, "apps/renderer/src/AgentAvatar.tsx"))};
import { shades } from ${JSON.stringify(join(root, "apps/renderer/src/agentShades.ts"))};
import { presetById } from ${JSON.stringify(join(root, "apps/renderer/src/providers.ts"))};
const scene = (window as any).SCENE;
const p = presetById(scene.preset)!;
const tones = { dark: shades(p.mark, "dark"), light: shades(p.light.mark, "light") };
const row = (live: boolean) => createElement("div", { className: "row" }, scene.ids.map((id: string) => createElement(AgentAvatar, { key: id, id, provider: scene.provider, tones, size: 32, live })));
createRoot(document.getElementById("web")!).render([createElement("div", { key: "s" }, row(false)), createElement("div", { key: "l" }, row(true))]);
`,
);
// Electron fires `ready` only once the main module has run through: nothing awaited at its top.
app.whenReady().then(async () => {
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "browser",
  jsx: "automatic",
  outdir: work,
  absWorkingDir: root,
  nodePaths: [join(root, "node_modules"), join(root, "apps/renderer/node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "error",
  plugins: [
    {
      name: "without-started-chats",
      setup(b) {
        b.onResolve({ filter: /^\.\/orchestraChats$/ }, () => ({ path: "stub", namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const ChatMark = () => null;", loader: "js" }));
      },
    },
  ],
});

const win = new BrowserWindow({ show: false, focusable: false, width: 1100, height: 200, webPreferences: { offscreen: true } });
for (const [mode, light] of [["scuro", false], ["chiaro", true]]) {
  const native = nativeImage.createFromPath(join(dir, `grafite-${mode}.png`)).crop({ x: cx, y: cy, width: cw, height: ch });
  const page = join(work, `${mode}.html`);
  const ground = light ? "#ffffff" : "#141414";
  const ink = light ? "#1a1a1a" : "#e8e8e8";
  writeFileSync(
    page,
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="entry.css"><style>
body { margin: 0; background: ${ground}; color: ${ink}; font: 13px -apple-system, sans-serif; }
.wrap { display: flex; gap: 40px; padding: 24px; align-items: flex-start; }
h2 { font-size: 13px; font-weight: 500; margin: 0 0 12px; opacity: .7; }
.row { display: flex; gap: 6px; margin-bottom: 10px; }
img { display: block; width: ${cw}px; height: ${ch}px; }
</style><script>window.SCENE = ${JSON.stringify(scene)};</script></head>
<body class="${light ? "synara-light" : ""}"><div class="wrap">
<div><h2>Web (AgentAvatar): ferme, al lavoro</h2><div id="web"></div></div>
<div><h2>Nativa (worklog-view --tint)</h2><img src="${native.toDataURL()}"></div>
</div><script type="module" src="entry.js"></script></body></html>`,
  );
  await win.loadFile(page);
  // The working marks breathe: a moment, so they are drawn.
  await new Promise((r) => setTimeout(r, 900));
  const picture = await win.webContents.capturePage();
  writeFileSync(join(dir, `grafite-affiancati-${mode}.png`), picture.toPNG());
  console.log(`grafite-affiancati-${mode}: ${join(dir, `grafite-affiancati-${mode}.png`)}`);
}
win.destroy();
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  app.quit();
});
