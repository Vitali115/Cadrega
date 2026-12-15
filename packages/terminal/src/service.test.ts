import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  commandSchema,
  type EnvironmentResource,
  type TerminalOutput,
} from "@cadrega/contracts";
import { TerminalService } from "./service";
import { parseListeners, parseProcesses, sameProcess } from "./processes";
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const serverCode = `require('http').createServer((q,s)=>s.end('cadrega-terminal-ok')).listen(0,'127.0.0.1',function(){console.log('READY '+this.address().port)});`;
const a = randomUUID(),
  b = randomUUID();
let dir: string, service: TerminalService;
const children: ChildProcess[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cadrega-terminal-"));
  service = await TerminalService.create(dir);
});
afterEach(async () => {
  await service.close();
  for (const child of children.splice(0))
    if (child.exitCode === null) child.kill("SIGKILL");
  await rm(dir, { recursive: true, force: true });
});
const request = (input: unknown, source: "user" | "agent" = "user") =>
  service.request(
    commandSchema.parse(input) as Parameters<TerminalService["request"]>[0],
    dir,
    source,
  );
async function open(
  command?: string,
  conversationId = a,
  source: "user" | "agent" = "user",
) {
  return (await request(
    { method: "terminal.open", conversationId, command },
    source,
  )) as EnvironmentResource;
}
async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean) {
  for (let i = 0; i < 60; i++) {
    const value = await read();
    if (accept(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for process evidence");
}
it("runs an interactive PTY, resizes it, preserves output and isolates other conversations", async () => {
  const terminal = await open();
  await request({
    method: "terminal.resize",
    conversationId: a,
    id: terminal.id,
    cols: 101,
    rows: 37,
  });
  await request({
    method: "terminal.write",
    conversationId: a,
    id: terminal.id,
    data: "stty size; printf 'PTY_WORKS\\n'\r",
  });
  const output = await until(
    () =>
      request({
        method: "terminal.read",
        conversationId: a,
        id: terminal.id,
      }) as Promise<TerminalOutput>,
    (r) => r.data.includes("37 101") && r.data.includes("PTY_WORKS"),
  );
  expect(output.status).toBe("running");
  // A glance at the end, with the size the shell drew it at (the tab preview).
  const tail = (await request({
    method: "terminal.read",
    conversationId: a,
    id: terminal.id,
    tail: 64,
  })) as TerminalOutput;
  expect(tail.data.length).toBeLessThanOrEqual(64);
  expect(tail.offset).toBeGreaterThanOrEqual(output.offset);
  expect([tail.cols, tail.rows]).toEqual([101, 37]);
  for (const method of [
    "terminal.read",
    "terminal.write",
    "terminal.resize",
    "terminal.clear",
    "terminal.remove",
    "environment.stop",
  ])
    await expect(
      request({
        method,
        conversationId: b,
        id: terminal.id,
        data: "exit\r",
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/conversazione/);
  expect((await service.list(b)).resources).toEqual([]);
  await request({
    method: "environment.stop",
    conversationId: a,
    id: terminal.id,
  });
  expect(
    (await service.list(a)).resources.find((r) => r.id === terminal.id)?.status,
  ).toBe("exited");
});
it("keeps a managed agent server alive without readers and stops its listening process", async () => {
  const terminal = await open(
    `${quote(process.execPath)} -e ${quote(serverCode)}`,
    a,
    "agent",
  );
  const state = await until(
    () => service.list(a),
    (r) =>
      r.resources.some(
        (p) => p.kind === "server" && p.terminalId === terminal.id,
      ),
  );
  const server = state.resources.find((p) => p.kind === "server")!;
  expect(server.source).toBe("agent");
  // Delivery 3: started by a terminal of the chat, listening since it was first seen; the terminal's row says the same.
  expect(server.startedBy).toBe("terminal");
  expect(server.listening).toEqual([{ port: server.ports[0], since: expect.any(Number) }]);
  expect(state.resources.find((p) => p.id === terminal.id)?.listening).toEqual(server.listening);
  const url = `http://127.0.0.1:${server.ports[0]}`;
  expect(await (await fetch(url)).text()).toBe("cadrega-terminal-ok");
  // A hidden/unmounted UI does nothing to the session. No output readers during this interval.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await fetch(url)).status).toBe(200);
  await request({
    method: "environment.stop",
    conversationId: a,
    id: terminal.id,
  });
  await expect(fetch(url)).rejects.toThrow();
});
/**
 * A server an agent starts directly, with no terminal: a process of its own that inherits the chat's
 * identity. The ONE place this file starts a process: the window-check guard approves starts one by
 * one (scripts/check-shell-allowlist.json), so a second test that needs such a server calls this.
 */
function agentServer() {
  const child = spawn(process.execPath, ["-e", serverCode], {
    cwd: dir,
    env: { ...process.env, ...service.env(a) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  return child;
}

it("discovers native agent listeners by inherited identity, including after a service restart", async () => {
  const child = agentServer();
  await new Promise<void>((resolve) =>
    child.stdout!.once("data", () => resolve()),
  );
  const state = await until(
    () => service.list(a),
    (r) => r.resources.some((p) => p.pid === child.pid),
  );
  const server = state.resources.find((p) => p.pid === child.pid)!;
  expect(server.terminalId).toBeUndefined();
  expect((await service.list(b)).resources).toEqual([]);
  await expect(
    request({ method: "environment.stop", conversationId: b, id: server.id }),
  ).rejects.toThrow();
  // A second scanner using the same saved namespace rediscovers orphan servers.
  const recovered = await TerminalService.create(dir);
  try {
    expect(
      (await recovered.list(a)).resources.some((p) => p.pid === child.pid),
    ).toBe(true);
    await recovered.request(
      commandSchema.parse({
        method: "environment.stop",
        conversationId: a,
        id: server.id,
      }) as Parameters<TerminalService["request"]>[0],
      dir,
    );
  } finally {
    await recovered.close();
  }
  expect(
    (await service.list(a)).resources.some((p) => p.pid === child.pid),
  ).toBe(false);
});
it("retains bounded final output of a noisy command and supports clear/remove", async () => {
  const terminal = await open(
    `${quote(process.execPath)} -e ${quote(`process.stdout.write('x'.repeat(1500000)+'OUTPUT_END')`)}`,
  );
  const output = await until(
    () =>
      request({
        method: "terminal.read",
        conversationId: a,
        id: terminal.id,
      }) as Promise<TerminalOutput>,
    (r) => r.status === "exited",
  );
  expect(output.reset).toBe(true);
  expect(output.dropped).toBeGreaterThan(1000000);
  expect(output.data.length).toBeLessThanOrEqual(32768);
  let text = output.data,
    offset = output.offset;
  for (let i = 0; i < 10; i++) {
    const chunk = (await request({
      method: "terminal.read",
      conversationId: a,
      id: terminal.id,
      offset,
    })) as TerminalOutput;
    text += chunk.data;
    offset = chunk.offset;
    if (!chunk.data) break;
  }
  expect(text.endsWith("OUTPUT_END")).toBe(true);
  await request({
    method: "terminal.clear",
    conversationId: a,
    id: terminal.id,
  });
  expect(
    (
      (await request({
        method: "terminal.read",
        conversationId: a,
        id: terminal.id,
      })) as TerminalOutput
    ).data,
  ).toBe("");
  await request({
    method: "terminal.remove",
    conversationId: a,
    id: terminal.id,
  });
  expect((await service.list(a)).resources).toEqual([]);
});
it("force-stops children that ignore TERM and does not touch a server in another conversation", async () => {
  const stubborn = await open(
    `${quote(process.execPath)} -e ${quote(`process.on('SIGTERM',()=>{}); ${serverCode}`)}`,
  );
  const other = await open(
    `${quote(process.execPath)} -e ${quote(serverCode)}`,
    b,
  );
  await until(
    () => service.list(a),
    (r) => r.resources.some((p) => p.kind === "server"),
  );
  const second = await until(
    () => service.list(b),
    (r) => r.resources.some((p) => p.kind === "server"),
  );
  await request({
    method: "environment.stop",
    conversationId: a,
    id: stubborn.id,
  });
  expect(
    (
      await fetch(
        `http://127.0.0.1:${second.resources.find((r) => r.kind === "server")!.ports[0]}`,
      )
    ).status,
  ).toBe(200);
  expect(
    (await service.list(b)).resources.find((r) => r.id === other.id)?.status,
  ).toBe("running");
});
it("parses IPv4/IPv6 and uses process creation time to reject PID reuse", () => {
  expect(
    parseListeners("p42\nn127.0.0.1:3000\nn[::1]:3000\nn*:5000\n").get(42),
  ).toEqual([3000, 5000]);
  const p = parseProcesses(" 42 1 Sat Sep 26 15:00:00 2026 /usr/bin/node")[0]!;
  expect(sameProcess(p, { ...p, started: "Sat Sep 26 15:00:01 2026" })).toBe(
    false,
  );
  expect(sameProcess(p, { ...p, command: "/bin/zsh" })).toBe(true); // exec preserves the process
});

it("stops an interactive server job and its wrapper while leaving the shell usable", async () => {
  const terminal = await open();
  const wrapper = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(serverCode)}],{stdio:'inherit'}); setInterval(()=>{},1000);`;
  await request({
    method: "terminal.write",
    conversationId: a,
    id: terminal.id,
    data: `${quote(process.execPath)} -e ${quote(wrapper)}\r`,
  });
  const state = await until(
    () => service.list(a),
    (r) => r.resources.some((p) => p.kind === "server"),
  );
  const server = state.resources.find((p) => p.kind === "server")!;
  await request({
    method: "environment.stop",
    conversationId: a,
    id: server.id,
  });
  await expect(fetch(`http://127.0.0.1:${server.ports[0]}`)).rejects.toThrow();
  await request({
    method: "terminal.write",
    conversationId: a,
    id: terminal.id,
    data: "printf 'SHELL_STILL_ALIVE\\n'\r",
  });
  await until(
    () =>
      request({
        method: "terminal.read",
        conversationId: a,
        id: terminal.id,
      }) as Promise<TerminalOutput>,
    (r) => r.data.includes("SHELL_STILL_ALIVE"),
  );
  expect(
    (await service.list(a)).resources.find((r) => r.id === terminal.id)?.status,
  ).toBe("running");
});

it("scans between reads only while a terminal's processes are to be followed", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const scan = vi.spyOn(service, "scan");
    vi.advanceTimersByTime(30_000);
    expect(scan).not.toHaveBeenCalled();
    const terminal = await open();
    vi.advanceTimersByTime(3000);
    expect(scan).toHaveBeenCalledTimes(1);
    await scan.mock.results[0]!.value;
    await request({
      method: "environment.stop",
      conversationId: a,
      id: terminal.id,
    });
    // Stopped, with nothing of its own left alive: the clock stops at its next tick.
    scan.mockClear();
    vi.advanceTimersByTime(30_000);
    expect(scan).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("delivery 3: a server an agent starts directly (no terminal), carrying the chat's mark, is listed as the agent's, with each port and since when, stable across reads", async () => {
  const child = agentServer();
  const state = await until(
    () => service.list(a),
    (r) => r.resources.some((p) => p.kind === "server" && p.pid === child.pid),
  );
  const server = state.resources.find((p) => p.pid === child.pid)!;
  expect([server.source, server.startedBy, server.terminalId]).toEqual(["agent", "agent", undefined]);
  expect(server.listening).toEqual([{ port: server.ports[0], since: expect.any(Number) }]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const again = (await service.list(a)).resources.find((p) => p.pid === child.pid)!;
  expect(again.listening).toEqual(server.listening);
  // Another chat sees none of it.
  expect((await service.list(b)).resources.some((p) => p.pid === child.pid)).toBe(false);
});
