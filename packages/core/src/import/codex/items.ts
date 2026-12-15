import type { SourceImage } from "../source";

/**
 * Codex's rollout items (`event_msg/item_completed`, snake case, as the core
 * writes them) in the shape its app-server sends live (camel case), so that
 * Cadrega's own Codex normalizer turns them into the same rows a live chat has.
 * Tool output is cut: its head and tail stay, the middle stays in the original.
 */
export const OUTPUT_HEAD = 2048;
export const OUTPUT_TAIL = 1024;

export function cutOutput(text: string, cut: { chars: number }): string {
  if (text.length <= OUTPUT_HEAD + OUTPUT_TAIL + 256) return text;
  // Never split a surrogate pair at either edge.
  let head = OUTPUT_HEAD;
  if (/[\ud800-\udbff]/.test(text[head - 1] ?? "")) head--;
  let tail = text.length - OUTPUT_TAIL;
  if (/[\udc00-\udfff]/.test(text[tail] ?? "")) tail++;
  const left = tail - head;
  cut.chars += left;
  return `${text.slice(0, head)}\n\n… ${left.toLocaleString("it-IT")} caratteri non importati: sono nel thread originale di Codex …\n\n${text.slice(tail)}`;
}

const seconds = (d: unknown): number | undefined => {
  if (typeof d === "number") return d;
  if (d && typeof d === "object" && "secs" in d)
    return Math.round(Number((d as any).secs ?? 0) * 1000 + Number((d as any).nanos ?? 0) / 1e6);
  return undefined;
};
const text = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((c: any) => (typeof c?.text === "string" ? c.text : ""))
        .filter(Boolean)
        .join("\n")
    : typeof content === "string"
      ? content
      : "";

/** A command Codex ran through a shell: the script, not `bash -lc`. */
export function commandLine(command: unknown): string {
  if (typeof command === "string") return command;
  if (!Array.isArray(command)) return "";
  const argv = command.map(String);
  if (argv.length >= 3 && /(^|\/)(ba|z|da)?sh$/.test(argv[0]!) && /^-l?c$/.test(argv[1]!)) return argv.slice(2).join(" ");
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(" ");
}

/** The person's message: its words and the images it carried. */
export function userMessage(item: any): { text: string; images: SourceImage[] } {
  const images: SourceImage[] = [];
  const words: string[] = [];
  for (const [i, c] of (Array.isArray(item?.content) ? item.content : []).entries()) {
    const type = String(c?.type ?? "");
    if (typeof c?.text === "string" && (type === "text" || type === "input_text" || type === "Text")) words.push(c.text);
    const url = c?.image_url ?? c?.url;
    if (typeof url === "string" && url.startsWith("data:image/")) {
      const m = /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(url);
      if (m) images.push({ kind: "data", data: Buffer.from(m[2]!, "base64"), name: `immagine-${i + 1}.${m[1]!.split("/")[1]!.replace("jpeg", "jpg")}` });
    } else if (typeof c?.path === "string" && (type === "local_image" || type === "localImage" || type === "image")) images.push({ kind: "file", path: c.path });
  }
  return { text: words.join("\n"), images };
}

