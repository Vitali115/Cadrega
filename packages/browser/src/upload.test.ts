import { expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceFiles } from "./upload";

it("accepts workspace files and refuses everything that leaves it", async () => {
  const base = await mkdtemp(join(tmpdir(), "cadrega-upload-"));
  const workspace = join(base, "workspace");
  await mkdir(join(workspace, "docs"), { recursive: true });
  await writeFile(join(workspace, "docs", "a.txt"), "a");
  await writeFile(join(base, "secret.txt"), "s");
  await symlink(join(base, "secret.txt"), join(workspace, "escape.txt"));
  await symlink(join(workspace, "docs", "a.txt"), join(workspace, "alias.txt"));
  const [a] = await workspaceFiles(workspace, ["docs/a.txt"]);
  expect(a).toMatch(/docs\/a\.txt$/);
  expect(await workspaceFiles(workspace, [join(workspace, "docs/a.txt"), "alias.txt"])).toHaveLength(1);
  await expect(workspaceFiles(workspace, ["../secret.txt"])).rejects.toMatchObject({ code: "UploadRejected" });
  await expect(workspaceFiles(workspace, [join(base, "secret.txt")])).rejects.toThrow(/outside the workspace/);
  await expect(workspaceFiles(workspace, ["escape.txt"])).rejects.toThrow(/links outside/);
  await expect(workspaceFiles(workspace, ["docs"])).rejects.toThrow(/not a regular file/);
  await expect(workspaceFiles(workspace, ["missing.txt"])).rejects.toThrow(/does not exist/);
  await expect(workspaceFiles("", ["a.txt"])).rejects.toThrow(/no workspace/);
});
