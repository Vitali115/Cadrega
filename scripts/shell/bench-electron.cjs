const { requireElectronEntry } = require("../electron-entry.cjs");
// The repository Electron benchmark arms the shield before loading the desktop.
const electron = require("electron");
const port = Number(electron.app.commandLine.getSwitchValue("remote-debugging-port"));
if (!Number.isInteger(port) || port < 1024 || port > 65235) { console.error("invalid benchmark port"); process.exit(79); }
const drivePort = port + 300;
const Module = require("module");
const { armCheckShield, protect } = require("../../dist/desktop/check-shield.cjs");
armCheckShield(() => electron.app.setActivationPolicy("prohibited"));
requireElectronEntry();
const windows = [];
class QuietWindow extends electron.BrowserWindow {
  constructor(options = {}) {
    super({ ...options, show: false, focusable: false, alwaysOnTop: false, acceptFirstMouse: false, width: 1450, height: 950, webPreferences: { ...(options.webPreferences ?? {}), backgroundThrottling: false } });
    this.setOpacity(0);
    protect(this);
    windows.push(this);
  }
  isVisible() { return true; }
}
electron.app.whenReady().then(() => {
  const trackpad = require("../../dist/desktop/trackpad.node");
  const main = () => windows.filter((w) => !w.isDestroyed()).sort((a, b) => b.getSize()[0] - a.getSize()[0])[0];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const epoch = () => performance.timeOrigin + performance.now();
  let shown = false;
  require("node:http").createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const m = JSON.parse(body), window = main();
        if (!shown) window.showInactive();
        shown = true;
        let at = 0;
        if (m.events) {
          const handle = window.getNativeWindowHandle();
          for (const [phase, momentum, dx, dy, after] of m.events) {
            if (!at && (dx || dy)) at = epoch();
            trackpad.inject(handle, phase, momentum, dx, dy, m.x, m.y, !!m.command);
            if (after) await wait(after);
          }
        } else if (m.key) {
          at = epoch();
          for (const type of ["keyDown", "char", "keyUp"]) window.webContents.sendInputEvent({ type, keyCode: m.key });
        } else if (m.resize) {
          const [w, h] = window.getSize(), start = Date.now();
          at = epoch();
          while (Date.now() - start < m.resize) {
            window.setSize(Math.round(w + 200 * Math.sin(((Date.now() - start) / 1000) * 2 * Math.PI)), h);
            await wait(8);
          }
          window.setSize(w, h);
        }
        res.end(JSON.stringify({ at, end: epoch() }));
      } catch (error) {
        res.end(JSON.stringify({ error: String(error?.stack ?? error) }));
      }
    });
  }).listen(drivePort, "127.0.0.1");
});
const shim = {};
for (const key of Object.keys(electron))
  Object.defineProperty(shim, key, { enumerable: true, get: () => (key === "BrowserWindow" ? QuietWindow : electron[key]) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === "electron" ? shim : load.call(this, request, ...rest); };
require("../../dist/desktop/main.cjs");
