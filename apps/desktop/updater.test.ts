import { EventEmitter } from "node:events";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppUpdateStatus } from "@cadrega/contracts";

const { launch, open } = vi.hoisted(() => ({ launch: vi.fn(), open: vi.fn() }));
vi.mock("electron", () => ({ app: {}, shell: { openPath: open } }));
vi.mock("node:child_process", async original => ({ ...await original<object>(), spawn: launch }));
vi.mock("./check-shield", () => ({ nativeInteraction: (fn: () => unknown) => fn() }));
import { armDesktopUpdate, detectDesktopUpdateMode, validateStagedUpdate } from "./updater";
import { APPIMAGE_INSTALL } from "./powers";

const version = "3.5.2";
const sha = crypto.createHash("sha256").update("new").digest("hex");
let data: string, dir: string;
beforeEach(() => {
  data = fs.mkdtempSync(path.join(tmpdir(), "desktop-updates-"));
  dir = path.join(data, "updates", "staging", version);
  fs.mkdirSync(dir, { recursive: true });
  launch.mockReset().mockImplementation(() => Object.assign(new EventEmitter(), { unref: vi.fn() }));
  open.mockReset().mockResolvedValue("");
});
afterEach(() => fs.rmSync(data, { force: true, recursive: true }));

function write(file: string, contents = "new") {
  fs.writeFileSync(file, contents);
  return file;
}
function install(platform: NodeJS.Platform, appImageEnv?: string) {
  return { platform, execPath: path.join(data, "Cadrega 3.exe"), appImageEnv, isHelper: false };
}
function ready(file: string): AppUpdateStatus {
  return {
    phase: "ready", available: true, currentVersion: "3.5.0", latestVersion: version,
    stagedPath: file, stagedVersion: version, stagedSha256: sha, assetName: path.basename(file),
    checking: false, assetUrl: null, assetSize: 3, sha256Url: null, releaseUrl: null, dismissedVersion: null, checkedAt: null,
  };
}

it("distinguishes NSIS, portable, helper and native installs", () => {
  expect(detectDesktopUpdateMode(install("win32"))).toBe("installer");
  write(path.join(data, "Uninstall.exe"));
  expect(detectDesktopUpdateMode(install("win32"))).toBe("self");
  expect(detectDesktopUpdateMode({ ...install("win32"), isHelper: true })).toBe("external");
  expect(detectDesktopUpdateMode(install("darwin"))).toBe("external");
});

it("requires a real writable AppImage location or a system installer on Linux", () => {
  const image = write(path.join(data, "My App.AppImage"));
  const link = path.join(data, "link");
  fs.symlinkSync(image, link);
  expect(detectDesktopUpdateMode(install("linux", image))).toBe("self");
  for (const invalid of [undefined, "", link, data, image + ".missing"]) {
    expect(detectDesktopUpdateMode(install("linux", invalid))).toBe("external");
    expect(detectDesktopUpdateMode({ ...install("linux", invalid), assetName: "update.deb" })).toBe("installer");
  }
});

it.each(["AppImage", "deb", "exe"])("accepts only direct staged files (%s)", (ext) => {
  const file = write(path.join(dir, "Cadrega." + ext));
  expect(validateStagedUpdate(data, file, version).path).toBe(fs.realpathSync(file));
  expect(() => validateStagedUpdate(data, file, "../" + version)).toThrow();
  expect(() => validateStagedUpdate(data, file, "3.5.1")).toThrow();
  expect(() => validateStagedUpdate(data, write(path.join(data, "Other.exe")), version)).toThrow();
  expect(() => validateStagedUpdate(data, write(file + ".sh"), version)).toThrow();
  fs.unlinkSync(file);
  fs.symlinkSync(write(path.join(data, "elsewhere." + ext)), file);
  expect(() => validateStagedUpdate(data, file, version)).toThrow();
});

it("rejects links in parent directories", () => {
  const outside = path.join(data, "other");
  fs.renameSync(dir, outside);
  fs.symlinkSync(outside, dir, "junction");
  expect(() => validateStagedUpdate(data, write(path.join(dir, "a.deb")), version)).toThrow();
});

