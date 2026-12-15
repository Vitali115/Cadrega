import { posix, win32 } from "node:path";

/**
 * What «Apri con» offers for a chat's folder (main.ts), by platform: the file manager first (the
 * `finder` id, whatever it is called there: powers.ts `openPath`), then the editors and terminals.
 * macOS: the apps of the usual application folders, opened with `open -a` (as it always was).
 * Windows and Linux: programs found where their installers put them or on PATH, given the folder
 * as an argument, or started in it (`cwd`), never through a shell: nothing of a folder's name is
 * ever read as a command. Each is a decision; powers.ts looks for them and starts them.
 */
export type OpenerPlatform = "darwin" | "win32" | "linux";

export interface Opener {
  id: string;
  name: string;
  /** macOS: the app's name in the application folders (`open -a`). */
  app?: string;
  /** A terminal: given a file, it opens in the file's folder. */
  terminal?: boolean;
  /** Windows and Linux: the program's file names, looked for in `places` then on PATH. */
  programs?: string[];
  /** Windows: folders an installer puts the program in (relative to LOCALAPPDATA, ProgramFiles…: `programPlaces`). */
  places?: Array<{ base: "LOCALAPPDATA" | "ProgramFiles" | "ProgramFiles(x86)"; path: string }>;
  /** How the folder is given: as the last argument (`argument`), after a switch (`switch`), or as the working folder only (`cwd`). */
  given?: { as: "argument" } | { as: "switch"; switch: string; joined?: boolean } | { as: "cwd"; args?: string[] };
}

const MAC: Opener[] = [
  { id: "vscode", name: "VS Code", app: "Visual Studio Code" },
  { id: "cursor", name: "Cursor", app: "Cursor" },
  { id: "windsurf", name: "Windsurf", app: "Windsurf" },
  { id: "zed", name: "Zed", app: "Zed" },
  { id: "xcode", name: "Xcode", app: "Xcode" },
  { id: "terminal", name: "Terminale", app: "Terminal", terminal: true },
  { id: "iterm", name: "iTerm", app: "iTerm", terminal: true },
  { id: "ghostty", name: "Ghostty", app: "Ghostty", terminal: true },
];

const WINDOWS: Opener[] = [
  {
    id: "vscode", name: "VS Code", programs: ["Code.exe"], given: { as: "argument" },
    places: [
      { base: "LOCALAPPDATA", path: "Programs\\Microsoft VS Code" },
      { base: "ProgramFiles", path: "Microsoft VS Code" },
    ],
  },
  { id: "cursor", name: "Cursor", programs: ["Cursor.exe"], given: { as: "argument" }, places: [{ base: "LOCALAPPDATA", path: "Programs\\cursor" }] },
  { id: "windsurf", name: "Windsurf", programs: ["Windsurf.exe"], given: { as: "argument" }, places: [{ base: "LOCALAPPDATA", path: "Programs\\Windsurf" }] },
  { id: "zed", name: "Zed", programs: ["Zed.exe"], given: { as: "argument" }, places: [{ base: "LOCALAPPDATA", path: "Programs\\Zed" }] },
  // Windows Terminal reads `;` in its own command line as a new tab: the folder is never in it, it is the working folder (`-d .`).
  { id: "wt", name: "Windows Terminal", terminal: true, programs: ["wt.exe"], given: { as: "cwd", args: ["-d", "."] }, places: [{ base: "LOCALAPPDATA", path: "Microsoft\\WindowsApps" }] },
  // A console program started detached gets a console window of its own, in its working folder.
  { id: "pwsh", name: "PowerShell 7", terminal: true, programs: ["pwsh.exe"], given: { as: "cwd", args: ["-NoExit"] }, places: [{ base: "ProgramFiles", path: "PowerShell\\7" }] },
  { id: "powershell", name: "Windows PowerShell", terminal: true, programs: ["powershell.exe"], given: { as: "cwd", args: ["-NoExit"] } },
];

