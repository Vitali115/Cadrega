// From GPT-6 Astra's second review of d33fdf22 (review-tests/terminal-edges-v2.test.ts): the
// service and its list are real, the process readings are stand-ins; nothing is started or
// stopped. Adapted: the module path ("./processes"); the stand-in readings of the use carry each
// process's start, as `ps … lstart=` gives it (usage.ts), the one in the PID-reuse case the
// replacement's own; the last proof but one is a known limit, marked `it.fails`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("./processes", async (original) => ({
  ...(await original<typeof import("./processes")>()),
  processes: vi.fn(),
  listeners: vi.fn(),
  usage: vi.fn(),
  processOwner: vi.fn(),
  stopProcesses: vi.fn(),
}));
import { TerminalService } from "./service";
import { processes, usage, listeners, processOwner } from "./processes";

const START = "Tue Nov 17 01:00:00 2026";
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  vi.resetAllMocks();
  vi.mocked(listeners).mockResolvedValue(new Map());
  vi.mocked(processOwner).mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const identity = (pid: number, ppid = 1, started = START) => ({ pid, ppid, started, command: "fake-command" });
const costs = (pid: number, memoryMb: number, started = START) => new Map([[pid, { rssKb: memoryMb * 1024, cpu: 95, started }]]);
function fixture() {
  const service = Object.create(TerminalService.prototype) as any;
  const root = identity(100);
  const session = { identity: root, descendants: new Map(), info: { id: "terminal", conversationId: "chat", kind: "terminal", status: "running", pid: 100, ports: [] } };
  Object.assign(service, { sessions: new Map([["terminal", session]]), observed: new Map(), usages: new Map(), highSince: new Map(), owners: new Map(), namespace: "fake" });
  return { service, session, root };
}
it("a child discovered by the real first scan stays owned after reparenting and its own new child counts", async () => {
  const { service, session, root } = fixture();
  const child = identity(101, 100);
  vi.mocked(processes).mockResolvedValue([root, child]);
  vi.mocked(usage).mockResolvedValue(costs(101, 100));
  expect((await service.list("chat")).resources[0].usage.memoryMb).toBe(100);
  session.info.status = "exited";
  vi.mocked(processes).mockResolvedValue([{ ...child, ppid: 1 }, identity(102, 101), identity(200)]);
  vi.mocked(usage).mockResolvedValue(new Map([...costs(101, 100), ...costs(102, 200), ...costs(200, 8192)]));
  expect((await service.list("chat")).resources[0].usage.memoryMb).toBe(300);
  expect([...session.descendants.keys()].sort()).toEqual([101, 102]);
});
it("reparenting never adopts an unrelated sibling or a reused descendant PID", async () => {
  const { service, session, root } = fixture();
  vi.mocked(processes).mockResolvedValue([root, identity(101, 100)]);
  vi.mocked(usage).mockResolvedValue(costs(101, 100));
  await service.list("chat");
  session.info.status = "exited";
  vi.mocked(processes).mockResolvedValue([identity(101, 1, "Tue Nov 17 02:00:00 2026"), identity(200)]);
  vi.mocked(usage).mockResolvedValue(new Map([...costs(101, 8192), ...costs(200, 8192)]));
  expect((await service.list("chat")).resources[0].usage?.memoryMb ?? 0).toBe(0);
  expect(session.descendants.size).toBe(0);
});
it("PID reuse between the identity ps and the usage ps must not charge the replacement", async () => {
  const { service, root } = fixture();
  let current = root;
  // The identity ps finishes first. The shell then exits and this PID is reused
  // before the independent usage ps reads the RSS. No actual processes are spawned.
  vi.mocked(processes).mockImplementation(async () => [{ ...current }]);
  vi.mocked(usage).mockImplementation(async () => {
    current = { ...root, started: "Tue Nov 17 02:00:00 2026", command: "unrelated" };
    return costs(current.pid, 8192, current.started);
  });
  expect((await service.list("chat")).resources[0].usage?.memoryMb ?? 0).toBe(0);
});
// The known limit (docs/shell.md, «Quanto costa»): what a terminal costs counts the children
// already seen. One born between two scans, without a port, whose shell ends before the second,
// is never seen: nothing links it to the terminal any more. `it.fails` until that changes.
it.fails("an owned child reparented before its first scan is still reported (known limit)", async () => {
  const { service, session, root } = fixture();
  // Last scan saw the shell alone. Between scans it forks a worker and exits.
  vi.mocked(processes).mockResolvedValue([root]);
  vi.mocked(usage).mockResolvedValue(costs(root.pid, 1));
  await service.list("chat");
  session.info.status = "exited";
  vi.mocked(processes).mockResolvedValue([identity(101, 1)]);
  vi.mocked(usage).mockResolvedValue(costs(101, 8192));
  vi.mocked(processOwner).mockResolvedValue({ conversationId: "chat", terminalId: "terminal", source: "agent" });
  expect((await service.list("chat")).resources[0].usage?.memoryMb ?? 0).toBe(8192);
});
it("a previously unseen orphan that listens on a port is rediscovered by its owner marker", async () => {
  const { service, session } = fixture();
  session.info.status = "exited";
  vi.mocked(processes).mockResolvedValue([identity(101, 1)]);
  vi.mocked(usage).mockResolvedValue(costs(101, 8192));
  vi.mocked(listeners).mockResolvedValue(new Map([[101, [3000]]]));
  vi.mocked(processOwner).mockResolvedValue({ conversationId: "chat", terminalId: "terminal", source: "agent" });
  const resources = (await service.list("chat")).resources;
  expect(resources.find((r: any) => r.kind === "server").usage.memoryMb).toBe(8192);
});
