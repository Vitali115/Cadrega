/**
 * Delivery 4 (decided by the conductor, 29 Nov): A JOB'S APPROVAL NEVER BECOMES A PERMANENT RULE.
 * The person's «remember» answer to a job's prompt holds for that job's own session at most, never in
 * a settings file of the person (user, project or local), and the prompt says so.
 *
 * The CLI is a stand-in that does with a `PermissionResult` what the SDK 0.3.321 says the CLI does
 * (sdk.d.ts, a rule's `editability`: «'persistent' (userSettings/projectSettings/localSettings — saved
 * in a settings file), 'session' (cliArg/session — in memory only, for the rest of this session)»):
 * it saves a persistent update into the settings file of its destination and keeps a session one in
 * memory, and it asks again only for a tool no rule allows. Driving the real CLI to a tool prompt
 * needs a signed-in model; nothing here signs in. Synthetic homes and folders only.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderContext } from "./types";

const cli = vi.hoisted(() => ({ outcomes: [] as string[], prompts: 0, session: new Set<string>() }));
vi.mock("@anthropic-ai/claude-agent-sdk", async () => {
  const { existsSync: exists, mkdirSync: mkdir, readFileSync: read, writeFileSync: write } = await import("node:fs");
  const { dirname: up, join: at } = await import("node:path");
  return {
    query: ({ options, prompt }: any) => {
      const fileOf = (destination: string) =>
        destination === "userSettings" ? at(options.env.CLAUDE_CONFIG_DIR, "settings.json") : at(options.cwd, ".claude", destination === "localSettings" ? "settings.local.json" : "settings.json");
      const persistent = ["userSettings", "projectSettings", "localSettings"];
      const allowedByFile = (rule: string) =>
        (options.settingSources ?? []).some((source: string) => {
          const file = fileOf(`${source}Settings`);
          return exists(file) && (JSON.parse(read(file, "utf8")).permissions?.allow ?? []).includes(rule);
        });
      const apply = (update: any) => {
        if (update.type !== "addRules" || update.behavior !== "allow") return;
        const rules: string[] = update.rules.map((r: any) => `${r.toolName}(${r.ruleContent ?? ""})`);
        if (!persistent.includes(update.destination)) return rules.forEach((r) => cli.session.add(r));
        const file = fileOf(update.destination);
        const settings = exists(file) ? JSON.parse(read(file, "utf8")) : {};
        settings.permissions = { ...settings.permissions, allow: [...(settings.permissions?.allow ?? []), ...rules] };
        mkdir(up(file), { recursive: true });
        write(file, JSON.stringify(settings, null, 2));
      };
      const ask = async (n: number) => {
        const input = { command: "npm test" }, rule = "Bash(npm test)";
        if (cli.session.has(rule) || allowedByFile(rule)) return "allowed by a rule";
        cli.prompts++;
        const suggestion = { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm test" }], behavior: "allow", destination: "localSettings" };
        const result = await options.canUseTool("Bash", input, { signal: new AbortController().signal, suggestions: [suggestion], toolUseID: `tool-${n}` });
        if (result.behavior === "allow") for (const update of result.updatedPermissions ?? []) apply(update);
        return result.behavior;
      };
      return Object.assign(
        (async function* () {
          await prompt[Symbol.asyncIterator]().next();
          yield { type: "system", subtype: "init", session_id: "native-approvals" };
          cli.outcomes.push(await ask(1), await ask(2));
          yield { type: "result", subtype: "success", result: "ok" };
        })(),
        { close() {}, getContextUsage: async () => ({}) },
      );
    },
  };
});
import { claude } from "./claude";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
  cli.outcomes = [];
  cli.prompts = 0;
  cli.session.clear();
});

/** A synthetic Mac: a Claude home with its settings, a project with its own and local settings. */
function synthetic() {
  const root = mkdtempSync(join(tmpdir(), "cadrega-job-approvals-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "claude-home"), project = join(root, "progetto");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(project, ".claude"), { recursive: true });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ permissions: { allow: ["Read(*)"] } }, null, 2));
  writeFileSync(join(project, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: [] } }, null, 2));
  const files = [join(home, "settings.json"), join(home, "settings.local.json"), join(project, ".claude", "settings.json"), join(project, ".claude", "settings.local.json")];
  const snapshot = () => files.map((f) => (existsSync(f) ? readFileSync(f).toString("base64") : null));
  return { home, project, snapshot };
}

async function turn(cwd: string, home: string, job: boolean) {
  const shown: any[] = [];
  await claude({
    conversationId: "c", runId: "r", turnId: "t", provider: "claude", cwd, model: "", text: "lavora", instruction: "", session: null,
    signal: new AbortController().signal, env: { CLAUDE_CONFIG_DIR: home }, emit: () => {},
    // The person answers «remember» to whatever is asked.
    approve: async (request: any) => (shown.push(request), { allow: true, optionId: "remember" }),
    ...(job ? { job: { memory: join(home, "..", "jobs", "j", "memory") } } : {}),
  } as unknown as ProviderContext);
  return shown;
}

it("a job's approval offers what an ordinary chat's offers (the owner's change of course): «Consenti sempre», saved where the CLI proposed", async () => {
  // At f6a532e7 a job's «remember» was «Consenti per questo lavoro», session only: superseded.
  const s = synthetic();
  const shown = await turn(s.project, s.home, true);
  expect(shown[0].options.find((o: { id: string }) => o.id === "remember")).toMatchObject({ label: "Consenti sempre", scope: "persistent" });
  expect(JSON.parse(readFileSync(join(s.project, ".claude", "settings.local.json"), "utf8")).permissions.allow).toEqual(["Bash(npm test)"]);
  expect(cli.outcomes).toEqual(["allow", "allowed by a rule"]);
});

it("the person's own chat keeps «Consenti sempre» as before: the rule saved where the CLI proposed (the project's local settings)", async () => {
  const s = synthetic();
  const shown = await turn(s.project, s.home, false);
  expect(shown[0].options.find((o: { id: string }) => o.id === "remember")).toMatchObject({ label: "Consenti sempre", scope: "persistent" });
  expect(JSON.parse(readFileSync(join(s.project, ".claude", "settings.local.json"), "utf8")).permissions.allow).toEqual(["Bash(npm test)"]);
  expect(cli.outcomes).toEqual(["allow", "allowed by a rule"]);
});
