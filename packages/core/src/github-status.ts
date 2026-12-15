import { person } from "../../shared/src/processes";
import { personEnv, personEnvironment } from "../../shared/src/person-environment";
import { homedir } from "node:os";

/**
 * Whether this Computer can reach GitHub the one approved way (the owner's Macs: gh's credential
 * helper, `gh auth login` then `gh auth setup-git`): `gh` found, and logged in to github.com. A
 * read, for the window from afar to say exactly what to do there (contracts/projects.ts `ghSay`):
 * `gh auth status --hostname github.com`, with an explicit environment (no prompt, no update
 * check), a short timeout; its output is never kept nor sent: only its exit says the state. Never a
 * credential read.
 */
export type GithubState = "ready" | "gh-missing" | "gh-logged-out" | "unknown";

export type Runner = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number | null; missing: boolean }>;

const run: Runner = (file, args, env) =>
  new Promise((done) =>
    person.execFile(file, args, { env, timeout: 5_000, maxBuffer: 64_000 }, (error) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      done({ missing: code === "ENOENT", code: !error ? 0 : typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : null });
    }),
  );

export async function githubStatus(runner: Runner = run): Promise<GithubState> {
  // Where gh is found on a Mac (Homebrew on Apple silicon and Intel), beside the core's own PATH.
  // The person's gh, with their configuration, proxy and certificates (person-environment.ts).
  const person = personEnvironment();
  const path = [person.PATH ?? "", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].filter(Boolean).join(":");
  const env: NodeJS.ProcessEnv = personEnv({ PATH: path, HOME: person.HOME ?? homedir(), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GH_SPINNER_DISABLED: "1" });
  const result = await runner("gh", ["auth", "status", "--hostname", "github.com"], env);
  if (result.missing) return "gh-missing";
  if (result.code === 0) return "ready";
  // gh says «not logged in» with exit 1; anything else (a timeout, a crash) is not known.
  if (result.code === 1) return "gh-logged-out";
  return "unknown";
}
