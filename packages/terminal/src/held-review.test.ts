// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-processes.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JsonRpcProcess } from "../../providers/src/json-rpc";
import { drainHeld, endHeld, holdTree, keepFromEnding } from "./held";
import { reportLeftovers } from "./leftovers";
import type { ProcessIdentity } from "./processes";

const stubs = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), readFile: vi.fn() }));
vi.mock("../../shared/src/processes", () => ({
  own: () => ({ execFile: stubs.execFile }),
  person: { env: (env: NodeJS.ProcessEnv) => ({ ...env }), spawn: stubs.spawn },
}));
vi.mock("node:fs/promises", () => ({ readFile: stubs.readFile }));

const root = 1450123;
const wrapper = 1450124;
const child = 1450125;
const terminal = 1450126;
const owner = "a".repeat(32) + ":aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const time = "Thu Nov 26 05:00:00 2026";
function row(pid: number, ppid = 1, command = "node", started = time): ProcessIdentity {
  return {pid, ppid, command, started};
}
function table(rows: ProcessIdentity[]) {
  return rows.map(p => [p.pid, p.ppid, p.started, p.command].join(" ")).join("\n");
}
let rows: ProcessIdentity[];
let list: [Error | null, string, string];
let psError: Error | null;
let marks: string;
const socketRow = (pid: number) => "p" + pid + "\nn127.0.0.1:45678\n";

function cli(pid: number, code: number | null = null) {
  return Object.assign(new EventEmitter(), {
    pid, exitCode: code, signalCode: null,
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    kill: vi.fn(),
  });
}
function rpc(group = false) {
  return new JsonRpcProcess("unused", [], "/unused", {CADREGA_PROCESS_OWNER: owner}, "acp", {processGroup: group});
}
beforeEach(() => {
  vi.useFakeTimers();
  // Explicitly suppress ALL OS signals. Every process here is synthetic.
  vi.spyOn(process, "kill").mockReturnValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  rows = [];
  list = [null, "", ""];
  psError = null;
  marks = "";
  stubs.readFile.mockResolvedValue("CADREGA_PROCESS_OWNER=" + owner + "\0");
  stubs.execFile.mockImplementation((file, args, _options, callback) => {
    if (file.endsWith("lsof")) callback(...list);
    else if (args[0] === "eww") callback(null, marks, "");
    else callback(psError, table(rows), "");
  });
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  await drainHeld();
  keepFromEnding(() => []);
  vi.useRealTimers();
  vi.restoreAllMocks();
  stubs.execFile.mockClear();
});

it("never captures a PID reused before dispose on an already-exited process-group CLI", async () => {
  stubs.spawn.mockReturnValue(cli(root, 0));
  rows = [row(root, 8111, "unrelated"), row(child, root)];
  await rpc(true).dispose();
  await vi.runAllTimersAsync();
  expect(process.kill).not.toHaveBeenCalledWith(child, expect.anything());
});

it("never captures a replacement between the ordinary dispose exit check and ps completing", async () => {
  const proc = cli(root);
  stubs.spawn.mockReturnValue(proc);
  const channel = rpc();
  stubs.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
    proc.exitCode = 0;
    callback(null, table([row(root, process.pid, "other-core-child"), row(child, root)]), "");
    rows = [row(root, process.pid, "other-core-child"), row(child, root)];
  });
  await channel.dispose();
  await vi.runAllTimersAsync();
  expect(proc.kill).not.toHaveBeenCalled();
  expect(process.kill).not.toHaveBeenCalled();
});

it("does not signal an expired CLI's reused process group", async () => {
  stubs.spawn.mockReturnValue(cli(root, 3));
  await rpc(true).dispose();
  expect(process.kill).not.toHaveBeenCalled();
});

it("does not signal an in-group listener even in the initial group teardown", async () => {
  const proc = cli(root);
  stubs.spawn.mockReturnValue(proc);
  rows = [row(root, process.pid), row(child, root)];
  list = [null, socketRow(child), ""];
  const close = rpc(true).dispose();
  await vi.advanceTimersByTimeAsync(2000);
  await close;
  expect(process.kill).not.toHaveBeenCalledWith(-root, expect.anything());
});

it("fails closed when lsof exits 1 with no stdout and a diagnostic", async () => {
  rows = [row(child)];
  list = [Object.assign(new Error("lsof failed"), {code: 1}), "", "lsof: cannot read file table"];
  const ending = endHeld(rows, {graceMs: 2}).catch(() => []);
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalled();
});

