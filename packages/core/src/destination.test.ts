import { mkdir, mkdtemp, realpath, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adoptedWriter } from "../../connect/src/app-files";
import { admitDestination, admitFolder } from "./folder-rule";
import { githubStatus, type Runner } from "./github-status";
import { offeredCheckouts } from "./offered";
import { projectIds } from "./project-ids";
import { destinationReserved } from "./reserved";

/** Step 2 (docs/connect.md, «Lavorare su un progetto di un altro Computer»): the clone destination's rule, the register, gh's state. */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function scratch() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "destination-")));
  roots.push(root);
  const home = join(root, "home"), data = join(home, "Library", "Cadrega"), projects = join(home, "Documents", "Cadrega Progetti");
  await mkdir(join(data, "connect"), { recursive: true });
  await mkdir(projects, { recursive: true });
  const reserved = destinationReserved(data, {}, home);
  return { root, home, data, projects, reserved };
}

describe("admitDestination: where new clones may go", () => {
  it("admits a real folder, with the directory it is", async () => {
    const { projects, reserved } = await scratch();
    const admitted = admitDestination(projects, reserved);
    expect(admitted.path).toBe(projects);
    expect(admitted.ino).toBeGreaterThan(0);
    // The same directory later: admitted again.
    expect(admitDestination(projects, reserved, admitted).path).toBe(projects);
  });
  it("refuses a link, a folder reached through one, one replaced since it was chosen, one missing", async () => {
    const { root, home, projects, reserved } = await scratch();
    const chosen = admitDestination(projects, reserved);
    await symlink(projects, join(home, "link"));
    expect(() => admitDestination(join(home, "link"), reserved)).toThrow(/collegamento/);
    await symlink(join(home, "Documents"), join(home, "docs-link"));
    expect(() => admitDestination(join(home, "docs-link", "Cadrega Progetti"), reserved)).toThrow(/collegamento/);
    await rename(projects, join(root, "moved-away"));
    await mkdir(projects);
    expect(() => admitDestination(projects, reserved, chosen)).toThrow(/sostituita/);
    expect(() => admitDestination(join(home, "nowhere"), reserved)).toThrow(/non c'è/);
    expect(() => admitDestination("relative/path", reserved)).toThrow(/non c'è/);
  });
  it("refuses the data folder, a folder inside it, and a folder holding it or a provider's home", async () => {
    const { home, data, reserved } = await scratch();
    expect(() => admitDestination(data, reserved)).toThrow(/dati di Cadrega/);
    expect(() => admitDestination(join(data, "connect"), reserved)).toThrow(/dati di Cadrega/);
    // Home holds the data folder: refused, whatever else it holds.
    expect(() => admitDestination(home, reserved)).toThrow(/dati di Cadrega/);
    const providers = join(home, ".cadrega");
    await mkdir(providers, { recursive: true });
    const homes = destinationReserved(data, {}, home).slice(2).map((r) => r.path);
    for (const path of homes) await mkdir(path, { recursive: true });
    expect(() => admitDestination(providers, reserved)).toThrow(/dati di Cadrega/);
  });
  it("authorises nothing inside it: a window on another Computer reaches a folder there only if a chat works in it", async () => {
    const { projects, reserved } = await scratch();
    await mkdir(join(projects, "someone-elses"));
    expect(() => admitFolder("remote", join(projects, "someone-elses"), "read", [], { known: () => [], workspaces: () => [], reserved })).toThrow(/cartelle dei progetti/);
  });
});

describe("the register of adopted checkouts", () => {
  it("offers what the person adopted, each with its stable id; a folder gone is left out", async () => {
    const { data, home } = await scratch();
    const repo = join(home, "work", "repo");
    await mkdir(repo, { recursive: true });
    const writer = adoptedWriter(data);
    await writer.adopt({ path: repo, repository: "github.com/owner/repo", adoptedAt: 1 });
    await writer.adopt({ path: join(home, "work", "gone"), repository: "github.com/owner/gone", adoptedAt: 2 });
    const ids = projectIds(data);
    const offered = await offeredCheckouts(data, ids);
    expect(offered).toEqual([{ projectId: await ids.idOf(repo), path: repo, repository: "github.com/owner/repo" }]);
    await writer.drop(repo);
    expect(await offeredCheckouts(data, ids)).toEqual([]);
  });
});

describe("gh's state: a read of its exit, never its output", () => {
  const runner = (result: { code: number | null; missing: boolean }, seen: Array<{ args: string[]; env: NodeJS.ProcessEnv }>): Runner => async (_file, args, env) => (seen.push({ args, env }), result);
  it("tells apart gh missing, not logged in, ready, and anything else", async () => {
    const seen: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
    expect(await githubStatus(runner({ code: null, missing: true }, seen))).toBe("gh-missing");
    expect(await githubStatus(runner({ code: 1, missing: false }, seen))).toBe("gh-logged-out");
    expect(await githubStatus(runner({ code: 0, missing: false }, seen))).toBe("ready");
    expect(await githubStatus(runner({ code: null, missing: false }, seen))).toBe("unknown");
    // The one command, for github.com, with no prompt and no update check; no token asked.
    expect(seen[0]!.args).toEqual(["auth", "status", "--hostname", "github.com"]);
    expect(seen[0]!.env).toMatchObject({ GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" });
    expect(seen[0]!.args).not.toContain("--show-token");
    // The person's gh, through the person's door: their environment (configuration, proxy, certificates),
    // with no prompt, notice or spinner (packages/shared/src/person-environment.ts `personEnv`).
    expect(Object.keys(seen[0]!.env)).toEqual(expect.arrayContaining(["GH_NO_UPDATE_NOTIFIER", "GH_PROMPT_DISABLED", "GH_SPINNER_DISABLED", "HOME", "NO_COLOR", "PATH"]));
  });
});
