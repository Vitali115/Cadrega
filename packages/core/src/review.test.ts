import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Client } from "@cadrega/client";
import type { Command } from "@cadrega/contracts";
import type { Workspace } from "../../workspace/src/client";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type {
  Conversation,
  Push,
  ReviewFilePatch,
  ReviewSummary,
} from "@cadrega/contracts";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup(streamLeases?: true) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-engine-review-")),
    cwd = join(root, "repo"),
    sub = join(cwd, "app");
  await mkdir(sub, { recursive: true });
  await git(cwd, ["init", "-q", "-b", "main"]);
  await git(cwd, ["config", "user.name", "Test"]);
  await git(cwd, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(sub, "file.txt"), "original\n");
  await writeFile(join(cwd, "root.txt"), "root\n");
  await git(cwd, ["add", "."]);
  await git(cwd, ["commit", "-q", "-m", "initial"]);
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    [
      "append",
      "list",
      "inventoryPage",
      "conversation",
      "page",
      "session",
      "history",
      "turns",
      "questions",
      "outbox",
      "executions",
      "workspaceDiff",
    ].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  // Each turn writes the file named in the prompt ("name=content").
  const adapter: Adapter = async (c) => {
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? "native");
    const [name, content] = c.text.split("=");
    await writeFile(join(c.cwd, name!), content + "\n");
    emitter.start("answer", "assistant", "Answer", c.text);
    emitter.complete("answer");
  };
  const service = new WorkspaceService(
    (diff) => engine.workspaceUpdated(diff),
    (change) => engine.workspaceChanged(change),
  );
  const engine = new Engine(
    storage,
    { codex: adapter },
    {
      defaultCwd: root,
      workspaceService: service,
      streamLeases,
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    },
  );
  cleanup.push(async () => {
    await engine.close();
    await service.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  const conversation = (await engine.request({
    method: "conversation.create",
    cwd: sub,
    provider: "codex",
  })) as Conversation;
  const run = async (text: string) => {
    const started = (await engine.request({
      method: "run.start",
      conversationId: conversation.id,
      text,
    })) as { runId: string };
    await engine.runs.get(conversation.id)?.done;
    await engine.flush();
    return started.runId;
  };
  return { root, cwd, sub, engine, conversation, run, service };
}

it("serves turn and chat scopes from stored diffs, relative to the chat's folder", async () => {
  const { sub, cwd, engine, conversation, run } = await setup();
  const first = await run("file.txt=first");
  const second = await run("added.txt=added");
  // Outside the chat's folder: not part of its turns or its scopes.
  await writeFile(join(cwd, "root.txt"), "edited by hand\n");
  const turn = (await engine.request({
    method: "review.summary",
    scope: { kind: "turn", conversationId: conversation.id, runId: first },
  })) as ReviewSummary;
  expect(turn.files).toEqual([
    expect.objectContaining({ path: "file.txt", kind: "modify", additions: 1, deletions: 1 }),
  ]);
  expect(turn.key).toMatch(/^[0-9a-f]{40}:[0-9a-f]{40}$/);
  const chat = (await engine.request({
    method: "review.summary",
    scope: { kind: "chat", conversationId: conversation.id },
  })) as ReviewSummary;
  expect(chat.files.map((f) => f.path)).toEqual(["added.txt", "file.txt"]);
  const patch = (await engine.request({
    method: "review.patch",
    scope: { kind: "chat", conversationId: conversation.id },
    key: chat.key,
    path: "file.txt",
    context: 1,
  })) as ReviewFilePatch;
  expect(patch.text).toContain("-original\n+first");
  expect(
    await engine.request({
      method: "review.contents",
      scope: { kind: "turn", conversationId: conversation.id, runId: second },
      key: "not a key",
      path: "added.txt",
    }),
  ).toMatchObject({ old: "", new: "added\n" });
  const uncommitted = (await engine.request({
    method: "review.summary",
    scope: { kind: "uncommitted", cwd: sub },
  })) as ReviewSummary;
  expect(uncommitted.files.map((f) => f.path)).toEqual(["added.txt", "file.txt"]);
  expect(await engine.request({ method: "git.summary", cwd })).toEqual({
    branch: "main",
    additions: 3,
    deletions: 2,
    files: 3,
  });
  expect(await engine.request({ method: "git.branches", cwd })).toEqual({
    current: "main",
    branches: ["main"],
    dirtyFiles: 3,
  });
});

it("saves only in known folders and sends folder notices only to lease holders", async () => {
  const { root, sub, engine } = await setup();
  const read = (await engine.request({ method: "files.read", cwd: sub, path: "file.txt" })) as {
    version: string;
  };
  await engine.request({
    method: "files.write",
    cwd: sub,
    path: "file.txt",
    text: "saved\n",
    expectedVersion: read.version,
  });
  expect(await readFile(join(sub, "file.txt"), "utf8")).toBe("saved\n");
  const elsewhere = join(root, "elsewhere");
  await mkdir(elsewhere);
  await expect(
    engine.request({
      method: "files.write",
      cwd: elsewhere,
      path: "x.txt",
      text: "x\n",
      expectedVersion: null,
    }),
  ).rejects.toThrow("cartella di una chat");
  await expect(
    engine.request({
      method: "files.write",
      cwd: sub,
      path: "file.txt",
      text: "stale\n",
      expectedVersion: read.version,
    }),
  ).rejects.toMatchObject({ code: "conflict" });

  const pushes: Push[] = [];
  engine.listeners.add((push) => pushes.push(push));
  await engine.request({ method: "workspace.watch", clientId: "window-a", cwd: sub });
  expect(engine.watching("window-a", sub)).toBe(true);
  expect(engine.watching("window-b", sub)).toBe(false);
  await writeFile(join(sub, "file.txt"), "watched\n");
  await vi.waitFor(
    () => expect(pushes.some((p) => p.type === "workspace.changed" && p.cwd === sub)).toBe(true),
    { timeout: 4000 },
  );
  engine.releaseClient("window-a");
  expect(engine.watching("window-a", sub)).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 300));
  pushes.length = 0;
  await writeFile(join(sub, "file.txt"), "not watched\n");
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(pushes.filter((p) => p.type === "workspace.changed")).toEqual([]);
});

