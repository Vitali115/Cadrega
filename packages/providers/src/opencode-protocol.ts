import { randomBytes } from "node:crypto";
import {
  answerValues,
  MAX_FAILURE_MESSAGE,
  TURN_SERVER,
  type Answers,
  type PermissionMode,
  type PermissionOption,
  type Question,
  type TurnFailure,
} from "@cadrega/contracts";
import { accountNeed } from "./failure";
import { inlineImages, isImage, skippedImagesText } from "./images";
import { attachmentText } from "./input";
import type { ProviderContext } from "./types";
import type { OpenCodeRule } from "./opencode-client";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";
import { ANTIGRAVITY_GATE, type AntigravityMcpServer } from "./antigravity-mcp-gate";

/* ------------------------------------------------------------------ permissions */

/** Always allowed, in every mode: reading, searching, planning, asking (T3 Code's set). */
const ALWAYS_ALLOWED = ["question", "read", "glob", "grep", "list", "lsp", "todowrite", "todoread", "task", "skill"] as const;
/** What a person decides in «ask»: commands, edits, the network, outside the workspace, loops. */
const RESTRICTED = ["bash", "edit", "webfetch", "websearch", "codesearch", "external_directory", "doom_loop"] as const;

/**
 * The session's ruleset for a Cadrega mode (last match wins; session rules win over the agent's
 * `build` defaults of `*: allow`). Deny rules come first: a child session copies only a parent's
 * deny rules at its creation, so a sub-agent stays closed until its own ruleset is installed
 * (`opencodeChildPermissionRules`). Full access is one rule.
 */
export function opencodePermissionRules(mode: PermissionMode = "ask"): OpenCodeRule[] {
  if (mode === "fullAccess") return [{ permission: "*", pattern: "*", action: "allow" }];
  const rules: OpenCodeRule[] = [
    { permission: "*", pattern: "*", action: "deny" },
    ...RESTRICTED.map((permission) => ({ permission, pattern: "*", action: "deny" as const })),
    { permission: "*", pattern: "*", action: "ask" },
    ...RESTRICTED.map((permission) => ({ permission, pattern: "*", action: "ask" as const })),
    ...ALWAYS_ALLOWED.map((permission) => ({ permission, pattern: "*", action: "allow" as const })),
    // Secrets in the workspace are asked for even when reading is free.
    { permission: "read", pattern: "*.env", action: "ask" },
    { permission: "read", pattern: "*.env.*", action: "ask" },
    { permission: "read", pattern: "*.env.example", action: "allow" },
  ];
  if (mode === "acceptEdits") rules.push({ permission: "edit", pattern: "*", action: "allow" });
  return rules;
}
const same = (a: OpenCodeRule, b: OpenCodeRule) => a.permission === b.permission && a.pattern === b.pattern && a.action === b.action;
/** A child's ruleset: the parent's whole, then the child's own restrictions (OpenCode denies it `task`). */
export function opencodeChildPermissionRules(mode: PermissionMode, childRules: readonly OpenCodeRule[] = []): OpenCodeRule[] {
  const parent = opencodePermissionRules(mode);
  const inherited = opencodePermissionRules("ask").concat(opencodePermissionRules("acceptEdits"), opencodePermissionRules("fullAccess"));
  const own = childRules.filter((rule) => rule && typeof rule.permission === "string" && !inherited.some((other) => same(rule, other)));
  return [...parent, ...own];
}

/** The choices of one OpenCode permission request, as Cadrega shows them. */
export function opencodePermissionOptions(always: readonly string[] = []): PermissionOption[] {
  const patterns = always.filter((p) => typeof p === "string" && p).slice(0, 8);
  return [
    { id: "reject", label: "Nega", allow: false, scope: "once" },
    { id: "once", label: "Consenti una volta", allow: true, scope: "once" },
    {
      id: "always",
      label: "Consenti sempre",
      allow: true,
      scope: "session",
      description: `${patterns.length ? `Regola nativa di OpenCode: ${patterns.join(", ")}. ` : ""}Vale per questa sessione OpenCode finché il suo processo resta aperto.`,
    },
  ];
}

