// GPT-6.2 Astra's fourth reading of 446c0915 (review-tests/fourth-locks.review.test.ts): F7 and its
// controls, copied as she wrote them; only the import paths changed (rule 6: computer-locks.ts).
import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
  symlink,
  readFile,
  chmod,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  withPublicationLock,
  publicationLockFile,
  useLockFile,
  takeUseLock,
} from "./computer-locks";
import { connectHost } from "../../core/src/connect-host";

const roots: string[] = [];
const pin = Buffer.alloc(32, 7).toString("base64url");
async function scratch() {
  const data = await mkdtemp(join(tmpdir(), "fourth-lock-"));
  roots.push(data);
  const computers = join(data, "connect", "computers");
  await mkdir(computers, { recursive: true, mode: 0o700 });
  return { data, computers };
}
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { force: true, recursive: true });
});

it("control: a link in place of the use lock is refused", async () => {
  const { data } = await scratch(),
    name = useLockFile(data, pin),
    ordinary = join(data, "fixture");
  await mkdir(dirname(name), { recursive: true });
  await writeFile(ordinary, "fixture");
  await symlink(ordinary, name);
  await expect(takeUseLock(data, pin)).rejects.toThrow();
  expect(await readFile(ordinary, "utf8")).toBe("fixture");
});
it("F7 a publication lock with nonprivate existing permissions does not authorize publication", async () => {
  const { computers } = await scratch(),
    path = publicationLockFile(computers, pin);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "");
  await chmod(path, 0o666);
  const publish = vi.fn(async () => {});
  const error = await withPublicationLock(computers, pin, publish).then(
    () => null,
    (e) => e,
  );
  expect({ rejected: !!error, published: publish.mock.calls.length }).toEqual({
    rejected: true,
    published: 0,
  });
});
it("F7 the directory of use locks must itself be a directory of Connect, without symlinks", async () => {
  const { data } = await scratch(),
    parent = join(data, "connect", ".locks"),
    ordinary = join(data, "empty-fixture");
  await mkdir(parent);
  await mkdir(ordinary);
  await symlink(ordinary, join(parent, "profiles"));
  const held = await takeUseLock(data, pin).catch(() => null);
  try {
    expect(held).toBeNull();
  } finally {
    await held?.release();
  }
});
it("control: unreadable settings at core startup do not start a child", async () => {
  const { data } = await scratch();
  await writeFile(join(data, "connect", "settings.json"), "{");
  const record = vi.fn(() => {
    throw new Error("unexpected child");
  });
  const core = connectHost({
    dataDir: data,
    connectBundle: join(data, "absent"),
    record,
  });
  try {
    await expect(core.reconcile()).rejects.toThrow();
    expect(core.state.state).toBe("off");
    expect(record).not.toHaveBeenCalled();
  } finally {
    await core.close();
  }
});
