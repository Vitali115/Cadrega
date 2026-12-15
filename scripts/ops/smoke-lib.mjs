// What scripts/ops' smokes share: arguments, a private folder, processes left behind, ending them.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const windows = process.platform === "win32";

/** `--key value` and bare `--flag` (also `--no-x`), nothing positional. */
export function parseArgs(argv, fail) {
  const parsed = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) fail(`unexpected argument ${arg}`);
    const key = arg.slice(2);
    if (key.startsWith("no-") || argv[i + 1] === undefined || argv[i + 1].startsWith("--")) parsed[key] = true;
    else parsed[key] = argv[++i];
  }
  return parsed;
}

/** One fresh folder, by its real path, with `data`, `home` and `tmp` in it, private to this user. */
export function privateFolder(prefix, parent = tmpdir()) {
  const base = realpathSync(mkdtempSync(join(parent, prefix)));
  const folders = { base, data: join(base, "data"), home: join(base, "home"), temp: join(base, "tmp") };
  for (const dir of [folders.data, folders.home, folders.temp]) mkdirSync(dir, { mode: 0o700 });
  if (!windows) for (const dir of Object.values(folders)) chmodSync(dir, 0o700);
  return folders;
}

/** Only what a process needs to run, every home and temporary folder pointing into the private one. */
export function isolatedEnvironment({ home, temp }) {
  if (!windows) {
    return {
      HOME: home, TMPDIR: temp, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C.UTF-8",
      XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share"), XDG_CACHE_HOME: join(home, ".cache"),
      ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
      ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
    };
  }
  const keep = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "PATH", "Path", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
  const env = Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), TEMP: temp, TMP: temp };
}

/**
 * Processes still alive that are the smoke's: on POSIX the members of `group` (a detached child's
 * process group) and any whose command line names one of `names`; on Windows any whose command
 * line or executable names one of them. Asked again for up to ten seconds, as processes end.
 */
export async function leftovers(group, names) {
  let left = [];
  for (let attempt = 0; attempt < 20; attempt++) {
    left = windows ? windowsProcessesNaming(names) : posixProcesses(group, names);
    if (left.length === 0) return [];
    await delay(500);
  }
  return left;
}

function posixProcesses(group, names) {
  let rows;
  try {
    rows = execFileSync("ps", ["-eo", "pid=,pgid=,args="], { encoding: "utf8" }).trim().split("\n");
  } catch (error) {
    return [`could not list processes: ${error.message}`];
  }
  return rows.filter((row) => {
    const [pid, pgid] = row.trim().split(/\s+/, 2).map(Number);
    if (pid === process.pid) return false;
    return (group && pgid === group) || names.some((name) => row.includes(name));
  }).map((row) => row.trim());
}

function windowsProcessesNaming(names) {
  const quoted = names.map((name) => `'${name.replace(/'/g, "''")}'`).join(",");
  const script = `$names = @(${quoted}); Get-CimInstance Win32_Process | Where-Object { $p = $_; $p.ProcessId -ne ${process.pid} -and $p.ProcessId -ne $PID -and ($names | Where-Object { ($p.CommandLine -and $p.CommandLine.Contains($_)) -or ($p.ExecutablePath -and $p.ExecutablePath -eq $_) }) } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`;
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean);
  } catch (error) {
    return [`could not list processes: ${error.message}`];
  }
}

/** Ends a process and its own: its POSIX process group, or its Windows tree. */
export function killTree(pid) {
  try {
    if (windows) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Ends what `leftovers` found, by the pid each line begins with. */
export function killAll(lines) {
  for (const line of lines) {
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    try {
      if (windows) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

export async function removeFolder(path) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch {
      // Windows keeps a file busy for a moment after its process ends.
      await delay(500);
    }
  }
  console.error(`warning: could not remove ${path}`);
}

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function seconds(since) {
  return `${((Date.now() - since) / 1000).toFixed(1)} s`;
}
