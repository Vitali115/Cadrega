import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { verifyBundlePeer, verifyShellPeer } from "./check-admission";

const owner = vi.hoisted(() => ({ homedir: "" }));
vi.mock("node:os", async (original) => ({ ...(await original<typeof import("node:os")>()), userInfo: () => owner }));

const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
function fixture() {
  owner.homedir = mkdtempSync(join(realpathSync(tmpdir()), "check-peer-"));
  return owner.homedir;
}
afterEach(() => rmSync(owner.homedir, { force: true, recursive: true }));

it("accepts the actual shell image in either owner root with a matching receipt", () => {
  const home = fixture();
  for (const root of ["Cadrega Nativa (prova)", "Cadrega Nativa (sviluppo)"]) {
    const folder = "20261120-111111-f9ec171-modificato";
    const dir = join(home, "Library/Application Support", root, "versioni", folder);
    mkdirSync(dir, { recursive: true });
    const executable = join(dir, "cadrega-shell");
    writeFileSync(executable, "shell");
    const receiptName = ["cadrega", "install", "receipt"].join("-") + ".json";
    writeFileSync(join(dir, receiptName), JSON.stringify({
      version: 2, folder, commit: "f9ec1712", installed_at_ms: 1, sha256: { "cadrega-shell": hash("shell") },
    }));
    const env = { CADREGA_SHELL_EXE: executable };
    expect(verifyShellPeer({ executable, lane: "installed", fd: 0 }, env)).toBe(true);
    writeFileSync(executable, "changed shell");
    expect(verifyShellPeer({ executable, lane: "installed", fd: 0 }, env)).toBe(false);
  }
});

it("accepts a checked image only when the parent path, checkout tag, identity and digest agree", () => {
  const checkout = fixture();
  const executable = join(checkout, "check-anchor-ABC123", "shield-image-def456", "cadrega-shell");
  mkdirSync(dirname(dirname(executable)), { mode: 0o700 });
  mkdirSync(dirname(executable), { mode: 0o700 });
  let tag = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(checkout)) tag = BigInt.asUintN(64, (tag ^ BigInt(byte)) * 0x100000001b3n);
  const bytes = `cadrega-shield-image-v3 cadrega-shield-root=${tag.toString(16).padStart(16, "0")};`;
  writeFileSync(executable, bytes, { mode: 0o500 });
  const meta = lstatSync(executable, { bigint: true });
  const env = { CADREGA_SHELL_EXE: executable, CADREGA_CHECK_IMAGE: JSON.stringify({
    checkout, image: executable, dev: String(meta.dev), ino: String(meta.ino), sha256: hash(bytes),
  }) };
  expect(verifyShellPeer({ executable, lane: "check", fd: 0 }, env)).toBe(true);
  expect(verifyShellPeer({ executable, lane: "check", fd: 0 }, {})).toBe(false);
  expect(verifyShellPeer({ executable, lane: "installed", fd: 0 }, env)).toBe(false);
});

it("admits only the parent shell of the helper's own app bundle", () => {
  const home = fixture();
  const app = join(home, "Test.app/Contents");
  const shell = join(app, "MacOS/Test");
  const helper = join(app, "Helpers/Test Helper.app/Contents/MacOS/Test Helper");
  for (const file of [helper, shell]) {
    mkdirSync(dirname(file), {recursive:true});
    writeFileSync(file, "image");
  }
  expect(verifyBundlePeer({fd:5, lane:"bundle", executable:shell}, helper)).toBe(true);
  expect(verifyBundlePeer({fd:5, lane:"bundle", executable:helper}, helper)).toBe(false);
  expect(verifyBundlePeer({fd:5, lane:"installed", executable:shell}, helper)).toBe(false);
});
