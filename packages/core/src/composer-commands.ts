import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { readFolder, excluded, type FolderScope } from "../../shared/src/folder-scope";
import type { ComposerCommands, SlashCommand, TurnMode } from "@cadrega/contracts";

const native = {
  demo: ["compact", "review", "diff", "status", "clear", "cost", "memory", "model", "schedule", "browser", "init", "doctor"],
  antigravity: ["compact", "schedule", "browser", "grill-me", "teamwork", "learn", "boost"],
  claude: ["compact", "clear", "review", "cost", "init", "memory", "doctor"],
  codex: ["compact", "review", "diff", "status", "model"],
  grok: ["compact", "clear"],
  opencode: ["compact", "clear", "init"],
  meta: ["compact", "clear"],
  // Mistral Vibe's ACP commands (vibe/acp/commands/registry.py) that answer in the chat.
  mistral: ["compact", "retry", "usage", "reload"],
} as const;

const descriptions: Record<(typeof native)[keyof typeof native][number], string> = {
  compact: "Summarize the conversation to free context.",
  schedule: "Schedule a task.",
  browser: "Open browser tools.",
  "grill-me": "Ask probing questions about the proposal.",
  teamwork: "Coordinate work with a team.",
  learn: "Capture a lesson from this session.",
  boost: "Enable Boost.",
  clear: "Clear the current session.",
  review: "Review changes.",
  cost: "Show session costs.",
  init: "Initialize project instructions.",
  memory: "Manage memory.",
  doctor: "Check the CLI installation.",
  diff: "Show workspace changes.",
  status: "Show session status.",
  model: "Choose a model.",
  retry: "Retry the last failed or interrupted response.",
  usage: "Show the plan's usage and when it resets.",
  reload: "Reload configuration, instructions and skills.",
};

const MAX_HEADER = 16 * 1024;
const MAX_ENTRIES = 128;

// Read just the two top-level YAML scalars. No tags, anchors, includes or document evaluation.
function metadata(text: string) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const end = lines[0]?.trim() === "---" ? lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---") : -1;
  const field = (name: string) => {
    const index = lines.findIndex((line, i) => i < end && line.startsWith(name + ":"));
    if (index < 0) return "";
    const raw = lines[index].slice(name.length + 1).trim();
    if (/^[>|][+-]?(?:\s+#.*)?$/.test(raw)) {
      const body = [];
      for (let i = index + 1; i < end && /^(?:\s|$)/.test(lines[i]); i++) body.push(lines[i].trim());
      return body.join(" ").trim();
    }
    const quoted = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(raw);
    if (!quoted) return raw.replace(/\s+#.*$/, "").trim();
    if (quoted[1] === "'") return quoted[2].replaceAll("''", "'");
    try { return JSON.parse('"' + quoted[2] + '"') as string; } catch { return quoted[2]; }
  };
  const heading = lines.slice(end + 1).find(line => /^#{1,6}\s+/.test(line))?.replace(/^#+\s+/, "").trim();
  return { name: field("name"), description: field("description") || heading || "" };
}

async function header(file: string) {
  // Never follow a SKILL.md symlink, open a device or wait on a pipe.
  if (!(await lstat(file)).isFile()) return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return;
    const buffer = Buffer.alloc(MAX_HEADER);
    const { bytesRead } = await handle.read(buffer, 0, MAX_HEADER, 0);
    return metadata(buffer.toString("utf8", 0, bytesRead));
  } finally {
    await handle.close();
  }
}

export async function listComposerCommands({ provider, cwd, home, exclusions = [] }: {
  provider: string;
  cwd?: string;
  home?: string;
  exclusions?: FolderScope["exclusions"];
}): Promise<ComposerCommands> {
  const commands: SlashCommand[] = [
    { id: "plan", command: "/plan", title: "Plan", kind: "mode", mode: "plan", provider, source: "cadrega",
      native: ["codex", "claude", "antigravity", "grok"].includes(provider), description: "Explore read-only and propose a step-by-step plan before editing." },
    { id: "goal", command: "/goal", title: "Goal", kind: "mode", mode: "goal", provider, source: "cadrega",
      native: provider === "antigravity" || provider === "codex", description: "Work through milestones autonomously and verify the completed goal." },
  ];
  if (!Object.hasOwn(native, provider)) return { provider, commands };
  for (const id of native[provider as keyof typeof native]) {
    commands.push({ id, command: "/" + id, title: id, description: descriptions[id], provider, kind: "native", native: true, source: "cli" });
  }
  if (provider === "demo") return { provider, commands };
  const seen = new Set(commands.map(c => c.id));
  async function scan(source: "project" | "user", config: string, type: "commands" | "skills") {
    const root = source === "project" ? cwd : home;
    if (!root || !isAbsolute(root)) return;
    const scope = { cwd: root, exclusions: source === "project" ? exclusions : [] };
    try {
      const entries = await readFolder(scope, config + "/" + type, MAX_ENTRIES);
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (type === "skills" ? entry.kind !== "directory" : entry.kind !== "file" || !entry.name.endsWith(".md")) continue;
        const file = type === "skills" ? join(entry.absolute, "SKILL.md") : entry.absolute;
        if (type === "skills" && excluded(scope.exclusions, entry.path + "/SKILL.md")) continue;
        const info = await header(file).catch(() => undefined);
        if (!info) continue;
        const fallback = type === "skills" ? entry.name : entry.name.slice(0, -3);
        const valid = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]*$/u;
        const name = info.name.trim().replace(/^\//, "");
        const id = valid.test(name) ? name : fallback;
        if (!valid.test(id) || id.length > 127 || seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        commands.push({ id, command: "/" + id, title: (name || id).slice(0, 128),
          description: info.description.replace(/\s+/g, " ").slice(0, 400), provider, kind: "skill", source });
      }
    } catch { /* Missing, unreadable or concurrently removed directory. */ }
  }
  if (provider === "claude") {
    for (const source of ["project", "user"] as const) {
      await scan(source, ".claude", "commands");
      await scan(source, ".claude", "skills");
    }
  } else {
    await scan("project", ".agents", "skills");
    if (provider === "codex") await scan("user", ".codex", "skills");
    else {
      // Vibe lists the person's own skills (~/.vibe/skills) as commands of the same name.
      if (provider === "mistral") await scan("user", ".vibe", "skills");
      await scan("project", ".cadrega", "skills");
    }
  }
  return { provider, commands };
}

export function composerInput(text: string, requested: readonly TurnMode[] = []) {
  const modes = new Set(requested);
  let match;
  while ((match = /^\/(plan|goal)(?:\s+|$)/i.exec(text))) {
    modes.add(match[1].toLowerCase() as TurnMode);
    text = text.slice(match[0].length);
  }
  return { text, modes: [...modes] };
}

export function modeInstruction(modes?: TurnMode[]) {
  // A combined request is a plan for the whole goal. Execution still needs approval.
  if (modes?.includes("plan"))
    return "\nCadrega Plan Mode for this turn: explore read-only. Do NOT edit files, run mutating or destructive commands, or take external actions. Present a structured step-by-step plan with milestones and verification steps. Stop for the person's approval before execution, even in Goal Mode.";
  if (modes?.includes("goal"))
    return "\nCadrega Goal Mode for this turn: treat the request as an end-to-end autonomous goal. Track durable milestones with set_goals when available, otherwise keep a checklist. Complete each milestone, run relevant real tests, builds and verification, fix failures and iterate. Respect permissions and scope. Continue until the entire goal is verified or genuinely blocked. Report evidence and any remaining blockers.";
  return "";
}