it("only starts verified NSIS after the quit hook runs, with no shell wrapper", async () => {
  write(path.join(data, "Uninstall.exe"));
  const file = write(path.join(dir, "Cadrega-3-3.5.2-win32-x64-Setup.exe"));
  const quit = vi.fn(async (_apply: () => void) => {});
  await armDesktopUpdate(install("win32"), data, ready(file), file, version, quit);
  expect(launch).not.toHaveBeenCalled();
  quit.mock.calls[0]![0]();
  expect(launch).toHaveBeenCalledWith(fs.realpathSync(file), ["/S", "/RELAUNCH"], { detached: true, stdio: "ignore", windowsHide: true });
});

it("refuses an unconfirmed version, changed file and downgrade", async () => {
  const file = write(path.join(dir, "Cadrega.deb"));
  const status = ready(file);
  const quit = vi.fn();
  for (const invalid of [undefined, { ...status, stagedVersion: "4.0.0" }, { ...status, currentVersion: "3.6.1" }])
    await expect(armDesktopUpdate(install("linux"), data, invalid, file, version, quit)).rejects.toThrow("not ready");
  write(file, "bad");
  await expect(armDesktopUpdate(install("linux"), data, status, file, version, quit)).rejects.toThrow("SHA-256");
  expect(open).not.toHaveBeenCalled();
  expect(quit).not.toHaveBeenCalled();
});

it("opens a verified deb with the system installer without closing the app", async () => {
  const file = write(path.join(dir, "Cadrega.deb"));
  const quit = vi.fn();
  await armDesktopUpdate(install("linux"), data, ready(file), file, version, quit);
  expect(open).toHaveBeenCalledWith(fs.realpathSync(file));
  expect(quit).not.toHaveBeenCalled();
});

it.each(["success", "relaunch failure", "tampered"])("executes the AppImage helper with real file operations: %s", async outcome => {
  const image = write(path.join(data, "My 'App'.AppImage"), "old");
  const staged = write(path.join(dir, "update.AppImage"));
  await armDesktopUpdate(install("linux", image), data, ready(staged), staged, version, async apply => apply());
  const [command, args, options] = launch.mock.calls[0]!;
  expect(command).toBe(process.execPath);
  expect(args).toEqual(["-e", APPIMAGE_INSTALL, String(process.pid), image, fs.realpathSync(staged), sha]);
  expect(options).toMatchObject({ detached: true, stdio: "ignore", env: { ELECTRON_RUN_AS_NODE: "1" } });
  if (outcome === "tampered") write(staged, "bad");
  const relaunch = vi.fn(() => {
    expect(fs.readFileSync(image, "utf8")).toBe("new");
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => outcome === "success" ? child.emit("spawn") : child.emit("error", new Error("failed")));
    return child;
  });
  const kill = vi.fn().mockReturnValueOnce(true).mockImplementation(() => { throw Object.assign(new Error(), { code: "ESRCH" }); });
  const modules: Record<string, unknown> = { "node:fs": fs, "node:crypto": crypto, "node:path": path, "node:child_process": { spawn: relaunch } };
  const helper = runInNewContext(args[1], {
    require: (name: string) => modules[name], Buffer, setTimeout: queueMicrotask,
    process: { argv: [command, ...args.slice(2)], kill, env: { APPIMAGE: image, ELECTRON_RUN_AS_NODE: "1" } },
  });
  if (outcome === "success") {
    await helper;
    expect(fs.readFileSync(image, "utf8")).toBe("new");
    if (process.platform !== "win32") expect(fs.statSync(image).mode & 0o777).toBe(0o755);
    expect(fs.existsSync(staged)).toBe(false);
    expect(relaunch).toHaveBeenCalledWith(image, [], { detached: true, stdio: "ignore", env: {} });
  } else {
    await expect(helper).rejects.toThrow(outcome === "tampered" ? "SHA-256" : "failed");
    expect(fs.readFileSync(image, "utf8")).toBe("old");
    expect(fs.existsSync(staged)).toBe(true);
    expect(relaunch).toHaveBeenCalledTimes(outcome === "tampered" ? 0 : 1);
  }
  expect(kill).toHaveBeenCalledTimes(2);
  expect(fs.readdirSync(data).filter(name => name.startsWith(".cadrega-update-"))).toEqual([]);
});
