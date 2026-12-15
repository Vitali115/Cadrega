#!/usr/bin/env node
// Wraps the audited desktop payload (scripts/package-desktop.mjs) together with the Electron
// runtime into distributable installers for Linux (.deb, .AppImage) and Windows (NSIS Setup.exe,
// portable .zip), with optional Azure Trusted Signing on Windows and SHA256SUMS output.
//
// Zero extra npm dependencies: uses native OS packagers (dpkg-deb, mksquashfs, makensis) plus
// immutable, SHA-256-pinned release binaries for the Type-2 AppImage runtime and Electron rcedit.
//
//   node scripts/package-installers.mjs [--os linux|win32] [--arch x64|arm64]
//                                       [--formats deb,appimage | nsis,zip]
//                                       [--payload out/desktop/cadrega-desktop-<os>-<arch>]
//                                       [--electron-dist node_modules/electron/dist]
//                                       [--out out/release]
//                                       [--tools-cache .cache/desktop-tools]
//                                       [--sign-windows] [--build] [--keep-stage]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { foreignBinaries, packageDesktop, targetOf } from "./package-desktop.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ICONS_DIR = join(REPO_ROOT, "apps/desktop/resources/desktop");
const NSIS_SCRIPT = join(REPO_ROOT, "scripts/desktop/installer.nsi");
const SIGN_SCRIPT = join(REPO_ROOT, "scripts/desktop/sign-windows.ps1");

export const APP_NAME = "Cadrega 3";
export const LINUX_PKG_NAME = "cadrega-3";
export const LINUX_INSTALL_DIR = "/opt/cadrega-3";
export const WINDOWS_EXE_NAME = "Cadrega 3.exe";
export const WINDOWS_APP_USER_MODEL_ID = "app.cadrega.desktop";

export const FORMATS_BY_OS = {
  linux: ["deb", "appimage"],
  win32: ["nsis", "zip"],
};

/** Immutable upstream release binaries verified strictly by SHA-256 before use. */
export const PINNED_TOOLS = {
  "appimage-runtime-x64": {
    filename: "type2-runtime-20251108-x86_64",
    url: "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64",
    sha256: "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d",
  },
  "appimage-runtime-arm64": {
    filename: "type2-runtime-20251108-aarch64",
    url: "https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-aarch64",
    sha256: "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444",
  },
  "rcedit-x64": {
    filename: "rcedit-v2.0.0-x64.exe",
    url: "https://github.com/electron/rcedit/releases/download/v2.0.0/rcedit-x64.exe",
    sha256: "3e7801db1a5edbec91b49a24a094aad776cb4515488ea5a4ca2289c400eade2a",
  },
};

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function verifySha256(filePath, expectedHex, label = filePath) {
  const actual = sha256File(filePath);
  if (actual !== expectedHex.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expectedHex}, got ${actual}`);
  }
  return actual;
}

export function parseFormats(os, raw) {
  const allowed = FORMATS_BY_OS[os];
  if (!allowed) throw new Error(`Unsupported OS for installers: ${os} (expected linux or win32)`);
  if (!raw) return [...allowed];
  const requested = raw.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (requested.length === 0) throw new Error("At least one format must be requested");
  for (const fmt of requested) {
    if (!allowed.includes(fmt)) throw new Error(`Format "${fmt}" is not valid for ${os} (allowed: ${allowed.join(", ")})`);
  }
  return [...new Set(requested)];
}

export function debianArch(arch) {
  if (arch === "x64") return "amd64";
  if (arch === "arm64") return "arm64";
  throw new Error(`Unsupported Debian architecture: ${arch}`);
}

export function windowsVersion4(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  if (!match) throw new Error(`Cannot derive 4-part Windows version from "${version}"`);
  return `${match[1]}.${match[2]}.${match[3]}.0`;
}

export function artifactName({ version, os, arch, format }) {
  if (os === "linux" && format === "deb") return `Cadrega-3-${version}-linux-${debianArch(arch)}.deb`;
  if (os === "linux" && format === "appimage") return `Cadrega-3-${version}-linux-${arch}.AppImage`;
  if (os === "win32" && format === "nsis") return `Cadrega-3-${version}-win32-${arch}-Setup.exe`;
  if (os === "win32" && format === "zip") return `Cadrega-3-${version}-win32-${arch}.zip`;
  throw new Error(`Unknown artifact combination: ${os}-${arch} (${format})`);
}

export function desktopEntry({ exec, icon = LINUX_PKG_NAME, name = APP_NAME, comment = "Agents' chats, workspace and browser on your computer", wmClass = LINUX_PKG_NAME }) {
  return [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${name}`,
    `Comment=${comment}`,
    `Exec=${exec}`,
    `Icon=${icon}`,
    "Terminal=false",
    "Categories=Development;Utility;",
    `StartupWMClass=${wmClass}`,
    "StartupNotify=true",
    "",
  ].join("\n");
}

