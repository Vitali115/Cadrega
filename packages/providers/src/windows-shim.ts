// How a provider's command line tool is started without a shell, on every platform.
//
// macOS and Linux: the program exactly as the caller names it, nothing added, nothing looked up
// here (Node's own lookup on the child's PATH, as always).
//
// Windows: npm, pnpm and Yarn install a tool as a `.cmd` shim (`codex.cmd`, `grok.cmd`,
// `opencode.cmd`) that runs `node "%~dp0\node_modules\…\bin.js" %*`. Node cannot start a `.cmd`
// without a shell, and through `cmd.exe /c` every argument Cadrega passes (a config value, a token
// in a `-c` override) would be read again by cmd, its `&`, `|`, `%VAR%` and quotes included. So the
// shim is never run: its text is read as data, recognised only in the shapes npm's cmd-shim
// (npm 6 through 11) and @zkochan/cmd-shim (pnpm, Yarn) write, and its Node script is started by
// the person's `node.exe` directly, with `shell: false` (the arguments reach the CLI exactly, and
// its stdin, stdout and teardown are the Node process's own). A shim of any other shape, a script
// outside the shim's folder, a PowerShell-only tool: a typed error (`WindowsShimError`), never a
// fallback to cmd.
//
// What is recognised in a shim, line by line, case aside (anything else refuses it):
// - the scaffolding: `@ECHO off`, `GOTO start`, `:find_dp0`, `SET dp0=%~dp0`, `EXIT /b`,
//   `:start`, `SETLOCAL`, `CALL :find_dp0`, `ENDLOCAL`, `) ELSE (`, `)`;
// - the Node next to the shim: `IF EXIST "%~dp0\node.exe" (` (or `%dp0%`), `SET "_prog=…"` to that
//   Node or to `node`, `SET PATHEXT=%PATHEXT:;.JS;=;%`;
// - pnpm's NODE_PATH: `IF NOT DEFINED NODE_PATH (`, `SET "NODE_PATH=<folders>"` and
//   `SET "NODE_PATH=<folders>;%NODE_PATH%"` (carried to the child as the shim would set it);
// - the line that starts the tool, ending in `%*`: its program (`"%_prog%"`, `"%~dp0\node.exe"`,
//   `node`, an absolute `node.exe`), Node's own flags (`--no-warnings`…), the script in quotes
//   (`"%~dp0\…"`, `"%dp0%\…"`), the script's fixed flags; or a native `.exe` inside the shim's
//   folder named alone (a package whose bin is a program, not a script).
// The script must lie inside the shim's folder (or, for a project's `node_modules\.bin`, inside
// that `node_modules`), must exist, and must be a Node script (`.js`, `.mjs`, `.cjs`, or no
// extension: npm's bins often have none).
import { readFileSync, statSync } from "node:fs";
import { win32 } from "node:path";
import { hasProgramExtension, pathFolders, programFiles } from "./program-path";

/** What starts a provider's tool: `command` with `argsPrefix` before the caller's own arguments, no shell. */
export interface ProgramLaunch {
  /** The program started (`shell: false`): as given off Windows, a native file or the person's `node.exe` on Windows. */
  command: string;
  /** Arguments before the caller's: Node's flags from the shim, the script, the script's fixed flags. */
  argsPrefix: string[];
  /** Variables the shim would have set (pnpm's NODE_PATH), merged over the caller's environment. */
  env?: Record<string, string>;
  /** How it was found: `as-given` (off Windows, or nothing found: Node's own lookup and its ENOENT), a native program, an npm/pnpm shim. */
  via: "as-given" | "native" | "npm-shim";
  /** Windows: the file found for the name (the `.exe`, or the shim read). */
  file?: string;
}

export type WindowsShimReason =
  /** Not a shim of npm's or pnpm's shapes (or not one this reader knows): never run through cmd. */
  | "unrecognized-shim"
  /** The script the shim names lies outside the shim's folder. */
  | "outside-shim"
  /** The script the shim names is not there. */
  | "script-missing"
  /** No `node.exe` next to the shim nor on PATH. */
  | "node-not-found"
  /** Only a PowerShell script (`.ps1`) for the name: never started (it would need PowerShell to parse the arguments). */
  | "powershell-only"
  /** The shim could not be read, or is too large to be one. */
  | "unreadable";

