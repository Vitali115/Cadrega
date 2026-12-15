// What the helper logs never carries the core's token (docs/shell.md, "The app bundle"): from a
// bundle its output is the person's log. One function, `redact`, rewrites whatever is logged:
// an address of the core keeps its origin and path but loses its query and fragment (where the
// token is), and every secret the core announced is replaced. `installConsoleRedaction` puts it
// in front of console's methods, so every catch and debug line goes through it.

const known = { origins: new Set<string>(), secrets: new Set<string>() };

/** The core's address and secrets, as `core.ready` says them: from now on never logged whole. */
export function knowCore(url: string, ...secrets: string[]) {
  try {
    known.origins.add(new URL(url).origin);
  } catch {
    /* no address to know */
  }
  for (const secret of secrets) if (secret && secret.length >= 8) known.secrets.add(secret);
}

/** An address said in a log: its origin and path, never its query or fragment. */
export function safeAddress(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "(an address)";
  }
}

/** A failed load said in a log: its code, never its message (which repeats the address whole). */
export function loadFailure(error: unknown, url: string): string {
  const e = (error ?? {}) as { code?: unknown; errno?: unknown; name?: unknown };
  const code = typeof e.code === "string" || typeof e.code === "number" ? e.code : typeof e.errno === "number" ? e.errno : typeof e.name === "string" ? e.name : "Error";
  return `${String(code)} at ${safeAddress(url)}`;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A secret as a diagnostic may carry it: each character as itself or percent-encoded (in either
 * case of hex), and a line folded anywhere inside it. The redactor is the net; diagnostics keep
 * secrets out at their source (`loadFailure`, `safeAddress`).
 */
const patterns = new Map<string, RegExp>();
function patternOf(secret: string): RegExp {
  let pattern = patterns.get(secret);
  if (!pattern) {
    const one = (c: string) => {
      const hex = c.charCodeAt(0).toString(16).padStart(2, "0");
      return `(?:${escaped(c)}|%(?:${hex}|${hex.toUpperCase()}))`;
    };
    pattern = new RegExp([...secret].map(one).join("(?:\\r?\\n[ \\t]*)?"), "g");
    patterns.set(secret, pattern);
  }
  return pattern;
}

/** Text as it may be logged: the core's addresses without query or fragment, its secrets replaced. */
export function redact(text: string): string {
  let out = text;
  for (const origin of known.origins) out = out.replace(new RegExp(`${escaped(origin)}[^\\s'"\`)>]*`, "g"), (address) => safeAddress(address));
  for (const secret of known.secrets) out = out.replace(patternOf(secret), "(secret)");
  return out;
}

/** An object as a line of the log (JSON where it can be, else its own string). */
function describe(value: object): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** One argument of a console call, as it may be logged. */
function redactArgument(argument: unknown): unknown {
  if (typeof argument === "string") return redact(argument);
  if (argument instanceof Error) return redact(argument.stack ?? `${argument.name}: ${argument.message}`);
  if (argument && typeof argument === "object") return redact(describe(argument));
  return argument;
}

/** Every console method the helper uses goes through `redact`. */
export function installConsoleRedaction(target: Console = console) {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = target[level].bind(target);
    target[level] = (...args: unknown[]) => original(...args.map(redactArgument));
  }
}
