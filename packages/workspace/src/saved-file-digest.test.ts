import {createHash} from "node:crypto";
import {mkdtemp, realpath, rename, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {EDIT_LIMIT_BYTES} from "../../shared/src/file-eligibility";
import {savedFileDigest} from "./files";
import {WorkspaceService} from "./service";

const hooks = vi.hoisted(() => ({beforeNameCheck: undefined as (() => Promise<void>) | undefined}));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {...fs, lstat:async (...args: Parameters<typeof fs.lstat>) => {
    await hooks.beforeNameCheck?.();
    return fs.lstat(...args);
  }};
});

let root: string;
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(),"cadrega-digest-"))); });
afterEach(async () => { hooks.beforeNameCheck = undefined; await rm(root,{recursive:true,force:true}); });

it.each(["changed", "replaced"] as const)("refuses a file %s after its bytes were read", async change => {
  const name = join(root,"draft");
  await writeFile(name,"buffer");
  hooks.beforeNameCheck = async () => {
    if (change === "replaced") await rename(name,join(root,"old"));
    await writeFile(name,change === "replaced" ? "buffer" : "longer buffer");
  };
  expect(await savedFileDigest(root,"draft")).toBeNull();
});

it.each([Buffer.from([0]), Buffer.from([255]), Buffer.from("one\r\ntwo\n")])("refuses read-only editor bytes", async bytes => {
  await writeFile(join(root,"draft"),bytes);
  await expect(savedFileDigest(root,"draft").catch(() => null)).resolves.toBeNull();
});

it("uses the File editor’s size limit for quit evidence", async () => {
  const name = join(root,"draft");
  const editable = Buffer.alloc(EDIT_LIMIT_BYTES, "a");
  await writeFile(name,editable);
  expect(await savedFileDigest(root,"draft")).toBe("sha256:"+createHash("sha256").update(editable).digest("hex"));
  await writeFile(name,Buffer.concat([editable,Buffer.from("b")]));
  expect(await savedFileDigest(root,"draft")).toBeNull();
});

it("refuses a linked workspace root and hashes CRLF bytes once even on a helper replay", async () => {
  const bytes = "a\r\nb\r\n";
  await writeFile(join(root,"draft"),bytes);
  await symlink(root,join(root,"other-root"));
  expect(await savedFileDigest(join(root,"other-root"),"draft")).toBeNull();
  const service = new WorkspaceService(() => {});
  const digest = "sha256:"+createHash("sha256").update(bytes).digest("hex");
  expect(await service.savedFileDigest(root,"draft","attempt 4")).toBe(digest);
  expect(await service.savedFileDigest(root,"draft","attempt 4")).toBeNull();
  expect(await service.savedFileDigest(root,"draft","attempt 5")).toBe(digest);
});