/** A Windows tool that cannot be started without a shell, said with the file and what to do. */
export class WindowsShimError extends Error {
  readonly code = "CADREGA_WINDOWS_SHIM";
  constructor(readonly reason: WindowsShimReason, readonly file: string, detail: string) {
    super(`${file}: ${detail} Cadrega starts command line tools without a shell; point the provider's CADREGA_*_BINARY at its .exe (or reinstall it with npm).`);
    this.name = "WindowsShimError";
  }
}

/** What is read of the disk: injected by tests, which describe a Windows disk on any host. */
export interface ShimFiles {
  /** Whether `path` is a regular file (false when it is missing or cannot be read). */
  isFile(path: string): boolean;
  /** The file's text, or undefined when it is larger than `limit` bytes. */
  read(path: string, limit: number): string | undefined;
}

export const systemFiles: ShimFiles = {
  isFile(path) {
    try {
      return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
    } catch {
      return false;
    }
  },
  read(path, limit) {
    if (statSync(path).size > limit) return undefined;
    return readFileSync(path, "utf8");
  },
};

/** npm's shims are under 1 KB; pnpm's with a long NODE_PATH a few KB. Anything larger is not one. */
const SHIM_LIMIT = 64 * 1024;

/**
 * How `program` is started on `platform` without a shell. Off Windows: as given, always. On Windows:
 * the name looked for on PATH (or the path given), its native `.exe` started as it is, its npm/pnpm
 * shim read and its Node script started by `node.exe`; nothing found: as given (Node's own lookup
 * and its ENOENT, which callers read as «not installed»). `env` is the child's whole environment
 * (its PATH, PATHEXT, NODE_PATH); `cwd` resolves a relative path given with its folder.
 */
export function programLaunch(
  program: string,
  env: NodeJS.ProcessEnv,
  options: { platform?: NodeJS.Platform; cwd?: string; files?: ShimFiles } = {},
): ProgramLaunch {
  const asGiven: ProgramLaunch = { command: program, argsPrefix: [], via: "as-given" };
  if ((options.platform ?? process.platform) !== "win32") return asGiven;
  const files = options.files ?? systemFiles;
  const file = findProgram(program, env, files, options.cwd);
  if (!file) return asGiven;
  const ext = win32.extname(file).toLowerCase();
  if (ext === ".exe" || ext === ".com") return { command: file, argsPrefix: [], via: "native", file };
  return shimLaunch(file, env, files);
}

/** The caller's arguments after the launch's own. */
export function launchArgs(launch: ProgramLaunch, args: readonly string[]): string[] {
  return [...launch.argsPrefix, ...args];
}

/** The caller's environment with what the shim would have set. */
export function launchEnv<E extends NodeJS.ProcessEnv>(launch: ProgramLaunch, env: E): E {
  return launch.env ? { ...env, ...launch.env } : env;
}

/**
 * The file Windows would start for `program`: a path (absolute, or relative to `cwd`) tried as given
 * when it has its extension, else with each extension; a bare name tried in each absolute PATH
 * folder in order (never the current folder, which Node's own lookup tries first), natives before
 * shims within a folder. Only a `.ps1` for the name: refused. Nothing: undefined.
 */
function findProgram(program: string, env: NodeJS.ProcessEnv, files: ShimFiles, cwd?: string): string | undefined {
  const ext = win32.extname(program).toLowerCase();
  if (ext === ".ps1") throw new WindowsShimError("powershell-only", program, "is a PowerShell script.");
  const hasFolder = /[\\/]/.test(program) || win32.isAbsolute(program);
  // A name with another extension of its own (`.ps1` aside): Node's own lookup tries it as given.
  if (ext && !hasProgramExtension(program) && !hasFolder) return undefined;
  if (hasFolder) {
    if (!win32.isAbsolute(program) && !cwd) return undefined;
    const path = win32.resolve(cwd ?? "", program);
    if (ext && !hasProgramExtension(program)) return undefined;
    const found = programFiles(path, env, "win32").find((candidate) => files.isFile(candidate));
    if (!found && !ext && files.isFile(`${path}.ps1`)) throw new WindowsShimError("powershell-only", `${path}.ps1`, "is the only file for this program, a PowerShell script.");
    return found;
  }
  const folders = pathFolders(env, "win32").filter((folder) => folder && win32.isAbsolute(folder));
  for (const folder of folders)
    for (const name of programFiles(program, env, "win32")) {
      const candidate = win32.join(folder, name);
      if (files.isFile(candidate)) return candidate;
    }
  if (!ext) {
    const script = folders.map((folder) => win32.join(folder, `${program}.ps1`)).find((candidate) => files.isFile(candidate));
    if (script) throw new WindowsShimError("powershell-only", script, "is the only file for this program on PATH, a PowerShell script.");
  }
  return undefined;
}