const LINUX: Opener[] = [
  { id: "vscode", name: "VS Code", programs: ["code"], given: { as: "argument" } },
  { id: "cursor", name: "Cursor", programs: ["cursor"], given: { as: "argument" } },
  { id: "windsurf", name: "Windsurf", programs: ["windsurf"], given: { as: "argument" } },
  { id: "zed", name: "Zed", programs: ["zed", "zeditor"], given: { as: "argument" } },
  { id: "ghostty", name: "Ghostty", terminal: true, programs: ["ghostty"], given: { as: "switch", switch: "--working-directory", joined: true } },
  { id: "kitty", name: "kitty", terminal: true, programs: ["kitty"], given: { as: "switch", switch: "--directory" } },
  { id: "alacritty", name: "Alacritty", terminal: true, programs: ["alacritty"], given: { as: "switch", switch: "--working-directory" } },
  { id: "gnome-terminal", name: "GNOME Terminal", terminal: true, programs: ["gnome-terminal"], given: { as: "switch", switch: "--working-directory", joined: true } },
  { id: "konsole", name: "Konsole", terminal: true, programs: ["konsole"], given: { as: "switch", switch: "--workdir" } },
  { id: "x-terminal-emulator", name: "Terminale", terminal: true, programs: ["x-terminal-emulator"], given: { as: "cwd" } },
];

/** The platform «Apri con» knows (anything else is offered as Linux is: programs on PATH). */
export function openerPlatform(platform: NodeJS.Platform): OpenerPlatform {
  return platform === "darwin" || platform === "win32" ? platform : "linux";
}

/** The openers «Apri con» offers on a platform, after the file manager. */
export function openersFor(platform: NodeJS.Platform): readonly Opener[] {
  const which = openerPlatform(platform);
  return which === "darwin" ? MAC : which === "win32" ? WINDOWS : LINUX;
}

/** The file manager's name on a platform (the `finder` opener). */
export function fileManagerName(platform: NodeJS.Platform) {
  const which = openerPlatform(platform);
  return which === "darwin" ? "Finder" : which === "win32" ? "Esplora file" : "File";
}

/** Whether an opener is a terminal (which opens in a file's folder, never runs it). */
export const isTerminal = (opener: Opener) => opener.terminal === true;

/**
 * The files where an opener's program may be, in order: its installers' folders (Windows), then
 * each folder of PATH. Paths only; powers.ts looks at them. On Windows only `.exe` names are ever
 * listed: a `.cmd` shim would need a shell to start.
 */
export function programCandidates(opener: Opener, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const which = openerPlatform(platform);
  if (which === "darwin" || !opener.programs?.length) return [];
  const path = which === "win32" ? win32 : posix;
  const out: string[] = [];
  const add = (candidate: string) => {
    if (path.isAbsolute(candidate) && !out.includes(candidate)) out.push(candidate);
  };
  if (which === "win32")
    for (const place of opener.places ?? []) {
      const base = env[place.base];
      if (base) for (const program of opener.programs) add(path.join(base, place.path, program));
    }
  const search = (which === "win32" ? env.Path ?? env.PATH : env.PATH) ?? "";
  for (const folder of search.split(which === "win32" ? ";" : ":").map((f) => f.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean))
    for (const program of opener.programs) add(path.join(folder, program));
  return out;
}

/**
 * How an opener's program is started on a folder (or a file, for an editor): its arguments and
 * working folder. Never a shell; the target is one argument as it is, or only the working folder.
 */
export function launchPlan(opener: Opener, program: string, target: string, folder: string): { command: string; args: string[]; cwd: string } {
  const given = opener.given ?? { as: "argument" };
  if (given.as === "cwd") return { command: program, args: [...(given.args ?? [])], cwd: folder };
  if (given.as === "switch")
    return { command: program, args: given.joined ? [`${given.switch}=${folder}`] : [given.switch, folder], cwd: folder };
  return { command: program, args: [target], cwd: folder };
}