it("fails closed on a successful but incomplete (unpaired PID field) listener listing", async () => {
  rows = [row(child)];
  list = [null, "p" + child + "\n", ""];
  const ending = endHeld(rows, {graceMs: 2}).catch(() => []);
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalled();
});

it("fails closed on ps or lsof timeout or maxBuffer error, even with stdout", async () => {
  rows = [row(child)];
  for (const code of [null, "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"]) {
    psError = Object.assign(new Error("ps incomplete"), {code});
    await expect(endHeld(rows)).rejects.toThrow("ps incomplete");
    psError = null;
    list = [Object.assign(new Error("lsof incomplete"), {code}), socketRow(child), ""];
    await expect(endHeld(rows)).rejects.toThrow("lsof incomplete");
  }
  expect(process.kill).not.toHaveBeenCalled();
});

it("checks TCP and managed-terminal exemptions again before KILL", async () => {
  rows = [row(child), row(wrapper, terminal), row(terminal, process.pid)];
  const ending = endHeld(rows.slice(0, 2), {graceMs: 20});
  await vi.advanceTimersByTimeAsync(1);
  expect(process.kill).toHaveBeenCalledWith(child, "SIGTERM");
  expect(process.kill).toHaveBeenCalledWith(wrapper, "SIGTERM");
  list = [null, socketRow(child), ""];
  keepFromEnding(() => [row(terminal, process.pid)]);
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalledWith(child, "SIGKILL");
  expect(process.kill).not.toHaveBeenCalledWith(wrapper, "SIGKILL");
});

it("does not mistake same-second PID reuse after reparenting for the original descendant", async () => {
  rows = [row(root, process.pid), row(child, root)];
  const release = await holdTree(root, undefined, {afterMs: 5, graceMs: 2});
  rows = [row(child, 1, "replacement-binary")];
  const ending = release();
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalled();
});

it("does not allow a core's parent to become a target through an unvalidated root", async () => {
  const parent = process.ppid;
  rows = [row(root, 1), row(parent, root, "shell"), row(process.pid, parent), row(child, process.pid)];
  const release = await holdTree(root, undefined, {afterMs: 1, graceMs: 2});
  const ending = release();
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalled();
});

it("filters zero, PID 1, negative, self, different start and known terminal subtree", async () => {
  rows = [row(0), row(1), row(-9), row(process.pid), row(child, terminal), row(terminal), row(wrapper)];
  keepFromEnding(() => [row(terminal)]);
  await endHeld([...rows.slice(0, 6), row(wrapper, 1, "node", "different second")]);
  expect(process.kill).not.toHaveBeenCalled();
});

it("bounds pending held cleanup even when exit is never reported", async () => {
  rows = [row(root, process.pid), row(child, root)];
  const release = await holdTree(root, undefined, {afterMs: 2, graceMs: 2});
  let notifyExit!: () => void;
  const ended = release(new Promise<void>(resolve => { notifyExit = resolve; }));
  const drained = vi.fn();
  const wait = drainHeld().then(drained);
  try {
    await vi.advanceTimersByTimeAsync(7000);
    expect(drained).toHaveBeenCalled();
  } finally {
    notifyExit();
    await vi.runAllTimersAsync();
    await ended;
    await wait;
  }
});

it("coalesces two dispose calls, and captures no child from another CLI with the same chat mark", async () => {
  const a = cli(root);
  const b = cli(terminal);
  const end = (proc: typeof a) => proc.kill.mockImplementation(() => {
    proc.exitCode = 0;
    proc.emit("exit", 0);
  });
  end(a);
  end(b);
  stubs.spawn.mockReturnValueOnce(a).mockReturnValueOnce(b);
  rows = [row(root, process.pid), row(terminal, process.pid), row(child, root), row(wrapper, terminal)];
  const first = rpc();
  const second = rpc();
  await Promise.all([first.dispose(), first.dispose()]);
  await vi.runAllTimersAsync();
  expect(a.kill).toHaveBeenCalledTimes(1);
  expect(b.kill).not.toHaveBeenCalled();
  expect(process.kill).toHaveBeenCalledWith(child, "SIGTERM");
  expect(process.kill).not.toHaveBeenCalledWith(wrapper, expect.anything());
  await second.dispose();
  await vi.runAllTimersAsync();
  expect(process.kill).toHaveBeenCalledWith(wrapper, "SIGTERM");
});

