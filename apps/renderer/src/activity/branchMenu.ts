import { t } from "../i18n";
/**
 * The branch row's menu (apps/shell/src/panel/activity/branch_menu.rs): the folder's branches as
 * its core reads them (`git.branches`), filtered as the person types, the current one checked; a
 * choice switches to it (`git.checkout`), and a valid name no branch has is offered as «Crea
 * branch «…»» (`git.checkout` with `create`). The same calls as the composer's branch menu
 * (ContextBar.tsx). Done, the branch row is read again at once (`git.summary`); what Git refuses
 * (changes a switch would overwrite) is said inside the menu, which stays.
 */
import type { Client } from "@cadrega/client";
import type { GitBranches, GitSummary } from "@cadrega/contracts";

export interface Branches {
  current: string | null;
  all: string[];
}

/** `git.branches`' answer; null (no repository) or another shape is no branch. */
export function branchesFromAnswer(value: Partial<GitBranches> | null | undefined): Branches {
  const current = typeof value?.current === "string" && value.current ? value.current : null;
  const all = Array.isArray(value?.branches) ? value!.branches.filter((b): b is string => typeof b === "string") : [];
  return { current, all };
}

export type BranchEntry = { kind: "branch"; name: string; current: boolean } | { kind: "create"; name: string };

export const entryLabel = (e: BranchEntry) => (e.kind === "create" ? t("activity.branchMenu.createBranch", { name: e.name }) : e.name);

/** The most lines the menu shows at once. */
export const SHOWN = 8;

/**
 * The lines for what is typed: the branches whose name holds it (any case), the current first,
 * then the core's order; after them «Crea branch» for a valid name no branch has.
 */
export function branchEntries(branches: Branches, query: string): BranchEntry[] {
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const lines: BranchEntry[] = branches.all
    .filter((name) => !needle || name.toLowerCase().includes(needle))
    .map((name) => ({ kind: "branch" as const, name, current: name === branches.current }));
  lines.sort((a, b) => Number(b.kind === "branch" && b.current) - Number(a.kind === "branch" && a.current));
  if (typed && validBranchName(typed) && !branches.all.includes(typed)) lines.push({ kind: "create", name: typed });
  return lines;
}

/** A name Git takes for a new branch (git-check-ref-format, the rules a typed name can break). */
export function validBranchName(name: string): boolean {
  return (
    !!name &&
    name !== "@" &&
    !/^[-/.]/.test(name) &&
    !/[/.]$/.test(name) &&
    !name.endsWith(".lock") &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.includes("@{") &&
    !name.includes("/.") &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f\s~^:?*[\\]/.test(name)
  );
}

/** What Git refused, as the menu says it: without the transport's «Error:», its first lines, short. */
export function refusal(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const text = raw.trim().replace(/^(Error: )+/, "").replace(/^error: /, "").trim();
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2);
  const words = lines.join(" ") || t("activity.branchMenu.gitRefusedToSwitchBranches");
  return [...words].length > 160 ? `${[...words].slice(0, 159).join("")}…` : words;
}

/** Where the highlight goes for ↑ / ↓ among `count` lines, wrapping. */
export const moveHighlight = (highlight: number, count: number, delta: -1 | 1) => (count > 0 ? (highlight + delta + count) % count : 0);

/**
 * A line chosen: the current branch closes the menu and asks nothing; another switches the folder
 * to it; «Crea» makes it from the current one. Then the branch row is read again at once (the
 * card's summary is not left to its next round). Throws what Git refused, for the menu to say.
 */
export async function chooseBranch(client: Pick<Client, "request">, cwd: string, entry: BranchEntry): Promise<{ switched: boolean; summary: GitSummary | null }> {
  if (entry.kind === "branch" && entry.current) return { switched: false, summary: null };
  await client.request({ method: "git.checkout", cwd, branch: entry.name, create: entry.kind === "create" });
  let summary: GitSummary | null = null;
  try {
    summary = await client.request<GitSummary | null>({ method: "git.summary", cwd });
  } catch {
    // Read again at the card's next round.
  }
  return { switched: true, summary };
}

/** The folder's branches, for the menu; what fails is said in the menu. */
export async function readBranches(client: Pick<Client, "request">, cwd: string): Promise<Branches> {
  return branchesFromAnswer(await client.request<GitBranches | null>({ method: "git.branches", cwd }));
}
