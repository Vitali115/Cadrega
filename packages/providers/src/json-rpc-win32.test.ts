// Windows' start and end of a provider that is ended by its tree (a sign-in, a probe): its options
// and its teardown, read on any platform through the injected `platform` and `signalTree`.
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { JsonRpcProcess, providerSpawnOptions } from "./json-rpc";

describe("providerSpawnOptions", () => {
  it("macOS and Linux: a group of its own only when it is ended by its group, as always", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(providerSpawnOptions(true, platform)).toEqual({ detached: true });
      expect(providerSpawnOptions(false, platform)).toEqual({});
      expect(providerSpawnOptions(undefined, platform)).toEqual({});
    }
  });
  it("Windows: never detached (a console of its own), never a window shown", () => {
    expect(providerSpawnOptions(true, "win32")).toEqual({ windowsHide: true });
    expect(providerSpawnOptions(false, "win32")).toEqual({ windowsHide: true });
    expect(providerSpawnOptions(undefined, "win32")).toEqual({ windowsHide: true });
  });
});

/** A provider that refuses SIGTERM and stays until it is killed. */
const stubborn = ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"];
const env = { PATH: process.env.PATH };
const exited = (rpc: JsonRpcProcess) => rpc.child.exitCode !== null || rpc.child.signalCode !== null;

describe("a provider ended by its tree on Windows", () => {
  it("is ended by its tree (taskkill), given its own pid, never a negative one", async () => {
    const calls: Array<[number, NodeJS.Signals]> = [];
    const rpc = new JsonRpcProcess(process.execPath, stubborn, tmpdir(), env, "acp", {
      processGroup: true,
      platform: "win32",
      // As taskkill /T /F would: the tree ends at once.
      signalTree: (pid, signal) => {
        calls.push([pid, signal]);
        process.kill(pid, "SIGKILL");
      },
    });
    const pid = rpc.child.pid!;
    try {
      await rpc.dispose();
      expect(calls).toEqual([[pid, "SIGTERM"]]);
      expect(exited(rpc)).toBe(true);
    } finally {
      if (!exited(rpc)) rpc.child.kill("SIGKILL");
    }
  });

  it("ends the leader itself at the second step when the tree is still there", async () => {
    const calls: Array<[number, NodeJS.Signals]> = [];
    const rpc = new JsonRpcProcess(process.execPath, stubborn, tmpdir(), env, "acp", {
      processGroup: true,
      platform: "win32",
      // taskkill started and nothing ended (refused, or not there).
      signalTree: (pid, signal) => void calls.push([pid, signal]),
    });
    const pid = rpc.child.pid!;
    try {
      await rpc.dispose();
      expect(calls).toEqual([[pid, "SIGTERM"], [pid, "SIGKILL"]]);
      // Node's own kill (TerminateProcess on Windows) went to the leader.
      await new Promise<void>((resolve) => (exited(rpc) ? resolve() : rpc.child.once("exit", () => resolve())));
      expect(rpc.child.signalCode).toBe("SIGKILL");
    } finally {
      if (!exited(rpc)) rpc.child.kill("SIGKILL");
    }
  }, 10_000);

  it("macOS and Linux keep their group's end alone: no extra kill of the leader", async () => {
    const calls: Array<[number, NodeJS.Signals]> = [];
    const rpc = new JsonRpcProcess(process.execPath, stubborn, tmpdir(), env, "acp", {
      processGroup: true,
      platform: process.platform === "win32" ? "linux" : process.platform,
      signalTree: (pid, signal) => void calls.push([pid, signal]),
    });
    const pid = rpc.child.pid!;
    try {
      await rpc.dispose();
      expect(calls).toEqual([[pid, "SIGTERM"], [pid, "SIGKILL"]]);
      expect(exited(rpc)).toBe(false);
    } finally {
      rpc.child.kill("SIGKILL");
    }
  }, 10_000);
});
