import type { Activity, PartDescriptor } from "@cadrega/contracts";
export const part = (
  id: string,
  kind: PartDescriptor["kind"],
  format: PartDescriptor["format"] = "text",
  label?: string,
): PartDescriptor => ({ id, kind, format, ...(label ? { label } : {}) });
export const json = (value: unknown) =>
  JSON.stringify(
    value ?? null,
    function (key, value) {
      if (
        (key === "base64" ||
          (key === "data" &&
            (this.type === "base64" ||
              this.type === "image" ||
              this.type === "audio" ||
              this.media_type ||
              this.mimeType))) &&
        typeof value === "string" &&
        value.length > 4096
      )
        return `[binary payload omitted: ${value.length} characters]`;
      return value;
    },
    2,
  );
export const outputText = (content: unknown): string =>
  typeof content === "string" ? content : json(content);
const list = (values: unknown[]) =>
  values
    .filter((v): v is string => typeof v === "string" && !!v)
    .slice(0, 32)
    .map((v) => v.slice(0, 2048));
/** Classification uses provider fields/tool identity, never guesses execution from prose. */
export function toolActivity(name: string, input: any = {}): Activity {
  const lower = name.toLowerCase();
  const kind: Activity["kind"] =
    /^(bash|shell|exec_command|write_stdin|commandexecution)$/.test(lower)
      ? "command"
      : /^(read|readfile|read_file)$/.test(lower)
        ? "file.read"
        : /^(edit|write|multiedit|apply_patch|filechange|notebookedit)$/.test(
              lower,
            )
          ? "file.change"
          : /^(grep|glob|search|codesearch)$/.test(lower)
            ? "search"
            : /^(websearch|webfetch|web_search|web_fetch|web.run)$/.test(lower)
              ? "web"
              : /^(agent|task|spawnagent)$/.test(lower)
                ? "agent"
                : /^(todowrite|updatetodo|update_plan|plan|exitplanmode)$/.test(
                      lower,
                    )
                  ? "plan"
                  : lower.startsWith("mcp__")
                    ? "mcp"
                    : "tool";
  const path = input.file_path ?? input.path ?? input.notebook_path,
    command = input.command ?? input.cmd;
  const queries = list([input.query, input.pattern, input.search_query]),
    urls = list([input.url]),
    mcp = name.split("__");
  return {
    kind,
    ...(kind === "plan"
      ? { planActionable: lower === "exitplanmode" || lower === "plan" }
      : {}),
    tool: name.slice(0, 160),
    ...(kind === "mcp" && mcp.length > 2
      ? { server: mcp[1]?.slice(0, 160) }
      : {}),
    ...(typeof command === "string" ? { command: command.slice(0, 4096) } : {}),
    ...(typeof input.cwd === "string" ? { cwd: input.cwd.slice(0, 2048) } : {}),
    ...(typeof path === "string"
      ? {
          files: [
            {
              path: path.slice(0, 2048),
              operation: kind === "file.read" ? "read" : name,
            },
          ],
        }
      : {}),
    ...(queries.length ? { queries } : {}),
    ...(urls.length ? { urls } : {}),
    ...(kind === "agent" && typeof input.model === "string" && input.model.trim()
      ? { requestedModel: input.model.trim().slice(0, 120) }
      : {}),
    ...(kind === "agent" && typeof input.effort === "string" && input.effort.trim()
      ? { effort: input.effort.trim().slice(0, 40) }
      : {}),
  };
}
