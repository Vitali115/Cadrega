import { personEnvironment } from "../../shared/src/person-environment";
import { posixPermissions, restrictToUser } from "../../shared/src/platform-fs";
import { homedir } from "node:os";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { resolveAntigravityInstallation } from "./antigravity-installation";

/** The ACP profile is separate from both the user's agy CLI and other providers. */
export function antigravityRoot(env: NodeJS.ProcessEnv = personEnvironment()) {
  return resolve(
    env.CADREGA_ANTIGRAVITY_DIR || join(homedir(), ".cadrega", "antigravity"),
  );
}

/**
 * The Google sign-in `agy acp` keeps with file storage forced (composite_token_storage.go), under
 * `--app-data-dir antigravity-acp` of the profile: `{ token: { access_token, token_type,
 * refresh_token, expiry }, auth_method, id_token_email? }`. The retired runtime's `acp_token.json`
 * beside it is never read: it does not sign anyone in.
 */
export const ANTIGRAVITY_TOKEN_FILENAME = "antigravity-oauth-token";
export const antigravityTokenPath = (profileDir: string) =>
  join(profileDir, "antigravity-acp", ANTIGRAVITY_TOKEN_FILENAME);

/** As T3 Code's `antigravityAuthSupport.ts`, plus the CLI's own storage switch, set below. */
const AMBIENT_CREDENTIALS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes a child print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
  // Cadrega's own: the login's capture file is baked into its shim, never inherited.
  "CADREGA_ANTIGRAVITY_AUTH_URL_FILE",
  "CADREGA_ANTIGRAVITY_BROWSER",
]);

/** No shell, global profile mutation, implicit install, or inherited account override. */
export interface AntigravityRuntimeLaunch {
  binary: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  release(): Promise<void>;
}

/**
 * `agy acp` 1.5 opens Google's sign-in page itself on `acp --login`, through the `open` (macOS) or
 * `xdg-open` (Linux) found on its PATH; it ignores BROWSER. Each process gets its own folder first
 * on PATH with a command of that name: a Google sign-in page is never opened from there. A login
 * (`CADREGA_ANTIGRAVITY_AUTH_URL_FILE`, absolute) gets the page's address written to that file for
 * Settings to validate and open once; any other process (a chat, a probe) drops it, so an expired
 * credential never pops a browser. Everything else (the agent's own `open file.html`) goes on to
 * the system's command unchanged.
 */
async function browserShim(
  folder: string,
  env: NodeJS.ProcessEnv,
  capture?: string,
) {
  const name =
    process.platform === "darwin"
      ? "open"
      : process.platform === "linux"
        ? "xdg-open"
        : undefined;
  if (!name) return undefined;
  const quote = (value: string) => {
    if (/[\0\r\n]/.test(value))
      throw new Error("Invalid Antigravity browser command");
    return `'${value.replaceAll("'", `'"'"'`)}'`;
  };
  // Written beside, then renamed into place: the reader never sees half an address.
  const record = capture
    ? `umask 077; printf '%s' "$arg" > ${quote(`${capture}.part`)} && /bin/mv -f ${quote(`${capture}.part`)} ${quote(capture)}`
    : ":";
  // Linux: the next xdg-open on PATH (resolved by the shell at run time, never this folder).
  const passOn =
    process.platform === "darwin"
      ? `exec /usr/bin/open "$@"`
      : `PATH=${quote(
          (env.PATH ?? "")
            .split(delimiter)
            .filter((part) => part && resolve(part) !== folder)
            .join(delimiter),
        )}; export PATH; exec xdg-open "$@"`;
  await writeFile(
    join(folder, name),
    [
      "#!/bin/sh",
      'for arg do',
      'case "$arg" in',
      "  http://127.0.0.1:*/onboarding*|http://localhost:*/onboarding*) exit 0 ;;",
      `  https://accounts.google.com/*) ${record}; exit 0 ;;`,
      "esac",
      "done",
      passOn,
      "",
    ].join("\n"),
    { mode: 0o700, flag: "wx" },
  );
  await chmod(join(folder, name), 0o700);
  return folder;
}

export async function resolveAntigravityRuntime(
  env: NodeJS.ProcessEnv = personEnvironment(),
): Promise<AntigravityRuntimeLaunch> {
  const root = antigravityRoot(env);
  const installation = await resolveAntigravityInstallation(root, env);
  if (!installation)
    throw new Error(
      "Install the Antigravity CLI in Settings → Providers → Antigravity.",
    );
  const profile = resolve(
    env.CADREGA_ANTIGRAVITY_PROFILE_DIR || join(root, "profile"),
  );
  const capture = env.CADREGA_ANTIGRAVITY_AUTH_URL_FILE;
  if (capture !== undefined && !isAbsolute(capture))
    throw new Error("Invalid Antigravity sign-in capture file");
  const acp = join(profile, "antigravity-acp");
  const made = await mkdir(acp, { recursive: true, mode: 0o700 });
  // Windows: the mode is not the folder's, its access list is (the sign-in is a file in it): the
  // first folder made here is this user's alone, what it holds inheriting it.
  if (made !== undefined && !posixPermissions())
    await restrictToUser(made, { folder: true });
  // `agy acp` honours settings.json's method; only the personal Google sign-in is Cadrega's.
  const settings = join(acp, "settings.json");
  try {
    await writeFile(
      settings,
      JSON.stringify({ auth: { type: "oauth-personal" } }),
      { mode: 0o600, flag: "wx" },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const value = JSON.parse(await readFile(settings, "utf8"));
    if (value?.auth?.type !== "oauth-personal")
      throw new Error(
        "This Antigravity profile uses an unsupported authentication method. Use a separate Cadrega profile.",
      );
  }
  const temporary = join(root, "tmp");
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(temporary, "session-"));
  try {
    const scoped: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env))
      // Windows treats environment keys as case-insensitive: aliases go too.
      if (!AMBIENT_CREDENTIALS.has(key.toUpperCase())) scoped[key] = value;
    const shim = await browserShim(
      await mkdir(join(temp, "bin"), { mode: 0o700 }).then(() =>
        join(temp, "bin"),
      ),
      scoped,
      capture,
    );
    const pathKey =
      process.platform === "win32"
        ? (Object.keys(scoped).findLast((key) => key.toUpperCase() === "PATH") ??
          "PATH")
        : "PATH";
    return {
      binary: installation.binary,
      args: [
        "acp",
        ...(capture ? ["--login"] : []),
        "--gemini-dir",
        profile,
        // The CLI joins this beneath --gemini-dir, also when absolute (T3 Code passes the same).
        "--app-data-dir",
        "antigravity-acp",
      ],
      env: {
        ...scoped,
        ...(shim
          ? {
              [pathKey]: [shim, scoped[pathKey]]
                .filter(Boolean)
                .join(delimiter),
            }
          : {}),
        GEMINI_HOME: profile,
        // agy 1.5.16+ on macOS ignores AGY_ACP_FORCE_FILE_STORAGE and SSH_* and falls back to the
        // shared Keychain; this keeps every account's token in its own profile file only.
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        ...(process.platform === "win32"
          ? { TEMP: temp, TMP: temp }
          : { TMPDIR: temp }),
      },
      async release() {
        await rm(temp, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}
