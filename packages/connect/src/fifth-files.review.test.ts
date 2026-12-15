// GPT-6.2 Astra's fifth reading of 3835ca12 (review-tests/fifth-files.review.test.ts): V5, V6, V7 and
// the umask/0400 control, copied as she wrote them; only the import paths changed.
import { expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  rm,
  symlink,
  rename,
  writeFile,
  readFile,
  chmod,
  stat,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import ts from "typescript";
import { withPublicationLock } from "./computer-locks";
import { dropOldContacts } from "./contacts";
const pin = Buffer.alloc(32, 9).toString("base64url");
const mod = resolve("packages/connect/src/computer-locks.ts");
async function scratch(work: (data: string) => Promise<void>) {
  const data = await mkdtemp(join(tmpdir(), "fifth-files-"));
  try {
    await work(data);
  } finally {
    await rm(data, { recursive: true, force: true });
  }
}
it("V5 publication checks the named connect directory before resolving the computer folder", () =>
  scratch(async (data) => {
    const ordinary = join(data, "fixture-directory");
    await mkdir(join(ordinary, "computers"), { recursive: true, mode: 0o700 });
    await symlink(ordinary, join(data, "connect"));
    const taken = await withPublicationLock(
      join(data, "connect", "computers"),
      pin,
      async () => true,
    ).catch(() => false);
    expect(taken).toBe(false);
  }));
it("V6 only the module that acquired the lock can issue an accepted publication hold", async () => {
  const src = await readFile(mod, "utf8");
  const ast = ts.createSourceFile(mod, src, ts.ScriptTarget.Latest, true);
  const cls = ast.statements.find(
    (s) => ts.isClassDeclaration(s) && s.name?.text === "PublicationHold",
  ) as ts.ClassDeclaration;
  const ctor = cls.members.find(ts.isConstructorDeclaration);
  const publicIssuer =
    cls.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
    !ctor?.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
  const validator = ast.statements.find(
    (s) => ts.isFunctionDeclaration(s) && s.name?.text === "heldFor",
  ) as ts.FunctionDeclaration;
  // A public representation is fine if the validator checks identities issued by the lock owner.
  expect(
    publicIssuer && !/\.has\(hold\)/.test(validator.body!.getText(ast)),
  ).toBe(false);
});
it("V7 migration preserves a still-pending atomic save by the earlier contact writer", () =>
  scratch(async (data) => {
    const folder = join(data, "connect");
    await mkdir(folder);
    const path = join(folder, "contacts.json"),
      temporary = join(folder, "contacts-0123456789abcdef.tmp");
    await writeFile(temporary, "{}", { mode: 0o600 });
    await dropOldContacts(data);
    await expect(rename(temporary, path)).resolves.toBeUndefined();
  }));
it("a lock file created under a restrictive umask is set to 0600, a previous 0400 file stays refused", () =>
  scratch(async (data) => {
    const folder = join(data, "connect", "computers");
    await mkdir(folder, { recursive: true });
    // Isolate the process-specific umask. Create the directories before changing it.
    await mkdir(join(data, "connect", ".locks", "computers"), {
      recursive: true,
      mode: 0o700,
    });
    const bundle = join(data, "lock.cjs");
    await build({
      stdin: {
        contents: `import {withPublicationLock} from ${JSON.stringify(mod)}; process.umask(0o277);withPublicationLock(process.argv[2],process.argv[3],async()=>{}).catch(()=>process.exitCode=1);`,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      platform: "node",
      outfile: bundle,
      logLevel: "silent",
    });
    execFileSync(process.execPath, [bundle, folder, pin], { timeout: 3000 });
    const file = join(data, "connect", ".locks", "computers", pin + ".lock");
    expect((await stat(file)).mode & 0o777).toEqual(0o600);
    await chmod(file, 0o400);
    await expect(
      withPublicationLock(folder, pin, async () => {}),
    ).rejects.toThrow();
    expect((await stat(file)).mode & 0o777).toBe(0o400);
  }));
