import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { excluded, readFolder } from "../../shared/src/folder-scope";
import { WorkspaceService } from "../../workspace/src/service";
import { Watchers } from "../../workspace/src/watch";
import { git } from "../../workspace/src/git";
import { admitFolder } from "./folder-rule";
import { copyPackage } from "./apps/package";

/**
 * Every descendant (docs/connect.md, «Ogni discendente»; R7 of Astra's second reading): what a
 * window on another Mac may reach is decided for each path a walk touches, not for the root alone.
 * Every walk of a tree under a folder a request named reads its directories through ONE function,
 * `readFolder` (shared/src/folder-scope.ts), which applies the folder's rule to every entry and
 * never follows a link; Git's walks get the same exclusions (`excludeSpecs`). Here, the structure
 * that carries it, with a mutation that must make each check fail; then what each walk does.
 */
const repo = join(__dirname, "../../..");
const read = (file: string) => readFileSync(join(repo, file), "utf8");
const READS = new Set(["readdir", "readdirSync", "opendir", "opendirSync", "glob", "globSync"]);

/** Product files of the core, the workspace worker and the shared code. */
function productFiles() {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "fixtures" || name === "test-fixtures") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.ts$/.test(name) && !/\.test\.ts$|\.harness\.ts$|\.d\.ts$/.test(name)) out.push({ file: relative(repo, path), text: readFileSync(path, "utf8") });
    }
  };
  for (const dir of ["packages/core/src", "packages/workspace/src", "packages/shared/src"]) walk(join(repo, dir));
  return out;
}

/** The named function a node is in: a function, a method, a constructor, or the variable an arrow is. */
function owner(node: ts.Node, source: ts.SourceFile) {
  let arrow: string | undefined;
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isConstructorDeclaration(at)) return "constructor";
    if ((ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at) || ts.isGetAccessorDeclaration(at)) && at.name) return at.name.getText(source);
    if (ts.isVariableDeclaration(at) && at.initializer && (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))) arrow = at.name.getText(source);
    if (ts.isPropertyDeclaration(at) && at.initializer && ts.isArrowFunction(at.initializer)) return at.name.getText(source);
  }
  return arrow ?? "(top level)";
}

