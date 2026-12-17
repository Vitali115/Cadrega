import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { SaveDrafts } from "./save-drafts";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "coda-workspace-review-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it("never puts project text in a directory substituted for the recovery directory", async () => {
  const root = await fixture();
  const data = join(root, "data");
  const outside = join(root, "outside");
  await mkdir(data);
  await mkdir(outside);
  const drafts = new SaveDrafts(data);
  await symlink(outside, drafts.directory, "dir");
  const result = await drafts.stage(join(root, "project.txt"), "private text").catch(error => error);
  expect(await readdir(outside)).toEqual([]);
  expect(result).toBeInstanceOf(Error);
});

it("never reads a symlink pretending to be an app recovery draft", async () => {
  const root = await fixture();
  const drafts = new SaveDrafts(root);
  await mkdir(drafts.directory, { mode: 0o700 });
  const id = randomUUID();
  const outside = join(root, "unrelated.json");
  await writeFile(outside, JSON.stringify({ target: join(root, "target.txt"), text: "unrelated" }));
  await symlink(outside, join(drafts.directory, id + ".json"));
  const result = await drafts.read(id).catch(error => error);
  expect(result instanceof Error || result === undefined).toBe(true);
});

it("offers a complete flushed draft after a crash before rename", async () => {
  const root = await fixture();
  const drafts = new SaveDrafts(root);
  await mkdir(drafts.directory, { mode: 0o700 });
  const id = randomUUID();
  const draft = { target: join(root, "project.txt"), text: "only copy of the submitted edit" };
  await writeFile(join(drafts.directory, id + ".json.tmp"), JSON.stringify(draft), { mode: 0o600, flag: "wx", flush: true });
  const reopened = new SaveDrafts(root);
  expect(await reopened.previous()).toEqual([id]);
  expect(await reopened.read(id)).toMatchObject(draft);
});


it("preserves and identifies an incomplete draft across repeated scans", async () => {
  const root = await fixture();
  const drafts = new SaveDrafts(root);
  await mkdir(drafts.directory, { mode: 0o700 });
  const id = randomUUID(), file = join(drafts.directory, id + ".json.tmp");
  await writeFile(file, '{"target":');
  for (let i = 0; i < 2; i++) {
    expect(await drafts.previous()).toEqual([id]);
    await expect(drafts.read(id)).rejects.toThrow(file);
  }
  expect(await readdir(drafts.directory)).toEqual([id + ".json.tmp"]);
});

it("refuses a replacement folder or a replacement for a draft already shown", async () => {
  const root = await fixture();
  const drafts = new SaveDrafts(root);
  const id = await drafts.stage(join(root, "project.txt"), "first");
  const saved = (await drafts.read(id))!.file;
  await rename(saved, saved + ".original");
  await writeFile(saved, "replacement");
  await expect(drafts.discard(id)).rejects.toThrow(saved);
  await rename(drafts.directory, drafts.directory + ".original");
  await mkdir(drafts.directory, { mode: 0o700 });
  await expect(drafts.stage(join(root, "project.txt"), "second")).rejects.toThrow();
  expect(await readdir(drafts.directory)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses a restored recovery directory that grants other users write access", async () => {
  const root = await mkdtemp(join(tmpdir(), "coda-workspace-private-"));
  try {
    const drafts = new SaveDrafts(root);
    await mkdir(drafts.directory);
    await chmod(drafts.directory, 0o777);
    const result = await drafts.stage(join(root, "project.txt"), "private text").catch(error => error);
    expect(await readdir(drafts.directory)).toEqual([]);
    expect(result).toBeInstanceOf(Error);
    await expect(drafts.previous()).rejects.toThrow("0700");
  } finally { await rm(root, { recursive: true, force: true }); }
});