/** A shim's start, as read from its text: who runs, with what, on what. */
export interface CmdShim {
  /** `node`: the person's Node (next to the shim, else on PATH, or the absolute one pnpm wrote); `native`: the target itself. */
  runner: { kind: "node"; node: "local-or-path" | "local" | "path" | { absolute: string } } | { kind: "native" };
  /** Node's own flags, before the script. */
  nodeArgs: string[];
  /** The target as written: `%~dp0\…`, `%dp0%\…`, or an absolute path. */
  target: string;
  /** The script's fixed flags, after it and before the caller's. */
  progArgs: string[];
  /** pnpm's NODE_PATH folders, and where the person's own goes when one is set (before or after them). */
  nodePath?: { folders: string; theirs: "after" | "before" };
}

/** A shim's start read from its text (pure; `file` names it in the errors). Throws `WindowsShimError` on any shape not recognised. */
export function parseCmdShim(text: string, file = "shim"): CmdShim {
  const refuse = (detail: string): never => {
    throw new WindowsShimError("unrecognized-shim", file, `is not an npm or pnpm shim Cadrega can read (${detail}).`);
  };
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).map((line) => line.trim().replace(/^@/, "").trim()).filter(Boolean);
  const officialNpm = parseNodeNpmShim(lines);
  if (officialNpm) return officialNpm;
  let dp0Set = false;
  let localNodeCheck = -1;
  const progValues = new Set<string>();
  const nodePaths = new Set<string>();
  const theirs = new Set<"after" | "before">();
  const starts: Array<{ at: number; line: ShimStart }> = [];
  lines.forEach((line, at) => {
    const lower = line.toLowerCase();
    if (SCAFFOLDING.has(lower.replace(/\s+/g, " "))) return;
    if (lower === "set dp0=%~dp0") return void (dp0Set = true);
    if (/^if exist "(%~dp0|%dp0%)\\node\.exe" \($/i.test(line)) return void (localNodeCheck = at);
    if (/^if exist /i.test(line)) refuse(`it looks for ${(/^if exist "([^"]*)"/i.exec(line)?.[1] ?? line.slice(9)).slice(0, 80)}, not for Node`);
    const prog = /^set "_prog=(.*)"$/i.exec(line);
    if (prog) {
      const value = prog[1]!.toLowerCase();
      if (value !== "node" && !/^(%~dp0|%dp0%)\\node\.exe$/.test(value)) refuse(`it runs ${prog[1]!.slice(0, 80)}, not Node`);
      progValues.add(value === "node" ? "node" : "local");
      return;
    }
    if (lower === "set pathext=%pathext:;.js;=;%" || lower === "if not defined node_path (") return;
    // pnpm's two NODE_PATH lines: the folders alone, and with the person's own after (or, older, before) them.
    const nodePath = /^set "node_path=(?:(%node_path%);)?([^"%]*?)(;%node_path%)?"$/i.exec(line);
    if (nodePath && !(nodePath[1] && nodePath[3])) {
      nodePaths.add(nodePath[2]!);
      if (nodePath[1]) theirs.add("before");
      if (nodePath[3]) theirs.add("after");
      return;
    }
    if (/%\*$/.test(line)) return void starts.push({ at, line: readStart(line, refuse) });
    refuse(`line «${line.slice(0, 120)}»`);
  });
  if (!starts.length) refuse("no line starts a program with %*");
  if (nodePaths.size > 1 || theirs.size > 1) refuse("its two NODE_PATH lines differ");
  const [first] = starts;
  const same = starts.every(({ line }) => line.target === first!.line.target && line.nodeArgs.join(" ") === first!.line.nodeArgs.join(" ") && line.progArgs.join(" ") === first!.line.progArgs.join(" "));
  if (!same) refuse("its lines start different scripts");
  // `%dp0%` is npm's copy of `%~dp0`, set by its `:find_dp0`: unset, it would name the current folder.
  if (/%dp0%/i.test(text) && !dp0Set) refuse("%dp0% is used but never set");
  const kinds = starts.map(({ line }) => line.program);
  const only = kinds.length === 1 ? kinds[0] : undefined;
  let runner: CmdShim["runner"];
  if (only === "native") runner = { kind: "native" };
  else if (only === "prog-variable") {
    if (localNodeCheck < 0 || progValues.size !== 2) refuse("%_prog% is not the Node next to the shim or the one on PATH");
    runner = { kind: "node", node: "local-or-path" };
  } else if (kinds.length === 2 && kinds[0] === "local-node" && kinds[1] === "path-node") {
    if (localNodeCheck < 0 || localNodeCheck > starts[0]!.at) refuse("its Node next to the shim is not looked for first");
    runner = { kind: "node", node: "local-or-path" };
  } else if (only && typeof only === "object") runner = { kind: "node", node: { absolute: only.absolute } };
  else if (only === "path-node") runner = { kind: "node", node: "path" };
  else if (only === "local-node") runner = { kind: "node", node: "local" };
  else return refuse(`its starts are ${kinds.map((kind) => (typeof kind === "object" ? "absolute-node" : kind)).join(", ")}`);
  if (runner.kind === "node" && runner.node !== "local-or-path" && (localNodeCheck >= 0 || progValues.size)) refuse("its Node choice is not one npm or pnpm writes");
  return {
    runner,
    nodeArgs: first!.line.nodeArgs,
    target: first!.line.target,
    progArgs: first!.line.progArgs,
    ...(nodePaths.size ? { nodePath: { folders: [...nodePaths][0]!, theirs: [...theirs][0] ?? "after" } } : {}),
  };
}

