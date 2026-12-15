// From GPT-6 Astra's review of ec034197 (review-tests/resources.test.tsx): the service and its
// list are real, the process readings are stand-ins; nothing is started or stopped. The readings
// of the use carry each process's start since d33fdf22's second review (usage.ts `sum`).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("./processes", async (original) => ({
  ...(await original<typeof import("./processes")>()),
  processes: vi.fn(),
  listeners: vi.fn(async () => new Map()),
  usage: vi.fn(),
  processOwner: vi.fn(async () => undefined),
  stopProcesses: vi.fn(),
}));
import { TerminalService } from "./service";
import { processes, usage } from "./processes";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const identity = (pid: number, started = "Tue Nov 17 01:00:00 2026", ppid = 1) => ({ pid, ppid, started, command: "fake-command" });
function fixture() {
  const service = Object.create(TerminalService.prototype) as any;
  const root = identity(100);
  const session = { identity: root, descendants: new Map(), info: { id: "terminal", conversationId: "chat", kind: "terminal", status: "running", pid: 100, ports: [] } };
  Object.assign(service, { sessions: new Map([["terminal", session]]), observed: new Map(), usages: new Map(), highSince: new Map(), owners: new Map(), namespace: "fake" });
  return { service, session, root };
}
it("a reused root PID does not charge an unrelated process to the terminal", async () => {
  const { service, root } = fixture();
  vi.mocked(processes).mockResolvedValue([{ ...root, started: "Tue Nov 17 02:00:00 2026", command: "unrelated" }]);
  vi.mocked(usage).mockResolvedValue(new Map([[100, { rssKb: 8 * 1024 * 1024, cpu: 95, started: "Tue Nov 17 02:00:00 2026" }]]));
  const resources = (await service.list("chat")).resources;
  expect(resources[0].usage?.memoryMb ?? 0).toBe(0);
});
it("a reused descendant PID is excluded", async () => {
  const { service, session, root } = fixture();
  session.descendants.set(101, identity(101, "Tue Nov 17 01:00:01 2026", 100));
  vi.mocked(processes).mockResolvedValue([root, identity(101, "Tue Nov 17 02:00:00 2026", 1)]);
  vi.mocked(usage).mockResolvedValue(new Map([[100, { rssKb: 1024, cpu: 1, started: root.started }], [101, { rssKb: 8 * 1024 * 1024, cpu: 95, started: "Tue Nov 17 02:00:00 2026" }]]));
  expect((await service.list("chat")).resources[0].usage).toEqual({ memoryMb: 1, cpu: 1 });
});
it("an owned child surviving its shell still counts in the terminal's cost", async () => {
  const { service, session } = fixture();
  session.info.status = "exited";
  const child = identity(101, "Tue Nov 17 01:00:01 2026", 1);
  session.descendants.set(child.pid, child);
  vi.mocked(processes).mockResolvedValue([child]);
  vi.mocked(usage).mockResolvedValue(new Map([[101, { rssKb: 8 * 1024 * 1024, cpu: 95, started: child.started }]]));
  expect((await service.list("chat")).resources[0].usage?.memoryMb).toBe(8192);
});