/** Every call of a function named `names` (called by name or as a member), as `file:function`. */
function callsOf(files: { file: string; text: string }[], names: Set<string>) {
  const found: string[] = [];
  for (const { file, text } of files) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
        if (name && names.has(name)) found.push(`${file}:${owner(node, source)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...new Set(found)].sort();
}

/**
 * The directories read outside `readFolder`: each one in a folder the core keeps for itself or in
 * a fixed place, never under a folder a request named. Why, for each.
 */
const OWN_READS: Record<string, string> = {
  "packages/core/src/app-update.ts:stage": "old versions under the app's private updates/staging directory",
  "packages/core/src/provider-binaries.ts:extraFolders": "installed Node versions in fixed nvm, fnm and Volta folders under the user's home",
  "packages/core/src/provider-versions.ts:sitePackages": "the python3.x folders of the lib folder of the Python environment vibe-acp runs in",
  "packages/core/src/provider-versions.ts:distVersion": "a site-packages of that environment, for Mistral Vibe's mistral_vibe-*.dist-info folder",
  "packages/shared/src/folder-scope.ts:readFolder": "THE read of a directory under a folder a request named",
  "packages/core/src/canvas.ts:list": "the canvases' folder, in the data folder",
  "packages/core/src/canvas-files.ts:canvasFiles": "one level of a private store, regular files only, no linked components (callers below)",
  "packages/core/src/device/AgentDeviceShim.ts:pruneAgentDeviceLaunchers": "Dispositivo's agent-device launchers, in the data folder (device-tools)",
  "packages/core/src/device/DeviceService.ts:pruneScreenshots": "the screenshots Dispositivo kept for agents, in the data folder (device-tools)",
  "packages/core/src/device/DeviceToolchain.ts:sweepStaging": "a device tool's folder, for the staging an install cut short left, in the data folder (device-tools)",
  "packages/core/src/device/DeviceToolchain.ts:unlinkLinks": "a device tool's version folder not installed (an older npm tree), for its links before it is removed, in the data folder (device-tools)",
  "packages/core/src/styles.ts:read": "the styles' folder, in the data folder",
  "packages/core/src/spazio.ts:load": "the pages' folder, in the data folder",
  "packages/core/src/json-file.ts:jsonFile": "the data folder's own settings files",
  "packages/core/src/orchestra-worktree.ts:beforeAdd": "the empty worktree directory reserved under the core's own worktrees root before Git populates it",
  "packages/core/src/orchestra-worktree.ts:clean": "the core's own Orchestra worktree checkout under the worktrees root when checking it is clean before removal",
  "packages/core/src/orchestra-worktree.ts:reconcileOrchestraWorktrees": "the core's own .cadrega-orchestra manifest folder under the worktrees root",
  "packages/core/src/realtime/call-store.ts:init": "the voice-calls folder, in the data folder",
  "packages/core/src/wallet/store.ts:pruneBackups": "the Wallet's backups, in the data folder",
  "packages/core/src/wallet/scan.ts:homes": "the provider homes Cadrega keeps under ~/.cadrega, a fixed place",
  "packages/core/src/usage/ledger.ts:listFiles": "the providers' session folders, fixed places",
  "packages/core/src/usage/ledger.ts:listedIn": "the providers' session folders, fixed places",
  "packages/core/src/usage/ledger.ts:locate": "the providers' session folders, fixed places",
  "packages/core/src/import/codex/files.ts:scanRollouts": "a Codex home's sessions, the homes the accounts name",
  "packages/core/src/import/codex/files.ts:readStateRows": "a Codex home, as the accounts name it",
  "packages/core/src/apps/service.ts:scan": "the plugin folders Codex and Claude keep, fixed places",
  "packages/core/src/apps/service.ts:skill": "a skill of an installed version, in the data folder",
  // A folder named by a request is copied through readFolder before readPackage.
  // The other sources are installed versions and direct children of the fixed provider locations.
  "packages/core/src/apps/package.ts:readSkills": "skills resolved inside a package",
  "packages/core/src/apps/package.ts:readPackage": "Claude's commands folder resolved inside a package, checked for emptiness only",
  "packages/core/src/apps/package.ts:packageSizeBytes": "counts regular files under the package root, skipping links and .git",
  "packages/core/src/apps/package.ts:packageFiles": "a version of an app, in the data folder",
  "packages/core/src/apps/gates.ts:filesOf": "a version on trial, in the core's own copy",
  "packages/core/src/apps/views.ts:prune": "an app's recorded calls, in the data folder",
  "packages/workspace/src/save-drafts.ts:previous": "the core’s private directory for unconfirmed file saves",
  "packages/workspace/src/review.ts:splitIndex": "the repository's own .git folder, for its index files",
  // Delivery 2: not a walk of a request's folder under `readFolder`'s rule but one level of a place
  // the paired Computer's rule admitted, each entry admitted again by that same rule.
  "packages/core/src/engine.ts:listPlace": "one level of a place folder-rule.ts admitRemotePlace admitted (folders.list), each subfolder admitted again by it, names only, never a link",
};

/** No workspace path reaches these stores. IDs are checked before looking up a canvas. */
const CANVAS_READS: Record<string, string> = {
  "packages/core/src/canvas.ts:cover": "Artefatti v3 gallery previews under artifacts/<uuid>/previews",
  "packages/core/src/canvas.ts:sourceDetails": "legacy assets under artifacts/<uuid>/assets",
  "packages/core/src/canvas-show.ts:postersIn": "Artefatti v3 thumbs from widgets/posters or artifacts/<uuid>/posters, rechecked after cache lookup",
  "packages/core/src/canvas-show.ts:measured": "the widgets' own posters",
  "packages/core/src/canvas-show.ts:stills": "widget or canvas posters, as for thumbs",
  "packages/core/src/canvas-previews.ts:prune": "one canvas's own previews",
};

/** `readFolder`'s callers. Listings apply the exclusions here, shared watches at broadcast. */
const WALKS: Record<string, string> = {
  "packages/core/src/composer-commands.ts:scan": "bounded local skill and command folders, never scanned from another Computer",
  "packages/core/src/apps/package.ts:copyPackage": "a package's copy (apps.preview, apps.update), from the admitted folder",
  "packages/workspace/src/watch.ts:add": "Linux's shared directory watches, like the native recursive watcher. Engine.workspaceChanged filters names against all remote leases",
  "packages/workspace/src/files.ts:listFiles": "a folder's files outside Git, with the exclusions the engine passes",
  "packages/workspace/src/files.ts:listDirectory": "one folder of the File tab, with the exclusions the engine passes",
};

/** Folders the core made or chose for its own work (`coreFolder`): where, and which. */
const CORE_FOLDERS: Record<string, string> = {
  "packages/core/src/apps/service.ts:acquire": "a clone the core makes, a package found where the providers keep theirs, an app made here",
  "packages/core/src/apps/service.ts:checkBuilt": "an app made here: its source and the copies of a version on trial",
};

describe("every walk of a tree under a folder a request named goes through readFolder", () => {
  it("no directory is read elsewhere, but in the core's own folders and fixed places", () => {
    expect(callsOf(productFiles(), READS)).toEqual(Object.keys(OWN_READS).sort());
  });
  it("readFolder's callers are the walks named here, and the core's own folders are made only where named", () => {
    const files = productFiles();
    expect(callsOf(files, new Set(["canvasFiles"]))).toEqual(Object.keys(CANVAS_READS).sort());
    expect(callsOf(files, new Set(["readFolder"]))).toEqual(Object.keys(WALKS).sort());
    expect(callsOf(files, new Set(["coreFolder"]))).toEqual(Object.keys(CORE_FOLDERS).sort());
    // The copy takes only a folder the rule (or the core, for its own) made; a folder source
    // is read only as the rule admitted it, the same path.
    expect(read("packages/core/src/apps/package.ts")).toMatch(/export async function copyPackage\(from: AdmittedFolder, to: string\)/);
    expect(read("packages/core/src/apps/service.ts")).toMatch(/if \(!folder \|\| folder\.cwd !== path\) throw new Error\("That folder could not be read\."\);/);
  });
  it("the engine hands each walk the folder as the rule admitted it, and Git's walks its exclusions", () => {
    const engine = read("packages/core/src/engine.ts");
    for (const call of [
      "cwd: folder?.cwd, exclusions: folder?.exclusions",
      "listFiles(cmd.cwd, folder.exclusions)",
      "listDirectory(cmd.cwd, cmd.dir, folder.exclusions)",
      "summary(target, folder.exclusions)",
      "gitSummary(folder.cwd, folder.exclusions)",
      "this.requireApps().preview(cmd.source, folder)",
      'this.requireApps().update(cmd.id, (path) => this.requireKnownFolder(path, actor, "read"))',
    ])
      expect(engine, call).toContain(call);
    expect(callsOf([{ file: "engine.ts", text: engine }], new Set(["coreFolder"]))).toEqual([]);
    expect(read("packages/workspace/src/files.ts")).toMatch(/const specs = excludeSpecs\(exclusions\);/);
    expect(read("packages/workspace/src/review.ts")).toMatch(/this\.computeSummary\(target, excludeSpecs\(exclusions\)(?:, (?:true|false))?\)/);
  });
  it("each check fails on its mutation", () => {
    const files = productFiles();
    // A walk of its own beside the copy: a raw read in copyPackage.
    const copy = files.map((f) => (f.file.endsWith("apps/package.ts") ? { ...f, text: f.text.replace("const entries = (await readFolder(from, directory))", "const entries = (await readdir(join(from.cwd, directory), { withFileTypes: true }) as any)") } : f));
    expect(copy).not.toEqual(files);
    expect(callsOf(copy, READS)).toContain("packages/core/src/apps/package.ts:copyPackage");
    // A new recursive listing in a new file.
    expect(callsOf([...files, { file: "packages/core/src/new-search.ts", text: "export async function search(cwd: string) { return readdir(cwd, { recursive: true }); }" }], READS)).toContain("packages/core/src/new-search.ts:search");
    // The core's own folder made in the engine for a request's path.
    expect(callsOf([{ file: "engine.ts", text: "function x(cmd: any) { return copyPackage(coreFolder(cmd.source.path), out); }" }], new Set(["coreFolder"]))).toEqual(["engine.ts:x"]);
  });
});

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
/** A project holding a reserved folder with something in it, an empty reserved one, and links. */
async function project() {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-walks-"));
  roots.push(root);
  const cwd = join(root, "project");
  await mkdir(join(cwd, "data", "connect"), { recursive: true });
  await mkdir(join(cwd, "data", "worktrees", "fork"), { recursive: true });
  await mkdir(join(cwd, "empty-reserved"), { recursive: true });
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src", "a.txt"), "a\n");
  await writeFile(join(cwd, "data", "connect", "key"), "secret\n");
  await writeFile(join(cwd, "data", "worktrees", "fork", "work.txt"), "fork\n");
  await symlink(join(cwd, "data", "connect"), join(cwd, "src", "to-connect"));
  const folder = admitFolder("remote", cwd, "read", [], {
    known: () => [cwd],
    workspaces: () => [cwd],
    reserved: [{ path: join(cwd, "data"), except: [join(cwd, "data", "worktrees")] }, { path: join(cwd, "data", "connect") }, { path: join(cwd, "empty-reserved") }],
  });
  return { root, cwd, folder };
}

describe("what the walks do", () => {
  it("the rule's exclusions are every reserved folder under the admitted one, with the workspaces kept in them", async () => {
    const { folder } = await project();
    expect(folder.exclusions).toEqual(expect.arrayContaining([{ path: "data", except: ["data/worktrees"] }, { path: "data/connect", except: [] }, { path: "empty-reserved", except: [] }]));
    for (const path of ["data", "data/connect/key", "empty-reserved", "empty-reserved/", "data/x"]) expect(excluded(folder.exclusions, path), path).toBe(true);
    for (const path of ["src", "src/a.txt", "data/worktrees/fork/work.txt", "database", "data2"]) expect(excluded(folder.exclusions, path), path).toBe(false);
    expect(folder.shows("data/worktrees/fork")).toBe(true);
  });

  it("readFolder gives no entry the rule leaves out, gives a link as a link, and reads nowhere else", async () => {
    const { folder } = await project();
    expect((await readFolder(folder)).map((e) => e.path).sort()).toEqual(["src"]);
    expect((await readFolder(folder, "src")).map((e) => [e.path, e.kind]).sort()).toEqual([["src/a.txt", "file"], ["src/to-connect", "link"]]);
    expect((await readFolder(folder, "data/worktrees")).map((e) => e.path)).toEqual(["data/worktrees/fork"]);
    await expect(readFolder(folder, "data")).rejects.toThrow(/reserved/);
    await expect(readFolder(folder, "empty-reserved")).rejects.toThrow(/reserved/);
    await expect(readFolder(folder, "src/../data")).rejects.toThrow(/outside/);
    await expect(readFolder(folder, "/etc")).rejects.toThrow(/outside/);
    for (const dir of ["/", "./data", "data//connect", "src/to-connect"])
      await expect(readFolder(folder, dir), dir).rejects.toThrow(/outside|link/);
  });

  it("a package's copy leaves out what the rule leaves out, the links into it and empty folders included", async () => {
    const { root, folder } = await project();
    const out = join(root, "copy");
    const { problems } = await copyPackage(folder, out);
    expect(readdirSync(out).sort()).toEqual(["src"]);
    expect(readdirSync(join(out, "src"))).toEqual(["a.txt"]);
    expect(problems).toEqual(["src/to-connect points outside the package and was left out."]);
  });

  it("a link back above itself is left out, not walked for ever", async () => {
    const { root, cwd, folder } = await project();
    await symlink(cwd, join(cwd, "src", "loop"));
    const { problems } = await copyPackage(folder, join(root, "copy"));
    expect(problems).toContain("src/loop points back above itself and was left out.");
  });

  it("the worker's listings and comparisons leave out what the rule leaves out, Git's walk included", async () => {
    const { cwd, folder } = await project();
    const service = new WorkspaceService(() => {}, () => {});
    try {
      // Outside Git: our walk, through readFolder.
      const outside = await service.listFiles(cwd, [...folder.exclusions]);
      expect(outside.files.filter((path) => path.startsWith("data") || path.startsWith("empty-reserved"))).toEqual([]);
      expect(outside.files).toContain("src/a.txt");
      expect((await service.listDirectory(cwd, "", [...folder.exclusions])).paths.sort()).toEqual(["src/"]);
      // In a repository: Git's walk, with the same exclusions.
      await git(cwd, ["init", "-q", "-b", "main"]);
      await git(cwd, ["-c", "user.name=t", "-c", "user.email=t@invalid.example", "commit", "-q", "--allow-empty", "-m", "empty"]);
      const listed = await service.listFiles(cwd, [...folder.exclusions]);
      expect(listed.files.filter((path) => path.startsWith("data") || path.startsWith("empty-reserved"))).toEqual([]);
      expect(listed.files).toContain("src/a.txt");
      const summary = await service.summary({ kind: "uncommitted", cwd }, [...folder.exclusions]);
      expect(summary.files.map((f) => f.path).filter((path) => path.startsWith("data"))).toEqual([]);
      expect(summary.additions).toBe(summary.files.reduce((n, f) => n + (f.additions ?? 0), 0));
      expect((await service.gitSummary(cwd, [...folder.exclusions]))?.files).toBe(summary.files.length);
      // This Mac's own pages: the same calls with nothing left out, as before.
      expect((await service.summary({ kind: "uncommitted", cwd })).files.map((f) => f.path)).toEqual(expect.arrayContaining(["data/connect/key", "src/a.txt"]));
      expect((await service.listFiles(cwd)).files).toContain("data/connect/key");
    } finally {
      await service.close();
    }
  });
});

describe("folder notices", () => {
  it("the Linux directory watcher descends through directories and never through a link", async () => {
    const { cwd } = await project();
    const watchers = new Watchers();
    const paths: string[] = [];
    // Select the directory-by-directory strategy even on a host with recursive watches.
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { value: "linux" });
      await watchers.acquire(cwd, (event) => paths.push(...event.paths));
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    try {
      await writeFile(join(cwd, "data", "connect", "key"), "changed");
      await writeFile(join(cwd, "src", "a.txt"), "also changed");
      await vi.waitFor(() => expect(paths).toEqual(expect.arrayContaining(["src/a.txt", "data/connect/key"])), { timeout: 4000 });
      expect(paths.some((path) => path.startsWith("src/to-connect/"))).toBe(false);
    } finally {
      watchers.close();
    }
  });

  it("a window on another Mac watching a folder is never told a name the rule leaves out", async () => {
    const { cwd } = await project();
    const { Engine } = await import("./engine");
    const { Database } = await import("../../persistence/src/database");
    const db = new Database(join(cwd, "..", "test.sqlite"));
    const storage = Object.fromEntries(
      ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
    ) as any;
    const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff), (change) => engine.workspaceChanged(change));
    const engine = new Engine(storage, {}, {
      defaultCwd: cwd,
      workspaceService: service,
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      remoteReserved: [{ path: join(cwd, "data") }],
    });
    try {
      await engine.init();
      await engine.request({ method: "conversation.create", cwd, provider: "codex" });
      const pushes: any[] = [];
      engine.listeners.add((push) => push.type === "workspace.changed" && pushes.push(push));
      await engine.request({ method: "workspace.watch", clientId: "here", cwd });
      // A recorded lease is acknowledged immediately. The first invalidation means its watcher is installed.
      await vi.waitFor(() => expect(pushes.length).toBeGreaterThan(0), { timeout: 4000 });
      pushes.length = 0;
      await writeFile(join(cwd, "src", "b.txt"), "b\n");
      await vi.waitFor(() => expect(pushes.some((p) => p.paths?.includes("src/b.txt"))).toBe(true), { timeout: 4000 });
      await engine.request({ method: "workspace.watch", clientId: "there", cwd }, undefined, undefined, undefined, "user", "remote");
      pushes.length = 0;
      await writeFile(join(cwd, "data", "connect", "key"), "changed\n");
      await vi.waitFor(() => expect(pushes.length).toBeGreaterThan(0), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(pushes.flatMap((p) => p.paths ?? []).filter((path: string) => path.startsWith("data"))).toEqual([]);
      // The window on another Mac gone, this Mac's window is told names again.
      engine.releaseClient("there");
      pushes.length = 0;
      await writeFile(join(cwd, "data", "connect", "key"), "again\n");
      await vi.waitFor(() => expect(pushes.some((p) => p.paths?.includes("data/connect/key"))).toBe(true), { timeout: 4000 });
    } finally {
      await engine.close();
      await service.close();
      db.close();
    }
  });
});