it("an editor save after release of its window grant checks the file version at commit", async () => {
  const { engine, sub } = await setup(true);
  const clientId = randomUUID();
  expect(engine.attachLeaseWindow(clientId)).toBeTruthy();
  const at = { cwd: sub, path: "file.txt" };
  const read = () => engine.request({ method: "files.read", ...at }) as Promise<{ version: string }>;
  const current: Command = {
    method: "files.write", ...at, text: "saved after release\n", expectedVersion: (await read()).version,
  };
  engine.releaseClient(clientId);
  await engine.request(current);
  const stale: Command = { ...current, text: "stale editor text\n", expectedVersion: (await read()).version };
  await writeFile(join(sub, at.path), "changed while the editor was away\n");
  await expect(engine.request(stale)).rejects.toMatchObject({ code: "conflict" });
  expect(await readFile(join(sub, at.path), "utf8")).toBe("changed while the editor was away\n");
});

it("requires the departed window's stream to return before accepting another watch", async () => {
  const { engine, root, service } = await setup(true);
  let leaseId: string | undefined;
  const id = randomUUID();
  const watch = vi.spyOn(service, "watch");
  const change = (wanted: boolean, revision: number) => engine.request({
    method: wanted ? "workspace.watch" : "workspace.unwatch", clientId: id, cwd: root, revision, leaseId,
  });

  await expect(change(true, 1)).rejects.toThrow("finestra");
  leaseId = engine.attachLeaseWindow(id);
  expect(engine.attachLeaseWindow(id)).toBe(leaseId);
  await change(true, 2);
  await change(false, 3);
  engine.releaseClient(id);
  await expect(change(true, 1)).rejects.toThrow("finestra");
  await expect(change(true, 4)).rejects.toThrow("finestra");
  expect(engine.watching(id, root)).toBe(false);
  expect(watch).toHaveBeenCalledTimes(1);

  const next = engine.attachLeaseWindow(id);
  expect(next).not.toBe(leaseId);
  await expect(change(true, 1)).rejects.toThrow("finestra");
  await expect(change(true, 99)).rejects.toThrow("finestra");
  leaseId = next;
  await change(true, 1);
  expect(engine.watching(id, root)).toBe(true);
});

it("a restarted core gives the same renderer a new identity", async () => {
  const before = await setup(true), after = await setup(true);
  const clientId = randomUUID();
  const first = before.engine.attachLeaseWindow(clientId);
  const next = after.engine.attachLeaseWindow(clientId);
  expect(first).not.toBe(next);
  const watch = { method: "workspace.watch" as const, clientId, cwd: after.root, revision: 1 };
  await expect(after.engine.request({ ...watch, leaseId: first })).rejects.toThrow("finestra");
  await after.engine.request({ ...watch, leaseId: next });
  expect(after.engine.watching(clientId, after.root)).toBe(true);
});