/** Rollout item to the live item shape, or null when Codex shows nothing for it. */
export function liveItem(item: any, cut: { chars: number }): Record<string, unknown> | null {
  const type = String(item?.type ?? "");
  const id = String(item?.id ?? "");
  if (!id) return null;
  switch (type) {
    case "AgentMessage": {
      let body = text(item.content);
      // A question Codex asked with choices: its title and choices, as the app shows them.
      if (Array.isArray(item.questions) && item.questions.length)
        body += (body ? "\n\n" : "") + item.questions.map((q: any) => `**${q.title ?? ""}**\n${(q.options ?? []).map((o: unknown) => `- ${String(o)}`).join("\n")}`).join("\n\n");
      if (!body.trim()) return null;
      return { type: "agentMessage", id, text: body, ...(item.phase ? { phase: item.phase } : {}) };
    }
    case "Reasoning": {
      const summary = (Array.isArray(item.summary_text) ? item.summary_text : []).map(String).filter((s: string) => s.trim());
      // Encrypted thinking and raw reasoning are the model's, not shown by Codex: only summaries come.
      if (!summary.length) return null;
      return { type: "reasoning", id, summary, content: [] };
    }
    case "CommandExecution": {
      const output = typeof item.aggregated_output === "string" ? item.aggregated_output : [item.stdout, item.stderr].filter((s) => typeof s === "string" && s).join("\n");
      return {
        type: "commandExecution",
        id,
        command: commandLine(item.command),
        cwd: item.cwd,
        status: item.status ?? "completed",
        exitCode: item.exit_code ?? null,
        durationMs: seconds(item.duration) ?? null,
        aggregatedOutput: cutOutput(output, cut),
      };
    }
    case "FileChange": {
      const changes = Array.isArray(item.changes)
        ? item.changes
        : Object.entries(item.changes ?? {}).map(([path, change]: [string, any]) => ({
            path,
            kind: { type: change?.type ?? "update", ...(change?.move_path ? { move_path: change.move_path } : {}) },
            diff: typeof change?.unified_diff === "string" ? change.unified_diff : typeof change?.content === "string" ? change.content : undefined,
          }));
      return { type: "fileChange", id, status: item.status ?? "completed", changes: changes.slice(0, 32) };
    }
    case "McpToolCall": {
      const result = item.result?.Ok ?? item.result;
      const failed = item.result?.Err ?? (result?.isError ? text(result.content) : undefined);
      const content = (Array.isArray(result?.content) ? result.content : []).map((c: any) =>
        c?.type === "text" && typeof c.text === "string" ? { ...c, text: cutOutput(c.text, cut) } : c,
      );
      // Codex's own `_meta` (a browser's tool surface, its screenshots) is left in the original:
      // the app does not show it, and it is most of a browsing thread's size.
      let structured = result?.structuredContent;
      if (structured !== undefined && JSON.stringify(structured).length > OUTPUT_HEAD) structured = undefined;
      return {
        type: "mcpToolCall",
        id,
        server: item.server ?? "",
        tool: item.tool ?? "",
        arguments: item.arguments ?? null,
        status: failed ? "failed" : (item.status ?? "completed"),
        durationMs: seconds(item.duration) ?? null,
        result: result ? { content, ...(structured !== undefined ? { structuredContent: structured } : {}) } : null,
        ...(failed ? { error: { message: cutOutput(typeof failed === "string" ? failed : JSON.stringify(failed), cut) } } : {}),
      };
    }
    case "Extension": {
      const kind = String(item.kind ?? "");
      if (kind === "web.search") {
        const results = (Array.isArray(item.results) ? item.results : []).slice(0, 20).map((r: any) => ({ title: r?.title, url: r?.url }));
        return { type: "webSearch", id, query: item.query ?? item.action?.query ?? (item.action?.queries ?? [])[0] ?? "", action: { type: "search", query: item.action?.query ?? item.query, ...(item.action?.queries ? { queries: item.action.queries } : {}) }, results };
      }
      // A pause Codex took (clock.sleep) and the like: nothing to read.
      if (kind.startsWith("clock.")) return null;
      return { type: kind || "extension", ...trim(item, cut), id };
    }
    case "ImageView":
      return { type: "imageView", id, path: item.path };
    case "ImageGeneration":
      return { type: "imageGeneration", id, savedPath: item.saved_path ?? item.path, revisedPrompt: item.revised_prompt };
    case "ContextCompaction":
      return { type: "contextCompaction", id };
    case "Plan":
      return { type: "plan", id, text: item.text ?? text(item.content) };
    case "SubAgentActivity":
      return { type: "subAgentActivity", id, kind: item.kind, agentThreadId: item.agent_thread_id, agentPath: item.agent_path };
    case "CollabAgentToolCall":
      return {
        type: "collabAgentToolCall",
        id,
        tool: item.tool,
        status: item.status ?? "completed",
        senderThreadId: item.sender_thread_id,
        receiverThreadIds: item.receiver_thread_ids ?? [],
        ...(item.prompt ? { prompt: String(item.prompt) } : {}),
        ...(item.agents_states && Object.keys(item.agents_states).length ? { agentsStates: item.agents_states } : {}),
      };
    case "UserMessage":
      return null;
    default:
      return { type: type ? type[0]!.toLowerCase() + type.slice(1) : "unknown", ...trim(item, cut), id };
  }
}

/** An item the normalizer only shows as details: its long strings cut. */
function trim(item: any, cut: { chars: number }) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item ?? {})) {
    if (key === "type") continue;
    out[key] = typeof value === "string" ? cutOutput(value, cut) : value;
  }
  const size = JSON.stringify(out).length;
  return size > 4 * OUTPUT_HEAD ? { id: item.id, note: `${size.toLocaleString("it-IT")} caratteri non importati: sono nel thread originale di Codex` } : out;
}

