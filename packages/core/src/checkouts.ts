import { person } from "../../shared/src/processes";
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import type { AdmittedFolder } from "./folder-rule";

/**
 * A checkout as Git says it is now, read only (N1(1): «which checkouts of repository R do you
 * have»): its top folder, its `origin`, its branch, its head, whether it has changes. Fixed
 * arguments, no shell, no prompt, no optional lock taken (`status` does not refresh the index):
 * nothing is written, nothing switched, reset or pulled. Only for a folder the rule admitted.
 */
export interface CheckoutState {
  top: string;
  name: string;
  origin: string | null;
  branch: string | null;
  head: string | null;
  dirty: boolean;
}

function git(cwd: string, args: string[]) {
  return new Promise<{ ok: boolean; stdout: string }>((done) =>
    person.execFile(
      "git",
      ["-C", cwd, ...args],
      { timeout: 10_000, maxBuffer: 1_000_000, env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout) => done({ ok: !error, stdout: String(stdout) }),
    ),
  );
}

/** The top folder of the checkout an admitted folder is in, or null outside one: to be admitted in turn before it is read. */
export async function checkoutTop(folder: AdmittedFolder): Promise<string | null> {
  const top = await git(folder.cwd, ["rev-parse", "--show-toplevel"]);
  return top.ok && top.stdout.trim() ? top.stdout.trim() : null;
}

/** The checkout an admitted folder IS (its top, admitted itself), or null: nothing above the folder the rule admitted is read. */
export async function readCheckout(folder: AdmittedFolder): Promise<CheckoutState | null> {
  const top = await git(folder.cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const root = top.stdout.trim();
  if (realpathSync.native(root) !== realpathSync.native(folder.cwd)) return null;
  const [origin, branch, head, status] = await Promise.all([
    git(root, ["config", "--get", "remote.origin.url"]),
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]),
    git(root, ["status", "--porcelain", "--untracked-files=normal"]),
  ]);
  return {
    top: root,
    name: basename(root),
    origin: origin.ok ? origin.stdout.trim() || null : null,
    branch: branch.ok ? branch.stdout.trim() || null : null,
    head: head.ok ? head.stdout.trim() || null : null,
    dirty: status.ok ? status.stdout.trim().length > 0 : true,
  };
}
