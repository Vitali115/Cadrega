// Delivery 2: a Computer's projects saved with its catalog (catalogs.ts), read back and checked
// again item by item: what a window shows, muted, while that Computer is away.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkedProjects, readCatalog } from "./catalogs";

const folders: string[] = [];
afterEach(async () => {
  for (const f of folders.splice(0)) await rm(f, { recursive: true, force: true });
});
const project = (cwd: string) => ({ cwd, pinned: false, hidden: false, chats: 1, origin: "github.com/o/r", upstream: null, branch: "main" });
const PIN = "a".repeat(64);

it("reads a saved catalog's projects back, each item checked again; one without them as before", async () => {
  const data = await mkdtemp(join(tmpdir(), "catalogs-projects-"));
  folders.push(data);
  await mkdir(join(data, "connect", "catalogs"), { recursive: true });
  const base = { incarnation: "1:2:3", seenAt: 5, total: 0, rows: [] };
  const file = join(data, "connect", "catalogs", `${PIN}.json`);
  await writeFile(file, JSON.stringify({ ...base, projects: { items: [project("/m/a"), { ...project("/m/b"), cwd: "relativo" }], total: 2, defaultCwd: null, folders: 1 } }));
  expect((await readCatalog(data, PIN))?.projects).toEqual({ items: [project("/m/a")], total: 2, defaultCwd: null, folders: 1 });
  await writeFile(file, JSON.stringify(base));
  expect(await readCatalog(data, PIN)).toEqual(base);
  // Rows near their budget and projects near theirs still read: the file's bound counts both.
  const many = Array.from({ length: 2000 }, (_, i) => project(`/m/${String(i).padStart(4, "0")}`));
  await writeFile(file, JSON.stringify({ ...base, projects: { items: many, total: 2000, defaultCwd: null } }));
  expect((await readCatalog(data, PIN))?.projects?.items).toHaveLength(2000);
});

it("a block whose items take more than 256 KiB is not a core's", () => {
  const items = Array.from({ length: 400 }, (_, i) => project(`/m/${i}/` + "x".repeat(800)));
  expect(checkedProjects({ items, total: 400, defaultCwd: null })).toBe(false);
  expect(checkedProjects(undefined)).toBeUndefined();
  expect(checkedProjects({ items: "nothing" })).toBeUndefined();
});