/** Threads a parent's item hands work to: a sub-agent started, or spoken to again. */
export function activatedThreads(item: any): string[] {
  if (item?.type === "SubAgentActivity" && (item.kind === "started" || item.kind === "interacted") && typeof item.agent_thread_id === "string")
    return [item.agent_thread_id];
  if (item?.type === "CollabAgentToolCall" && /^(spawn_?agent|send_?input|resume_?agent|send_?message)$/i.test(String(item.tool ?? "")))
    return (item.receiver_thread_ids ?? []).filter((t: unknown): t is string => typeof t === "string");
  return [];
}

/* ------------------------------------------------------------------ legacy */

/**
 * Context Codex sent as a user message (AGENTS.md, the environment, a shell
 * command's echo): in older rollouts only the response items carry the
 * person's words, mixed with these, which are not theirs.
 */
export function injectedContext(text: string) {
  return /^\s*<(environment_context|user_instructions|user_shell_command|turn_aborted|permissions|developer_instructions|instructions)\b/i.test(text) || /^\s*# AGENTS\.md instructions\b/i.test(text) || /^\s*<\w+_(instructions|context)>/.test(text);
}

const SHELLS = /^(shell|shell_command|local_shell|container\.exec|exec_command|unified_exec)$/;
const json = (value: unknown) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};
/** A tool's output as older Codex stored it: a string, a JSON string with `output` and `metadata`, or content items. */
function legacyOutput(output: unknown): { text: string; exitCode?: number; failed?: boolean } {
  const value = json(output);
  if (typeof value === "string") return { text: value };
  if (Array.isArray(value)) return { text: text(value) };
  if (value && typeof value === "object") {
    const o = value as any;
    const body = typeof o.output === "string" ? o.output : typeof o.content === "string" ? o.content : Array.isArray(o.content) ? text(o.content) : JSON.stringify(o);
    const exit = o.metadata?.exit_code ?? o.exit_code;
    return { text: body, ...(typeof exit === "number" ? { exitCode: exit } : {}), ...(o.success === false ? { failed: true } : {}) };
  }
  return { text: "" };
}
/** The files an apply_patch touched, each with its own section of the patch. */
function patchChanges(patch: string) {
  const changes: { path: string; kind: { type: string; move_path?: string }; diff: string }[] = [];
  let current: (typeof changes)[number] | null = null;
  for (const line of patch.split("\n")) {
    const m = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (m) {
      current = { path: m[2]!.trim(), kind: { type: m[1]!.toLowerCase() }, diff: "" };
      changes.push(current);
      continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && current) {
      current.kind.move_path = move[1]!.trim();
      continue;
    }
    if (current && !/^\*\*\* (Begin|End) Patch/.test(line)) current.diff += line + "\n";
  }
  return changes.slice(0, 32);
}

/**
 * A tool call of an older rollout (`function_call`, `custom_tool_call`,
 * `local_shell_call` with its `*_output`) in the live shape: a shell command,
 * a patch, a web search, or any other tool with its input and output.
 */
export function legacyCall(call: { id: string; type: string; name?: string; arguments?: unknown; input?: unknown; action?: any }, output: unknown, cut: { chars: number }): Record<string, unknown> | null {
  const out = output === undefined ? undefined : legacyOutput(output);
  const status = out === undefined ? "interrupted" : out.failed || (out.exitCode !== undefined && out.exitCode !== 0) ? "failed" : "completed";
  if (call.type === "web_search_call") {
    const query = call.action?.query ?? (call.action?.queries ?? [])[0] ?? "";
    return { type: "webSearch", id: call.id, query, action: { type: "search", query } };
  }
  const args = json(call.arguments ?? call.input) as any;
  const name = String(call.name ?? (call.type === "local_shell_call" ? "local_shell" : "tool"));
  if (call.type === "local_shell_call" || SHELLS.test(name)) {
    const command = call.action?.command ?? args?.command ?? args?.cmd ?? "";
    return {
      type: "commandExecution",
      id: call.id,
      command: commandLine(command),
      cwd: call.action?.working_directory ?? args?.workdir ?? args?.cwd,
      status,
      exitCode: out?.exitCode ?? null,
      aggregatedOutput: cutOutput(out?.text ?? "", cut),
    };
  }
  if (name === "apply_patch") {
    const patch = typeof args === "string" ? args : String(args?.input ?? args?.patch ?? "");
    const changes = patchChanges(patch);
    if (changes.length) return { type: "fileChange", id: call.id, status, changes };
  }
  return {
    type: "dynamicToolCall",
    id: call.id,
    tool: name,
    arguments: typeof args === "string" ? { input: cutOutput(args, cut) } : (args ?? null),
    status,
    ...(out ? { contentItems: [{ type: "text", text: cutOutput(out.text, cut) }] } : {}),
  };
}
