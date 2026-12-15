import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  PINNED_TOOLS,
  appArmorProfile,
  appRunScript,
  artifactName,
  assembleAppDir,
  debianArch,
  debianControl,
  debianPostinst,
  debianPostrm,
  desktopEntry,
  nsisDefines,
  parseFormats,
  verifySha256,
  windowsSignTargets,
  windowsVersion4,
  writeSha256Sums,
} from "./package-installers.mjs";

const elfHeader = (machine) => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = 2; // 64-bit
  b[5] = 1; // little endian
  b.writeUInt16LE(machine, 18);
  return b;
};

const peHeader = (machine) => {
  const b = Buffer.alloc(128);
  b[0] = 0x4d;
  b[1] = 0x5a;
  b.writeUInt32LE(0x40, 0x3c);
  b.writeUInt32BE(0x50450000, 0x40);
  b.writeUInt16LE(machine, 0x44);
  return b;
};

test("format parsing, architecture mapping, version formatting and artifact naming", () => {
  assert.deepEqual(parseFormats("linux"), ["deb", "appimage"]);
  assert.deepEqual(parseFormats("win32"), ["nsis", "zip"]);
  assert.deepEqual(parseFormats("linux", "deb"), ["deb"]);
  assert.deepEqual(parseFormats("win32", "zip, nsis, zip"), ["zip", "nsis"]);
  assert.throws(() => parseFormats("linux", "nsis"), /not valid for linux/);
  assert.throws(() => parseFormats("darwin"), /Unsupported OS/);

  assert.equal(debianArch("x64"), "amd64");
  assert.equal(debianArch("arm64"), "arm64");
  assert.throws(() => debianArch("ia32"), /Unsupported Debian architecture/);

  assert.equal(windowsVersion4("3.5.0"), "3.5.0.0");
  assert.equal(windowsVersion4("3.5.1-beta.2"), "3.5.1.0");
  assert.throws(() => windowsVersion4("invalid"), /Cannot derive 4-part/);

  assert.equal(artifactName({ version: "3.5.0", os: "linux", arch: "x64", format: "deb" }), "Cadrega-3-3.5.0-linux-amd64.deb");
  assert.equal(artifactName({ version: "3.5.0", os: "linux", arch: "arm64", format: "deb" }), "Cadrega-3-3.5.0-linux-arm64.deb");
  assert.equal(artifactName({ version: "3.5.0", os: "linux", arch: "arm64", format: "appimage" }), "Cadrega-3-3.5.0-linux-arm64.AppImage");
  assert.equal(artifactName({ version: "3.5.0", os: "win32", arch: "x64", format: "nsis" }), "Cadrega-3-3.5.0-win32-x64-Setup.exe");
  assert.equal(artifactName({ version: "3.5.0", os: "win32", arch: "x64", format: "zip" }), "Cadrega-3-3.5.0-win32-x64.zip");
});

