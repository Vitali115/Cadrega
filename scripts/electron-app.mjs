// Prepares the Electron.app Cadrega runs from (macOS):
// - cookie encryption on (Electron fuse EnableCookieEncryption, off in stock
//   Electron): the browser's sign-ins are encrypted with the Keychain's
//   "Cadrega 3 Safe Storage" key instead of sitting in plain SQLite, as in
//   Codex (whose Chromium has it on) and unlike T3 Code and Synara;
// - Cadrega's icon (Cadrega 2's Icon Composer icon: Assets.car + icon.icns);
// - signed ad hoc for local development. Set CADREGA_SIGN_IDENTITY to use
//   a Developer ID identity for stable Keychain access across updates.
//
// Idempotent: a stamp in the bundle says what was done for which Electron.
// The bundle is first re-cloned (APFS clones, no extra space) so pnpm's store,
// hard-linked into node_modules, is never written.
//
//   node scripts/electron-app.mjs [path/to/Electron.app] [--force]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, rmSync, renameSync, copyFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const FUSE_SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
/** FuseV1Options index of EnableCookieEncryption. */
const COOKIE_ENCRYPTION = 1;
const ICON_DIR = resolve("apps/desktop/resources/mac");

export function electronApp() {
  const binary = createRequire(import.meta.url)("electron");
  return resolve(dirname(binary), "..", "..");
}

function framework(app) {
  return join(app, "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework");
}

/** The fuse wire: its offset and current values ('0', '1' or 'r' each). */
export function readFuses(app) {
  const data = readFileSync(framework(app));
  const at = data.indexOf(FUSE_SENTINEL);
  if (at < 0) throw new Error("Electron fuse wire not found");
  const start = at + FUSE_SENTINEL.length;
  const version = data[start],
    length = data[start + 1];
  if (version !== 1) throw new Error(`Unknown fuse wire version ${version}`);
  return { offset: start + 2, values: data.subarray(start + 2, start + 2 + length).toString("latin1") };
}

function iconHash() {
  const hash = createHash("sha256");
  for (const file of ["Assets.car", "icon.icns"]) hash.update(readFileSync(join(ICON_DIR, file)));
  return hash.digest("hex").slice(0, 16);
}

export function prepareElectronApp(app, { force = false, log = console.log } = {}) {
  if (process.platform !== "darwin") return { skipped: "not macOS" };
  app ??= electronApp();
  const plist = join(app, "Contents/Info.plist");
  const version = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleVersion", plist], { encoding: "utf8" }).trim();
  const identity = process.env.CADREGA_SIGN_IDENTITY || "-";
  const want = { version, cookieEncryption: true, icon: iconHash(), identity };
  const stampFile = join(app, "Contents/Resources/cadrega-app.json");
  if (!force && existsSync(stampFile)) {
    try {
      const stamp = JSON.parse(readFileSync(stampFile, "utf8"));
      if (JSON.stringify(stamp) === JSON.stringify(want) && readFuses(app).values[COOKIE_ENCRYPTION] === "1") return { unchanged: true, ...want };
    } catch {
      /* prepared again below */
    }
  }
  // Fresh files for the whole bundle: codesign rewrites binaries in place.
  const clone = `${app}.cadrega-tmp`;
  rmSync(clone, { recursive: true, force: true });
  execFileSync("cp", ["-cR", app, clone]);
  rmSync(app, { recursive: true, force: true });
  renameSync(clone, app);

  const fuses = readFuses(app);
  if (fuses.values[COOKIE_ENCRYPTION] !== "1") {
    if (fuses.values[COOKIE_ENCRYPTION] === "r") throw new Error("EnableCookieEncryption was removed from this Electron");
    const data = readFileSync(framework(app));
    data[fuses.offset + COOKIE_ENCRYPTION] = "1".charCodeAt(0);
    writeFileSync(framework(app), data);
  }
  for (const file of ["Assets.car", "icon.icns"]) copyFileSync(join(ICON_DIR, file), join(app, "Contents/Resources", file));
  const buddy = (command) => execFileSync("/usr/libexec/PlistBuddy", ["-c", command, plist], { stdio: ["ignore", "ignore", "ignore"] });
  buddy("Set :CFBundleIconFile icon.icns");
  try {
    buddy("Set :CFBundleIconName Icon");
  } catch {
    buddy("Add :CFBundleIconName string Icon");
  }
  writeFileSync(stampFile, JSON.stringify(want));
  execFileSync("codesign", ["--force", "--deep", "--sign", identity, app], { stdio: ["ignore", "ignore", "pipe"] });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: ["ignore", "ignore", "pipe"] });
  log(`electron: cookie encryption on, Cadrega icon, signed by ${identity === "-" ? "ad hoc" : identity}`);
  return { prepared: true, ...want };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const target = process.argv.slice(2).find((a) => !a.startsWith("--"));
  console.log(JSON.stringify(prepareElectronApp(target ? resolve(target) : undefined, { force: process.argv.includes("--force") })));
}
