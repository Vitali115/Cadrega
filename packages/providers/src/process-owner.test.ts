import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { claudeEnvironment } from "./claude-instance";

/**
 * Delivery 3 («se un agente o un terminale avvia un server»): a process an AGENT starts carries the
 * chat's mark (`CADREGA_PROCESS_OWNER`) as a terminal's does, so the chat's servers list it. The mark
 * is made in ONE place (server.ts `history.env`: the terminal service's `env(conversationId)`), put on
 * every run's environment by the engine, and each provider starts its process with that environment;
 * Codex sets it again for the shells it opens (its shell policy may start from a narrow environment).
 * What each agent's own tool shell does with its process's environment is the CLI's: Claude Code's
 * Bash inherits it; the others' are not verifiable here (the two Macs' round).
 */
const read = (path: string) => readFileSync(join(__dirname, "../../..", path), "utf8");

it("the mark is made once and put on every run's environment", () => {
  expect(read("packages/core/src/server.ts")).toMatch(/env: \{\n\s+\.\.\.terminals\?\.env\(conversationId\),/);
  expect(read("packages/core/src/engine.ts")).toMatch(/env: \{\n\s+\.\.\.history\.env,/);
  expect(read("packages/terminal/src/service.ts")).toMatch(/return \{ CADREGA_PROCESS_OWNER: `\$\{this\.namespace\}:\$\{conversationId\}` \};/);
});

it("every provider starts its process with the run's environment; Codex sets the mark again for its shells", () => {
  expect(read("packages/providers/src/codex-session.ts")).toMatch(/\["CADREGA_PROCESS_OWNER", [^\]]*\]\.flatMap\(key =>\n\s+options\.env\[key\] \? \["-c", `shell_environment_policy\.set\.\$\{key\}=/);
  expect(read("packages/providers/src/claude.ts")).toMatch(/env: claudeEnvironment\(c\.claudeLaunch, \{ \.\.\.personEnvironment\(\), \.\.\.c\.env \}\)/);
  expect(read("packages/providers/src/antigravity-session.ts")).toMatch(/antigravityProcess\(this\.context\.cwd, \{\n\s+\.\.\.personEnvironment\(\),\n\s+\.\.\.this\.context\.env,/);
  expect(read("packages/providers/src/grok-session.ts")).toMatch(/grokProcess\(\n\s+c\.cwd,\n\s+\{ \.\.\.personEnvironment\(\), \.\.\.c\.env \},/);
  expect(read("packages/providers/src/meta-session.ts")).toMatch(/metaHost\(\n\s+c\.cwd,\n\s+\{ \.\.\.personEnvironment\(\), \.\.\.c\.env \},/);
});

it("Claude's own profile environment keeps the mark while it drops credentials of other backends", () => {
  const env = claudeEnvironment({ instanceId: "work", kind: "subscription", home: "/tmp/claude-home" } as never, { CADREGA_PROCESS_OWNER: "ns:00000000-0000-0000-0000-000000000000", ANTHROPIC_API_KEY: "x" });
  expect(env.CADREGA_PROCESS_OWNER).toBe("ns:00000000-0000-0000-0000-000000000000");
  expect(env.ANTHROPIC_API_KEY).toBeUndefined();
});
