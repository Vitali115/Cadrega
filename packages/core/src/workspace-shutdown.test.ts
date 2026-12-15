import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { WorkspaceWorker } from "../../workspace/src/client";

it.each([undefined, 240])("reports an unbacked save before draining and at the applicable shutdown deadline (%s)", async budget => {
  const cwd = await mkdtemp(join(tmpdir(), "coda-unbacked-close-"));
  const target = join(cwd, "project.txt");
  const module = `import { parentPort } from "node:worker_threads";
    parentPort.on("message", ({ id, method }) => { if (method === "close") parentPort.postMessage({ id, result: {} }); });`;
  const workspace = new WorkspaceWorker(new URL("data:text/javascript," + encodeURIComponent(module)), cwd);
  vi.spyOn(workspace.drafts, "stage").mockRejectedValue(new Error("fixture: staging unavailable"));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const pending = workspace.writeFile(cwd, "project.txt", "synthetic edit", null).catch(() => {});
  vi.useFakeTimers();
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  try {
    const src = readFileSync("packages/core/src/server.ts", "utf8");
    const start = src.indexOf("let closing = false;\nasync function close(");
    const code = src.slice(start, src.indexOf('process.on("SIGTERM"', start));
    const exit = vi.fn();
    const factory = new Function("context", ts.transpile(`
      const { heartbeat, clients, catalogs, server, clearCoreRecord, dataDir, engine, storage, workspaceService, CORE_SHUTDOWN_MS, connect, process } = context;
      ${code}
      return close;
    `, { target: ts.ScriptTarget.ES2022 }));
    const close = factory({
      heartbeat: undefined, clients: new Map(), catalogs: { end() {} }, server: { close() {} }, clearCoreRecord() {}, dataDir: cwd,
      engine: {}, storage: {}, workspaceService: workspace, CORE_SHUTDOWN_MS: 7_000,
      connect: { close: () => blocked }, process: { exit },
    });
    const closing = close(budget);
    expect(log).toHaveBeenCalledWith("Core closing with unconfirmed file saves", 1);
    await vi.advanceTimersByTimeAsync((budget ?? 7_000) - 1);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(1);
    const deadline = log.mock.calls.find(([message]) => message === "Core shutdown timed out");
    expect(deadline).toBeDefined();
    expect(log.mock.calls.filter(args => args[0] === "Unconfirmed file save")).toEqual(Array(2).fill(["Unconfirmed file save", target, "no confirmed recovery copy"]));
    void closing;
  } finally {
    unblock();
    await vi.advanceTimersByTimeAsync(0);
    const terminated = workspace.close().catch(() => {});
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all([pending, terminated]);
    vi.useRealTimers();
    log.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});
