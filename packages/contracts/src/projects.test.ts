import { describe, expect, it } from "vitest";
import { chatRefText, cloneNotAllowedSay, ghSay, githubRepository, parseRef, projectRefText } from "./projects";

describe("a repository's identity: GitHub's spellings, normalised; anything else refused", () => {
  it("the three spellings of one repository are one key, owner and name compared without case", () => {
    const spellings = [
      "git@github.com:Owner/Repo.git",
      "git@github.com:owner/repo",
      "ssh://git@github.com/OWNER/repo.git",
      "ssh://git@github.com/owner/Repo",
      "https://github.com/Owner/Repo.git",
      "https://github.com/owner/repo",
      "https://github.com/owner/repo/",
      "https://GitHub.com/owner/repo",
    ];
    for (const url of spellings) expect(githubRepository(url), url).toMatchObject({ key: "github.com/owner/repo" });
    expect(githubRepository("git@github.com:my-org/my.repo_1.git")).toEqual({ key: "github.com/my-org/my.repo_1", owner: "my-org", repo: "my.repo_1" });
  });
  it("refuses credentials, ports, queries, fragments, other hosts and transports, options and odd names", () => {
    const hostile = [
      "https://user:pass@github.com/owner/repo.git",
      "https://token@github.com/owner/repo",
      "https://github.com:443/owner/repo",
      "ssh://git@github.com:22/owner/repo",
      "https://github.com/owner/repo?x=1",
      "https://github.com/owner/repo#main",
      "https://gitlab.com/owner/repo",
      "https://github.com.evil.example/owner/repo",
      "git@evil.example:owner/repo",
      "http://github.com/owner/repo",
      "file:///Users/x/repo",
      "ext::sh -c touch% /tmp/pwned",
      "--upload-pack=touch /tmp/pwned",
      "-o ProxyCommand=x git@github.com:owner/repo",
      "https://github.com/owner/repo/tree/main",
      "https://github.com/owner",
      "https://github.com/-owner/repo",
      "https://github.com/owner/..",
      "https://github.com/owner/repo%2F..",
      "https://github.com/owner/re po",
      "https://github.com/owner/repo\n",
      "git@github.com:/owner/repo",
      "",
    ];
    for (const url of hostile) expect(githubRepository(url), JSON.stringify(url)).toBeNull();
  });
});

describe("qualified references: a project or a chat is named with its Computer", () => {
  const computerId = "A".repeat(43);
  it("round-trips, and refuses what is not exactly one form", () => {
    const project = { computerId, projectId: "p_" + "b".repeat(22) };
    const chat = { computerId, chatId: "3f2a8c1e-0d4b-4c9a-9b1e-2a7d5e6f8a90" };
    expect(parseRef(projectRefText(project)!)).toEqual({ kind: "project", ...project });
    expect(parseRef(chatRefText(chat)!)).toEqual({ kind: "chat", ...chat });
    expect(projectRefText({ computerId: "short", projectId: project.projectId })).toBeNull();
    expect(projectRefText({ computerId, projectId: "/Users/x/repo" })).toBeNull();
    for (const text of [`${computerId}/project/${project.projectId}/x`, `${computerId}/folder/${project.projectId}`, `/project/${project.projectId}`, `${computerId}/chat/../etc`])
      expect(parseRef(text), text).toBeNull();
  });
});

describe("what the window from afar says when a Computer cannot clone", () => {
  it("names what to switch on there and where, and what to run there for gh", () => {
    expect(cloneNotAllowedSay("Mac-mini", "owner")).toBe("Su Mac-mini apri Impostazioni › Computer e accendi «Gli altri computer possono clonare qui da GitHub» per owner.");
    expect(ghSay("Mac-mini", "gh-logged-out")).toBe("Su Mac-mini GitHub non è collegato: lì, nel Terminale, gh auth login.");
    expect(ghSay("Mac-mini", "gh-missing")).toBe("Su Mac-mini manca gh, lo strumento di GitHub: lì, nel Terminale, installalo (brew install gh), poi gh auth login e gh auth setup-git.");
  });
});
