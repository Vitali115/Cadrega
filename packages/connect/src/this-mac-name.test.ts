import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { startNodeRelay } from "../../../services/relay/src/node";
import { connectSettingsWriter, dataOfIdentity, hostMacName, identityDir, thisMacName } from "./app-files";
import { IDENTITY_FILE, loadIdentity } from "./identity";
import { makeRoom } from "./room-rig";
import { readTrust } from "./trust";

/**
 * This Mac's name for the other computers comes from ONE place (app-files.ts `thisMacName`), what
 * Settings › Computer shows: never the identity's (the pilot of 19 November: both Macs had an
 * identity saying «this computer», the old default, and a Computer proposed it for itself, even with
 * `pair-offer --name`).
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "this-mac-name-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

it("the name saved in Settings › Computer, else this Mac's host name without «.local» (never a sentence about the reader)", async () => {
  const data = await scratch();
  expect(hostMacName()).toBe(hostname().replace(/\.local$/, "") || "Mac");
  expect(await thisMacName(data)).toBe(hostMacName());
  expect(await thisMacName()).toBe(hostMacName());
  await connectSettingsWriter(data).patch({ name: "Mac mini" });
  expect(await thisMacName(data)).toBe("Mac mini");
  for (const name of [hostMacName(), await thisMacName(data)]) expect(name).not.toMatch(/this computer|questo Mac/i);
  // The data folder of the app's identity, and of nothing else.
  expect(dataOfIdentity(identityDir(data))).toBe(data);
  expect(dataOfIdentity(join(data, "elsewhere"))).toBeUndefined();
});

it("the pilot replayed by the command line: identities of before saying «this computer», each side proposes the name its page shows, or --name; the keys stay", async () => {
  const root = await scratch();
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => relay.close());
  const script = join(root, "connect.mjs");
  await build({
    banner: { js: 'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);' },
    entryPoints: ["packages/connect/src/main.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    outfile: script,
    logLevel: "silent",
  });
  // The Mac mini (the Computer) and the MacBook (the window), each with the app's layout and an
  // identity made by the old default.
  const mini = join(root, "mini"), book = join(root, "book");
  const keys: Record<string, { fingerprint: string; bytes: string }> = {};
  for (const data of [mini, book]) {
    await mkdir(join(data, "connect"), { recursive: true, mode: 0o700 });
    const identity = await loadIdentity(identityDir(data), "this computer");
    keys[data] = { fingerprint: identity.fingerprint, bytes: await readFile(join(identityDir(data), IDENTITY_FILE), "utf8") };
  }
  await makeRoom(identityDir(mini), relay.url);
  // The mini's page says «Mac mini» (saved in its Settings); the MacBook is named on the command line.
  await connectSettingsWriter(mini).patch({ name: "Mac mini" });
  const run = (args: string[]) => {
    const p = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout!.on("data", (b) => {
      out += b;
      if (String(b).includes("words ")) p.stdin!.end("sì\n");
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), 20_000);
    const ended = once(p, "close").then(([code]) => (clearTimeout(timer), { code, out: () => out }));
    return { ended, out: () => out };
  };
  const computer = run(["pair-offer", "--identity", identityDir(mini)]);
  await vi.waitFor(() => expect(computer.out()).toMatch(/^code \S+/m), { timeout: 10_000 });
  const code = /^code (\S+)/m.exec(computer.out())![1]!;
  const window = run(["pair-accept", "--identity", identityDir(book), "--relay", relay.url, "--code", code, "--computers", join(book, "connect", "computers"), "--name", "MacBook"]);
  const [c, w] = await Promise.all([computer.ended, window.ended]);
  expect(c.code).toBe(0);
  expect(w.code).toBe(0);
  // The window saved the Computer as «Mac mini»; the Computer let in «MacBook».
  expect(w.out()).toMatch(new RegExp(`^paired ${keys[mini]!.fingerprint} Mac mini$`, "m"));
  expect(c.out()).toMatch(new RegExp(`^paired ${keys[book]!.fingerprint} MacBook$`, "m"));
  expect((await readTrust(identityDir(mini))).map((d) => d.name)).toEqual(["MacBook"]);
  for (const out of [w.out(), c.out()]) expect(out).not.toMatch(/this computer/);
  // No new key: the identities' files are as they were.
  for (const data of [mini, book]) expect(await readFile(join(identityDir(data), IDENTITY_FILE), "utf8")).toBe(keys[data]!.bytes);
}, 60_000);