it("reconciles one folder at a time across renewal and a departed window with 1,500 leases", async () => {
  const { engine, root, service } = await setup();
  let active = 0, peak = 0;
  const registered = new Set<string>();
  const change = async (folder: string, wanted: boolean) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (wanted) registered.add(folder);
    else registered.delete(folder);
  };
  vi.spyOn(service, "watch").mockImplementation(folder => change(folder, true));
  vi.spyOn(service, "unwatch").mockImplementation(folder => change(folder, false));
  const folders = Array.from({ length: 1500 }, (_, i) => join(root, String(i)));
  await Promise.all(folders.map(cwd => engine.request({ method: "workspace.watch", clientId: "all", cwd })));
  await vi.waitFor(() => expect(registered.size).toBe(1500));
  await engine.request({ method: "workspace.watch", clientId: "retained", cwd: folders[0] });
  engine.releaseClient("all");
  await engine.request({ method: "workspace.watch", clientId: "retained", cwd: folders[0] });
  await vi.waitFor(() => expect([...registered]).toEqual([folders[0]]));
  expect(peak).toBe(1);
});

it.each(["watch", "unwatch"] as const)("reconciles a lease after a transient %s failure without window activity", async failure => {
  const { engine, root, service } = await setup();
  let registered = false;
  const watch = vi.spyOn(service, "watch").mockImplementation(async () => { registered = true; });
  const unwatch = vi.spyOn(service, "unwatch").mockImplementation(async () => { registered = false; });
  (failure === "watch" ? watch : unwatch).mockRejectedValueOnce(new Error("transient fixture failure"));
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  const clientId = "fixture-window";
  try {
    const admit = engine.request({ method: "workspace.watch", clientId, cwd: root });
    if (failure === "watch") {
      await admit.catch(() => {});
    } else {
      await admit;
      expect(registered).toBe(true);
      engine.releaseClient(clientId);
      await vi.waitFor(() => expect(unwatch).toHaveBeenCalled());
    }
    await vi.waitFor(() => expect(registered).toBe(failure === "watch"), { timeout: 750 });
  } finally {
    report.mockRestore();
    watch.mockRestore();
    unwatch.mockRestore();
  }
});

it.each(["watch", "unwatch"] as const)("keeps the client's lease intent after a failed %s followed by the opposite action", async failure => {
  const root = await mkdtemp(join(tmpdir(), "coda-workspace-client-lease-"));
  const clientId = randomUUID();
  let registered = false;
  const watch = vi.fn(async () => { registered = true; });
  const unwatch = vi.fn(async () => { registered = false; });
  (failure === "watch" ? watch : unwatch).mockRejectedValueOnce(new Error("transient fixture failure"));
  const engine = new Engine({ append: async () => [] } as unknown as AsyncPersistence, {}, {
    defaultCwd: root,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    workspaceService: { watch, unwatch } as unknown as Workspace,
  });
  const client = new Client({
    clientId,
    request: async <T>(cmd: { method: string }) => await engine.request(cmd as Command) as T,
    subscribe: () => () => {},
  });
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    const closeView = client.watchFolder(root, () => {});
    await vi.advanceTimersByTimeAsync(0);
    closeView();
    await vi.advanceTimersByTimeAsync(0);
    if (failure === "unwatch") client.watchFolder(root, () => {});
    await vi.advanceTimersByTimeAsync(500);
    const wanted = failure === "unwatch";
    expect({ lease: engine.watching(clientId, root), watcher: registered }).toEqual({ lease: wanted, watcher: wanted });
  } finally {
    client.dispose();
    await engine.close();
    vi.useRealTimers();
    report.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});


it("acknowledges recorded intent during worker reconciliation and ignores a late older request", async () => {
  const { engine, root, service } = await setup();
  let finish!: () => void;
  vi.spyOn(service, "watch").mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const unwatch = vi.spyOn(service, "unwatch");
  const lease = { clientId: "window", cwd: root };
  await engine.request({ method: "workspace.watch", ...lease, revision: 1 });
  await engine.request({ method: "workspace.unwatch", ...lease, revision: 3 });
  await engine.request({ method: "workspace.watch", ...lease, revision: 2 });
  expect(engine.watching(lease.clientId, root)).toBe(false);
  finish();
  await vi.waitFor(() => expect(unwatch).toHaveBeenCalledWith(root));
});
