// Delivery 2: a project folder's Git identity read from its checkout's own files (git-identity.ts):
// keys only, GitHub only, never a guess; the checkout found upward, never above the home folder.
// Checkouts made by hand in a temporary folder: no Git runs.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readIdentity, remoteUrls } from "./git-identity";

const made: string[] = [];
afterEach(async () => {
  for (const f of made.splice(0)) await rm(f, { recursive: true, force: true });
});
async function home() {
  const h = await mkdtemp(join(tmpdir(), "identity-home-"));
  made.push(h);
  return h;
}
async function checkout(dir: string, config: string, head = "ref: refs/heads/main\n") {
  await mkdir(join(dir, ".git"), { recursive: true });
  await writeFile(join(dir, ".git", "config"), config);
  await writeFile(join(dir, ".git", "HEAD"), head);
}
const remote = (name: string, url: string) => `[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/${name}/*\n`;

it("a clone: its origin's key and its branch; the URL never leaves", async () => {
  const h = await home();
  const app = join(h, "progetti", "app");
  await checkout(app, `[core]\n\tbare = false\n${remote("origin", "git@github.com:Owner/App.git")}`);
  expect(await readIdentity(app, h)).toMatchObject({ top: app, origin: "github.com/owner/app", upstream: null, branch: "main" });
});

it("a fork: its own origin and its upstream, two keys, never the same", async () => {
  const h = await home();
  const fork = join(h, "fork");
  await checkout(fork, remote("origin", "https://github.com/me/app.git") + remote("upstream", "https://github.com/owner/app"), "ref: refs/heads/feature/x\n");
  expect(await readIdentity(fork, h)).toMatchObject({ origin: "github.com/me/app", upstream: "github.com/owner/app", branch: "feature/x" });
});

it("no remote, another host, a URL the rule refuses: null, never a guess; a detached HEAD has no branch", async () => {
  const h = await home();
  const none = join(h, "none"), gitlab = join(h, "gitlab"), odd = join(h, "odd");
  await checkout(none, "[core]\n\tbare = false\n", "4f2a9c0d1e2b3c4d5e6f708192a3b4c5d6e7f809\n");
  await checkout(gitlab, remote("origin", "git@gitlab.com:owner/app.git") + remote("upstream", "ssh://git@github.com/owner/app.git"));
  await checkout(odd, remote("origin", "https://user:secret@github.com/owner/app.git"));
  expect(await readIdentity(none, h)).toMatchObject({ origin: null, upstream: null, branch: null });
  expect(await readIdentity(gitlab, h)).toMatchObject({ origin: null, upstream: "github.com/owner/app" });
  expect(await readIdentity(odd, h)).toMatchObject({ origin: null });
});

it("a folder inside a checkout has its checkout's identity; a folder in no checkout, and a home kept in Git, have none", async () => {
  const h = await home();
  const app = join(h, "app");
  await checkout(app, remote("origin", "git@github.com:owner/app.git"));
  const inner = join(app, "packages", "web");
  await mkdir(inner, { recursive: true });
  expect(await readIdentity(inner, h)).toMatchObject({ top: app, origin: "github.com/owner/app" });
  const loose = join(h, "loose");
  await mkdir(loose);
  expect(await readIdentity(loose, h)).toBeNull();
  // A home folder in Git (dotfiles): no project inside it takes its identity.
  await checkout(h, remote("origin", "git@github.com:owner/dotfiles.git"));
  expect(await readIdentity(loose, h)).toBeNull();
  expect(await readIdentity(app, h)).toMatchObject({ origin: "github.com/owner/app" });
});

it("a worktree: its own branch, its repository's shared remotes", async () => {
  const h = await home();
  const repo = join(h, "app");
  await checkout(repo, remote("origin", "git@github.com:owner/app.git"));
  await mkdir(join(repo, ".git", "worktrees", "wt"), { recursive: true });
  await writeFile(join(repo, ".git", "worktrees", "wt", "HEAD"), "ref: refs/heads/topic\n");
  await writeFile(join(repo, ".git", "worktrees", "wt", "commondir"), "../..\n");
  const wt = join(h, "app-wt");
  await mkdir(wt);
  await writeFile(join(wt, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "wt")}\n`);
  expect(await readIdentity(wt, h)).toMatchObject({ top: wt, origin: "github.com/owner/app", branch: "topic" });
});

it("reads a config's remotes as Git writes them: quotes, comments, case, the last one said", () => {
  const urls = remoteUrls(
    ['[Remote "origin"]', '  URL = "git@github.com:owner/app.git" ; a comment', "[remote \"up\\\"stream\"]", "  url = x", "[branch \"main\"]", "  remote = origin", '[remote "origin"]', "  url = https://github.com/owner/app2 # later"].join("\n"),
  );
  expect(Object.fromEntries(urls)).toEqual({ origin: "https://github.com/owner/app2", 'up"stream': "x" });
});
