// The ONE module of the core's packages that starts processes and workers (docs/shell.md, "The app").
// Every other module starts one through its two doors, and nothing else: `person`, for a program
// Cadrega runs on the person's behalf (their environment: person-environment.ts), and `own(reason)`,
// for one of Cadrega's own, with its reason from the table below, which binds each reason to the
// ways it starts and the only executables it runs. A test (packages/shared/src/processes.test.ts)
// parses every module (TypeScript's own parser: every static import and re-export wherever it stands,
// `import … = require`, and any call given the module's name as a constant, split or not) and fails on
// any other module that reaches `node:child_process`, `node:cluster`, a worker's constructor or
// node-pty; another test fails on a reason in the table that nothing uses. The person's tools (git,
// gh, curl, the providers' command line tools, npx, uvx) are refused as Cadrega's own at run time,
// and so is anything a reason does not name (`/usr/bin/env` or a shell wrapping one of them).
import * as childProcess from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import { Worker, type WorkerOptions } from "node:worker_threads";
import { personEnv } from "./person-environment";
import { windowsTools, WINDOWS_PS_SCRIPTS } from "./windows-tools";

type Way = "spawn" | "spawnSync" | "execFile" | "execFileSync" | "fork" | "worker";
/** This process's own Node (or Electron as Node): what Cadrega's own Node processes run. */
const NODE = process.execPath;
/** Match installation.rs's NodeRuntime for Core and Connect, leaving NODE_OPTIONS alone. */
const SEMI_SPACE = "--max-semi-space-size=8";

/**
 * Whether a runtime is Electron (its `process.versions` name one): the bundle's Electron and the
 * repository's fallback run the core as Node only with ELECTRON_RUN_AS_NODE; a standalone Node
 * (CADREGA_NODE, apps/shell/src/installation.rs `NodeRuntime`) needs nothing, and is never told it.
 */
export function isElectronNode(versions: Readonly<Record<string, string | undefined>> = process.versions): boolean {
  return typeof versions.electron === "string" && versions.electron !== "";
}
/** Whether this process's own Node (`process.execPath`) is Electron. */
export const NODE_IS_ELECTRON = isElectronNode();
const ELECTRON_AS_NODE: Readonly<Record<string, string>> = Object.freeze({ ELECTRON_RUN_AS_NODE: "1" });
const NOTHING: Readonly<Record<string, string>> = Object.freeze({});
/**
 * What a child running this Node (`process.execPath`) needs in its environment to run as Node:
 * ELECTRON_RUN_AS_NODE under Electron, nothing under a standalone Node. The same rule as the
 * shell's (installation.rs `NodeRuntime`: `env` under Electron, `env_remove` under Node).
 */
export function nodeRuntimeEnv(isElectron: boolean = NODE_IS_ELECTRON): Readonly<Record<string, string>> {
  return isElectron ? ELECTRON_AS_NODE : NOTHING;
}
/**
 * A copy of `env` for a child running this Node: ELECTRON_RUN_AS_NODE set under Electron, and
 * removed under a standalone Node (one inherited would reach the child's own children, and an
 * Electron app among them would start as Node).
 */
export function withNodeRuntimeEnv<E extends Record<string, string | undefined>>(env: E, isElectron: boolean = NODE_IS_ELECTRON): E {
  const out: Record<string, string | undefined> = { ...env };
  if (isElectron) out.ELECTRON_RUN_AS_NODE = "1";
  else delete out.ELECTRON_RUN_AS_NODE;
  return out as E;
}
/**
 * Whether the Node at `nodePath` is Electron: this process's own Node is what `NODE_IS_ELECTRON`
 * says; another path (an override of the toolchain's) is taken for Electron, the safe side, since
 * ELECTRON_RUN_AS_NODE is harmless to a standalone Node.
 */
