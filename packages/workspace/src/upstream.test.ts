import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { git } from "./git";
import { WorkspaceService } from "./service";

const directories: string[] = [];
const services: WorkspaceService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  await Promise.all(directories.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

async function repo() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-upstream-test-"));
  directories.push(root);
  const cwd = join(root, "repo");
  await mkdir(cwd);
  await git(cwd, ["init", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@example.invalid"]);
  await writeFile(join(cwd, "file.txt"), "original\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-m", "initial"]);
  return cwd;
}
const commit = async (cwd: string, name: string) => {
  await writeFile(join(cwd, name), `${name}\n`);
  await git(cwd, ["add", name]);
  await git(cwd, ["commit", "-m", name]);
};
/** An upstream as a fetch leaves it, with no network: a remote that is never reached, its tracking ref, and the branch's config. */
const track = async (cwd: string) => {
  await git(cwd, ["remote", "add", "origin", "https://example.invalid/repo.git"]);
  await git(cwd, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await git(cwd, ["config", "branch.main.remote", "origin"]);
  await git(cwd, ["config", "branch.main.merge", "refs/heads/main"]);
};
const service = () => {
  const made = new WorkspaceService(() => {});
  services.push(made);
  return made;
};

it("leaves upstream, ahead and behind out when the branch tracks nothing", async () => {
  const cwd = await repo();
  expect(await service().gitSummary(cwd)).toEqual({ branch: "main", additions: 0, deletions: 0, files: 0 });
});

it("says how far the branch is from its upstream, from the refs as last fetched", async () => {
  const cwd = await repo();
  await track(cwd);
  expect(await service().gitSummary(cwd)).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 0, behind: 0 });
  await commit(cwd, "a.txt");
  await commit(cwd, "b.txt");
  expect(await service().gitSummary(cwd)).toMatchObject({ upstream: "origin/main", ahead: 2, behind: 0 });
  // The upstream moves on with a commit the branch does not have.
  await git(cwd, ["switch", "-c", "other", "HEAD~2"]);
  await commit(cwd, "remote.txt");
  await git(cwd, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  await git(cwd, ["switch", "main"]);
  expect(await service().gitSummary(cwd)).toMatchObject({ upstream: "origin/main", ahead: 2, behind: 1 });
  // An upstream that is gone says nothing of either side.
  await git(cwd, ["update-ref", "-d", "refs/remotes/origin/main"]);
  const gone = await service().gitSummary(cwd);
  expect(gone).toMatchObject({ branch: "main" });
  expect(gone).not.toHaveProperty("upstream");
  expect(gone).not.toHaveProperty("ahead");
});

it("leaves them out on a detached HEAD", async () => {
  const cwd = await repo();
  await track(cwd);
  await git(cwd, ["switch", "--detach", "HEAD"]);
  const summary = await service().gitSummary(cwd);
  expect(summary).not.toHaveProperty("upstream");
  expect(summary?.branch).toMatch(/^[0-9a-f]{7}$/);
});
