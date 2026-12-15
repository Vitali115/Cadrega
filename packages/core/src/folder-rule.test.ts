import { afterEach, expect, it } from "vitest";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { FileContent, FileList, DirectoryListing } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { WorkspaceService } from "../../workspace/src/service";
import type { ReservedFolder } from "./folder-rule";

/**
 * The one rule for the paths a request names (folder-rule.ts, docs/connect.md «Chi chiede: questo
 * Mac o un altro Mac»), through a real Engine and file service on throwaway folders: what a window
 * on another Mac reaches (`remote`), and that this Mac's own pages (`local`) are as before.
 *
 *   home/                      a project of this Computer (a wide one: it holds the data folder)
 *   home/project/              a project: notes.txt, a link into Connect's folder, a link out
 *   home/Library/Cadrega/      the data folder: connect/ (settings, a paired Computer), the database,
 *                              worktrees/fork/ (a fork's worktree, a chat works there), bots/
 *   elsewhere/                 a folder no chat works in, with a secret
 */
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const REMOTE = "Da un altro Mac si raggiungono solo le cartelle dei progetti di questo Computer.";
const RESERVED = "Da un altro Mac questa cartella non si raggiunge: tiene i dati di Cadrega.";

async function setup(options: { reserved?: boolean } = {}) {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-folder-rule-"));
  const home = join(root, "home"), project = join(home, "project"), data = join(home, "Library", "Cadrega");
  const connect = join(data, "connect"), fork = join(data, "worktrees", "fork"), elsewhere = join(root, "elsewhere");
  const accounts = join(root, "accounts");
  for (const folder of [project, join(connect, "computers"), join(connect, "identity"), fork, join(data, "bots", "b1"), elsewhere, accounts])
    await mkdir(folder, { recursive: true });
  await writeFile(join(project, "notes.txt"), "notes\n");
  await writeFile(join(connect, "settings.json"), '{"reachable":true}\n');
  await writeFile(join(connect, "computers", "pin.json"), '{"relay":{"ticket":"secret"}}\n');
  await writeFile(join(connect, "identity", "key"), "private\n");
  await writeFile(join(data, "cadrega.sqlite"), "database\n");
  await writeFile(join(fork, "work.txt"), "fork\n");
  await writeFile(join(elsewhere, "secret.txt"), "secret\n");
  await writeFile(join(accounts, "auth.json"), "token\n");
  await symlink(connect, join(project, "link-to-connect"));
  await symlink(join(elsewhere, "secret.txt"), join(project, "link-out"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff"].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const service = new WorkspaceService(() => {}, () => {});
  const remoteReserved: ReservedFolder[] = [
    { path: data, except: [join(data, "worktrees"), join(data, "bots")] },
    { path: connect },
    { path: accounts },
  ];
  const engine = new Engine(storage, {}, {
    // The core's own folder, which nobody chose as a project: not a workspace for another Mac.
    defaultCwd: elsewhere,
    workspaceService: service,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    ...(options.reserved === false ? {} : { remoteReserved }),
  });
  cleanup.push(async () => {
    await engine.close();
    await service.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  // The person's own projects, made on this Mac; a fork's worktree, made by the core.
  for (const cwd of [home, project, fork])
    await engine.request({ method: "conversation.create", cwd, provider: "codex" });
  const local = (command: unknown) => engine.request(command);
  const remote = (command: unknown) => engine.request(command, undefined, undefined, undefined, "user", "remote");
  return { root, home, project, data, connect, fork, elsewhere, accounts, engine, local, remote };
}

it("this Mac's own pages read, list and save as before", async () => {
  const { root, home, project, elsewhere, local } = await setup();
  expect(((await local({ method: "files.read", cwd: elsewhere, path: "secret.txt" })) as FileContent).text).toBe("secret\n");
  expect(((await local({ method: "files.read", cwd: home, path: "Library/Cadrega/connect/settings.json" })) as FileContent).text).toContain("reachable");
  const listed = (await local({ method: "files.listDir", cwd: home, dir: "Library/Cadrega" })) as DirectoryListing;
  expect(listed.paths).toContain("Library/Cadrega/connect/");
  const read = (await local({ method: "files.read", cwd: project, path: "notes.txt" })) as FileContent;
  await local({ method: "files.write", cwd: project, path: "notes.txt", text: "saved\n", expectedVersion: read.version });
  // Saves only in a chat's folder or the default project (here `elsewhere`), as before.
  await expect(local({ method: "files.write", cwd: elsewhere, path: "x.txt", text: "x\n", expectedVersion: null })).resolves.toMatchObject({ path: "x.txt" });
  await expect(local({ method: "files.write", cwd: root, path: "x.txt", text: "x\n", expectedVersion: null })).rejects.toThrow("cartella di una chat");
  // A chat in any existing folder, as before.
  await expect(local({ method: "conversation.create", cwd: elsewhere, provider: "codex" })).resolves.toMatchObject({ cwd: elsewhere });
});

it("makes a Git repository only in a chat's folder, from this Mac", async () => {
  const { root, project, local, remote } = await setup();
  // Not a chat's folder: refused as a save is, before Git runs.
  await expect(local({ method: "git.init", cwd: root })).rejects.toThrow("cartella di una chat");
  // From another Mac, never: not even in a chat's folder (remote-commands.ts, and the helper's table).
  await expect(remote({ method: "git.init", cwd: project })).rejects.toThrow("non si può ancora chiedere");
  await expect(stat(join(project, ".git"))).rejects.toThrow();
  await expect(local({ method: "git.init", cwd: project })).resolves.toMatchObject({ branches: [expect.any(String)] });
  expect((await stat(join(project, ".git"))).isDirectory()).toBe(true);
  // Twice is refused: the repository is there already.
  await expect(local({ method: "git.init", cwd: project })).rejects.toThrow("già in un repository Git");
});

it("a window on another Mac reads inside the Computer's projects", async () => {
  const { home, project, fork, remote } = await setup();
  expect(((await remote({ method: "files.read", cwd: project, path: "notes.txt" })) as FileContent).text).toBe("notes\n");
  expect(((await remote({ method: "files.read", cwd: home, path: "project/notes.txt" })) as FileContent).text).toBe("notes\n");
  // Inside a project: a subfolder is as good as the project.
  expect(((await remote({ method: "files.listDir", cwd: home, dir: "project" })) as DirectoryListing).paths).toContain("project/notes.txt");
  // A fork's worktree in the data folder is a workspace the core made: it is reached.
  expect(((await remote({ method: "files.read", cwd: fork, path: "work.txt" })) as FileContent).text).toBe("fork\n");
});

it("a window on another Mac is refused outside the Computer's projects", async () => {
  const { root, project, elsewhere, accounts, remote } = await setup();
  for (const command of [
    { method: "files.read", cwd: elsewhere, path: "secret.txt" },
    { method: "files.list", cwd: elsewhere },
    { method: "files.listDir", cwd: elsewhere, dir: "" },
    { method: "files.remoteUrl", cwd: elsewhere, path: "secret.txt" },
    { method: "files.write", cwd: elsewhere, path: "x.txt", text: "x\n", expectedVersion: null },
    { method: "git.branches", cwd: elsewhere },
    { method: "git.summary", cwd: elsewhere },
    { method: "git.checkout", cwd: elsewhere, branch: "main", create: false },
    { method: "review.bases", cwd: elsewhere },
    { method: "review.remote", cwd: elsewhere },
    { method: "review.summary", scope: { kind: "uncommitted", cwd: elsewhere } },
    { method: "review.contents", scope: { kind: "uncommitted", cwd: elsewhere }, key: "k", path: "secret.txt" },
    { method: "workspace.watch", clientId: "window", cwd: elsewhere },
    { method: "apps.preview", source: { kind: "folder", path: elsewhere } },
    { method: "wallet.add", connection: { label: "x", transport: { kind: "stdio", command: "true", cwd: elsewhere }, auth: "none" } },
    // The folder above the projects, a provider home Cadrega keeps, a relative folder.
    { method: "files.read", cwd: root, path: "elsewhere/secret.txt" },
    { method: "files.read", cwd: "project", path: "notes.txt" },
  ])
    await expect(remote(command), JSON.stringify(command)).rejects.toThrow(REMOTE);
  // `..` and links that lead out of the folder.
  await expect(remote({ method: "files.read", cwd: project, path: "../../elsewhere/secret.txt" })).rejects.toThrow(REMOTE);
  await expect(remote({ method: "files.read", cwd: join(project, "..", "..", "elsewhere"), path: "secret.txt" })).rejects.toThrow(REMOTE);
  await expect(remote({ method: "files.read", cwd: project, path: "link-out" })).rejects.toThrow(REMOTE);
  // A provider home Cadrega keeps, outside every project: reserved, said on the path as written (delivery 2: the same whether it exists).
  await expect(remote({ method: "files.read", cwd: accounts, path: "auth.json" })).rejects.toThrow(RESERVED);
  await expect(remote({ method: "files.read", cwd: join(accounts, "manca"), path: "auth.json" })).rejects.toThrow(RESERVED);
  // Delivery 2: a chat from afar is refused in the places' words (folder-rule.ts admitRemoteChat), the same whether the folder exists.
  await expect(remote({ method: "conversation.create", cwd: elsewhere, provider: "codex" })).rejects.toMatchObject({ name: "FolderRefusal", code: "outside" });
  await expect(remote({ method: "conversation.create", cwd: join(elsewhere, "manca"), provider: "codex" })).rejects.toMatchObject({ name: "FolderRefusal", code: "outside" });
});

it("Connect's folder and the app's data are refused to another Mac even inside a project", async () => {
  const { home, project, data, connect, remote } = await setup();
  for (const path of ["Library/Cadrega/connect/settings.json", "Library/Cadrega/connect/computers/pin.json", "Library/Cadrega/connect/identity/key", "Library/Cadrega/cadrega.sqlite"])
    await expect(remote({ method: "files.read", cwd: home, path }), path).rejects.toThrow(RESERVED);
  for (const cwd of [data, connect, join(connect, "computers")])
    await expect(remote({ method: "files.read", cwd, path: "settings.json" }), cwd).rejects.toThrow(RESERVED);
  // `..` inside the project, written into the folder or the path.
  await expect(remote({ method: "files.read", cwd: join(project, "..", "Library", "Cadrega", "connect"), path: "settings.json" })).rejects.toThrow(RESERVED);
  await expect(remote({ method: "files.read", cwd: home, path: "project/../Library/Cadrega/connect/settings.json" })).rejects.toThrow(RESERVED);
  // A link into Connect's folder, as the folder or inside it: refused at the link, before anything beyond it is looked at (delivery 2, A5).
  await expect(remote({ method: "files.read", cwd: join(project, "link-to-connect"), path: "settings.json" })).rejects.toThrow(/collegamento/);
  await expect(remote({ method: "files.read", cwd: project, path: "link-to-connect/settings.json" })).rejects.toThrow(REMOTE);
  // The same folder written in other letters, where the disk does not tell them apart.
  if (existsSync(join(home, "Library", "CADREGA", "CONNECT", "settings.json")))
    await expect(remote({ method: "files.read", cwd: home, path: "Library/CADREGA/CONNECT/settings.json" })).rejects.toThrow(RESERVED);
  // Listing, saving, comparing, a new chat: the same rule.
  await expect(remote({ method: "files.listDir", cwd: home, dir: "Library/Cadrega/connect" })).rejects.toThrow(RESERVED);
  await expect(remote({ method: "files.write", cwd: home, path: "Library/Cadrega/connect/settings.json", text: "{}", expectedVersion: null })).rejects.toThrow(RESERVED);
  await expect(remote({ method: "review.contents", scope: { kind: "uncommitted", cwd: home }, key: "k", path: "Library/Cadrega/connect/settings.json" })).rejects.toThrow(RESERVED);
  await expect(remote({ method: "conversation.create", cwd: connect, provider: "codex" })).rejects.toMatchObject({ name: "FolderRefusal", code: "reserved" });
  await expect(remote({ method: "workspace.watch", clientId: "window", cwd: data })).rejects.toThrow(RESERVED);
});

it("answers to another Mac do not name what is reserved under a project", async () => {
  const { home, remote, local } = await setup();
  const library = (await remote({ method: "files.listDir", cwd: home, dir: "Library" })) as DirectoryListing;
  expect(library.paths).not.toContain("Library/Cadrega/");
  expect(((await local({ method: "files.listDir", cwd: home, dir: "Library" })) as DirectoryListing).paths).toContain("Library/Cadrega/");
  const all = (await remote({ method: "files.list", cwd: home })) as FileList;
  expect(all.files).toContain("project/notes.txt");
  expect(all.files.filter((path) => path.startsWith("Library/Cadrega/connect") || path === "Library/Cadrega/cadrega.sqlite")).toEqual([]);
  const mine = (await local({ method: "files.list", cwd: home })) as FileList;
  expect(mine.files).toContain("Library/Cadrega/connect/settings.json");
});

it("a window on another Mac starts chats inside the Computer's projects only", async () => {
  const { project, fork, remote } = await setup();
  const sub = join(project, "sub");
  await mkdir(sub);
  await expect(remote({ method: "conversation.create", cwd: sub, provider: "codex" })).resolves.toMatchObject({ cwd: sub });
  await expect(remote({ method: "conversation.create", cwd: fork, provider: "codex" })).resolves.toMatchObject({ cwd: fork });
  // Saves still go only to a chat's folder, as for this Mac's own pages.
  const read = (await remote({ method: "files.read", cwd: project, path: "notes.txt" })) as FileContent;
  await expect(remote({ method: "files.write", cwd: project, path: "notes.txt", text: "from the other Mac\n", expectedVersion: read.version })).resolves.toMatchObject({ path: "notes.txt" });
});

it("without the reserved folders known, a window on another Mac reaches no folder", async () => {
  const { project, local, remote } = await setup({ reserved: false });
  await expect(remote({ method: "files.read", cwd: project, path: "notes.txt" })).rejects.toThrow(REMOTE);
  expect(((await local({ method: "files.read", cwd: project, path: "notes.txt" })) as FileContent).text).toBe("notes\n");
});
