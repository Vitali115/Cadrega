/** The little of MCP's JSON-RPC the Wallet reads, for a policy that holds whatever the agent sends. */

export const INITIALIZE_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "cadrega-wallet", version: "1.0.0" },
  },
});

export type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

/**
 * One message or a batch (older protocol versions allowed them). Undefined when it
 * is neither: such a body must stop here, because a server with a laxer parser may
 * read a call the policy never saw.
 */
export function parseMessages(body: Buffer): RpcMessage[] | undefined {
  try {
    const parsed = JSON.parse(body.toString("utf8"));
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry)) ? list : undefined;
  } catch {
    return undefined;
  }
}
/** `METHOD` next to `method`: some servers' parsers ignore case, and would read the other one. */
export function readsTwoWays(message: RpcMessage) {
  const variant = (value: object, name: string) => Object.keys(value).some((key) => key !== name && key.toLowerCase() === name);
  return variant(message, "method") || variant(message, "params") || (!!message.params && typeof message.params === "object" && variant(message.params, "name"));
}

/**
 * The text again, as what the policy checked: duplicate keys gone, and every number
 * exactly as written, because a tool's id past 2^53 must not round silently into another
 * record's.
 */
export function canonicalBody(text: string) {
  const { rawJSON } = JSON as unknown as { rawJSON(source: string): unknown };
  const reviver = (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && context?.source && String(value) !== context.source ? rawJSON(context.source) : value;
  return JSON.stringify(JSON.parse(text, reviver as never));
}

/** A number JavaScript would round. A local server's route parses and writes again, so such a call stops rather than reach the wrong record. */
export function hasInexactNumber(text: string) {
  let inexact = false;
  JSON.parse(text, ((_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && context?.source && /^-?\d+$/.test(context.source) && !Number.isSafeInteger(value)) inexact = true;
    return value;
  }) as never);
  return inexact;
}

export const toolResultError = (id: RpcMessage["id"], text: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result: { isError: true, content: [{ type: "text", text }] },
});
export const rpcError = (id: RpcMessage["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

/**
 * One answer changed, in the two forms Streamable HTTP allows: plain JSON or Server-Sent Events.
 * Other events pass as they came.
 */
export function rewriteAnswer(text: string, contentType: string, id: RpcMessage["id"], change: (message: any) => unknown | undefined) {
  const filter = (raw: string) => {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return raw;
    }
    if (message?.id !== id) return raw;
    const changed = change(message);
    return changed === undefined ? raw : JSON.stringify(changed);
  };
  if (!contentType.includes("text/event-stream")) return filter(text);
  return text
    .split(/\r?\n\r?\n/)
    .map((event) => {
      const lines = event.split(/\r?\n/);
      const data = lines.filter((line) => line.startsWith("data:"));
      if (!data.length) return event;
      const payload = data.map((line) => line.slice(5).replace(/^ /, "")).join("\n");
      const others = lines.filter((line) => !line.startsWith("data:"));
      return [...others, `data: ${filter(payload)}`].join("\n");
    })
    .join("\n\n");
}
/** The answer to a tools/list without the tools the person blocked. */
export function withoutBlockedTools(text: string, contentType: string, id: RpcMessage["id"], blocked: { has(name: string): boolean }) {
  return rewriteAnswer(text, contentType, id, (message) =>
    Array.isArray(message?.result?.tools) ? { ...message, result: { ...message.result, tools: message.result.tools.filter((tool: { name?: string }) => !blocked.has(tool?.name ?? "")) } } : undefined,
  );
}
/** Finds the result of one call in an answer, without changing anything. */
export function resultIn(text: string, contentType: string, id: RpcMessage["id"]) {
  let found: unknown;
  rewriteAnswer(text, contentType, id, (message) => {
    if (message?.result) found = message.result;
    return undefined;
  });
  return found;
}

/** `{{secret:arg:0}}` in a stored address or argument: the value was too sensitive to keep beside it. */
export const secretPlaceholder = (name: string) => `{{secret:${name}}}`;
export function fillSecrets(template: string, values: Record<string, string> | undefined) {
  return template.replace(/\{\{secret:([^}]+)\}\}/g, (whole, name: string) => values?.[name] ?? whole);
}
/** The same in an address, where a value has to stay one parameter. */
export function fillUrl(template: string, values: Record<string, string> | undefined) {
  return template.replace(/\{\{secret:([^}]+)\}\}/g, (whole, name: string) => {
    const value = values?.[name];
    return value === undefined ? whole : encodeURIComponent(value);
  });
}