/** The reply a Cadrega answer stands for: the option chosen, else once/reject by `allow`. */
export function opencodePermissionReply(answer: { allow: boolean; optionId?: string }): "once" | "always" | "reject" {
  if (!answer.allow) return "reject";
  return answer.optionId === "always" ? "always" : "once";
}

/* ------------------------------------------------------------------ MCP */

/** OpenCode's tool name for an MCP tool: `<sanitize(server)>_<sanitize(tool)>`. */
export const sanitizeOpencodeName = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_");

/** `<server>_<tool>` split by the longest known server (names as the person or Cadrega gave them). */
export function splitOpencodeTool(name: string, servers: Iterable<string>): { server: string; tool: string } | undefined {
  let best: string | undefined;
  for (const server of servers) {
    const prefix = `${sanitizeOpencodeName(server)}_`;
    if (name.length > prefix.length && name.startsWith(prefix) && (!best || prefix.length > sanitizeOpencodeName(best).length + 1))
      best = server;
  }
  return best ? { server: best, tool: name.slice(sanitizeOpencodeName(best).length + 1) } : undefined;
}

type McpAccess = Pick<ProviderContext, "browser" | "canvas" | "bots" | "pullRequests" | "imports" | "devices" | "orchestra" | "computers" | "turn" | "wallet">;
/** Cadrega's servers for this session, by the names every provider sees them under. */
export function opencodeMcpServers(c: McpAccess): Array<{ name: string; url: string; token: string }> {
  return (
    [
      ["cadrega_browser", c.browser],
      ["cadrega_canvas", c.canvas],
      ["cadrega_bots", c.bots],
      ["cadrega_pull_requests", c.pullRequests],
      ["cadrega_import", c.imports],
      ["cadrega_devices", c.devices],
      [ORCHESTRA_SERVER, c.orchestra],
      [COMPUTERS_SERVER, c.computers],
      [TURN_SERVER, c.turn],
      ...(c.wallet?.servers ?? []).map((server) => [server.name, { url: server.url, token: c.wallet!.token }] as const),
    ] as const
  ).flatMap(([name, access]) => (access ? [{ name, url: access.url, token: access.token }] : []));
}
/**
 * OpenCode 1.19.6 sends the schema of every MCP tool it is given with every request, with no cap of
 * its own (W9 probe: 561 tools, 947 KB in one request). The person's set on 2026-12-09 weighed 726 KB
 * (413 tools; wallet_vercel alone 296 tools, 570 KB; cadrega_canvas 76 KB), some 180k-230k tokens:
 * past big-pickle's compaction threshold (160k input - 20k reserved = 140k), so OpenCode compacted
 * after every answer, and compacted again after the answer to its own «Continue», without end.
 *
 * Cadrega therefore gives OpenCode whole servers under this weight, its own first, and the gate
 * (antigravity-mcp-gate.ts, `cadrega_tools`) to the rest: some 12k tokens at most, whatever the
 * Wallet holds, so even a 32k window keeps room for the conversation.
 */
export const OPENCODE_EAGER_BYTES = 48_000;
/** The gate's tools as OpenCode names them (`<server>_<tool>`). */
export const OPENCODE_GATE_CALL = `${ANTIGRAVITY_GATE}_call`;

