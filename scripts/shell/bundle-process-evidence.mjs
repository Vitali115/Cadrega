import { join } from "node:path";
import { KEEPER } from "../../packages/core/src/keeper-program.ts";

export function psEnvironmentValue(text, name) {
  // macOS ps eww separates assignments with spaces. Their values can contain spaces.
  return text.match(new RegExp(`(?:^| )${name}=(.*?)(?= [A-Za-z_][A-Za-z0-9_]*=|$)`))?.[1];
}

export function armedHelper(log, shellPid, supervised) {
  // Paired-window records carry a UTC timestamp. The PID is the shell's socket peer.
  const receipt = new RegExp(`^(?:\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ )?shield pid ${shellPid}: shield\\.armed helper pid (\\d+)$`, "gm");
  const peer = Array.from(log.matchAll(receipt)).at(-1);
  return peer && supervised.find(({ pid, ppid }) => pid === Number(peer[1]) && ppid === shellPid);
}

export function packagedHeadlessProcesses(processes, { shellPid, shell, electron, coreEntry, data }) {
  const shellProcess = processes.find(({ pid, command, args }) =>
    pid === shellPid && command === shell && args === `${shell} --bundle-check`);
  const core = processes.find(({ ppid, command, args, runAsNode }) =>
    ppid === shellPid && command === electron && args === `${electron} --max-semi-space-size=8 ${coreEntry} --native-wallet` && runAsNode);
  // Darwin ps renders the line feeds in a multiline argv value as octal escapes.
  const program = KEEPER.replaceAll("\n", "\\012");
  const keeperArgs = `${electron} -e ${program} ${join(data, ".locks", "core.lock")} `;
  const keeper = core && processes.find(({ ppid, command, args, runAsNode }) =>
    ppid === core.pid && command === electron && args.startsWith(keeperArgs) &&
    /^\d+$/.test(args.slice(keeperArgs.length)) && runAsNode);
  const roles = new Map([[shellProcess?.pid, "shell"], [core?.pid, "Node core"], [keeper?.pid, "Node lock keeper"]]);
  return {
    core,
    onlyHeadless: !!(shellProcess && core && keeper && processes.length === 3),
    evidence: processes.map((row) => ({ ...row, role: roles.get(row.pid) ?? "unexpected" })),
  };
}

export function computerRefusal(args, code, stderr) {
  if (code !== 2) return;
  return stderr.match(args[0] === "--bundle-check"
    ? /^bundle-check: the executable is outside a bundle$/m
    : /^computer: .+; (?:nothing opens|this window does not open)$/m)?.[0];
}

export function packagedComputerLaunch(source) {
  const spawns = [...source.matchAll(/spawn\)\((\w+), \["--computer", (\w+)\]\)?/g)].length;
  const sites = source.split('["--computer",').length - 1;
  const fromEnv = /const shellExecutable = process\.env\.CADREGA_SHELL_EXE \|\| void 0;[^]{0,400}openWindow: \((\w+)\) => openComputerWindow\(actor\(\), shellExecutable, \1\)/.test(source);
  return { spawns, sites, fromEnv };
}
