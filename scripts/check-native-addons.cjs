const { requireElectronEntry } = require("./electron-entry.cjs");
requireElectronEntry("This check is disabled until it has a shielded launcher");
/** Run after CADREGA_REQUIRE_NATIVE=1 pnpm build:
 * env -u ELECTRON_RUN_AS_NODE pnpm exec electron scripts/check-native-addons.cjs
 * Uses a hidden window and temporary profile, no provider or person data. */
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { resolve, join } = require("node:path");
const profile = mkdtempSync(join(tmpdir(), "cadrega-addon-check-"));
app.setPath("userData", profile);
app.dock?.hide();
const deadline = setTimeout(() => {
  console.error("Native check timed out");
  app.exit(1);
}, 15000);
let win;
app
  .whenReady()
  .then(() => {
    const glass = require(resolve("dist/desktop/glass.node"));
    const openwith = require(resolve("dist/desktop/openwith.node"));
    const trackpad = require(resolve("dist/desktop/trackpad.node"));
    win = new BrowserWindow({ show: false, width: 400, height: 300 });
    const handle = win.getNativeWindowHandle();
    const surface = (id) => ({
      id,
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      radius: 5,
      opacity: 1,
    });
    const count = () =>
      glass
        .describe(handle)
        .filter((v) => /GlassEffectView|VisualEffectView/.test(v.class)).length;
    glass.update(handle, [
      surface("界".repeat(63) + "a"),
      surface("界".repeat(63) + "b"),
    ]);
    assert.equal(count(), 2, "UTF-8 IDs must not collide after truncation");
    assert.throws(
      () =>
        glass.update(handle, [
          {
            get id() {
              throw new Error("getter failed");
            },
          },
        ]),
      /getter failed/,
    );
    assert.equal(count(), 2, "Invalid input must not partly mutate the window");
    assert.throws(
      () => glass.update(handle, [surface("a\0b")]),
      /Invalid native string/,
    );
    assert.throws(() => glass.update(handle, [null]));
    assert.throws(() => glass.update(Buffer.alloc(1), []));
    assert.throws(() => openwith.appsFor(123));
    assert.throws(() => openwith.appsFor("/tmp/a\0b"), /Invalid native string/);
    assert.throws(() => openwith.appsFor("x".repeat(65537)), /too long/);
    assert.throws(() => trackpad.watch(Buffer.alloc(1), () => {}));
    assert.throws(() => trackpad.watch(handle));
    assert.throws(() => trackpad.inject(Buffer.alloc(1), 0, 0, 0, 0, 0, 0, false));
    assert.throws(() => trackpad.inject(handle, "x", 0, 0, 0, 0, 0, 0, false));
    assert.ok(trackpad.now() > 0);
    const stop = trackpad.watch(handle, () => {});
    stop();
    stop();
    glass.release(handle);
    assert.equal(count(), 0, "Release must detach all retained glass views");
    glass.update(handle, [surface("reused")]);
    assert.equal(count(), 1);
    glass.release(handle);
    console.log(
      "Native addons: UTF-8, invalid inputs, pending exceptions and release passed",
    );
  })
  .then(
    () => finish(0),
    (error) => {
      console.error(error);
      finish(1);
    },
  );
function finish(code) {
  clearTimeout(deadline);
  if (win && !win.isDestroyed()) win.destroy();
  rmSync(profile, { recursive: true, force: true });
  app.exit(code);
}
