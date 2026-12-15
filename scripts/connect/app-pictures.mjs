import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Pictures of Settings › Computer and of each step of pairing (docs/connect.md, «Il Computer
// dall'app»), in the certified styles Fumé and Flat, dark and light: the web build of the page in a
// window nobody sees (as scripts/shell/capture-web.mjs), on a core of its own with throwaway data and
// home, each scene the page's own fake of the helper puts it in (`?computer-scene=<name>`,
// apps/renderer/src/settings/computersFake.ts). Synthetic names only.
//
//   pnpm build
//   env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/connect/app-pictures.mjs <folder> [scene…] [--look=fume-dark…]
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2).filter((a) => a !== "--" && !a.startsWith("--"));
const out = resolve(args[0] ?? "computer-pictures");
const SCENES = args.length > 1 ? args.slice(1) : [
  "off", "starting", "reachable", "no-bridge", "error", "advanced", "empty",
  "tile-studio", "tile-casa", "tile-nuvola", "tile-soffitta", "tile-cantina", "tile-hidden",
  "confirm-remove", "confirm-forget", "confirm-bridge",
  "offer-code", "offer-joined", "offer-words", "offer-their-yes", "offer-their-no", "offer-name", "offer-done", "offer-half", "offer-not-kept",
  "accept-typing", "accept-typed", "accept-bad-code", "accept-finding", "accept-words", "accept-ticks", "accept-their-yes", "accept-name", "accept-done",
  "accept-fail-code-unknown", "accept-fail-expired", "accept-fail-half", "accept-fail-unknown", "accept-fail-no-bridge", "offer-fail-no-there",
];
// `--look=fume-dark` (any of the four, several allowed): only those looks.
const chosenLooks = process.argv.filter((a) => a.startsWith("--look=")).map((a) => a.slice("--look=".length));
const LOOKS = [["fume", "dark"], ["fume", "light"], ["flat", "dark"], ["flat", "light"]].filter(([style, theme]) => !chosenLooks.length || chosenLooks.includes(`${style}-${theme}`));
const temp = mkdtempSync("/tmp/cadrega-app-pictures-");
// Nothing of this Electron in the person's own folders.
app.setPath("userData", join(temp, "electron"));
mkdirSync(out, { recursive: true });

/** The core alone on a folder of its own, in a home of its own: no account, no sign-in. */
function startCore(data) {
  const home = join(temp, "home");
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, CADREGA_DATA_DIR: data, CADREGA_DEMO: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0", CADREGA_LOGIN_SHELL: "0", ELECTRON_RUN_AS_NODE: undefined };
  for (const [key, sub] of [["CADREGA_ACCOUNTS_DIR", "accounts/codex"], ["CADREGA_CLAUDE_ACCOUNTS_DIR", "accounts/claude"], ["CADREGA_ANTIGRAVITY_DIR", "accounts/antigravity"], ["CADREGA_BOTS_DIR", "bots"], ["CADREGA_CHATS_DIR", "chats"]])
    env[key] = join(temp, sub);
  // Started in its own home: no folder of this checkout taken for a project (an empty Computer looks empty).
  const core = spawn("node", [resolve("dist/core/core.mjs")], { cwd: home, env, stdio: ["ignore", "pipe", "inherit"] });
  const address = new Promise((done, fail) => {
    let text = "";
    core.stdout.on("data", (chunk) => {
      text += chunk;
      const found = /Cadrega 3: (\S+)/.exec(text);
      if (found) done(found[1]);
    });
    core.on("exit", (code) => fail(new Error(`the core stopped (${code})`)));
  });
  return { core, address };
}

// Its one window is made again for each look: the app goes when this script says, not when it closes.
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  let failed = 0;
  for (const [style, theme] of LOOKS) {
    const { core, address } = startCore(join(temp, `data-${style}-${theme}`));
    try {
      const [origin, token] = (await address).split("/#");
      const rpc = (body) => fetch(`${origin}/rpc`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }).then((r) => r.json());
      const saved = await rpc({ method: "appearance.get" }).catch(() => null);
      await rpc({ method: "appearance.save", appearance: { ...(saved?.result ?? {}), theme } });
      await rpc({ method: "style.activate", id: style });
      const window = new BrowserWindow({ show: false, width: 1440, height: 940, webPreferences: { backgroundThrottling: false } });
      for (const scene of SCENES) {
        await window.loadURL(`${origin}/?computer-scene=${encodeURIComponent(scene)}#${token}`);
        // The start of a chat (start-*): the context bar alone is what the picture is about.
        const wanted = scene.startsWith("start-") && scene !== "start-computers" ? ".cb-bar" : ".cp-mac, .cp-unavailable, .cp-sheet, [role='dialog'], .ctx-where-menu, .ctx-remote-note";
        window.webContents.setZoomFactor(1);
        const ready = await window.webContents.executeJavaScript(`new Promise((ok) => {
          const start = Date.now();
          const t = setInterval(() => {
            // Settings › Computer, or (the «Lavora in» scenes) the context bar's menu or a remote window's note.
            const page = document.querySelector(${JSON.stringify(wanted)});
            if (page || Date.now() - start > 15000) { clearInterval(t); document.fonts.ready.then(() => setTimeout(() => ok(!!page), 900)); }
          }, 100);
        })`);
        if (!ready) {
          failed++;
          console.error(`${style} ${theme} ${scene}: the page did not draw Settings › Computer`);
        }
        // A tile's scene is about the tiles and the chosen one's detail, below the fold: there.
        if (scene.startsWith("tile-") || /^screen-(tile|starting|ready|active|waiting|end-)/.test(scene))
          await window.webContents.executeJavaScript(`(document.querySelector(".cp-detail") ?? document.querySelector(".cp-tiles"))?.scrollIntoView({ block: "end" }); new Promise((ok) => setTimeout(ok, 400))`);
        // The screen on the Computer's side: who may come in, with the switch and who looks.
        if (/^screen-(switch|watching)/.test(scene))
          await window.webContents.executeJavaScript(`document.querySelector("[data-setting='computer-screen']")?.scrollIntoView({ block: "center" }); new Promise((ok) => setTimeout(ok, 400))`);
        const file = join(out, `${style}-${theme}-${scene}.png`);
        writeFileSync(file, (await window.webContents.capturePage()).toPNG());
      }
      window.destroy();
      console.log(`${style} ${theme}: ${SCENES.length} pictures`);
    } catch (error) {
      failed++;
      console.error(`${style} ${theme}: ${error.message}`);
    } finally {
      core.kill("SIGTERM");
    }
  }
  rmSync(temp, { recursive: true, force: true });
  console.log(`${out}: ${failed ? `${failed} problems` : "all drawn"}`);
  app.exit(failed ? 1 : 0);
});