it("reports marked launchd branches at startup or by chat, without signals or raw environment in output", async () => {
  rows = [row(root, 1, "/some/node"), row(child, root, "/some/sleep")];
  marks = rows.map(p => p.pid + " " + p.command + " PRIVATE_TEST_ENV=private-value CADREGA_PROCESS_OWNER=" + owner).join("\n");
  const say = vi.fn();
  const namespace = owner.split(":")[0]!;
  const chat = owner.split(":")[1]!;
  expect(await reportLeftovers(namespace, "at start", {say})).toBe(2);
  expect(await reportLeftovers(namespace, "after self-exit", {conversationId: chat, say})).toBe(2);
  expect(await reportLeftovers(namespace, "at start", {busy: () => true, say})).toBe(0);
  expect(say.mock.calls.flat().join("\n")).toContain("pid " + child + ", sleep, left running");
  expect(say.mock.calls.flat().join("\n")).not.toContain("private-value");
  expect(process.kill).not.toHaveBeenCalled();
});

it("does not read the core's own process environment while reporting orphans", async () => {
  rows = [row(root, 1), row(process.pid, root), row(child, process.pid)];
  marks = rows.map(p => p.pid + " " + p.command + " CADREGA_PROCESS_OWNER=" + owner).join("\n");
  await reportLeftovers(owner.split(":")[0]!, "at start", {say: () => {}});
  const args = stubs.execFile.mock.calls.filter(([, commandArgs]) => commandArgs[0] === "eww");
  const pids = args.flatMap(([, commandArgs]) => commandArgs.at(-1).split(","));
  if (process.platform === "linux") {
    expect(stubs.readFile).not.toHaveBeenCalledWith("/proc/" + process.pid + "/environ", "utf8");
  } else {
    expect(pids).not.toContain(String(process.pid));
  }
});


it("bounds non-group dispose when the kill request produces no exit notification", async () => {
  const proc = cli(root);
  stubs.spawn.mockReturnValue(proc);
  rows = [row(root, process.pid), row(child, root)];
  const resolved = vi.fn();
  const closing = rpc().dispose().then(resolved);
  try {
    await vi.advanceTimersByTimeAsync(7000);
    expect(proc.kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    expect(resolved).toHaveBeenCalled();
  } finally {
    proc.exitCode = 0;
    proc.emit("exit", 0);
    await closing;
  }
});

it("simultaneously closing two CLI trees with the same chat mark preserves the other one's listener", async () => {
  const a = cli(root);
  const b = cli(terminal);
  const end = (proc: typeof a) => proc.kill.mockImplementation(() => {
    proc.exitCode = 0;
    proc.emit("exit", 0);
  });
  end(a);
  end(b);
  stubs.spawn.mockReturnValueOnce(a).mockReturnValueOnce(b);
  rows = [row(root, process.pid), row(terminal, process.pid), row(child, root), row(wrapper, terminal)];
  list = [null, socketRow(wrapper), ""];
  const first = rpc();
  const second = rpc();
  await Promise.all([first.dispose(), second.dispose()]);
  await vi.runAllTimersAsync();
  expect(a.kill).toHaveBeenCalledTimes(1);
  expect(b.kill).toHaveBeenCalledTimes(1);
  expect(process.kill).toHaveBeenCalledWith(child, "SIGTERM");
  expect(process.kill).not.toHaveBeenCalledWith(wrapper, expect.anything());
});

it("distinguishes a known terminal root lost in a partial ps response from a verified missing root", async () => {
  rows = [row(child, terminal), row(terminal, process.pid)];
  keepFromEnding(() => [rows[1]!]);
  // Only the scan that computes terminal exemptions is incomplete.
  stubs.execFile.mockImplementationOnce((_file, _args, _options, callback) =>
    callback(null, table(rows), ""));
  stubs.execFile.mockImplementationOnce((_file, _args, _options, callback) =>
    callback(null, table([rows[0]!]) + "\n" + terminal + " " + process.pid, ""));
  const ending = endHeld(rows, {graceMs: 2}).catch(() => []);
  await vi.runAllTimersAsync();
  await ending;
  expect(process.kill).not.toHaveBeenCalled();
});
