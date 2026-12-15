import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { CheckoutCandidate } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { WorkspaceService } from "../../workspace/src/service";
import { Engine } from "./engine";
import type { ReservedFolder } from "./folder-rule";
import { projectIds } from "./project-ids";

/**
 * «Which checkouts of repository R do you have» (N1(1)): this Computer's checkouts, each with its
 * stable local id, branch, head, changes and whether a chat runs in it; read only; for a window on
 * another Computer only those the folder rule admits. Local repositories made here, with GitHub
 * addresses as their `origin` and no network: nothing is fetched.
 *
 *   home/one        github.com/Owner/Repo, branch main, clean
 *   home/two        the same repository (ssh spelling), branch feature, a change not committed
 *   home/other      another GitHub repository
 *   home/gitlab     a repository elsewhere: never matched
 *   outside/nested  the same repository, a chat working in its subfolder only: its top is not a workspace
 *   home/Library/Cadrega/worktrees/fork   the data folder's fork worktree of the same repository
 */
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { stdio: "pipe" }).toString();
async function repo(path: string, origin: string, branch: string) {
  await mkdir(path, { recursive: true });
  git(path, "init", "-q", "-b", branch);
  await writeFile(join(path, "README.md"), "hello\n");
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", "first");
  git(path, "remote", "add", "origin", origin);
}

async function setup() {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-candidates-"));
  const home = join(root, "home"), data = join(home, "Library", "Cadrega"), outside = join(root, "outside");
  const one = join(home, "one"), two = join(home, "two"), other = join(home, "other"), gitlab = join(home, "gitlab"), nested = join(outside, "nested"), fork = join(data, "worktrees", "fork");
  await repo(one, "https://github.com/Owner/Repo.git", "main");
  await repo(two, "git@github.com:owner/repo.git", "feature");
  await writeFile(join(two, "README.md"), "changed\n");
  await repo(other, "https://github.com/owner/other", "main");
  await repo(gitlab, "https://gitlab.com/owner/repo", "main");
  await repo(nested, "https://github.com/owner/repo", "main");
  await mkdir(join(nested, "sub"));
  await repo(fork, "https://github.com/owner/repo", "fork");
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff"].map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const service = new WorkspaceService(() => {}, () => {});
  const remoteReserved: ReservedFolder[] = [{ path: data, except: [join(data, "worktrees")] }, { path: join(data, "connect") }];
  const engine = new Engine(storage, {}, {
    defaultCwd: outside,
    workspaceService: service,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    remoteReserved,
    projectIds: projectIds(data),
    githubStatus: async () => "gh-logged-out",
  });
  cleanup.push(async () => {
    await engine.close();
    await service.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  const chats: Record<string, string> = {};
  for (const [name, cwd] of Object.entries({ one, two, other, gitlab, nested: join(nested, "sub"), fork })) {
    const created = (await engine.request({ method: "conversation.create", cwd, provider: "codex" })) as { id: string };
    chats[name] = created.id;
  }
  const local = (command: unknown) => engine.request(command);
  const remote = (command: unknown) => engine.request(command, undefined, undefined, undefined, "user", "remote");
  return { engine, chats, local, remote, one, two, data };
}

const byName = (list: CheckoutCandidate[]) => Object.fromEntries(list.map((c) => [c.name, c]));

it("two checkouts of one repository on two branches are both candidates, with their state; nothing else is", async () => {
  const { local, one } = await setup();
  const found = byName((await local({ method: "projects.candidates", repository: "git@github.com:OWNER/REPO.git" })) as CheckoutCandidate[]);
  // This Mac's own pages: every checkout of it its chats work in, the subfolder's top and the fork's included.
  expect(Object.keys(found).sort()).toEqual(["fork", "nested", "one", "two"]);
  expect(found.one).toMatchObject({ branch: "main", dirty: false, busy: false, head: expect.stringMatching(/^[0-9a-f]{40}$/), projectId: expect.stringMatching(/^p_/) });
  expect(found.two).toMatchObject({ branch: "feature", dirty: true, busy: false });
  expect(found.one!.projectId).not.toBe(found.two!.projectId);
  // The id is the one `project.id` gives, and the same at every reading.
  expect(await local({ method: "project.id", cwd: one })).toEqual({ projectId: found.one!.projectId });
  expect(byName((await local({ method: "projects.candidates", repository: "https://github.com/owner/repo" })) as CheckoutCandidate[]).one!.projectId).toBe(found.one!.projectId);
});

// The read itself, for the remote actor (step (4) will offer it under its own rules): at the
// request it is refused to a window on another Mac until then (remote-commands.ts; below).
it("a window on another Computer gets only the checkouts the folder rule admits", async () => {
  const { engine } = await setup();
  const found = byName((await (engine as unknown as { checkoutCandidates(repository: string, actor: "remote"): Promise<CheckoutCandidate[]> }).checkoutCandidates("https://github.com/owner/repo", "remote")));
  // `nested`: its chat works in a subfolder; the checkout's top is no workspace, so it is not read.
  expect(Object.keys(found).sort()).toEqual(["fork", "one", "two"]);
  // Never a path in the answer.
  expect(JSON.stringify(found)).not.toContain("/");
});

it("a checkout where a chat has a turn running is busy", async () => {
  const { engine, chats, local } = await setup();
  // A turn under way in `two` (the engine's own record of running turns).
  (engine as unknown as { runs: Map<string, unknown> }).runs.set(chats.two!, {});
  try {
    const found = byName((await local({ method: "projects.candidates", repository: "https://github.com/owner/repo" })) as CheckoutCandidate[]);
    expect(found.two!.busy).toBe(true);
    expect(found.one!.busy).toBe(false);
  } finally {
    (engine as unknown as { runs: Map<string, unknown> }).runs.delete(chats.two!);
  }
});

it("refuses what is no GitHub repository, before reading anything", async () => {
  const { local } = await setup();
  for (const repository of ["https://gitlab.com/owner/repo", "file:///tmp/repo", "ext::sh -c x", "https://token@github.com/owner/repo"])
    await expect(local({ method: "projects.candidates", repository }), repository).rejects.toThrow(/Solo un repository di GitHub/);
});

// The lead's rule for this install: what is not offered from afar is not reachable from afar.
it("project.id, projects.candidates and github.status are refused to a window on another Mac, before anything runs, and served to this Mac's own", async () => {
  const { local, remote, one } = await setup();
  const asked = [
    { method: "project.id", cwd: one },
    { method: "projects.candidates", repository: "https://github.com/owner/repo" },
    { method: "github.status" },
  ];
  for (const command of asked) await expect(remote(command), command.method).rejects.toThrow("Da un altro Mac questo non si può ancora chiedere.");
  expect(((await local(asked[0])) as { projectId: string | null }).projectId).toMatch(/^p_/);
  expect(Array.isArray(await local(asked[1]))).toBe(true);
  expect(await local(asked[2])).toEqual({ state: "gh-logged-out" });
});

it("the refusal from afar writes nothing: the Computer's project ids are as they were", async () => {
  const { remote, two, data } = await setup();
  const { readFile } = await import("node:fs/promises");
  const read = () => readFile(join(data, "project-ids.json"), "utf8").catch(() => "(none)");
  const before = await read();
  await expect(remote({ method: "project.id", cwd: two })).rejects.toThrow();
  expect(await read()).toBe(before);
});
