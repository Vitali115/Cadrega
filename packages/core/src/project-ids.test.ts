import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { projectIds } from "./project-ids";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "project-ids-"));
  roots.push(root);
  return root;
}

it("a checkout keeps its id when asked again, renamed or moved on the same disk; a folder replaced at its path gets another", async () => {
  const root = await scratch();
  const data = join(root, "data"), work = join(root, "work");
  await mkdir(data);
  await mkdir(join(work, "repo"), { recursive: true });
  const ids = projectIds(data);
  const first = await ids.idOf(join(work, "repo"));
  expect(first).toMatch(/^p_[A-Za-z0-9_-]{22}$/);
  expect(await ids.idOf(join(work, "repo"))).toBe(first);
  // Kept across a new reader of the same file (a core started again).
  expect(await projectIds(data).idOf(join(work, "repo"))).toBe(first);
  // Renamed: the same directory, the same id.
  await rename(join(work, "repo"), join(work, "renamed"));
  expect(await ids.idOf(join(work, "renamed"))).toBe(first);
  // Replaced at a path: another directory, another id.
  await rm(join(work, "renamed"), { recursive: true });
  await mkdir(join(work, "renamed"));
  const other = await ids.idOf(join(work, "renamed"));
  expect(other).not.toBe(first);
  expect(other).toMatch(/^p_/);
  // Not a directory: no id.
  expect(await ids.idOf(join(work, "missing"))).toBeNull();
});
