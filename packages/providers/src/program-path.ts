// Where a provider's command line tool is looked for on the person's PATH (Muse Code, OpenCode, and
// the Windows lookup of every provider: windows-shim.ts). macOS and Linux: `PATH` and the name as
// given, exactly as the readers always did. Windows: the variable in whatever case the environment
// names it (a copy of Windows' environment says `Path`; only Node's own `process.env` reads it
// whatever the case), its folders split on `;` with the quotes Windows allows around one taken off,
// and the program's files as PATHEXT names them: the native `.exe`/`.com` first, then the `.cmd`/
// `.bat` shim npm and pnpm install, which windows-shim.ts reads (never runs) to start its Node
// script without a shell.
import { posix, win32 } from "node:path";

/** The PATH of `env` on `platform`: on Windows the last name that is PATH in any case. */
export function pathOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return env.PATH;
  return Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATH")?.[1];
}

/** PATH's folders, in order and as written (empty ones too: each reader filters as it always did). */
export function pathFolders(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  const value = pathOf(env, platform) ?? "";
  if (platform !== "win32") return value.split(posix.delimiter);
  return value.split(win32.delimiter).map((folder) => folder.trim().replace(/^"(.*)"$/, "$1"));
}

/** A program's native file name on `platform`: Windows' `.exe` added to a bare name. */
export function programFile(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" && !/\.(exe|com)$/i.test(name) ? `${name}.exe` : name;
}

/** What Windows starts by a bare name and Cadrega can start without a shell (a shim through windows-shim.ts). */
const NATIVE = [".com", ".exe"];
const SHIM = [".bat", ".cmd"];
/** PATHEXT when the environment has none: Windows' own default, cut to what is started here. */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * The extensions a bare name is tried with on Windows, in order: PATHEXT's natives (`.com`, `.exe`)
 * before its shims (`.bat`, `.cmd`), each group in PATHEXT's order. `.exe` and `.com` are always
 * there (Node's own lookup tries them whatever PATHEXT says); the shims only when PATHEXT names them
 * (cmd would not run them by a bare name otherwise). PATHEXT's others (`.js`, `.vbs`, `.ps1`…) need
 * an interpreter and are never tried.
 */
export function programExtensions(env: NodeJS.ProcessEnv): string[] {
  const value = Object.entries(env).findLast(([key]) => key.toUpperCase() === "PATHEXT")?.[1] || DEFAULT_PATHEXT;
  const named = value.split(";").map((ext) => ext.trim().toLowerCase()).filter(Boolean);
  const natives = [...named.filter((ext) => NATIVE.includes(ext)), ".exe", ".com"];
  const shims = named.filter((ext) => SHIM.includes(ext));
  return [...new Set([...natives, ...shims])];
}

/** Whether `name` already ends in an extension Windows starts by itself or through a shim. */
export function hasProgramExtension(name: string): boolean {
  return [...NATIVE, ...SHIM].includes(win32.extname(name).toLowerCase());
}

/**
 * A program's file names on `platform`, in the order they are tried in one folder. macOS and Linux:
 * the name alone, as always. Windows: the name as given when it has its extension already, else the
 * name with each of `programExtensions` (native first, then the `.cmd`/`.bat` shim).
 */
export function programFiles(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return [name];
  return hasProgramExtension(name) ? [name] : programExtensions(env).map((ext) => `${name}${ext}`);
}

/** The person's home as a provider's installer uses it: HOME, and on Windows USERPROFILE without it. */
export function homeOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === "win32" ? env.HOME || env.USERPROFILE : env.HOME;
}