test("Linux metadata: DEBIAN/control, postinst/postrm, AppArmor profile, .desktop and AppRun", () => {
  const control = debianControl({ version: "3.5.0", arch: "arm64", installedSizeKb: 250_000 });
  assert.match(control, /^Package: cadrega-3$/m);
  assert.match(control, /^Architecture: arm64$/m);
  assert.match(control, /libgtk-3-0t64 \| libgtk-3-0/);
  assert.match(control, /libasound2t64 \| libasound2/);

  const profile = appArmorProfile();
  assert.match(profile, /abi <abi\/4\.0>/);
  assert.match(profile, /profile cadrega-3 \/opt\/cadrega-3\/cadrega-3 flags=\(unconfined\)/);
  assert.match(profile, /\buserns,/);

  const postinst = debianPostinst();
  assert.match(postinst, /chmod 4755 "\$SANDBOX"/);
  assert.match(postinst, /apparmor_parser -r -T -W "\$PROFILE"/);
  assert.match(debianPostrm(), /apparmor_parser -R/);

  const entry = desktopEntry({ exec: "/usr/bin/cadrega-3 %U" });
  assert.match(entry, /^Exec=\/usr\/bin\/cadrega-3 %U$/m);
  assert.match(entry, /^Icon=cadrega-3$/m);
  assert.match(entry, /^StartupWMClass=cadrega-3$/m);

  const apprun = appRunScript();
  assert.match(apprun, /^#!\/bin\/sh\n/);
  assert.match(apprun, /ELECTRON_RUN_AS_NODE/);
  assert.match(apprun, /apparmor_restrict_unprivileged_userns/);
});

test("pinned tools have valid immutable URLs and 64-hex SHA-256 digests", () => {
  for (const [key, spec] of Object.entries(PINNED_TOOLS)) {
    assert.match(spec.url, /^https:\/\/github\.com\/.+\/releases\/download\/[^/]+\/.+$/, key);
    assert.ok(!spec.url.includes("/continuous/"), `${key} must not depend on a rolling continuous tag`);
    assert.match(spec.sha256, /^[0-9a-f]{64}$/, key);
  }
});

test("assembleAppDir wraps an audited payload with Electron, rejects incomplete or foreign payloads, and lists Windows sign targets", (t) => {
  const root = mkdtempSync(join(tmpdir(), "package-installers-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Build synthetic Windows payload + Electron dist
  const payload = join(root, "payload-win");
  const electronDist = join(root, "electron-win");
  mkdirSync(join(payload, "dist/bin"), { recursive: true });
  mkdirSync(join(payload, "node_modules/node-pty/prebuilds/win32-x64"), { recursive: true });
  mkdirSync(join(electronDist, "resources"), { recursive: true });

  writeFileSync(join(payload, "package.json"), JSON.stringify({ name: "cadrega-3", version: "3.5.0", main: "dist/desktop/main.cjs" }));
  writeFileSync(join(payload, "dist/bin/cadrega-history.exe"), peHeader(0x8664));
  writeFileSync(join(payload, "node_modules/node-pty/prebuilds/win32-x64/pty.node"), peHeader(0x8664));
  writeFileSync(
    join(payload, "desktop-manifest.json"),
    JSON.stringify({ target: "win32-x64", version: "3.5.0", electron: "44.4.3", natives: { missing: [] } }),
  );
  writeFileSync(join(electronDist, "electron.exe"), peHeader(0x8664));
  writeFileSync(join(electronDist, "resources/default_app.asar"), "demo");

  const dest = join(root, "app-win");
  const { executable } = assembleAppDir({ payloadDir: payload, electronDist, destDir: dest, os: "win32", arch: "x64" });
  assert.equal(existsSync(executable), true);
  assert.equal(existsSync(join(dest, "electron.exe")), false);
  assert.equal(existsSync(join(dest, "resources/default_app.asar")), false);
  assert.equal(existsSync(join(dest, "resources/app/dist/bin/cadrega-history.exe")), true);

  const signTargets = windowsSignTargets(dest).map((p) => p.slice(dest.length + 1).replaceAll("\\", "/"));
  assert.deepEqual(signTargets, [
    "Cadrega 3.exe",
    "resources/app/dist/bin/cadrega-history.exe",
    "resources/app/node_modules/node-pty/prebuilds/win32-x64/pty.node",
  ]);

  // Reject foreign ELF inside a Windows payload
  writeFileSync(join(payload, "node_modules/node-pty/prebuilds/win32-x64/bad.node"), elfHeader(0x3e));
  assert.throws(() => assembleAppDir({ payloadDir: payload, electronDist, destDir: join(root, "bad-win"), os: "win32", arch: "x64" }), /Foreign binaries/);

  // Reject incomplete payload
  writeFileSync(
    join(payload, "desktop-manifest.json"),
    JSON.stringify({ target: "win32-x64", version: "3.5.0", electron: "44.4.3", natives: { missing: ["esbuild: missing"] } }),
  );
  assert.throws(() => assembleAppDir({ payloadDir: payload, electronDist, destDir: join(root, "inc-win"), os: "win32", arch: "x64" }), /incomplete payload/);
});

test("nsisDefines, verifySha256 and writeSha256Sums", (t) => {
  const root = mkdtempSync(join(tmpdir(), "package-installers-sums-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const lic = join(root, "LICENSE");
  const f1 = join(root, "Cadrega-3-3.5.0-linux-arm64.deb");
  const f2 = join(root, "Cadrega-3-3.5.0-linux-arm64.AppImage");
  writeFileSync(lic, "Apache-2.0\n");
  writeFileSync(f1, "deb-bytes");
  writeFileSync(f2, "appimage-bytes");

  const expected = createHash("sha256").update("deb-bytes").digest("hex");
  assert.equal(verifySha256(f1, expected), expected);
  assert.throws(() => verifySha256(f1, "0".repeat(64)), /SHA-256 mismatch/);

  const sums = writeSha256Sums(root, [f1, f2]);
  const lines = readFileSync(sums, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], `${createHash("sha256").update("appimage-bytes").digest("hex")}  Cadrega-3-3.5.0-linux-arm64.AppImage`);
  assert.equal(lines[1], `${expected}  Cadrega-3-3.5.0-linux-arm64.deb`);

  const defs = nsisDefines({
    version: "3.5.0",
    arch: "x64",
    sourceDir: "C:\\stage\\Cadrega 3",
    iconFile: "C:\\repo\\icon.ico",
    licenseFile: lic,
    outFile: "C:\\out\\Setup.exe",
    signUninstallerCmd: 'powershell.exe -File sign.ps1 "%1"',
  });
  assert.ok(defs.includes("/DAPP_VI_VERSION=3.5.0.0"));
  assert.ok(defs.includes(`/DLICENSE_FILE=${lic}`));
  assert.ok(defs.some((d) => d.startsWith("/DSIGN_UNINSTALLER_CMD=")));
});

test("desktop icon assets are checked into apps/desktop/resources/desktop", () => {
  for (const name of ["icon.ico", "icon-64.png", "icon-128.png", "icon-256.png", "icon-512.png"]) {
    assert.equal(existsSync(join("apps/desktop/resources/desktop", name)), true, name);
  }
});
