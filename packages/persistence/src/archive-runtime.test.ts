// --runtime is recognised before it is run (the shield's reviewer, on the merge with the shield):
// a `node` outside any `.app`, or the exact `…/Electron.app/Contents/MacOS/Electron` whose
// Info.plist says com.github.Electron, on its real path. Every refused stand-in would leave a mark
// if it were run: none is.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { Database } from "./database";

const root = mkdtempSync(join(tmpdir(), "archive-runtime-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const archive = join(root, "runtime.sqlite");
new Database(archive).close();
function check(runtime: string) {
  return spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", "--full-copy", "--demo=1", "--runtime=" + runtime, archive], { env: { ...process.env, TMPDIR: root }, encoding: "utf8", timeout: 60_000 });
}
const plist = (identifier: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string></dict></plist>\n`;
/** An executable that, if it were run, would leave a mark beside itself; or, `asNode`, runs as Node. */
function standIn(path: string, asNode = false) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, asNode ? `#!/bin/sh\nexec "${process.execPath}" "$@"\n` : `#!/bin/sh\ntouch "${path}.ran"\n`);
  chmodSync(path, 0o755);
  return path;
}
function bundle(name: string, executable: string, identifier: string, asNode = false) {
  const contents = join(root, name, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  writeFileSync(join(contents, "Info.plist"), plist(identifier));
  return standIn(join(contents, "MacOS", executable), asNode);
}

it("accepts a node outside any app, and an Electron bundle that says it is one", () => {
  const node = check(process.execPath);
  expect(node.status, node.stderr).toBe(0);
  const electron = bundle("versione/Electron.app", "Electron", "com.github.Electron", true);
  const named = check(electron);
  expect(named.status, named.stderr).toBe(0);
  // Judged and run on its real path.
  expect(named.stderr).toContain(`Runtime della prova di avvio: ${realpathSync(electron)} (Node ${process.version}`);
  // A recognised Electron that cannot run Node's permission model: refused by the probe, exit 2.
  const failing = bundle("failing/Electron.app", "Electron", "com.github.Electron");
  const probed = check(failing);
  expect(probed.status, probed.stderr).toBe(2);
  expect(probed.stderr).toContain("modello di permessi");
});

it("refuses, without running it, anything else --runtime may name", () => {
  const refused = [
    bundle("Cadrega 3.app", "Cadrega 3", "app.cadrega.desktop"),
    standIn(join(root, "target", "release", "cadrega-shell")),
    bundle("Other.app", "Other", "com.example.other"),
    bundle("wrong/Electron.app", "Electron", "com.example.not-electron"),
    standIn(join(root, "Loose", "Contents", "MacOS", "Electron")),
    standIn(join(root, "Tool.app", "Contents", "MacOS", "node")),
    standIn(join(root, "bin", "nodejs")),
  ];
  const link = join(root, "node");
  symlinkSync(refused[0]!, link);
  for (const path of [...refused, link]) {
    const result = check(path);
    expect(result.status, path).toBe(2);
    expect(result.stderr, path).toContain("--runtime accetta soltanto");
    expect(result.stdout, path).toBe("");
  }
  for (const path of refused) expect(existsSync(path + ".ran"), path).toBe(false);
  expect(check(join(root, "missing", "node")).status).toBe(2);
});
