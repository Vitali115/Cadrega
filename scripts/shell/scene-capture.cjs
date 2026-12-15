const { requireElectronEntry } = require("../electron-entry.cjs");
requireElectronEntry("This check is disabled until it has a shielded launcher");
// The web build's window as a picture, for comparing the native shell with it
// (scripts/shell/web-scene.mjs runs this). An Electron main process: one hidden window at
// the shell's size, the renderer as the desktop app loads it, captured once it has drawn.
//
//   CAPTURE_URL=<origin>/#<token> CAPTURE_OUT=web.png electron scripts/shell/scene-capture.cjs
//
// CAPTURE_HOVER="x,y" moves the pointer there first (a row's hover, its card after 350 ms).
const { app, BrowserWindow } = require("electron");
const { writeFileSync } = require("node:fs");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const url = process.env.CAPTURE_URL;
const out = process.env.CAPTURE_OUT;
const hover = process.env.CAPTURE_HOVER ? process.env.CAPTURE_HOVER.split(",").map(Number) : null;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A profile of its own: Chromium remembers a zoom per host, and 127.0.0.1 is everyone's.
app.setPath("userData", mkdtempSync(join(tmpdir(), "cadrega-capture-")));
app.dock?.hide();
app.whenReady().then(capture).catch((error) => {
  console.error(error);
  app.exit(1);
});

async function capture() {
  const win = new BrowserWindow({
    width: 1450,
    height: 950,
    show: false,
    backgroundColor: "#141414",
    // As the desktop app's window: the page runs under the lights.
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 18, y: 18 },
    webPreferences: { preload: join(__dirname, "scene-preload.cjs"), backgroundThrottling: false },
  });
  await win.loadURL(url);
  win.webContents.setZoomFactor(1);
  // Fonts, the bootstrap and the sidebar's arrangement, then the entrance animations.
  await win.webContents.executeJavaScript("document.fonts.ready.then(() => true)");
  await wait(2500);
  if (hover) {
    win.webContents.sendInputEvent({ type: "mouseMove", x: hover[0], y: hover[1] });
    await wait(900);
  }
  const image = await win.webContents.capturePage();
  writeFileSync(out, image.toPNG());
  console.log(`wrote ${out} (${image.getSize().width}×${image.getSize().height})`);
  app.quit();
}
