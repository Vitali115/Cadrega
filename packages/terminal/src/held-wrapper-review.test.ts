// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-listener-wrapper.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { createConnection } from "node:net";
import { expect, it, vi } from "vitest";
import { endHeld } from "./held";
import { listeners, processes } from "./processes";

const listener = `
  const server = require("node:net").createServer(socket => socket.end("live"));
  process.once("disconnect", () => process.exit(0));
  server.listen(0, "127.0.0.1", () => process.send({pid: process.pid, port: server.address().port}));
`;
const wrapper = `
  const child = require("node:child_process").spawn(process.execPath, ["-e", process.argv[1]], {
    stdio: ["ignore", "ignore", "ignore", "ipc"]
  });
  child.once("message", message => process.send(message));
  process.once("SIGTERM", () => child.kill("SIGTERM"));
  process.once("disconnect", () => child.kill("SIGTERM"));
  child.once("exit", () => process.exit(0));
`;

function reaches(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({host: "127.0.0.1", port});
    socket.setTimeout(500, () => socket.destroy());
    socket.once("data", () => { resolve(true); socket.destroy(); });
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
  });
}

it("keeps a TCP service alive when the recorded wrapper forwards TERM to the listening child", async () => {
  const proc: ChildProcess = spawn(process.execPath, ["-e", wrapper, listener], {stdio: ["ignore", "ignore", "ignore", "ipc"]});
  const closed = once(proc, "exit");
  const kill = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number) => {
    if (pid !== proc.pid) throw new Error("Unexpected signal outside the fixture: " + pid);
    return proc.kill(signal as NodeJS.Signals);
  }) as never);
  try {
    const [{pid, port}] = await once(proc, "message") as [{pid: number; port: number}];
    const table = await processes();
    const held = table.filter(p => p.pid === proc.pid || p.pid === pid);
    expect(held).toHaveLength(2);
    expect((await listeners()).get(pid)).toContain(port);
    expect(await reaches(port)).toBe(true);
    const ended = await endHeld(held, {graceMs: 100, say: () => {}});
    expect({sentTo: ended.map(p => p.pid), responds: await reaches(port)}).toEqual({sentTo: [], responds: true});
  } finally {
    kill.mockRestore();
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
    await closed;
  }
});


it("ordinary dispose escalates for a CLI that ignores TERM and reports its exit", async () => {
  const { JsonRpcProcess } = await import("../../providers/src/json-rpc");
  const rpc = new JsonRpcProcess(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000)'], tmpdir(), {
    ...process.env,
    CADREGA_PROCESS_OWNER: "b".repeat(32) + ":bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  });
  const exited = once(rpc.child, "exit");
  const signal = vi.spyOn(rpc.child, "kill");
  try {
    await once(rpc.child.stdout!, "data");
    await rpc.dispose();
    expect(signal.mock.calls.map(([kind]) => kind)).toEqual(["SIGTERM", "SIGKILL"]);
    expect(await exited).toEqual([null, "SIGKILL"]);
  } finally {
    signal.mockRestore();
    if (rpc.child.exitCode === null && rpc.child.signalCode === null) rpc.child.kill("SIGKILL");
    await exited;
  }
});
