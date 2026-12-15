import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { jsonFile } from "./json-file";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
const schema = z.object({ tabs: z.array(z.enum(["media"])) });

it("keeps a file it cannot read beside the one the next save writes, once for the same bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "json-file-"));
  dirs.push(dir);
  const file = jsonFile(dir, "workspace", schema);
  expect(await file.get()).toBeNull();
  // A newer build's file: a kind this one does not know.
  const newer = JSON.stringify({ tabs: ["media", "future"] });
  await writeFile(join(dir, "workspace.json"), newer);
  await expect(file.get()).rejects.toThrow();
  await expect(file.get()).rejects.toThrow();
  const kept = (await readdir(dir)).filter((f) => f.startsWith("workspace.unreadable-"));
  expect(kept).toHaveLength(1);
  // The caller starts over and saves: what could not be read is still there, as it was.
  await file.save({ tabs: ["media"] });
  expect(JSON.parse(await readFile(join(dir, "workspace.json"), "utf8"))).toEqual({ tabs: ["media"] });
  expect(await readFile(join(dir, kept[0]!), "utf8")).toBe(newer);
  expect(await file.get()).toEqual({ tabs: ["media"] });
});