/**
 * Node.js's own `npm.cmd` and `npx.cmd` wrappers (from `npm/cli` `bin/npm.cmd`, `bin/npx.cmd`,
 * Node 18–24 / npm 6–11): unlike `cmd-shim` package bins, they define `NODE_EXE` and
 * `NPM_CLI_JS` / `NPX_CLI_JS`, optionally check the global prefix via `FOR /F`, and run
 * `"%NODE_EXE%" "%NPM_CLI_JS%" %*`. Every non-empty line must belong to this exact template;
 * any extra command or altered path returns `undefined` so `parseCmdShim` refuses it.
 */
function parseNodeNpmShim(lines: readonly string[]): CmdShim | undefined {
  let tool: "npm" | "npx" | undefined;
  let hasLocalNode = false;
  let hasNodeCheck = false;
  let hasPathNode = false;
  let hasPrefixJs = false;
  let starts = 0;
  for (const raw of lines) {
    const line = raw.toLowerCase().replace(/\s+/g, " ");
    if (line === ":: created by npm, please don't edit manually.") continue;
    if (line === "echo off" || line === "setlocal" || line === "endlocal" || line === ")") continue;
    if (line === 'set "node_exe=%~dp0\\node.exe"') { hasLocalNode = true; continue; }
    if (line === 'if not exist "%node_exe%" (') { hasNodeCheck = true; continue; }
    if (line === 'set "node_exe=node"') { hasPathNode = true; continue; }
    if (line === 'set "npm_prefix_js=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"') { hasPrefixJs = true; continue; }
    const cliSet = /^set "(np[mx])_cli_js=%~dp0\\node_modules\\npm\\bin\\(np[mx])-cli\.js"$/.exec(line);
    if (cliSet && cliSet[1] === cliSet[2]) {
      if (tool && tool !== cliSet[1]) return undefined;
      tool = cliSet[1] as "npm" | "npx";
      continue;
    }
    if (!tool) return undefined;
    const varName = `${tool}_cli_js`;
    const prefVar = `npm_prefix_${varName}`;
    const cliFile = `${tool}-cli.js`;
    if (hasPrefixJs && line === 'for /f "delims=" %%f in (\'call "%node_exe%" "%npm_prefix_js%"\') do (') continue;
    if (line === `for /f "delims=" %%f in ('call "%node_exe%" "%${varName}%" prefix -g') do (`) continue;
    if (line === `set "${prefVar}=%%f\\node_modules\\npm\\bin\\${cliFile}"`) continue;
    if (line === `if exist "%${prefVar}%" (`) continue;
    if (line === `set "${varName}=%${prefVar}%"`) continue;
    if (line === `"%node_exe%" "%${varName}%" %*`) { starts++; continue; }
    return undefined;
  }
  if (!tool || !hasLocalNode || !hasNodeCheck || !hasPathNode || starts !== 1) return undefined;
  return {
    runner: { kind: "node", node: "local-or-path" },
    nodeArgs: [],
    target: `%~dp0\\node_modules\\npm\\bin\\${tool}-cli.js`,
    progArgs: [],
  };
}

