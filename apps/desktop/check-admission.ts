import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ShellAdmission } from "./check-shield";

// The kernel supplies this executable for the already authenticated socket peer.
export function verifyShellPeer({ executable, lane }: ShellAdmission, env: NodeJS.ProcessEnv): boolean {
  try {
    if (basename(executable) !== "cadrega-shell" || realpathSync(executable) !== executable || env.CADREGA_SHELL_EXE !== executable) return false;
    const image = lstatSync(executable, { bigint: true });
    if (!image.isFile() || image.nlink !== 1n || image.uid !== BigInt(process.getuid!())) return false;
    const folder = dirname(executable);
    if (lane === "installed") {
      const roots = ["Cadrega Nativa (prova)", "Cadrega Nativa (sviluppo)"].map((name) =>
        join(userInfo().homedir, "Library", "Application Support", name, "versioni"));
      if (!roots.some((root) => {
        try { return realpathSync(root) === dirname(folder); } catch { return false; }
      })) return false;
      const receiptPath = join(folder, "cadrega-install-receipt.json");
      const receiptFile = lstatSync(receiptPath);
      if (!receiptFile.isFile() || receiptFile.nlink !== 1 || receiptFile.uid !== process.getuid!() || receiptFile.size > 8192) return false;
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
      const suffix = basename(folder).match(/^\d{8}-\d{6}-([0-9a-f]{7,64})(?:-modificato)?$/)?.[1];
      if (!suffix || receipt.version !== 2 || receipt.folder !== basename(folder) ||
          typeof receipt.commit !== "string" || !receipt.commit.startsWith(suffix) || !(receipt.installed_at_ms > 0)) return false;
      return createHash("sha256").update(readFileSync(executable)).digest("hex") === receipt.sha256?.["cadrega-shell"];
    }
    if (!/^shield-image-[A-Za-z0-9]{6}$/.test(basename(folder)) ||
        !/^check-anchor-[A-Za-z0-9]{6}$/.test(basename(dirname(folder)))) return false;
    const proof = JSON.parse(env.CADREGA_CHECK_IMAGE ?? "null");
    if (!proof || typeof proof.checkout !== "string" || realpathSync(proof.checkout) !== proof.checkout ||
        proof.image !== executable || proof.dev !== String(image.dev) || proof.ino !== String(image.ino) ||
        (image.mode & 0o777n) !== 0o500n) return false;
    for (const path of [folder, dirname(folder)]) {
      const directory = lstatSync(path, { bigint: true });
      if (!directory.isDirectory() || directory.uid !== image.uid || (directory.mode & 0o777n) !== 0o700n) return false;
    }
    const bytes = readFileSync(executable);
    let tag = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(proof.checkout)) tag = BigInt.asUintN(64, (tag ^ BigInt(byte)) * 0x100000001b3n);
    return bytes.includes("cadrega-shield-image-v3") &&
      bytes.includes(`cadrega-shield-root=${tag.toString(16).padStart(16, "0")};`) &&
      createHash("sha256").update(bytes).digest("hex") === proof.sha256;
  } catch {
    return false;
  }
}

/** The native socket handshake identifies the parent executable. Anchor it to
 * the enclosing app of this very helper, independent of inherited paths. */
export function verifyBundlePeer(peer: ShellAdmission, helper: string): boolean {
  if (peer.lane !== "bundle") return false;
  try {
    const helperApp = dirname(dirname(dirname(realpathSync(helper))));
    const helpers = dirname(helperApp);
    const contents = dirname(helpers);
    const app = dirname(contents);
    const name = basename(app, ".app");
    if (basename(helpers) !== "Helpers" || basename(contents) !== "Contents" ||
        basename(helperApp) !== name + " Helper.app" || !app.endsWith(".app")) return false;
    const shell = join(contents, "MacOS", name);
    return peer.executable === shell && realpathSync(shell) === shell && lstatSync(shell).isFile();
  } catch { return false; }
}
