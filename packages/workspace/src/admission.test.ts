import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WorkspaceWorker } from "./client";
import { SaveDrafts } from "./save-drafts";

async function fixture(body: string) {
  const root = await mkdtemp(join(tmpdir(), "workspace-save-"));
  const entry = join(root, "worker.mjs");
  await writeFile(entry, `
    import { parentPort } from "node:worker_threads";
    import { writeFileSync, existsSync } from "node:fs";
    import {setTimeout as pause} from "node:timers/promises";
    const root = ${JSON.stringify(root)};
    parentPort.on("message", async ({id,method,args}) => {
      ${body}
      parentPort.postMessage({id, result: {}});
    });`);
  return { root, worker: new WorkspaceWorker(entry, root) };
}

it("saturated workspace reads admit lease changes and confirm a previously submitted save before close", async () => {
  const { root, worker } = await fixture(`
    if (method === "listFiles") while (!existsSync(root+"/release")) await pause(5);
    if (method === "writeFile") { await pause(20); writeFileSync(root+"/saved", args[2]); }
    if (method === "close" && !existsSync(root+"/saved")) throw Error("closed before save");
  `);
  try {
    const reads = Promise.all(Array.from({ length: 1024 }, () => worker.listFiles(root)));
    await expect(worker.listFiles(root)).rejects.toThrow("queue is full");
    const changes = Promise.all([worker.watch(root), worker.unwatch(root)]);
    const save = worker.writeFile(root, "file.txt", "buffer", null);
    const closing = worker.close();
    await expect(worker.writeFile(root, "late.txt", "late", null)).rejects.toThrow("late.txt");
    await writeFile(join(root, "release"), "");
    await Promise.all([reads, changes, save, closing]);
    expect(await readFile(join(root, "saved"), "utf8")).toBe("buffer");
    expect(await new SaveDrafts(root).previous()).toEqual([]);
  } finally { await worker.close().catch(() => {}); await rm(root, { recursive: true, force: true }); }
});

it("at five seconds terminates a silent worker and reopens the exact unconfirmed draft, leaving the project untouched", async () => {
  const { root, worker } = await fixture('if (method === "writeFile") { writeFileSync(root+"/posted", ""); return; }');
  try {
    const file = join(root, "file.txt");
    await writeFile(file, "original");
    const save = worker.writeFile(root, "file.txt", "one\ntwo", null, "crlf").catch(error => error);
    await vi.waitFor(() => readFile(join(root, "posted")));
    expect(worker.pendingSaves).toEqual([{ target: file, recoveryCopyConfirmed: true }]);
    vi.useFakeTimers();
    const closed = vi.fn();
    const closing = worker.close().catch(error => { closed(); return error; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(closed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await closing).message).toContain("timed out");
    expect(await save).toBeInstanceOf(Error);
    vi.useRealTimers();
    const reopened = new SaveDrafts(root);
    const ids = await reopened.previous();
    expect(ids).toHaveLength(1);
    expect(await reopened.read(ids[0]!)).toMatchObject({ target: file, text: "one\r\ntwo" });
    expect(await readFile(file, "utf8")).toBe("original");
    await reopened.discard(ids[0]!);
    expect(await reopened.previous()).toEqual([]);
  } finally { vi.useRealTimers(); await worker.close().catch(() => {}); await rm(root, { recursive: true, force: true }); }
});

it("removes a confirmed file from the shutdown snapshot before draft cleanup finishes", async () => {
  const { root, worker } = await fixture("");
  let release!: () => void;
  const cleanup = new Promise<void>(resolve => { release = resolve; });
  const discard = vi.spyOn(worker.drafts, "discard").mockImplementation(() => cleanup);
  const target = join(root, "project.txt");
  const save = worker.writeFile(root, "project.txt", "edit", null);
  try {
    expect(worker.pendingSaves).toEqual([{ target, recoveryCopyConfirmed: false }]);
    await vi.waitFor(() => expect(discard).toHaveBeenCalledOnce());
    expect(worker.pendingSaves).toEqual([]);
    release();
    await save;
  } finally {
    release();
    await worker.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("still submits a guarded save when staging fails and names the missing recovery copy", async () => {
  const { root, worker } = await fixture('if (method === "writeFile") writeFileSync(root+"/project.txt", args[2]);');
  try {
    await mkdir(worker.drafts.directory);
    await chmod(worker.drafts.directory, 0o777);
    const target = join(root, "project.txt");
    const receipt = await worker.writeFile(root, "project.txt", "new", null);
    expect(await readFile(target, "utf8")).toBe("new");
    expect(receipt.recoveryWarning).toContain(target);
    expect(receipt.recoveryWarning).toContain("0700");
    expect(await readdir(worker.drafts.directory)).toEqual([]);
  } finally { await worker.close(); await rm(root, { recursive: true, force: true }); }
});

it("names a stalled save without a recovery copy at the close deadline", async () => {
  const { root, worker } = await fixture('if (method === "writeFile") { writeFileSync(root+"/posted",""); return; }');
  try {
    await writeFile(worker.drafts.directory, "occupied");
    const saved = worker.writeFile(root, "project.txt", "new", null).catch(error => error);
    await vi.waitFor(() => readFile(join(root, "posted")));
    vi.useFakeTimers();
    const closed = worker.close().catch(error => error);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await closed).message).toContain(join(root, "project.txt") + " (no confirmed recovery copy)");
    expect((await saved).message).toContain("Copia di recupero non disponibile");
  } finally { vi.useRealTimers(); await worker.close().catch(() => {}); await rm(root, { recursive: true, force: true }); }
});

it("keeps at most two digest checks admitted while their worker replies are outstanding", async () => {
  const {root, worker} = await fixture(`
    if (method === "savedFileDigest") {
      writeFileSync(root+"/"+args[1],"posted");
      while (!existsSync(root+"/release")) await pause(5);
    }
  `);
  const checking = [worker.savedFileDigest(root,"one","ticket"), worker.savedFileDigest(root,"two","ticket")];
  try {
    await vi.waitFor(() => readFile(join(root,"two")));
    expect(await worker.savedFileDigest(root,"three","replacement")).toBeNull();
    expect(await readdir(root)).not.toContain("three");
  } finally {
    await writeFile(join(root,"release"),"");
    await Promise.allSettled(checking);
    await worker.close();
    await rm(root,{recursive:true,force:true});
  }
});
