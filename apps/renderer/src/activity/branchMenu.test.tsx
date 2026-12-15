/**
 * The branch row and its menu (branch_menu.rs on the web): what it lists for what is typed, the
 * names Git takes, what it says of a refusal, the core calls of a switch and a creation followed by
 * the branch row read again at once, and the calm read-only row of a folder outside Git.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GitSummary } from "@cadrega/contracts";
import { branchEntries, branchesFromAnswer, chooseBranch, entryLabel, moveHighlight, readBranches, refusal, SHOWN, validBranchName } from "./branchMenu";
import { BranchRow, DiffFigures, NoGitRow } from "./BranchRow";

const branches = { current: "main", all: ["feat/riepilogo", "main", "origin/main", "fix/Login"] };
const summary = (patch: Partial<GitSummary> = {}): GitSummary => ({ branch: "feat/riepilogo", additions: 1240, deletions: 580, files: 4, ...patch });

describe("the lines", () => {
  it("read `git.branches`, none for no repository or another shape", () => {
    expect(branchesFromAnswer({ current: "main", branches: ["main", "dev"] })).toEqual({ current: "main", all: ["main", "dev"] });
    expect(branchesFromAnswer(null)).toEqual({ current: null, all: [] });
    expect(branchesFromAnswer({ current: "", branches: [3 as unknown as string, "x"] })).toEqual({ current: null, all: ["x"] });
  });
  it("put the current first, then the core's order; filter by what is typed in any case", () => {
    expect(branchEntries(branches, "").map(entryLabel)).toEqual(["main", "feat/riepilogo", "origin/main", "fix/Login"]);
    expect(branchEntries(branches, "")[0]).toEqual({ kind: "branch", name: "main", current: true });
    // A name no branch has, whatever its case, is also offered to create.
    expect(branchEntries(branches, "LOGIN").map(entryLabel)).toEqual(["fix/Login", "Crea branch «LOGIN»"]);
    expect(branchEntries(branches, "fix/Login").map(entryLabel)).toEqual(["fix/Login"]);
    expect(branchEntries(branches, " main ").map(entryLabel)).toEqual(["main", "origin/main"]);
  });
  it("offer «Crea branch «…»» for a valid name no branch has, never for one that exists or Git refuses", () => {
    expect(branchEntries(branches, "feat/nuovo").at(-1)).toEqual({ kind: "create", name: "feat/nuovo" });
    expect(entryLabel({ kind: "create", name: "feat/nuovo" })).toBe("Crea branch «feat/nuovo»");
    expect(branchEntries(branches, "main").some((e) => e.kind === "create")).toBe(false);
    expect(branchEntries(branches, "bad name").some((e) => e.kind === "create")).toBe(false);
    expect(SHOWN).toBe(8);
  });
  it("take the names Git takes", () => {
    for (const ok of ["feat/x", "w10-riepilogo", "a.b", "release/1.2"]) expect(validBranchName(ok), ok).toBe(true);
    for (const bad of ["", "@", "-x", "/x", ".x", "x/", "x.", "x.lock", "a..b", "a//b", "a@{b", "a/.b", "a b", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b", "a\u0007"]) expect(validBranchName(bad), JSON.stringify(bad)).toBe(false);
  });
  it("move the line under the keyboard round the list", () => {
    expect(moveHighlight(0, 3, 1)).toBe(1);
    expect(moveHighlight(2, 3, 1)).toBe(0);
    expect(moveHighlight(0, 3, -1)).toBe(2);
    expect(moveHighlight(4, 0, 1)).toBe(0);
  });
  it("say what Git refused without the transport's «Error:», on its first lines, short", () => {
    expect(refusal(new Error("Error: error: Your local changes would be overwritten by checkout:\n\tsrc/a.ts\nPlease commit"))).toBe("Your local changes would be overwritten by checkout: src/a.ts");
    expect(refusal("")).toBe("Git ha rifiutato il cambio di branch");
    expect([...refusal("x".repeat(400))]).toHaveLength(160);
    expect(refusal("x".repeat(400)).endsWith("…")).toBe(true);
  });
});

describe("a choice", () => {
  it("switches with `git.checkout`, then reads the branch row again at once", async () => {
    const request = vi.fn(async (r: { method: string }) => (r.method === "git.summary" ? summary({ branch: "main" }) : null));
    const done = await chooseBranch({ request } as never, "/repo", { kind: "branch", name: "main", current: false });
    expect(request.mock.calls.map(([r]) => r)).toEqual([
      { method: "git.checkout", cwd: "/repo", branch: "main", create: false },
      { method: "git.summary", cwd: "/repo" },
    ]);
    expect(done).toEqual({ switched: true, summary: summary({ branch: "main" }) });
  });
  it("creates with `create: true` from what is typed", async () => {
    const request = vi.fn(async (_r: unknown) => null);
    await chooseBranch({ request } as never, "/repo", { kind: "create", name: "feat/nuovo" });
    expect(request.mock.calls[0]![0]).toEqual({ method: "git.checkout", cwd: "/repo", branch: "feat/nuovo", create: true });
  });
  it("asks nothing for the current branch", async () => {
    const request = vi.fn();
    expect(await chooseBranch({ request } as never, "/repo", { kind: "branch", name: "main", current: true })).toEqual({ switched: false, summary: null });
    expect(request).not.toHaveBeenCalled();
  });
  it("throws what Git refused, for the menu to say, and reads nothing more", async () => {
    const request = vi.fn(async () => {
      throw new Error("Error: would be overwritten");
    });
    await expect(chooseBranch({ request } as never, "/repo", { kind: "branch", name: "dev", current: false })).rejects.toThrow("would be overwritten");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("leaves the row to its next round when the summary cannot be read", async () => {
    const request = vi.fn(async (r: { method: string }) => {
      if (r.method === "git.summary") throw new Error("gone");
      return null;
    });
    expect(await chooseBranch({ request } as never, "/repo", { kind: "branch", name: "dev", current: false })).toEqual({ switched: true, summary: null });
  });
  it("reads the branches with `git.branches`", async () => {
    const request = vi.fn(async () => ({ current: "main", branches: ["main"] }));
    expect(await readBranches({ request } as never, "/repo")).toEqual({ current: "main", all: ["main"] });
    expect(request).toHaveBeenCalledWith({ method: "git.branches", cwd: "/repo" });
  });
});

describe("the rows", () => {
  it("say the uncommitted lines whole in their inks, «pulito» when clean", () => {
    const html = renderToStaticMarkup(<DiffFigures summary={summary({ additions: 15420, deletions: 1240 })} />);
    expect(html).toContain('<span class="act-diff-added">+15420</span>');
    expect(html).toContain('<span class="act-diff-deleted">−1240</span>');
    expect(html).not.toMatch(/\d(\.\d)?k/i);
    expect(renderToStaticMarkup(<DiffFigures summary={summary({ additions: 0, deletions: 0, files: 0 })} />)).toBe('<span class="act-clean">pulito</span>');
  });
  it("draw the branch row compact: diff glyph, the branch, ↑↓ only when not none, the figures; a press opens the menu", () => {
    const html = renderToStaticMarkup(<BranchRow summary={summary({ ahead: 2 })} open={false} readOnly={false} onToggle={() => {}} />);
    expect(html).toContain('data-glyph="diff"');
    expect(html).toContain('<span class="activity-label">feat/riepilogo</span>');
    expect(html).toContain('<span class="act-sync">↑2</span>');
    expect(html).toContain("+1240");
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("activity-row act-branch-row is-action");
    expect(renderToStaticMarkup(<BranchRow summary={summary()} open={false} readOnly={false} onToggle={() => {}} />)).not.toContain("act-sync");
  });
  it("is read-only on another Computer's page: no menu to open", () => {
    const html = renderToStaticMarkup(<BranchRow summary={summary()} open={false} readOnly onToggle={() => {}} />);
    expect(html).toContain("disabled");
    expect(html).not.toContain("aria-haspopup");
    expect(html).not.toContain("is-action");
  });
  it("says «Cartella senza Git» calmly, quieter, with nothing to press", () => {
    const html = renderToStaticMarkup(<NoGitRow />);
    expect(html).toContain("Cartella senza Git");
    expect(html).toContain('data-glyph="folder"');
    expect(html).toContain("is-quiet");
    expect(html).not.toContain("<button");
  });
});