type OpencodeMcpServer = ReturnType<typeof opencodeMcpServers>[number];
/** As the gate takes them: the HTTP shape of ACP, the Bearer in a header. */
export function opencodeGateServers(servers: readonly OpencodeMcpServer[]): AntigravityMcpServer[] {
  return servers.map((server) => ({
    type: "http",
    name: server.name,
    url: server.url,
    headers: [{ name: "Authorization", value: `Bearer ${server.token}` }],
  }));
}
/** Back from the gate's plan: what OpenCode is given, the gate included. */
export function opencodeGatedServers(planned: readonly AntigravityMcpServer[]): OpencodeMcpServer[] {
  return planned.map((server) => ({
    name: server.name,
    url: server.url,
    token: (server.headers.find((header) => header.name === "Authorization")?.value ?? "").replace(/^Bearer\s+/, ""),
  }));
}
/** What the model reads of the servers behind the gate: their tools are not among its own. */
export function opencodeGateInstruction(held: readonly string[]): string | undefined {
  if (!held.length) return undefined;
  return [
    `MCP servers of this chat whose tools are not declared to you: ${held.join(", ")}.`,
    `Reach their tools only through ${ANTIGRAVITY_GATE}: \`${ANTIGRAVITY_GATE}_list\` finds them, \`${ANTIGRAVITY_GATE}_schema\` reads a tool's input,`,
    `\`${OPENCODE_GATE_CALL}\` calls it with \`server\`, \`tool\` and \`arguments\`. A tool of these servers named elsewhere`,
    `(\`<server>_<tool>\`, or by its own name) is called this way.`,
  ].join(" ");
}

/** The inline config (`OPENCODE_CONFIG_CONTENT`) that gives the per-chat server Cadrega's MCP servers. */
export function opencodeMcpConfig(servers: ReturnType<typeof opencodeMcpServers>): Record<string, unknown> | undefined {
  if (!servers.length) return undefined;
  return {
    mcp: Object.fromEntries(
      servers.map((server) => [
        server.name,
        { type: "remote", url: server.url, enabled: true, oauth: false, headers: { Authorization: `Bearer ${server.token}` } },
      ]),
    ),
  };
}

/* ------------------------------------------------------------------ prompt */

/** `providerID/modelID` (the model id may hold more slashes). */
export function splitOpencodeModel(model: string | undefined): { providerID: string; modelID: string } | undefined {
  const at = model?.indexOf("/") ?? -1;
  if (!model || at <= 0 || at === model.length - 1) return undefined;
  return { providerID: model.slice(0, at), modelID: model.slice(at + 1) };
}

let lastTime = 0;
let counter = 0;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/**
 * A message id OpenCode orders after every earlier one, as its own `Identifier.ascending`: `msg_`,
 * six bytes of (milliseconds × 4096 + counter), fourteen base62 characters.
 */
export function opencodeMessageId(now = Date.now()) {
  if (now !== lastTime) {
    lastTime = now;
    counter = 0;
  }
  counter++;
  const value = BigInt(now) * 0x1000n + BigInt(counter);
  const bytes = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) bytes[i] = Number((value >> BigInt(40 - 8 * i)) & 0xffn);
  const random = randomBytes(14);
  let tail = "";
  for (let i = 0; i < 14; i++) tail += BASE62[random[i]! % 62];
  return `msg_${bytes.toString("hex")}${tail}`;
}

/** The parts of one message: its text (with the attachments' paths) and the images it can take inline. */
export async function opencodeParts(
  c: Pick<ProviderContext, "text" | "attachments">,
  images: boolean,
): Promise<Array<Record<string, unknown>>> {
  const inline = images
    ? await inlineImages(c.attachments ?? [])
    : { images: [], skipped: (c.attachments ?? []).filter(isImage) };
  return [
    { type: "text", text: c.text + attachmentText(c) + skippedImagesText(inline.skipped) },
    ...inline.images.map(({ attachment, type, data }) => ({
      type: "file",
      mime: type,
      filename: attachment.name,
      url: `data:${type};base64,${data.toString("base64")}`,
    })),
  ];
}

/* ------------------------------------------------------------------ questions */