export function nodePathIsElectron(nodePath: string, isElectron: boolean = NODE_IS_ELECTRON, execPath: string = process.execPath): boolean {
  return nodePath === execPath ? isElectron : true;
}
/**
 * What goes into the extra environment of a child running the Node at `nodePath`, merged over the
 * person's (person.spawn / person.execFile): ELECTRON_RUN_AS_NODE "1" when that Node is Electron,
 * otherwise `undefined`, which hides one inherited from the person's environment (child_process
 * leaves out names whose value is `undefined`).
 */
export function nodePathRuntimeEnv(
  nodePath: string,
  isElectron: boolean = NODE_IS_ELECTRON,
  execPath: string = process.execPath,
): { ELECTRON_RUN_AS_NODE: "1" | undefined } {
  return { ELECTRON_RUN_AS_NODE: nodePathIsElectron(nodePath, isElectron, execPath) ? "1" : undefined };
}
/** The same as `NAME=value` words, for `/usr/bin/env -i …` or a shell's command line. */
export function nodeRuntimeAssignments(isElectron: boolean = NODE_IS_ELECTRON): string[] {
  return Object.entries(nodeRuntimeEnv(isElectron)).map(([name, value]) => `${name}=${value}`);
}
/** What goes before this Node on a shell's command line: `ELECTRON_RUN_AS_NODE=1 ` under Electron, nothing under Node. */
export function nodeShellPrefix(isElectron: boolean = NODE_IS_ELECTRON): string {
  return nodeRuntimeAssignments(isElectron).map((word) => `${word} `).join("");
}
/** A system tool by its absolute path (bare names, found on a PATH, only off macOS). */
const system = (paths: string[], bare: string[] = []) => [...paths, ...(process.platform === "darwin" ? [] : bare)];

