import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { forkNative } from "./fork";

// A Codex fork asks for the thread without its turns (docs/limits.md › «Frame dei provider») and
// reads the newest turn where the CLI gives it: in the answer when an older CLI still sends the
// turns (no minimum version is checked), from thread/turns/list when it does not. From the
// independent reading of 26 Nov 2026 (GPT-6.2 Sol, protocollo-fork.test.ts).
const FAKE = String.raw`
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const send = (result) => process.stdout.write(JSON.stringify({ id: m.id, result }) + "\n");
  if (m.method === "initialize") return send({});
  if (m.method === "thread/fork") {
    if (m.params.lastTurnId !== "cursor" || m.params.excludeTurns !== true) throw new Error("wrong fork request");
    return send({ thread: { id: "child", turns: process.env.FAKE_FORK === "old" ? [{ id: "cursor" }] : [] } });
  }
  if (m.method === "thread/turns/list") {
    if (process.env.FAKE_FORK === "old")
      return process.stdout.write(JSON.stringify({ id: m.id, error: { code: -32601, message: "unknown method thread/turns/list" } }) + "\n");
    if (m.params.threadId !== "child" || m.params.limit !== 1 || m.params.sortDirection !== "desc") throw new Error("wrong boundary check");
    return send({ data: [{ id: process.env.FAKE_FORK === "wrong" ? "wrong" : "cursor" }] });
  }
});
`;
let directory: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});
async function fork(mode: "old" | "new" | "wrong") {
  directory = await mkdtemp(join(tmpdir(), "fork-codex-"));
  const binary = join(directory, "codex");
  await writeFile(binary, `#!${process.execPath}\n${FAKE}`);
  await chmod(binary, 0o700);
  vi.stubEnv("CADREGA_CODEX_BINARY", binary);
  vi.stubEnv("CODEX_HOME", directory);
  vi.stubEnv("FAKE_FORK", mode);
  return forkNative({
    provider: "codex", providerInstanceId: "codex:default",
    sourceSessionId: "parent", sourceWorkspace: directory, checkpoint: { kind: "codex-turn", id: "cursor" },
  }, directory);
}

it("forks on a CLI that still sends the turns and has no thread/turns/list: the last turn sent proves the boundary", async () => {
  await expect(fork("old")).resolves.toBe("child");
});
it("reads the newest turn from thread/turns/list when the fork's answer has none", async () => {
  await expect(fork("new")).resolves.toBe("child");
});
it("refuses a fork whose newest turn is not the one chosen", async () => {
  await expect(fork("wrong")).rejects.toThrow("exact selected turn boundary");
});