const slug = (value: unknown) =>
  (typeof value === "string" ? value : "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
/** OpenCode's `question.asked` questions as Cadrega's: ids by position and header, labels as options. */
export function opencodeQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).flatMap((q, index): Question[] => {
    if (!q || typeof q.question !== "string" || !q.question.trim()) return [];
    const options = Array.isArray(q.options) ? q.options.filter((o: any) => typeof o?.label === "string") : [];
    return [
      {
        id: `question-${index}${slug(q.header) ? `-${slug(q.header)}` : ""}`,
        question: q.question,
        options: options.map((o: any) => o.label),
        descriptions: Object.fromEntries(
          options.filter((o: any) => typeof o.description === "string" && o.description).map((o: any) => [o.label, o.description]),
        ),
        multiSelect: q.multiple === true,
        required: true,
        allowCustomAnswer: q.custom !== false,
      },
    ];
  });
}
/** One array of labels (or free text) per question, in OpenCode's order. */
export function opencodeAnswers(questions: Question[], answers: Answers = {}): string[][] {
  return questions.map((q) => answerValues(answers[q.id]).filter((value) => value.trim()));
}

/* ------------------------------------------------------------------ failures */

const clip = (text: string) => (text.length > MAX_FAILURE_MESSAGE ? text.slice(0, MAX_FAILURE_MESSAGE) : text);
const record = (value: unknown): Record<string, any> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {});

/** The provider's own code inside an API answer's body (`error.code`/`error.type`), when it is JSON. */
function bodyCode(body: unknown): { code?: string; message?: string } {
  if (typeof body !== "string" || !body.trim().startsWith("{")) return {};
  try {
    const value = record(JSON.parse(body));
    const error = record(value.error);
    const code = [error.code, error.type, value.code, value.type].find((v) => typeof v === "string" && v);
    const message = [error.message, value.message].find((v) => typeof v === "string" && v);
    return { ...(code ? { code } : {}), ...(message ? { message } : {}) };
  } catch {
    return {};
  }
}

/** True for the error an abort leaves: never a failure. */
export const opencodeAborted = (error: unknown) => record(error).name === "MessageAbortedError";

/**
 * A failure OpenCode stated (`AssistantMessage.error`, `session.error`), classified by its name,
 * status and the provider's code only. Undefined for an abort.
 */
export function opencodeFailure(error: unknown): TurnFailure | undefined {
  const e = record(error), data = record(e.data);
  const name = typeof e.name === "string" ? e.name : "UnknownError";
  if (name === "MessageAbortedError") return undefined;
  const status = typeof data.statusCode === "number" ? data.statusCode : undefined;
  const fromBody = bodyCode(data.responseBody);
  const raw = typeof data.message === "string" && data.message && data.message !== "<none>" ? data.message : fromBody.message;
  const message = clip(
    [raw ?? (typeof e.message === "string" ? e.message : `OpenCode turn failed (${name})`), status ? `(HTTP ${status})` : ""].filter(Boolean).join(" "),
  );
  const code = fromBody.code ?? (status !== undefined ? `http_${status}` : name);
  const base = { message, code, evidence: "structured" as const };
  if (name === "ProviderAuthError") {
    const need = accountNeed({ code: fromBody.code ?? "unauthorized", status: status ?? 401 });
    return { ...base, class: "auth", retryable: false, ...(need ? { need } : {}) };
  }
  if (name === "ContextOverflowError") return { ...base, class: "context_limit", retryable: false };
  if (name === "APIError") {
    const need = accountNeed({ code: fromBody.code, status });
    if (status === 401 || status === 402 || status === 403 || need)
      return { ...base, class: "auth", retryable: false, ...(need ? { need } : {}) };
    if (fromBody.code && /quota|usage_limit|insufficient/i.test(fromBody.code)) return { ...base, class: "usage_limit", retryable: false };
    if (status === 429) return { ...base, class: "rate_limit", retryable: true };
    return { ...base, class: "provider", retryable: data.isRetryable === true || status === 503 || status === 529 };
  }
  return { ...base, class: "provider", retryable: false };
}

/** A transport failure (the server, its stream, its HTTP answers), never the provider's model. */
export function opencodeTransportFailure(error: unknown): TurnFailure {
  const message = error instanceof Error ? error.message : String(error);
  return { class: "transport", message: clip(message || "OpenCode stopped answering"), evidence: "structured", retryable: true };
}