export function debianControl({ version, arch, installedSizeKb, homepage = "https://github.com/Vitali115/Cadrega" }) {
  const deps = [
    "libgtk-3-0t64 | libgtk-3-0",
    "libnss3",
    "libasound2t64 | libasound2",
    "libgbm1",
    "libxss1",
    "libatk-bridge2.0-0t64 | libatk-bridge2.0-0",
    "libdrm2",
    "libxcomposite1",
    "libxdamage1",
    "libxfixes3",
    "libxrandr2",
    "libpango-1.0-0",
    "libcairo2",
    "libcups2t64 | libcups2",
  ];
  return [
    `Package: ${LINUX_PKG_NAME}`,
    `Version: ${version}`,
    "Section: devel",
    "Priority: optional",
    `Architecture: ${debianArch(arch)}`,
    `Installed-Size: ${Math.max(1, Math.round(installedSizeKb))}`,
    `Depends: ${deps.join(", ")}`,
    "Maintainer: Cadrega <releases@cadrega.app>",
    `Homepage: ${homepage}`,
    "Description: Cadrega 3 desktop workspace for AI agents",
    " Experimental Linux thin-Electron desktop running Cadrega's Core,",
    " local workspace, integrated browser and Connect peer bridge.",
    "",
  ].join("\n");
}

/** Ubuntu 24.04+ AppArmor profile allowing Chromium's unprivileged userns sandbox without --no-sandbox. */
export function appArmorProfile() {
  return [
    "abi <abi/4.0>,",
    "include <tunables/global>",
    "",
    `profile ${LINUX_PKG_NAME} ${LINUX_INSTALL_DIR}/${LINUX_PKG_NAME} flags=(unconfined) {`,
    "  userns,",
    "",
    `  include if exists <local/${LINUX_PKG_NAME}>`,
    "}",
    "",
  ].join("\n");
}