/** The scaffolding npm's and pnpm's shims carry around their one start (lowercase, single spaces). */
const SCAFFOLDING = new Set([
  "echo off",
  "goto start",
  ":find_dp0",
  "exit /b",
  "exit /b %errorlevel%",
  ":start",
  "setlocal",
  "call :find_dp0",
  "endlocal",
  ") else (",
  ")",
]);

/** One line that starts the tool. */
interface ShimStart {
  program: "prog-variable" | "local-node" | "path-node" | "native" | { absolute: string };
  nodeArgs: string[];
  target: string;
  progArgs: string[];
}

/** npm 7+'s prefix that ends SETLOCAL before the start (so Ctrl+C asks nothing). */
const NPM_TAIL = /^endlocal\s*&\s*goto\s+#_undefined_#\s+2>nul\s*\|\|\s*title\s+%comspec%\s*&\s*/i;
/** A flag of Node's or of the script's as a shim writes it: no quote, no variable, no cmd operator. */
const FLAG = /^--?[A-Za-z0-9][A-Za-z0-9_.,:=+@/\\-]*$/;
/** `%~dp0` or `%dp0%` and the separator after it. */
const DP0 = /^(%~dp0|%dp0%)[\\/]+/i;

/** A path with its drive (`C:\…`) or its share (`\\server\share\…`): never one of the current drive or folder, never a device path. */
function qualified(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/?.][^\\/]*[\\/][^\\/]/.test(path);
}

function readStart(raw: string, refuse: (detail: string) => never): ShimStart {
  const line = raw.replace(NPM_TAIL, "");
  const tokens: Array<{ text: string; quoted: boolean }> = [];
  // Words apart: `--flag"x"` is one word to cmd, never a flag and a script here.
  const word = /(\s*)(?:"([^"]*)"|([^\s"]+))/y;
  for (let match = word.exec(line); match; match = word.exec(line)) {
    if (tokens.length && !match[1]) refuse(`start line «${raw.slice(0, 120)}»`);
    tokens.push(match[2] !== undefined ? { text: match[2], quoted: true } : { text: match[3]!, quoted: false });
    if (word.lastIndex === line.length) break;
  }
  if (word.lastIndex !== line.length || !tokens.length) refuse(`start line «${raw.slice(0, 120)}»`);
  const last = tokens.pop()!;
  if (last.quoted || last.text !== "%*") refuse("its start does not end in %*");
  const head = tokens.shift();
  if (!head) refuse("its start names no program");
  const lower = head!.text.toLowerCase();
  let program: ShimStart["program"];
  if (head!.quoted && lower === "%_prog%") program = "prog-variable";
  else if (/^(%~dp0|%dp0%)[\\/]+node\.exe$/.test(lower)) program = "local-node";
  else if (!head!.quoted && (lower === "node" || lower === "node.exe")) program = "path-node";
  else if (head!.quoted && qualified(head!.text) && !head!.text.includes("%") && win32.basename(lower) === "node.exe") program = { absolute: head!.text };
  else if (head!.quoted && !tokens.length && /\.(exe|com)$/.test(lower) && (DP0.test(head!.text) || qualified(head!.text))) {
    return { program: "native", nodeArgs: [], target: head!.text, progArgs: [] };
  } else return refuse(`it runs ${head!.text.slice(0, 80)}, not Node`);
  const quoted = tokens.filter((token) => token.quoted);
  if (quoted.length !== 1) refuse("its start does not name one script in quotes");
  const at = tokens.indexOf(quoted[0]!);
  const flags = (list: typeof tokens) =>
    list.map(({ text }) => {
      if (!FLAG.test(text)) refuse(`argument «${text.slice(0, 60)}» is not a plain flag`);
      return text;
    });
  return { program, nodeArgs: flags(tokens.slice(0, at)), target: quoted[0]!.text, progArgs: flags(tokens.slice(at + 1)) };
}

