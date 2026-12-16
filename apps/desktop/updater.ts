import { basename, dirname, isAbsolute, join } from "node:path";
import { compareReleaseVersions, type AppUpdateStatus } from "../../packages/contracts/src/app-update";
import { actor } from "./computer";
import { launchDesktopUpdate, openPath, updateFile, updateRoot, verifyUpdateFile } from "./powers";

interface DesktopInstall {
  platform: NodeJS.Platform;
  execPath: string;
  appImageEnv?: string;
  isHelper: boolean;
  assetName?: string | null;
}

export function detectDesktopUpdateMode({ platform, execPath, appImageEnv, isHelper, assetName }: DesktopInstall) {
  if (isHelper) return "external";
  if (platform === "win32") {
    try {
      updateFile(actor(), join(dirname(execPath), "Uninstall.exe"));
      return "self";
    } catch {
      return "installer";
    }
  }
  if (platform === "linux") {
    if (appImageEnv && isAbsolute(appImageEnv)) {
      try {
        updateFile(actor(), appImageEnv, true);
        return "self";
      } catch { /* signed or read-only installation */ }
    }
    if (assetName && /\.deb$/i.test(assetName)) return "installer";
  }
  return "external";
}

export function validateStagedUpdate(dataDir: string, stagedPath: string, version: string) {
  const name = basename(stagedPath);
  if (!/^\d{1,6}(?:\.\d{1,6}){1,3}(?:-[0-9A-Za-z.]{1,40})?$/.test(version) ||
      !/^[A-Za-z0-9._-]+\.(exe|AppImage|deb)$/i.test(name) || name.includes("..") ||
      !isAbsolute(stagedPath) || stagedPath !== join(dataDir, "updates", "staging", version, name))
    throw new Error("Invalid update path");
  const file = updateFile(actor(), stagedPath);
  // A link in any intervening directory must not redirect us outside the private tree.
  if (file.path !== join(updateRoot(actor(), dataDir), "updates", "staging", version, name) || file.size > 512 * 1024 * 1024)
    throw new Error("Invalid update location");
  return file;
}

/** The fork supplies the identity. The page can only confirm that same path and version. */
export async function armDesktopUpdate(
  install: DesktopInstall, dataDir: string, status: AppUpdateStatus | undefined, stagedPath: unknown, version: unknown,
  quit: (apply: () => void) => Promise<void>,
) {
  if (!status?.available || status.phase !== "ready" || typeof stagedPath !== "string" || typeof version !== "string" ||
      status.stagedPath !== stagedPath || status.stagedVersion !== version || version !== status.latestVersion ||
      status.assetName !== basename(stagedPath) || !status.stagedSha256 || !/^[0-9a-f]{64}$/.test(status.stagedSha256) ||
      compareReleaseVersions(version, status.currentVersion) <= 0) throw new Error("Update is not ready");
  const mode = detectDesktopUpdateMode({ ...install, assetName: status.assetName });
  const image = install.platform === "linux" && mode === "self" ? install.appImageEnv : undefined;
  const expected = install.platform === "win32" ? /-win32-x64-Setup\.exe$/i : image ? /\.AppImage$/i : /\.deb$/i;
  if (mode === "external" || !expected.test(status.assetName)) throw new Error("Unsupported update package");

  const file = validateStagedUpdate(dataDir, stagedPath, version);
  const sha = status.stagedSha256;
  await verifyUpdateFile(actor(), file.path, sha);
  const unchanged = () => {
    const now = validateStagedUpdate(dataDir, stagedPath, version);
    if (now.inode !== file.inode || now.changed !== file.changed || now.size !== file.size)
      throw new Error("Staged update changed");
  };
  unchanged();
  if (mode === "installer") return openPath(actor(), file.path);
  return quit(() => {
    unchanged();
    launchDesktopUpdate(actor(), file.path, sha, image);
  });
}
