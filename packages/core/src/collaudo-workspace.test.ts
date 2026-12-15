// The Cadrega Collaudo's layout (apps/shell/src/installation.rs `collaudo`) against the core's own rule
// for a window on another Mac (folder-rule.ts `admitFolder`, with the reserve server.ts gives it,
// `remoteReserved`): where the Collaudo's chats start is a folder another Mac's launcher may make a chat
// in, as in the app; its data stays out of reach (docs/collaudo.md, «La cartella di lavoro»).
//
// Seen on 22 November on the mini: the Collaudo's default folder was `data/workspace`, inside its data,
// and a new chat from another Mac's launcher was refused there.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { admitFolder } from "./folder-rule";
import { providerHomes } from "./reserved";

const repository = new URL("../../..", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(repository, path), "utf8");
const installation = read("apps/shell/src/installation.rs");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "collaudo-workspace-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The reserve server.ts builds, for a data folder and the Bots' and chats' folders it is given. */
function remoteReserved(dataDir: string, botsRoot: string, chatsRoot: string, home: string) {
  const homes = providerHomes(dataDir, {}, home);
  return [
    { path: dataDir, except: [join(dataDir, "worktrees"), botsRoot, join(dataDir, "bots"), chatsRoot, join(dataDir, "imports", "chats")] },
    { path: join(dataDir, "connect") },
    { path: homes.codex },
    { path: homes.claude },
    { path: homes.antigravity },
  ];
}

test("the reserve here is server.ts's, and the Collaudo gives its core the folders this test lays out", () => {
  const server = read("packages/core/src/server.ts");
  const block = server.slice(server.indexOf("remoteReserved: ["), server.indexOf("],", server.indexOf("remoteReserved: [")));
  expect(block).toContain('{ path: dataDir, except: [join(dataDir, "worktrees"), botsRoot, join(dataDir, "bots"), chatsRoot, join(dataDir, "imports", "chats")] },');
  expect(block).toContain('{ path: join(dataDir, "connect") },');
  for (const root of ["codexAccountsRoot", "claudeAccountsRoot", "antigravityRoot"]) expect(block).toContain(`{ path: ${root} },`);
  expect(server).toContain("const defaultCwd = process.env.CADREGA_WORKSPACE ?? process.cwd();");
  // The Collaudo's core: its data, Bots and chats in `data`, its default folder the one it starts in.
  expect(installation).toContain('layout.folders = vec![("CADREGA_BOTS_DIR", layout.data.join("bots")), ("CADREGA_CHATS_DIR", layout.data.join("chats"))];');
  expect(installation).toContain("std::env::set_current_dir(root.join(collaudo::WORKSPACE))");
});

test("a window on another Mac may make a chat in the Collaudo's default folder; its data, and the old data/workspace, stay out of reach", () => {
  const workspace = /pub const WORKSPACE: &str = "([^"]+)";/.exec(installation)?.[1];
  expect(workspace).toBe("workspace");
  const root = join(scratch, "Cadrega Collaudo");
  const data = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, workspace!);
  const old = join(data, "workspace");
  for (const path of [folder, old, join(data, "bots"), join(data, "chats"), join(data, "connect"), home]) mkdirSync(path, { recursive: true });
  const reserved = remoteReserved(data, join(data, "bots"), join(data, "chats"), home);
  // The Computer's chats: the demo's in its default folder, an old one in data/workspace.
  const places = (cwds: string[]) => ({ known: () => [folder, ...cwds], workspaces: () => cwds, reserved });
  const admit = (cwd: string, cwds: string[]) => admitFolder("remote", cwd, "register", [], places(cwds) as never);

  expect(admit(folder, [folder, old]).cwd).toBe(folder);
  expect(() => admit(old, [folder, old])).toThrow("Da un altro Mac questa cartella non si raggiunge: tiene i dati di Cadrega.");
  expect(() => admit(data, [folder, old, data])).toThrow("tiene i dati di Cadrega");
  // As in the app, a window on another Mac reaches only the folders of the Computer's chats: in a
  // Collaudo with no chat in its default folder yet, none (the demo makes some there).
  expect(() => admit(folder, [])).toThrow("Da un altro Mac si raggiungono solo le cartelle dei progetti di questo Computer.");
  // This Mac's own pages: as before, anywhere.
  expect(admitFolder("local", old, "register", [], places([old]) as never).cwd).toBe(old);
});