/** Where a shim's script may lie: its folder, or for a project's `node_modules\.bin` that `node_modules`. */
function shimRoot(folder: string): string {
  const parent = win32.dirname(folder);
  return win32.basename(folder).toLowerCase() === ".bin" && win32.basename(parent).toLowerCase() === "node_modules" ? parent : folder;
}

function inside(root: string, path: string): boolean {
  const relative = win32.relative(root, path);
  return !!relative && !relative.startsWith("..") && !win32.isAbsolute(relative);
}

/** The launch of the shim at `file`: read, recognised, its script and its Node found on the disk. */
function shimLaunch(file: string, env: NodeJS.ProcessEnv, files: ShimFiles): ProgramLaunch {
  let text: string | undefined;
  try {
    text = files.read(file, SHIM_LIMIT);
  } catch (error) {
    throw new WindowsShimError("unreadable", file, `could not be read (${(error as Error).message}).`);
  }
  if (text === undefined) throw new WindowsShimError("unreadable", file, `is larger than ${SHIM_LIMIT} bytes, not a shim.`);
  const shim = parseCmdShim(text, file);
  const folder = win32.dirname(file);
  const written = shim.target;
  const relative = written.replace(DP0, "");
  if (/[%*?<>|"\0]/.test(relative) || !relative || (relative === written && !qualified(written)))
    throw new WindowsShimError("unrecognized-shim", file, `names a script Cadrega cannot read as a plain path inside its folder (${written.slice(0, 120)}).`);
  const target = relative !== written ? win32.resolve(folder, relative) : win32.normalize(written);
  const root = shimRoot(folder);
  if (!inside(root, target)) throw new WindowsShimError("outside-shim", file, `names ${target}, outside ${root}.`);
  const ext = win32.extname(target).toLowerCase();
  if (shim.runner.kind === "native") {
    if (!files.isFile(target)) throw new WindowsShimError("script-missing", file, `names ${target}, which is not there.`);
    return { command: target, argsPrefix: [...shim.progArgs], via: "native", file };
  }
  if (!["", ".js", ".mjs", ".cjs"].includes(ext)) throw new WindowsShimError("unrecognized-shim", file, `names ${target}, not a Node script.`);
  if (!files.isFile(target)) throw new WindowsShimError("script-missing", file, `names ${target}, which is not there.`);
  const node = shimNode(shim.runner.node, folder, env, files, file);
  const launch: ProgramLaunch = { command: node, argsPrefix: [...shim.nodeArgs, target, ...shim.progArgs], via: "npm-shim", file };
  if (shim.nodePath?.folders) {
    // pnpm's: `SET "NODE_PATH=<folders>;%NODE_PATH%"` when one is set, else the folders alone; the
    // person's own variable keeps its spelling (Windows' names have no case, Node's objects do).
    const key = Object.keys(env).findLast((name) => name.toUpperCase() === "NODE_PATH") ?? "NODE_PATH";
    const theirs = env[key];
    const { folders } = shim.nodePath;
    launch.env = { [key]: !theirs ? folders : shim.nodePath.theirs === "after" ? `${folders};${theirs}` : `${theirs};${folders}` };
  }
  return launch;
}

/** The Node a shim runs: pnpm's absolute one, the `node.exe` next to the shim, else the first native `node` on PATH. */
function shimNode(choice: Extract<CmdShim["runner"], { kind: "node" }>["node"], folder: string, env: NodeJS.ProcessEnv, files: ShimFiles, file: string): string {
  if (typeof choice === "object") {
    if (files.isFile(choice.absolute)) return win32.normalize(choice.absolute);
    throw new WindowsShimError("node-not-found", file, `runs ${choice.absolute}, which is not there.`);
  }
  const local = win32.join(folder, "node.exe");
  if (choice !== "path" && files.isFile(local)) return local;
  if (choice === "local") throw new WindowsShimError("node-not-found", file, `runs ${local}, which is not there.`);
  for (const dir of pathFolders(env, "win32").filter((folder) => folder && win32.isAbsolute(folder)))
    for (const name of ["node.exe", "node.com"]) {
      const candidate = win32.join(dir, name);
      if (files.isFile(candidate)) return candidate;
    }
  throw new WindowsShimError("node-not-found", file, "runs Node, and there is no node.exe next to it or on PATH.");
}