/** macOS's Screen Sharing app on the sealed system volume (packages/connect/src/code-identity.ts `SCREEN_VIEWER_APP`; a test holds them equal). */
export const SCREEN_VIEWER_APP = "/System/Applications/Utilities/Screen Sharing.app";
/** The environment macOS's own tools are asked in by Connect's code identity, and nothing else (code-identity.ts runs them in it). */
export const CODE_IDENTITY_ENV: Readonly<Record<string, string>> = Object.freeze({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C" });
/** The environment pmset is asked this Mac's kind in, and nothing else. */
export const MACHINE_KIND_ENV: Readonly<Record<string, string>> = Object.freeze({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C" });
/** The environment Screen Sharing is opened in, and nothing else. */
export const SCREEN_APP_ENV: Readonly<Record<string, string>> = Object.freeze({ PATH: "/usr/bin:/bin" });
/**
 * The environment of «Schermo»'s viewing, an allow-list of one: ELECTRON_RUN_AS_NODE, so that the
 * helper's own executable runs as Node and never as the app. Nothing else, each thing it uses being
 * given otherwise: its pairing by descriptor with its file's path as an argument (whose folder names
 * its identity), its words on its stderr, its tools (nettop, codesign) started with their own
 * environment («code identity»); its code (packages/connect/src/main.ts `screen`, viewer.ts,
 * screen.ts, code-identity.ts, identity.ts) reads no variable, and no proxy or certificate setting is
 * honoured there. None of the helper's environment, and so none of the person's, reaches it.
 */
export const SCREEN_VIEWING_ENV: Readonly<Record<string, string>> = Object.freeze({ ELECTRON_RUN_AS_NODE: "1" });

/**
 * The environments made here for the reasons that have one fixed: for each start a fresh copy of the
 * map without a prototype, so that the child gets exactly these names (Node also passes a given
 * object's inherited enumerable names). A call gives none of its own: one that does is refused.
 */
/** The environment of the system's route (the direct road's gateways): the system's tools alone, its words in C. */
export const ROUTE_ENV: Readonly<Record<string, string>> = Object.freeze({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", LC_ALL: "C" });
const ENVIRONMENTS: Record<string, Readonly<Record<string, string>>> = {
  "screen viewing": SCREEN_VIEWING_ENV,
  "screen app": SCREEN_APP_ENV,
  "code identity": CODE_IDENTITY_ENV,
  "machine kind": MACHINE_KIND_ENV,
  "system route": ROUTE_ENV,
  "computer flock": ROUTE_ENV,
};
const fresh = (fixed: Readonly<Record<string, string>>): Record<string, string> => Object.assign(Object.create(null) as Record<string, string>, fixed);

/**
 * This installation's Connect module, resolved by its own code from where that code runs: the
 * helper is `<dist>/desktop/main.cjs` (a CommonJS bundle, `__dirname` its folder), its Connect module
 * `<dist>/connect/connect.mjs` (scripts/build.mjs writes both, a bundle carries both). Never a path a
 * caller, a page or the environment gives; none where this code is not the built helper's.
 */
export function connectModule(): string | undefined {
  if (typeof __dirname !== "string" || !__dirname.startsWith("/") || !__dirname.endsWith("/desktop") || __dirname.split("/").includes("..")) return undefined;
  return `${__dirname.slice(0, -"/desktop".length)}/connect/connect.mjs`;
}

const same = (args: readonly unknown[], expected: readonly unknown[]) => args.length === expected.length && args.every((arg, i) => arg === expected[i]);
const PID = /^\+[1-9]\d{0,9}$/;
/** A file asked about by its absolute path, never through `..` (codesign only reads it: `-d`, `--verify`). */
const FILE_PATH = (arg: unknown) => typeof arg === "string" && arg.startsWith("/") && !arg.split("/").includes("..");

/**
 * The exact invocations of the reasons that bind them (`invocation` in the table): what they must be
 * given, or why not. Each binds the arguments, and the environment or the descriptors that matter.
 */
const INVOCATIONS: Record<string, (file: string, args: readonly unknown[], options: Record<string, unknown> | undefined) => string | undefined> = {
  "computer flock": (_file, args, options) => {
    const stdio = options?.stdio;
    return (args[0] === "-s" || args[0] === "-x") && same(args.slice(1), ["-n", "-E", "42", "3"]) &&
      Array.isArray(stdio) && stdio.length === 4 && same(stdio.slice(0, 3), ["ignore", "ignore", "pipe"]) && Number.isInteger(stdio[3]) && stdio[3] >= 0
      ? undefined : "flock requires one inherited descriptor and a nonblocking shared or exclusive lock";
  },
  // The direct road (packages/connect/src/direct-address.ts): the default gateway of each family, and
  // the interface the route to one numeric address leaves by; read only (`get`), never a change.
  "system route": (file, args) => {
    const [n, get, family, target] = args;
    const numeric = (value: unknown, v6: boolean) => typeof value === "string" && (v6 ? /^[0-9a-f:]{2,39}$/.test(value) && value.includes(":") : /^\d{1,3}(\.\d{1,3}){3}$/.test(value));
    if (file === "/sbin/ip") {
      if (args[0] === "-j" && (args[1] === "-4" || args[1] === "-6") && args[2] === "route" && args.length === 5 &&
        ((args[3] === "show" && args[4] === "default") || (args[3] === "get" && numeric(args[4], args[1] === "-6")))) return undefined;
      return "ip may only read the default routes or look up a numeric address";
    }
    if (n !== "-n" || get !== "get") return "route is asked only `-n get` of the default route or of one numeric address";
    if (args.length === 3 && (family === "default" || numeric(family, false))) return undefined;
    if (args.length === 4 && family === "-inet6" && (target === "default" || numeric(target, true))) return undefined;
    return "route is asked only `-n get` of the default route or of one numeric address";
  },
  // «Schermo»: THIS installation's Connect module (`connectModule`), `screen --computer <pairing>
  // --computer-fd 3 --until-stdin-ends`, the pairing handed as descriptor 3 and nothing beyond it;
  // this Electron as Node by its environment (SCREEN_VIEWING_ENV, made here).
  "screen viewing": (_file, args, options) => {
    const module = connectModule();
    const [entry, verb, flag, computer, fdFlag, fd, until] = args;
    if (!module || entry !== module) return `it runs this installation's own Connect bundle (${module ?? "none: this code is not the built helper's"}), never another, whatever its name`;
    if (args.length !== 7 || verb !== "screen" || flag !== "--computer" || fdFlag !== "--computer-fd" || fd !== "3" || until !== "--until-stdin-ends")
      return "its arguments are exactly `screen --computer <pairing> --computer-fd 3 --until-stdin-ends`";
    if (typeof computer !== "string" || !computer.startsWith("/") || !/\/connect\/computers\/[A-Za-z0-9_-]{43}\.json$/.test(computer)) return "the pairing it reads is a paired Computer's file, by its absolute path";
    const stdio = options?.stdio;
    if (!Array.isArray(stdio) || stdio.length !== 4 || typeof stdio[3] !== "number") return "the pairing is handed as descriptor 3, and no other beyond stdio";
    return undefined;
  },
  // Windows (packages/shared/src/windows-tools.ts): taskkill ends one process by its number, with its
  // tree (`/T`), forced or not (`/F`); nothing else of it is asked.
  "system tree": (_file, args) => windowsTreeInvocation(args),
  // Windows: icacls restricts one private file or folder, by its absolute path, to one user (the
  // inheritance removed, the user granted full control, inherited by what the folder holds).
  "system acl": (_file, args) => windowsAclInvocation(args),
  // macOS's Screen Sharing app, by its path, on a loopback port of this Mac (its environment made here).
  "screen app": (_file, args) => {
    const [flag, app, address] = args;
    if (args.length !== 3 || flag !== "-a" || app !== SCREEN_VIEWER_APP || typeof address !== "string" || !/^vnc:\/\/127\.0\.0\.1:\d{4,5}$/.test(address)) return `its arguments are exactly \`-a ${SCREEN_VIEWER_APP} vnc://127.0.0.1:<port>\``;
    const port = Number(address.slice(address.lastIndexOf(":") + 1));
    if (port < 1024 || port > 65535) return "the port is one of this Mac's loopback, 1024 to 65535";
    return undefined;
  },
  // Connect's code identity: nettop's list of TCP sockets, and codesign's read-only questions (`-d`,
  // `--verify`, never a signing) about a running process (`+pid`) or a file by its absolute path (in
  // use, Apple's on the sealed system volume); in their fixed environment (made here).
  "code identity": (file, args) => {
    if (file === "/usr/bin/nettop") return same(args, ["-L", "1", "-m", "tcp", "-n", "-x", "-J", "state"]) ? undefined : "nettop is asked exactly `-L 1 -m tcp -n -x -J state`";
    const shapes = [
      args.length === 2 && args[0] === "--verify" && PID.test(String(args[1])),
      args.length === 3 && args[0] === "-d" && args[1] === "-vvv" && (PID.test(String(args[2])) || FILE_PATH(args[2])),
      args.length === 5 && same(args.slice(0, 3), ["--verify", "--strict", "-R"]) && /^=anchor apple and identifier "[A-Za-z0-9.-]+"$/.test(String(args[3])) && FILE_PATH(args[4]),
      args.length === 5 && same(args.slice(0, 3), ["-d", "-vvv", "--arch"]) && /^[a-z0-9_]{1,16}$/.test(String(args[3])) && FILE_PATH(args[4]),
    ];
    return shapes.some(Boolean) ? undefined : "codesign is asked only what a process or a file is signed as (-d, --verify), never anything else";
  },
  // This Mac's kind, once at the core's start (packages/core/src/machine.ts): pmset's battery list,
  // nothing else, in its fixed environment (made here).
  "machine kind": (_file, args) => (same(args, ["-g", "batt"]) ? undefined : "pmset is asked exactly `-g batt`"),
};

/** The one shape of taskkill's call (windows-tools.ts `windowsTreeArgs`): `/PID <pid> /T`, forced or not (`/F`). */
export function windowsTreeInvocation(args: readonly unknown[]): string | undefined {
  return args.length >= 3 && args.length <= 4 && args[0] === "/PID" && typeof args[1] === "string" && /^[1-9]\d{0,9}$/.test(args[1]) && args[2] === "/T" && (args.length === 3 || args[3] === "/F")
    ? undefined : "taskkill is asked exactly `/PID <pid> /T` or `/PID <pid> /T /F`";
}

/**
 * The one shape of icacls' call (windows-tools.ts `windowsAclArgs`): `<absolute path> /inheritance:r
 * /grant:r <user>:F` for a file, `<user>:(OI)(CI)F` for a folder; a path without `..`, a user name
 * without what icacls would read as more (`:`, `*`, `?`, quotes, angle brackets, a pipe).
 */
export function windowsAclInvocation(args: readonly unknown[]): string | undefined {
  const [path, inheritance, grant, rule] = args;
  const absolute = typeof path === "string" && /^[A-Za-z]:\\/.test(path) && !path.split(/[\\/]/).includes("..");
  const user = typeof rule === "string" ? /^([^:*?"<>|\r\n]{1,256}):(F|\(OI\)\(CI\)F)$/.exec(rule) : null;
  return args.length === 4 && absolute && inheritance === "/inheritance:r" && grant === "/grant:r" && user
    ? undefined : "icacls is asked exactly `<absolute path> /inheritance:r /grant:r <user>:F` (a folder: `<user>:(OI)(CI)F`)";
}

/**
 * What PowerShell is asked as "system ps" (Windows only: windows-tools.ts `WINDOWS_PS_SCRIPTS`):
 * one of the fixed read-only scripts, without its profile, never anything else.
 */
export function windowsPsInvocation(file: string, args: readonly unknown[], powershell: string = windowsTools("win32").ps.at(-1)!): string | undefined {
  if (file !== powershell) return undefined;
  const [noProfile, nonInteractive, command, script] = args;
  return args.length === 4 && noProfile === "-NoProfile" && nonInteractive === "-NonInteractive" && command === "-EncodedCommand" && typeof script === "string" && Object.values(WINDOWS_PS_SCRIPTS).includes(script)
    ? undefined : "PowerShell is asked only one of Cadrega's fixed read-only scripts (windows-tools.ts), without its profile";
}
if (process.platform === "win32") INVOCATIONS["system ps"] = (file, args) => windowsPsInvocation(file, args);

/**
 * Cadrega's own processes and workers: each kind with why it is Cadrega's and not the person's, the
 * ways it starts (`ways`) and the only executables it may run (`runs`, exactly; a fork runs this
 * Node). Nothing wrapped (`/usr/bin/env`, a shell) runs under any reason.
 */
export const OWN: Record<string, { why: string; ways: readonly Way[]; runs: readonly string[] }> = {
  "connect host": { why: "Connect's host beside the core: Cadrega's own Node, with the core's own environment", ways: ["spawn"], runs: [NODE] },
  "connect link": { why: "Connect's link beside the core (the road between two cores, delivery 4): Cadrega's own Node, with the core's own environment", ways: ["spawn"], runs: [NODE] },
  "resident keeper": { why: "the long-lived core's keeper: Cadrega's own Node", ways: ["spawn"], runs: [NODE] },
  "system ps": { why: "the system's ps and lsof (on Windows netstat and PowerShell's CIM), reading Cadrega's own and the terminals' processes", ways: ["execFile", "execFileSync"], runs: [...system(["/bin/ps", "/usr/sbin/lsof"], ["ps", "lsof"]), ...windowsTools().ps] },
  "system tree": { why: "Windows' taskkill, ending a process Cadrega started with its tree (none off Windows)", ways: ["execFile"], runs: windowsTools().tree },
  "system acl": { why: "Windows' icacls, restricting a private file or folder of Cadrega's to this user (none off Windows)", ways: ["execFile"], runs: windowsTools().acl },
  "computer flock": { why: "the kernel lock on Connect’s verified descriptor", ways: ["spawnSync"], runs: process.platform === "linux" ? ["/usr/bin/flock"] : [] },
  "system copy": { why: "the system's cp and lsof, on Cadrega's own database", ways: ["execFileSync", "spawnSync"], runs: system(["/bin/cp", "/usr/sbin/lsof"], ["cp", "lsof", "/usr/bin/lsof"]) },
  "system images": { why: "the system's image converter (sips), on attachments and generated images", ways: ["execFile"], runs: ["/usr/bin/sips"] },
  "system keychain": { why: "the system's Keychain tool (security), reading a provider's sign-in for the core", ways: ["execFile"], runs: ["/usr/bin/security"] },
  "system scheduler": { why: "the system's taskpolicy, on Cadrega's own worker", ways: ["execFile"], runs: ["/usr/sbin/taskpolicy"] },
  "semantic worker": { why: "the semantic workers: Cadrega's own Node, their environment ownChildEnvironment's", ways: ["fork"], runs: [] },
  "worker thread": { why: "a worker thread of the core: the core's own environment; one that starts the person's programs is handed the person's environment as data", ways: ["worker"], runs: [] },
  "smoke": { why: "a smoke run of the core, from its own build: Cadrega's own", ways: ["fork"], runs: [] },
  "screen viewing": { why: "«Schermo»'s viewing of a paired Computer: Cadrega's own Node (this Electron as Node) running its own Connect bundle, the pairing by descriptor", ways: ["spawn"], runs: [NODE] },
  "screen app": { why: "macOS's own Screen Sharing app, opened by its path on the viewing's loopback port", ways: ["execFile"], runs: ["/usr/bin/open"] },
  "code identity": { why: "macOS's nettop and codesign, asked who holds a loopback socket and whether it is Apple's code", ways: ["execFile"], runs: ["/usr/bin/nettop", "/usr/bin/codesign"] },
  "machine kind": { why: "macOS's pmset, asked once at the core's start whether this Mac has an internal battery: its kind, laptop or desktop", ways: ["execFile"], runs: ["/usr/bin/pmset"] },
  "system route": { why: "the system's route, asked the default gateways, which the direct road never dials", ways: ["execFile"], runs: process.platform === "linux" ? ["/sbin/ip"] : ["/sbin/route"] },
};
export type OwnReason = "connect host" | "connect link" | "resident keeper" | "system ps" | "system tree" | "system acl" | "system copy" | "system images" | "system keychain" | "system scheduler" | "semantic worker" | "worker thread" | "smoke" | "screen viewing" | "screen app" | "code identity" | "machine kind" | "system route" | "computer flock";

/** The person's tools: started only through `person`, never as Cadrega's own. */
const PERSONS = /^(git|gh|curl|codex|claude|grok|muse|agy|antigravity|opencode|vibe-acp|npx|uvx)$/;

type Env = NodeJS.ProcessEnv;
type ExecFileCallback = (error: childProcess.ExecFileException | null, stdout: string, stderr: string) => void;
type PtyModule = { spawn(file: string, args: string[] | string, options: { env?: Record<string, string>; [key: string]: unknown }): unknown };

/** A program run on the person's behalf: its environment is theirs, with what the call adds (`options.env`). */
export const person = {
  /** Their environment, for a dependency that starts the process itself (the Claude Agent SDK). A call,
   *  not the function itself, so that this module's policy (from `type Way` on) evaluates alone. */
  env: ((...args: Parameters<typeof personEnv>) => personEnv(...args)) as typeof personEnv,
  // Typed as child_process's own, so a call reads as it always did; every call gives args and options.
  spawn: ((command: string, args: readonly string[] = [], options: childProcess.SpawnOptions = {}) =>
    childProcess.spawn(command, args, { ...options, env: personEnv(options.env) })) as unknown as typeof childProcess.spawn,
  execFile: ((file: string, args: readonly string[] = [], options: childProcess.ExecFileOptions = {}, callback?: ExecFileCallback) =>
    childProcess.execFile(file, args, { encoding: "utf8", ...options, env: personEnv(options.env) }, callback as never)) as unknown as typeof childProcess.execFile,
  /** A terminal, through node-pty (which the terminal service loads and hands here): without what `leave` names of the person's. */
  pty<P extends PtyModule>(pty: P, file: string, args: string[] | string, options: { env?: Env; [key: string]: unknown }, leave?: (name: string) => boolean): ReturnType<P["spawn"]> {
    return pty.spawn(file, args, { ...options, env: personEnv(options.env, leave) as Record<string, string> }) as ReturnType<P["spawn"]>;
  },
};
// As util.promisify(child_process.execFile) gives: { stdout, stderr }.
Object.assign(person.execFile, {
  [promisify.custom]: (file: string, args: readonly string[], options: childProcess.ExecFileOptions = {}) =>
    promisify(childProcess.execFile)(file, args, { encoding: "utf8", ...options, env: personEnv(options.env) }),
});

/** One of Cadrega's own, for `reason` (the table): only its ways, only its executables; the person's tools are refused here. */
export function own(reason: OwnReason) {
  const rule = OWN[reason]!;
  const allowed = (way: Way) => {
    if (!rule.ways.includes(way)) throw new Error(`${way} is not how ${reason} starts (${rule.ways.join(", ")})`);
  };
  /**
   * What would change what is executed, refused in every way (Sol's eighth reading): `shell` (any
   * value but false: the program would run through a shell), `argv0` (the program told another
   * name), `execArgv` (options this Node would run with: code it would load), an `execPath` other
   * than this Node; and, in `guard`, an executable that is not one of the reason's absolute paths
   * (a PATH-relative name is looked for where the environment says).
   */
  const refuse = (rest: unknown[]) => {
    const options = rest.find((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r));
    if (!options) return;
    if (options.shell !== undefined && options.shell !== false) throw new Error(`a shell is refused for ${reason}: its program runs by itself, never through one (shell: ${String(options.shell)})`);
    if (options.argv0 !== undefined) throw new Error(`argv0 is refused for ${reason}: its program is never told another name`);
    if (options.execArgv !== undefined) throw new Error(`execArgv is refused for ${reason}: this Node runs with no options of the call's`);
    if (options.execPath !== undefined && options.execPath !== NODE) throw new Error(`${String(options.execPath)} is not this Node: ${reason} runs this Node only`);
  };
  const guard = (command: string, way: Way, rest: unknown[]) => {
    allowed(way);
    if (PERSONS.test(basename(command))) throw new Error(`${command} is the person's: it starts through person, never as Cadrega's own (${reason})`);
    if (process.platform === "darwin" && !command.startsWith("/")) throw new Error(`${command} is not an absolute path: ${reason} runs its programs by their paths, never by a PATH`);
    if (!rule.runs.includes(command)) throw new Error(`${command} is not allowed for ${reason}: it runs ${rule.runs.join(", ") || "no program"}`);
    refuse(rest);
    // A reason bound to its exact invocation (INVOCATIONS): its arguments, and its environment or
    // descriptors, as the table says, or nothing starts.
    const invocation = INVOCATIONS[reason];
    const options = rest.find((r): r is Record<string, unknown> => !!r && typeof r === "object" && !Array.isArray(r));
    if (invocation) {
      const args = Array.isArray(rest[0]) ? (rest[0] as unknown[]) : undefined;
      const wrong = args ? invocation(command, args, options) : "its arguments are given as a list";
      if (wrong) throw new Error(`${command} is not how ${reason} is invoked: ${wrong}`);
    }
    // A reason with its environment fixed (ENVIRONMENTS) takes none from the call, not even an equal
    // one: the environment is made here, fresh, for each start.
    if (ENVIRONMENTS[reason] && options && "env" in options)
      throw new Error(`${command} is not how ${reason} is invoked: its environment is this module's own (${Object.keys(ENVIRONMENTS[reason]!).join(", ")}), a call gives none`);
  };
  /** The call's arguments with the reason's fixed environment, made fresh, in its options (added when it gave none). */
  const placed = (rest: unknown[]): unknown[] => {
    const fixed = ENVIRONMENTS[reason];
    if (!fixed) return rest;
    const at = rest.findIndex((r) => !!r && typeof r === "object" && !Array.isArray(r));
    if (at >= 0) return rest.map((r, i) => (i === at ? { ...(r as object), env: fresh(fixed) } : r));
    const after = Array.isArray(rest[0]) ? 1 : 0;
    return [...rest.slice(0, after), { env: fresh(fixed) }, ...rest.slice(after)];
  };
  const execFile = ((file: string, ...rest: unknown[]) => {
    guard(file, "execFile", rest);
    return (childProcess.execFile as (...a: unknown[]) => childProcess.ChildProcess)(file, ...placed(rest));
  }) as typeof childProcess.execFile;
  Object.assign(execFile, {
    [promisify.custom]: (file: string, ...rest: unknown[]) => {
      guard(file, "execFile", rest);
      return (promisify(childProcess.execFile) as (...a: unknown[]) => Promise<{ stdout: string; stderr: string }>)(file, ...placed(rest));
    },
  });
  return {
    spawn: ((command: string, ...rest: unknown[]) => {
      guard(command, "spawn", rest);
      // check-core.cjs admits only the exact host/link argv and supplies its own preload.
      if ((reason === "connect host" || reason === "connect link") && process.env.CADREGA_CHECK_CORE !== "1" && Array.isArray(rest[0]))
        rest[0] = [SEMI_SPACE, ...rest[0]];
      return (childProcess.spawn as (...a: unknown[]) => childProcess.ChildProcess)(command, ...placed(rest));
    }) as typeof childProcess.spawn,
    spawnSync: ((command: string, ...rest: unknown[]) => {
      guard(command, "spawnSync", rest);
      return (childProcess.spawnSync as (...a: unknown[]) => unknown)(command, ...placed(rest));
    }) as typeof childProcess.spawnSync,
    execFile,
    execFileSync: ((file: string, ...rest: unknown[]) => {
      guard(file, "execFileSync", rest);
      return (childProcess.execFileSync as (...a: unknown[]) => unknown)(file, ...placed(rest));
    }) as typeof childProcess.execFileSync,
    // A module of Cadrega's own, run by this very Node: never another executable.
    fork: ((module: string, ...rest: unknown[]) => {
      allowed("fork");
      refuse(rest);
      if (reason === "smoke") {
        const at = Array.isArray(rest[0]) ? 1 : 0;
        rest[at] = { ...(rest[at] as childProcess.ForkOptions), execArgv: [...process.execArgv, SEMI_SPACE] };
      }
      return (childProcess.fork as (...a: unknown[]) => childProcess.ChildProcess)(module, ...rest);
    }) as typeof childProcess.fork,
    worker: (path: string | URL, options?: WorkerOptions) => {
      allowed("worker");
      return new Worker(path, options);
    },
  };
}

/**
 * «Schermo»'s viewing (apps/desktop/powers.ts `startScreenViewer`), by its one door: this Node (the
 * helper's Electron, as Node) on this installation's Connect module (`connectModule`), exactly
 * `screen --computer <pairing> --computer-fd 3 --until-stdin-ends`, the pairing's descriptor as 3,
 * its words to `words` (a descriptor, or nothing), its environment SCREEN_VIEWING_ENV. The caller
 * gives the pairing's file and descriptor and where the words go; the module, the arguments and the
 * environment are this module's.
 */
export function screenViewing(pairing: string, descriptor: number, words: number | "ignore"): childProcess.ChildProcess {
  return own("screen viewing").spawn(NODE, [connectModule() ?? "", "screen", "--computer", pairing, "--computer-fd", "3", "--until-stdin-ends"], { stdio: ["pipe", "pipe", words, descriptor] });
}