export function debianPostinst() {
  return [
    "#!/bin/sh",
    "set -e",
    `SANDBOX="${LINUX_INSTALL_DIR}/chrome-sandbox"`,
    'if [ -f "$SANDBOX" ]; then',
    '  chown root:root "$SANDBOX" 2>/dev/null || true',
    '  chmod 4755 "$SANDBOX" 2>/dev/null || true',
    "fi",
    `PROFILE="/etc/apparmor.d/${LINUX_PKG_NAME}"`,
    'if [ -f "$PROFILE" ] && [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null 2>&1; then',
    '  apparmor_parser -r -T -W "$PROFILE" 2>/dev/null || true',
    "fi",
    "if command -v update-desktop-database >/dev/null 2>&1; then",
    "  update-desktop-database -q /usr/share/applications 2>/dev/null || true",
    "fi",
    "if command -v gtk-update-icon-cache >/dev/null 2>&1; then",
    "  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor 2>/dev/null || true",
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

export function debianPostrm() {
  return [
    "#!/bin/sh",
    "set -e",
    "if command -v update-desktop-database >/dev/null 2>&1; then",
    "  update-desktop-database -q /usr/share/applications 2>/dev/null || true",
    "fi",
    "if command -v gtk-update-icon-cache >/dev/null 2>&1; then",
    "  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor 2>/dev/null || true",
    "fi",
    'if [ "$1" = "purge" ] && [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null 2>&1; then',
    `  apparmor_parser -R "/etc/apparmor.d/${LINUX_PKG_NAME}" 2>/dev/null || true`,
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

/**
 * AppImage entrypoint. Forwards ELECTRON_RUN_AS_NODE=1 directly (needed by forked Core/Connect
 * helpers), and falls back to --no-sandbox only when Ubuntu 24.04+ AppArmor blocks unprivileged
 * user namespaces inside a FUSE-mounted AppImage (where setuid chrome-sandbox cannot be owned by root).
 */
export function appRunScript() {
  return [
    "#!/bin/sh",
    "set -eu",
    'HERE="$(CDPATH= cd -P "$(dirname "$0")" && pwd)"',
    `BIN="$HERE/usr/lib/${LINUX_PKG_NAME}/${LINUX_PKG_NAME}"`,
    'if [ "${ELECTRON_RUN_AS_NODE:-}" = "1" ]; then',
    '  exec "$BIN" "$@"',
    "fi",
    'EXTRA=""',
    'if [ "${CADREGA_FORCE_SANDBOX:-}" != "1" ] && [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then',
    '  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = "1" ]; then',
    '    EXTRA="--no-sandbox"',
    "  fi",
    "fi",
    'if [ -n "$EXTRA" ]; then',
    '  exec "$BIN" "$EXTRA" "$@"',
    "fi",
    'exec "$BIN" "$@"',
    "",
  ].join("\n");
}

export function nsisDefines({ version, arch, sourceDir, iconFile, licenseFile, outFile, signUninstallerCmd }) {
  const defs = [
    `/DAPP_NAME=${APP_NAME}`,
    `/DAPP_EXE=${WINDOWS_EXE_NAME}`,
    `/DAPP_VERSION=${version}`,
    `/DAPP_VI_VERSION=${windowsVersion4(version)}`,
    "/DAPP_PUBLISHER=Cadrega",
    `/DAPP_ARCH=${arch}`,
    `/DSOURCE_DIR=${sourceDir}`,
    `/DICON_FILE=${iconFile}`,
    `/DOUT_FILE=${outFile}`,
  ];
  if (licenseFile && existsSync(licenseFile)) defs.push(`/DLICENSE_FILE=${licenseFile}`);
  if (signUninstallerCmd) defs.push(`/DSIGN_UNINSTALLER_CMD=${signUninstallerCmd}`);
  return defs;
}

/** Walks regular files under `dir` (never following symlinks). */
function walkFiles(dir) {
  const out = [];
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out.sort();
}

/** Total size in KiB of regular files under `dir`. */
function directorySizeKb(dir) {
  let bytes = 0;
  for (const file of walkFiles(dir)) bytes += lstatSync(file).size;
  return Math.ceil(bytes / 1024);
}

/**
 * PE files owned by Cadrega inside an assembled Windows app directory that should receive
 * Authenticode signatures when Azure Trusted Signing is enabled.
 */
export function windowsSignTargets(appDir) {
  const targets = [];
  const mainExe = join(appDir, WINDOWS_EXE_NAME);
  if (existsSync(mainExe)) targets.push(mainExe);
  const appRoot = join(appDir, "resources", "app");
  if (!existsSync(appRoot)) return targets;
  for (const file of walkFiles(appRoot)) {
    const rel = relative(appRoot, file).split(sep).join("/");
    if (/^dist\/bin\/.+\.exe$/i.test(rel)) targets.push(file);
    else if (/^node_modules\/.+\.(?:node|dll|exe)$/i.test(rel)) targets.push(file);
  }
  return targets;
}

/**
 * Assembles the self-contained Electron application directory from the Electron distribution and
 * the audited payload produced by scripts/package-desktop.mjs (asar: false so forked Core, Connect,
 * cadrega-history, node-pty and onnxruntime-node load natively).
 */
export function assembleAppDir({ payloadDir, electronDist, destDir, os, arch }) {
  const manifestPath = join(payloadDir, "desktop-manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`Payload manifest missing: ${manifestPath} (run pnpm package:desktop first)`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const expectedTarget = `${os}-${arch}`;
  if (manifest.target !== expectedTarget) {
    throw new Error(`Payload target mismatch: expected ${expectedTarget}, found ${manifest.target}`);
  }
  if (Array.isArray(manifest.natives?.missing) && manifest.natives.missing.length > 0) {
    throw new Error(`Cannot package incomplete payload for ${expectedTarget}: missing ${manifest.natives.missing.join("; ")}`);
  }
  if (!existsSync(electronDist)) throw new Error(`Electron distribution missing: ${electronDist}`);
  const srcBin = join(electronDist, os === "win32" ? "electron.exe" : "electron");
  if (!existsSync(srcBin)) throw new Error(`Electron executable missing in ${electronDist}`);

  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  cpSync(electronDist, destDir, { recursive: true, verbatimSymlinks: true });

  const destBin = join(destDir, os === "win32" ? WINDOWS_EXE_NAME : LINUX_PKG_NAME);
  renameSync(join(destDir, os === "win32" ? "electron.exe" : "electron"), destBin);

  // Remove Electron's default demo app so Electron boots directly from resources/app.
  rmSync(join(destDir, "resources", "default_app.asar"), { force: true });
  const appDest = join(destDir, "resources", "app");
  mkdirSync(dirname(appDest), { recursive: true });
  cpSync(payloadDir, appDest, { recursive: true, dereference: true });

  // Double-check no foreign binaries slipped into the assembled app payload.
  const foreign = foreignBinaries(appDest, os, arch);
  if (foreign.length > 0) {
    throw new Error(`Foreign binaries inside resources/app: ${foreign.map((f) => `${f.path} (${f.format} ${f.arch ?? "?"})`).join(", ")}`);
  }

  if (os === "linux") {
    chmodSync(destBin, 0o755);
    for (const rel of ["chrome_crashpad_handler", "resources/app/dist/bin/cadrega-history"]) {
      const full = join(destDir, rel);
      if (existsSync(full)) chmodSync(full, 0o755);
    }
    const esbuildBin = join(appDest, "node_modules", "@esbuild", `${os}-${arch}`, "bin", "esbuild");
    if (existsSync(esbuildBin)) chmodSync(esbuildBin, 0o755);
  }

  return { appDir: destDir, executable: destBin, manifest };
}

/** Downloads (if not already cached) and verifies one pinned upstream helper binary. */
export async function ensurePinnedTool(toolKey, cacheDir) {
  const spec = PINNED_TOOLS[toolKey];
  if (!spec) throw new Error(`Unknown pinned tool: ${toolKey}`);
  mkdirSync(cacheDir, { recursive: true });
  const dest = join(cacheDir, spec.filename);
  if (existsSync(dest)) {
    verifySha256(dest, spec.sha256, toolKey);
    return dest;
  }
  const tmp = `${dest}.part-${process.pid}`;
  try {
    const response = await fetch(spec.url, { redirect: "follow" });
    if (!response.ok) throw new Error(`HTTP ${response.status} downloading ${spec.url}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(tmp, bytes);
    verifySha256(tmp, spec.sha256, toolKey);
    renameSync(tmp, dest);
    return dest;
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function buildDeb({ appDir, version, arch, outDir, iconsDir = ICONS_DIR, log = console.log }) {
  const stage = mkdtempSync(join(outDir, ".deb-stage-"));
  const outFile = join(outDir, artifactName({ version, os: "linux", arch, format: "deb" }));
  try {
    const optDir = join(stage, "opt", LINUX_PKG_NAME);
    mkdirSync(dirname(optDir), { recursive: true });
    cpSync(appDir, optDir, { recursive: true, verbatimSymlinks: true });

    const usrBin = join(stage, "usr", "bin");
    mkdirSync(usrBin, { recursive: true });
    symlinkSync(`${LINUX_INSTALL_DIR}/${LINUX_PKG_NAME}`, join(usrBin, LINUX_PKG_NAME));

    const appsDir = join(stage, "usr", "share", "applications");
    mkdirSync(appsDir, { recursive: true });
    writeFileSync(join(appsDir, `${LINUX_PKG_NAME}.desktop`), desktopEntry({ exec: `/usr/bin/${LINUX_PKG_NAME} %U` }));

    for (const size of [64, 128, 256, 512]) {
      const src = join(iconsDir, `icon-${size}.png`);
      if (!existsSync(src)) throw new Error(`Missing icon asset: ${src}`);
      const iconDest = join(stage, "usr", "share", "icons", "hicolor", `${size}x${size}`, "apps");
      mkdirSync(iconDest, { recursive: true });
      copyFileSync(src, join(iconDest, `${LINUX_PKG_NAME}.png`));
    }

    const apparmorDir = join(stage, "etc", "apparmor.d");
    mkdirSync(apparmorDir, { recursive: true });
    writeFileSync(join(apparmorDir, LINUX_PKG_NAME), appArmorProfile(), { mode: 0o644 });

    const debianDir = join(stage, "DEBIAN");
    mkdirSync(debianDir, { recursive: true });
    writeFileSync(join(debianDir, "control"), debianControl({ version, arch, installedSizeKb: directorySizeKb(stage) }));
    writeFileSync(join(debianDir, "postinst"), debianPostinst(), { mode: 0o755 });
    writeFileSync(join(debianDir, "postrm"), debianPostrm(), { mode: 0o755 });

    rmSync(outFile, { force: true });
    execFileSync("dpkg-deb", ["--root-owner-group", "--build", stage, outFile], { stdio: "inherit" });
    log(`Built ${basename(outFile)} (${(lstatSync(outFile).size / (1024 * 1024)).toFixed(1)} MiB)`);
    return outFile;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export async function buildAppImage({ appDir, version, arch, outDir, cacheDir, iconsDir = ICONS_DIR, log = console.log }) {
  const runtimeKey = arch === "x64" ? "appimage-runtime-x64" : arch === "arm64" ? "appimage-runtime-arm64" : null;
  if (!runtimeKey) throw new Error(`No AppImage runtime configured for arch: ${arch}`);
  const runtimePath = await ensurePinnedTool(runtimeKey, cacheDir);

  const stage = mkdtempSync(join(outDir, ".appimage-stage-"));
  const appImageDir = join(stage, "AppDir");
  const squashPath = join(stage, "payload.squashfs");
  const outFile = join(outDir, artifactName({ version, os: "linux", arch, format: "appimage" }));
  try {
    const libDir = join(appImageDir, "usr", "lib", LINUX_PKG_NAME);
    mkdirSync(dirname(libDir), { recursive: true });
    cpSync(appDir, libDir, { recursive: true, verbatimSymlinks: true });

    writeFileSync(join(appImageDir, "AppRun"), appRunScript(), { mode: 0o755 });
    writeFileSync(join(appImageDir, `${LINUX_PKG_NAME}.desktop`), desktopEntry({ exec: `${LINUX_PKG_NAME} %U` }));
    const icon512 = join(iconsDir, "icon-512.png");
    if (!existsSync(icon512)) throw new Error(`Missing icon asset: ${icon512}`);
    copyFileSync(icon512, join(appImageDir, `${LINUX_PKG_NAME}.png`));
    symlinkSync(`${LINUX_PKG_NAME}.png`, join(appImageDir, ".DirIcon"));

    // Prefer zstd compression; fall back to gzip if mksquashfs was built without zstd.
    try {
      execFileSync("mksquashfs", [appImageDir, squashPath, "-root-owned", "-noappend", "-comp", "zstd", "-quiet"], { stdio: "inherit" });
    } catch {
      rmSync(squashPath, { force: true });
      execFileSync("mksquashfs", [appImageDir, squashPath, "-root-owned", "-noappend", "-comp", "gzip", "-quiet"], { stdio: "inherit" });
    }

    const runtimeBytes = readFileSync(runtimePath);
    const squashBytes = readFileSync(squashPath);
    rmSync(outFile, { force: true });
    writeFileSync(outFile, Buffer.concat([runtimeBytes, squashBytes]), { mode: 0o755 });
    log(`Built ${basename(outFile)} (${(lstatSync(outFile).size / (1024 * 1024)).toFixed(1)} MiB)`);
    return outFile;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function findMakensis() {
  if (process.env.MAKENSIS_PATH && existsSync(process.env.MAKENSIS_PATH)) return process.env.MAKENSIS_PATH;
  const candidates = [
    "makensis.exe",
    "makensis",
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe",
  ];
  for (const candidate of candidates) {
    if (candidate.includes("\\") && existsSync(candidate)) return candidate;
    try {
      execFileSync(candidate, ["-VERSION"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("makensis not found. Install NSIS 3 (pre-installed on GitHub windows-latest) or set MAKENSIS_PATH.");
}

function signWindowsFiles(files) {
  if (files.length === 0) return;
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SIGN_SCRIPT, ...files], { stdio: "inherit" });
}

export async function buildWindows({ appDir, version, arch, formats, outDir, cacheDir, sign = false, iconsDir = ICONS_DIR, log = console.log }) {
  const iconIco = join(iconsDir, "icon.ico");
  if (!existsSync(iconIco)) throw new Error(`Missing Windows icon asset: ${iconIco}`);
  const mainExe = join(appDir, WINDOWS_EXE_NAME);
  const rcedit = await ensurePinnedTool("rcedit-x64", cacheDir);
  execFileSync(
    rcedit,
    [
      mainExe,
      "--set-icon", iconIco,
      "--set-file-version", windowsVersion4(version),
      "--set-product-version", version,
      "--set-version-string", "ProductName", APP_NAME,
      "--set-version-string", "FileDescription", APP_NAME,
      "--set-version-string", "CompanyName", "Cadrega",
      "--set-version-string", "OriginalFilename", WINDOWS_EXE_NAME,
      "--set-version-string", "LegalCopyright", "Apache-2.0 License",
    ],
    { stdio: "inherit" },
  );

  if (sign) {
    signWindowsFiles(windowsSignTargets(appDir));
  }

  const artifacts = [];
  if (formats.includes("nsis")) {
    const makensis = findMakensis();
    const outFile = join(outDir, artifactName({ version, os: "win32", arch, format: "nsis" }));
    rmSync(outFile, { force: true });
    const signUninstallerCmd = sign
      ? `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${SIGN_SCRIPT}" "%1"`
      : undefined;
    const defines = nsisDefines({
      version,
      arch,
      sourceDir: appDir,
      iconFile: iconIco,
      licenseFile: join(REPO_ROOT, "LICENSE"),
      outFile,
      signUninstallerCmd,
    });
    execFileSync(makensis, [...defines, NSIS_SCRIPT], { stdio: "inherit" });
    if (sign) signWindowsFiles([outFile]);
    log(`Built ${basename(outFile)} (${(lstatSync(outFile).size / (1024 * 1024)).toFixed(1)} MiB${sign ? ", signed" : ", unsigned"})`);
    artifacts.push(outFile);
  }

  if (formats.includes("zip")) {
    const outFile = join(outDir, artifactName({ version, os: "win32", arch, format: "zip" }));
    rmSync(outFile, { force: true });
    // Windows 10/11 ships bsdtar in System32; calling bare `tar.exe` under Git Bash resolves MSYS2 GNU tar which fails on drive-letter paths.
    const bsdtar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
    execFileSync(bsdtar, ["-a", "-c", "-f", outFile, "-C", dirname(appDir), basename(appDir)], { stdio: "inherit" });
    log(`Built ${basename(outFile)} (${(lstatSync(outFile).size / (1024 * 1024)).toFixed(1)} MiB)`);
    artifacts.push(outFile);
  }

  return artifacts;
}

/** Merges new artifact digests into `<outDir>/SHA256SUMS` (sorted by filename). */
export function writeSha256Sums(outDir, files) {
  const sumsPath = join(outDir, "SHA256SUMS");
  const entries = new Map();
  if (existsSync(sumsPath)) {
    for (const line of readFileSync(sumsPath, "utf8").split(/\r?\n/)) {
      const match = /^([0-9a-f]{64})  (.+)$/.exec(line.trim());
      if (match) entries.set(match[2], match[1]);
    }
  }
  for (const file of files) {
    entries.set(basename(file), sha256File(file));
  }
  const body = [...entries.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, digest]) => `${digest}  ${name}`)
    .join("\n") + "\n";
  writeFileSync(sumsPath, body);
  return sumsPath;
}

async function main() {
  const { values } = parseArgs({
    options: {
      os: { type: "string" },
      arch: { type: "string" },
      formats: { type: "string" },
      payload: { type: "string" },
      "electron-dist": { type: "string", default: "node_modules/electron/dist" },
      out: { type: "string", default: "out/release" },
      "tools-cache": { type: "string", default: ".cache/desktop-tools" },
      "sign-windows": { type: "boolean", default: false },
      build: { type: "boolean", default: false },
      "keep-stage": { type: "boolean", default: false },
    },
  });

  const { os, arch } = targetOf(values);
  const target = `${os}-${arch}`;
  if (`${process.platform}-${process.arch}` !== target) {
    throw new Error(`Installers for ${target} must be built on a ${target} host (current host: ${process.platform}-${process.arch})`);
  }

  const formats = parseFormats(os, values.formats);
  const outDir = resolve(values.out);
  const cacheDir = resolve(values["tools-cache"]);
  const electronDist = resolve(values["electron-dist"]);
  mkdirSync(outDir, { recursive: true });

  let payloadDir = values.payload ? resolve(values.payload) : resolve("out/desktop", `cadrega-desktop-${target}`);
  if (values.build || !existsSync(join(payloadDir, "desktop-manifest.json"))) {
    if (values.build) await (await import("./build.mjs")).buildAll();
    const { buildCore } = await import("./build-core.mjs");
    const packaged = await packageDesktop({ os, arch, buildCore });
    payloadDir = packaged.dir;
  }

  const stage = mkdtempSync(join(outDir, `.app-${target}-`));
  const appStageDir = join(stage, os === "win32" ? APP_NAME : LINUX_PKG_NAME);
  try {
    const { appDir, manifest } = assembleAppDir({ payloadDir, electronDist, destDir: appStageDir, os, arch });
    const artifacts = [];
    if (os === "linux") {
      if (formats.includes("deb")) artifacts.push(buildDeb({ appDir, version: manifest.version, arch, outDir }));
      if (formats.includes("appimage")) artifacts.push(await buildAppImage({ appDir, version: manifest.version, arch, outDir, cacheDir }));
    } else if (os === "win32") {
      const sign = values["sign-windows"] || process.env.CADREGA_WIN_SIGN === "1";
      artifacts.push(...(await buildWindows({ appDir, version: manifest.version, arch, formats, outDir, cacheDir, sign })));
    }
    const sumsPath = writeSha256Sums(outDir, artifacts);
    console.log(`Updated ${sumsPath}`);
  } finally {
    if (!values["keep-stage"]) rmSync(stage, { recursive: true, force: true });
    else console.log(`Kept assembled app stage at ${appStageDir}`);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
