import { expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { botProfileSchema, type Conversation } from "@cadrega/contracts";
import { defaultBotsRoot, relocateLegacyBot } from "./bot-workspace";
const exec = promisify(execFile);
it("moves a legacy Bot outside the project Git root, preserving its files and recovering a post-move crash", async () => {
  const temp = await mkdtemp(join(tmpdir(), "cadrega-bot-location-"));
  try {
    const project = join(temp, "Cadrega-3"),
      legacy = join(project, ".cadrega", "bots");
    const root = defaultBotsRoot(join(temp, "home"), "darwin");
    const cwd = join(legacy, "bot-id");
    await mkdir(cwd, { recursive: true });
    await exec("git", ["init", "-q", project]);
    await writeFile(join(cwd, "notes.txt"), "Keep my work");
    const c: Conversation = {
      id: "bot-id",
      title: "Bot",
      bot: botProfileSchema.parse({}),
      cwd,
      provider: "codex",
      model: "",
      runId: null,
      state: "completed",
      updatedAt: 1,
    };
    expect(
      (
        await exec("git", ["-C", cwd, "rev-parse", "--show-toplevel"])
      ).stdout.trim(),
    ).toContain("Cadrega-3");
    const moved = await relocateLegacyBot(c, legacy, root);
    expect(moved.cwd).toBe(join(root, c.id));
    expect(await readFile(join(moved.cwd, "notes.txt"), "utf8")).toBe(
      "Keep my work",
    );
    await expect(
      exec("git", ["-C", moved.cwd, "rev-parse", "--show-toplevel"]),
    ).rejects.toThrow();
    expect(await relocateLegacyBot(c, legacy, root)).toEqual(moved);
    expect(await relocateLegacyBot(moved, legacy, root)).toBe(moved);
    const ordinary = { ...c, bot: undefined };
    expect(await relocateLegacyBot(ordinary, legacy, root)).toBe(ordinary);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// The offline checker's dry run (P2.1 of the sixth reading): what a read-only check proves
// impossible stops the start with the OS's code; anything the product would do is unproven.
import { chmod, stat as statPath } from "node:fs/promises";
import type { UnprovenMove } from "./bot-workspace";
import { withRowSource } from "../../persistence/src/row-source";
async function dry(prepare: (paths: { legacy: string; root: string; cwd: string }) => Promise<string | void>) {
  const temp = await mkdtemp(join(tmpdir(), "cadrega-bot-dry-"));
  const legacy = join(temp, "data", "bots"), cwd = join(legacy, "bot");
  let root = join(temp, "bots");
  try {
    root = (await prepare({ legacy, root, cwd })) ?? root;
    const c = withRowSource({ id: "bot", title: "Bot", bot: botProfileSchema.parse({}), cwd, provider: "codex", model: "", runId: null, state: "completed", updatedAt: 1 } as Conversation, "bot");
    const before = await exec("find", [temp]);
    const steps: UnprovenMove["what"][] = [];
    const outcome = await relocateLegacyBot(c, legacy, root, (step) => { if (step.what !== "compare") steps.push(step.what); }).then((moved) => ({ moved: moved.cwd }), (error: Error & { code?: string }) => ({ stops: error.code, said: error.message }));
    // Nothing is created, moved or removed.
    expect((await exec("find", [temp])).stdout).toBe(before.stdout);
    return { ...outcome, steps };
  } finally {
    await chmod(temp, 0o700).catch(() => {});
    await exec("chmod", ["-R", "u+rwx", temp]).catch(() => {});
    await rm(temp, { recursive: true, force: true });
  }
}
it("stops in a dry run only what a read-only check proves impossible", async () => {
  // Into its own descendant: the rename the product makes fails with EINVAL.
  expect(await dry(async ({ cwd }) => { await mkdir(join(cwd, "nested"), { recursive: true }); return join(cwd, "nested"); }))
    .toMatchObject({ stops: "EINVAL", said: expect.stringContaining('tabella conversations, riga "bot"') });
  // Both places exist: the installed collision.
  expect(await dry(async ({ cwd, root }) => { await mkdir(cwd, { recursive: true }); await mkdir(join(root, "bot"), { recursive: true }); }))
    .toMatchObject({ stops: undefined, said: expect.stringContaining("exists in both places") });
  // The Bots folder is a file, or lies under one: mkdir fails with EEXIST or ENOTDIR.
  expect(await dry(async ({ cwd, root }) => { await mkdir(cwd, { recursive: true }); await writeFile(root, ""); })).toMatchObject({ stops: "EEXIST" });
  expect(await dry(async ({ cwd, root }) => { await mkdir(cwd, { recursive: true }); await writeFile(root, ""); return join(root, "inner"); })).toMatchObject({ stops: "ENOTDIR" });
  // The Bots folder is not writable: EACCES (as the person, never as root).
  if (process.getuid?.() !== 0)
    expect(await dry(async ({ cwd, root }) => { await mkdir(cwd, { recursive: true }); await mkdir(root); await chmod(root, 0o500); })).toMatchObject({ stops: "EACCES" });
});
it("certifies nothing it would have to do: a move, a creation, a new Bots folder", async () => {
  expect(await dry(async ({ cwd, root }) => { await mkdir(cwd, { recursive: true }); await mkdir(root); })).toMatchObject({ moved: expect.stringMatching(/bots\/bot$/), steps: ["rename"] });
  expect(await dry(async ({ legacy, root }) => { await mkdir(legacy, { recursive: true }); await mkdir(root); })).toMatchObject({ steps: ["create"] });
  expect(await dry(async ({ cwd }) => { await mkdir(cwd, { recursive: true }); })).toMatchObject({ steps: ["root", "rename"] });
  // Already moved: nothing to do, nothing unproven.
  expect(await dry(async ({ legacy, root }) => { await mkdir(legacy, { recursive: true }); await mkdir(join(root, "bot"), { recursive: true }); })).toMatchObject({ steps: [] });
});
it("names the Bot's row and keeps the OS's code when the real move fails", async () => {
  const temp = await mkdtemp(join(tmpdir(), "cadrega-bot-real-"));
  try {
    const legacy = join(temp, "bots"), cwd = join(legacy, "bot");
    await mkdir(join(cwd, "nested"), { recursive: true });
    const c = withRowSource({ id: "bot", title: "Bot", bot: botProfileSchema.parse({}), cwd, provider: "codex", model: "", runId: null, state: "completed", updatedAt: 1 } as Conversation, "bot");
    await expect(relocateLegacyBot(c, legacy, join(cwd, "nested"))).rejects.toMatchObject({ code: "EINVAL", message: 'tabella conversations, riga "bot": A Bot\'s workspace could not be moved (EINVAL)' });
    expect((await statPath(cwd)).isDirectory()).toBe(true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

// The ninth reading: the dry run tells, where the product compares by string, each pair the
// strings call different, for the checker to ask the disk (it may read outside this sandbox).
it("tells the pairs the product's strings call different, on the Bots the start sees", async () => {
  const told: UnprovenMove[] = [];
  const c = withRowSource({ id: "bot", title: "Bot", bot: botProfileSchema.parse({}), cwd: "/elsewhere/Data/bots/bot", provider: "codex", model: "", runId: null, state: "completed", updatedAt: 1 } as Conversation, "bot");
  expect(await relocateLegacyBot(c, "/elsewhere/data/bots", "/new/bots", (step) => told.push(step))).toBe(c);
  // The data folder that would make it legacy, against the one given (the tail /bots/<id> exact).
  expect(told).toEqual([{ key: "bot", what: "compare", paths: ["/elsewhere/Data", "/elsewhere/data"] }]);
  // A tail that differs (here in case) could not be moved under any data folder: nothing to ask.
  const none: UnprovenMove[] = [];
  await relocateLegacyBot({ ...c, cwd: "/elsewhere/data/bots/BOT" }, "/elsewhere/data/bots", "/new/bots", (step) => none.push(step));
  expect(none).toEqual([]);
  // Without the data folder: a Bot the product would move under some data folder is told as such.
  const unknown: UnprovenMove[] = [];
  expect(await relocateLegacyBot(c, "/placeholder/bots", "/new/bots", { dataDirUnknown: true, tell: (step) => unknown.push(step) })).toBe(c);
  expect(unknown).toEqual([{ key: "bot", what: "data-dir" }]);
  // A relative stored workspace depends on the core's working folder.
  const relative: UnprovenMove[] = [];
  await relocateLegacyBot({ ...c, cwd: "bots/bot" }, "/elsewhere/data/bots", "/new/bots", (step) => relative.push(step));
  expect(relative.map((step) => step.what)).toEqual(["relative"]);
});
