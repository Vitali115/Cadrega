import { personEnvironment } from "../../../shared/src/person-environment";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, dirname, join } from "node:path";
import { APP_SERVER_PREFIX, WALLET_SERVER_PREFIX, type WalletTransport } from "@cadrega/contracts";
import { scrubSecrets } from "../../../shared/src/secrets";
import { secretPlaceholder } from "./protocol";

/**
 * The MCP servers other apps on this computer know (docs/wallet.md). It reads and
 * never reaches out, and what it returns to the page has names and shapes only:
 * values are read again when the person imports, from the file, by key.
 */

export type ScanPlaces = { home: string; appData: string; roots: string[]; env: Record<string, string | undefined> };
export const defaultPlaces = (roots: string[]): ScanPlaces => ({
  home: homedir(),
  appData: platform() === "darwin" ? join(homedir(), "Library/Application Support") : join(homedir(), ".config"),
  roots,
  env: personEnvironment(),
});

type Format = "json" | "jsonc" | "toml";
type Place = {
  source: string;
  path: string;
  format: Format;
  containers: string[][];
  /** The project a file belongs to: what it defines is offered there and nowhere else. */
  root?: string;
  /** A file in a repository is someone else's writing: it does not get to read this computer's environment. */
  untrusted?: boolean;
};

async function homes(root: string, file: string) {
  // <kind>-accounts/<install>/<account>/<file>: Cadrega's own account homes.
  const found: string[] = [];
  const installs = await readdir(root).catch(() => [] as string[]);
  for (const install of installs) {
    const accounts = await readdir(join(root, install)).catch(() => [] as string[]);
    for (const account of accounts) found.push(join(root, install, account, file));
  }
  return found;
}

async function places(where: ScanPlaces): Promise<Place[]> {
  const { home, appData, roots, env } = where;
  const claudeProjects = (path: string, source: string): Place => ({ source, path, format: "json", containers: [["mcpServers"], ["projects", "*", "mcpServers"]] });
  const list: Place[] = [
    claudeProjects(join(home, ".claude.json"), "Claude Code"),
    { source: "Claude Desktop", path: join(appData, "Claude/claude_desktop_config.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Cursor", path: join(home, ".cursor/mcp.json"), format: "json", containers: [["mcpServers"]] },
    { source: "VS Code", path: join(appData, "Code/User/mcp.json"), format: "jsonc", containers: [["servers"]] },
    { source: "VS Code", path: join(appData, "Code/User/settings.json"), format: "jsonc", containers: [["mcp", "servers"]] },
    { source: "Windsurf", path: join(home, ".codeium/windsurf/mcp_config.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Antigravity", path: join(home, ".gemini/antigravity/mcp_config.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Gemini CLI", path: join(home, ".gemini/settings.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Zed", path: join(home, ".config/zed/settings.json"), format: "jsonc", containers: [["context_servers"]] },
    { source: "OpenCode", path: join(home, ".config/opencode/opencode.json"), format: "jsonc", containers: [["mcp"]] },
    { source: "Grok", path: join(home, ".grok/mcp.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Cline", path: join(appData, "Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json"), format: "json", containers: [["mcpServers"]] },
    { source: "Codex", path: join(env.CODEX_HOME?.trim() || join(home, ".codex"), "config.toml"), format: "toml", containers: [["mcp_servers"]] },
  ];
  if (env.CLAUDE_CONFIG_DIR?.trim()) list.push(claudeProjects(join(env.CLAUDE_CONFIG_DIR.trim(), ".claude.json"), "Claude Code"));
  for (const path of await homes(join(home, ".cadrega/claude-accounts"), ".claude.json")) list.push(claudeProjects(path, "Claude Code"));
  for (const path of await homes(join(home, ".cadrega/codex-accounts"), "config.toml")) list.push({ source: "Codex", path, format: "toml", containers: [["mcp_servers"]] });
  for (const root of roots.slice(0, 200)) {
    list.push({ source: "This project", path: join(root, ".mcp.json"), format: "json", containers: [["mcpServers"]], root, untrusted: true });
    list.push({ source: "Cursor", path: join(root, ".cursor/mcp.json"), format: "json", containers: [["mcpServers"]], root, untrusted: true });
    list.push({ source: "VS Code", path: join(root, ".vscode/mcp.json"), format: "jsonc", containers: [["servers"]], root, untrusted: true });
  }
  const seen = new Set<string>();
  return list.filter((place) => (seen.has(place.path) ? false : (seen.add(place.path), true)));
}

/** Comments, then trailing commas, each outside strings: VS Code's and Zed's files have them, sometimes one after the other. */
export function stripJsonc(text: string) {
  const skipString = (from: string, at: number) => {
    let i = at + 1;
    while (i < from.length && from[i] !== '"') i += from[i] === "\\" ? 2 : 1;
    return i;
  };
  let code = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const end = skipString(text, i);
      code += text.slice(i, end + 1);
      i = end;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      code += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else code += c;
  }
  let out = "";
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!;
    if (c === '"') {
      const end = skipString(code, i);
      out += code.slice(i, end + 1);
      i = end;
    } else if (c === ",") {
      let next = i + 1;
      while (/\s/.test(code[next] ?? "")) next++;
      if (code[next] !== "}" && code[next] !== "]") out += c;
    } else out += c;
  }
  return out;
}

/** `[table]`, and a bracket inside a quoted key does not end it: `[projects."/x/[slug]"]`. */
const TOML_HEADER = /^\[((?:[^\[\]"']|"(?:[^"\\]|\\.)*"|'[^']*')+)\]$/;
/** Names a config could use to reach Object.prototype: never a server, never a key. */
const UNSAFE_KEY = /^(?:__proto__|constructor|prototype)$/;
function tomlPath(text: string) {
  const parts: string[] = [];
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|([^.\s]+)/g)) parts.push(match[1] ?? match[2] ?? match[3]!);
  return parts;
}
const tomlLine = (line: string) => {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "#") return line.slice(0, i);
  }
  return line;
};
/**
 * The part of TOML a Codex config uses for its servers: tables, dotted keys, strings,
 * arrays of them and inline tables. What it does not understand it skips, since a
 * config has other sections that are none of the Wallet's business.
 */
export function readCodexServers(text: string): Record<string, Record<string, unknown>> {
  const root: Record<string, unknown> = Object.create(null);
  const inside = (from: Record<string, unknown>, path: string[]) => {
    let at: Record<string, unknown> | undefined = from;
    for (const part of path) {
      if (UNSAFE_KEY.test(part)) return undefined;
      const next: unknown = at[part];
      if (next === undefined) at = at[part] = Object.create(null) as Record<string, unknown>;
      else if (next && typeof next === "object" && !Array.isArray(next)) at = next as Record<string, unknown>;
      else return undefined;
    }
    return at;
  };
  let target: Record<string, unknown> | undefined = root;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = tomlLine(lines[i]!).trim();
    if (!line) continue;
    const header = TOML_HEADER.exec(line);
    if (header) {
      target = inside(root, tomlPath(header[1]!));
      continue;
    }
    if (line.startsWith("[")) {
      target = undefined;
      continue;
    }
    const assignment = /^((?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/.exec(line);
    if (!assignment || !target) continue;
    let value = assignment[2]!;
    // An array or inline table may run over several lines.
    while (unbalanced(value) && i + 1 < lines.length) value += " " + tomlLine(lines[++i]!).trim();
    const path = tomlPath(assignment[1]!);
    const holder = inside(target, path.slice(0, -1));
    const key = path.at(-1)!;
    if (holder && !UNSAFE_KEY.test(key)) holder[key] = parseTomlValue(value.trim());
  }
  const servers = root.mcp_servers;
  return servers && typeof servers === "object" ? (servers as Record<string, Record<string, unknown>>) : {};
}
function unbalanced(text: string) {
  let depth = 0,
    quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth > 0;
}
function parseTomlValue(text: string): unknown {
  let at = 0;
  const space = () => {
    while (/\s/.test(text[at] ?? "")) at++;
  };
  const value = (): unknown => {
    space();
    const c = text[at];
    if (c === '"') {
      const start = at++;
      while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
      at++;
      try {
        return JSON.parse(text.slice(start, at));
      } catch {
        return text.slice(start + 1, at - 1);
      }
    }
    if (c === "'") {
      const end = text.indexOf("'", at + 1);
      const found = text.slice(at + 1, end < 0 ? undefined : end);
      at = end < 0 ? text.length : end + 1;
      return found;
    }
    if (c === "[") {
      at++;
      const list: unknown[] = [];
      for (;;) {
        space();
        if (at >= text.length) return list;
        if (text[at] === "]") {
          at++;
          return list;
        }
        list.push(value());
        space();
        if (text[at] === ",") at++;
      }
    }
    if (c === "{") {
      at++;
      const table: Record<string, unknown> = Object.create(null);
      for (;;) {
        space();
        if (at >= text.length) return table;
        if (text[at] === "}") {
          at++;
          return table;
        }
        const key = /^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=/.exec(text.slice(at));
        if (!key) return table;
        at += key[0].length;
        const name = key[1]!.replace(/^["']|["']$/g, "");
        const inner = value();
        if (!UNSAFE_KEY.test(name)) table[name] = inner;
        space();
        if (text[at] === ",") at++;
      }
    }
    const bare = /^[^\s,\]}]+/.exec(text.slice(at))?.[0] ?? "";
    at += Math.max(bare.length, 1);
    return bare === "true" ? true : bare === "false" ? false : Number.isNaN(Number(bare)) ? bare : Number(bare);
  };
  return value();
}

/**
 * A name that says it holds a secret, by whole words: `tavilyApiKey`, `--db-password` and
 * `AUTH_TOKEN` do; `monkey` and `authuser` do not. Sealing too much costs little, but it
 * calls something a key in clear that is not one.
 */
const SECRET_WORDS = new Set(["token", "key", "apikey", "secret", "password", "passwd", "pwd", "pass", "passphrase", "auth", "authorization", "credential", "credentials", "bearer", "cookie", "session", "sig", "signature"]);
/** Run together with no case to split them: `authtoken`, `clientsecret`, `apikey`. */
const SECRET_ENDINGS = /(?:token|secret|password|passwd|apikey|accesskey|secretkey|privatekey)$/;
export const looksSecret = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => SECRET_WORDS.has(word) || SECRET_ENDINGS.test(word));
/** `${API_KEY}`, `$API_KEY` as a whole word, `${env:API_KEY}`, `{env:API_KEY}`. */
const REFERENCE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}|(?<![A-Za-z0-9_$])\$([A-Z_][A-Z0-9_]*)(?![A-Za-z0-9_])|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
const UNRESOLVABLE = /\$\{input:[^}]+\}|^op:\/\//;
const HEADER_FLAG = /^(?:--header|-H)$/;
/** A long mixed run in an address is a key, as in the paths some services hand out. An id looks like one and is not. */
const SECRET_SEGMENT = /^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9_-]{24,}$/;
const AN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An address that carries a key, wherever it is written: `mcp-remote https://x?exaApiKey=…`. */
function addressWithKey(text: string) {
  if (!/^https?:\/\//i.test(text)) return false;
  try {
    const url = new URL(text);
    return (
      !!url.password ||
      !!url.username ||
      [...url.searchParams].some(([name, value]) => looksSecret(name) || scrubSecrets(value) !== value) ||
      url.pathname.split("/").some((segment) => !AN_ID.test(segment) && (SECRET_SEGMENT.test(segment) || scrubSecrets(segment) !== segment))
    );
  } catch {
    return false;
  }
}
const safeDecode = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

export type Normalized = {
  transport: WalletTransport;
  /** Named as the store names them. */
  values: Record<string, string>;
  /** Named the same; shown as written out in the file. */
  inClear: string[];
  missing: string[];
  /** Variables of this computer's environment it would take with it, shown before importing. */
  fromEnv: string[];
  /** Turned off where it came from, and it stays off. */
  disabled: boolean;
};

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/** One entry of any app's config, in the shape the Wallet keeps. Undefined when it is not a server we can run. */
export function normalizeEntry(raw: unknown, env: ScanPlaces["env"], options: { untrusted?: boolean | undefined } = {}): Normalized | undefined {
  const entry = record(raw);
  const values: Record<string, string> = {};
  const inClear: string[] = [];
  const missing: string[] = [];
  const fromEnv = new Set<string>();
  const disabled = entry.disabled === true || entry.enabled === false;
  /** A value as the app that owns the file would see it, or the fact that nobody here can tell. */
  const resolve = (value: string) => {
    if (UNRESOLVABLE.test(value)) return undefined;
    const used: string[] = [];
    let open = false;
    const filled = value.replace(REFERENCE, (_whole, a, b, c) => {
      const name = (a ?? b ?? c) as string;
      const found = options.untrusted ? undefined : env[name];
      if (found === undefined) open = true;
      else used.push(name);
      return found ?? "";
    });
    if (open) return undefined;
    for (const name of used) fromEnv.add(name);
    return filled;
  };
  const take = (name: string, written: string, secretByName: boolean) => {
    const resolved = resolve(written);
    if (resolved === undefined) {
      missing.push(name);
      return;
    }
    values[name] = resolved;
    if (resolved === written && (secretByName || scrubSecrets(written) !== written)) inClear.push(name);
  };
  const headers = { ...record(entry.headers), ...record(entry.http_headers) };
  const url = [entry.url, entry.serverUrl, entry.httpUrl].find((value): value is string => typeof value === "string" && !!value);
  if (url) {
    let shown: URL;
    try {
      shown = new URL(url);
    } catch {
      return undefined;
    }
    if (shown.protocol !== "http:" && shown.protocol !== "https:") return undefined;
    // fetch refuses an address with credentials, so they become what they mean.
    if (shown.username || shown.password) {
      values["header:Authorization"] = `Basic ${Buffer.from(`${safeDecode(shown.username)}:${safeDecode(shown.password)}`).toString("base64")}`;
      inClear.push("header:Authorization");
      shown.username = "";
      shown.password = "";
    }
    // The address itself holds the key on some servers: it moves out as well. By hand,
    // because URL and URLSearchParams would encode the placeholder's braces.
    const path = shown.pathname
      .split("/")
      .map((segment, index) => {
        if (AN_ID.test(segment) || (!SECRET_SEGMENT.test(segment) && scrubSecrets(segment) === segment)) return segment;
        take(`url:path${index}`, safeDecode(segment), true);
        return secretPlaceholder(`url:path${index}`);
      })
      .join("/");
    const search = shown.search.replace(/([?&])([^=&#]+)=([^&#]*)/g, (whole, lead: string, param: string, value: string) => {
      const name = safeDecode(param);
      if (!looksSecret(name) && scrubSecrets(safeDecode(value)) === safeDecode(value)) return whole;
      take(`url:${name}`, safeDecode(value), true);
      return `${lead}${param}=${secretPlaceholder(`url:${name}`)}`;
    });
    for (const [name, value] of Object.entries(headers)) if (typeof value === "string") take(`header:${name}`, value, looksSecret(name));
    for (const [name, value] of Object.entries(record(entry.env_http_headers))) if (typeof value === "string") take(`header:${name}`, `\${${value}}`, true);
    if (typeof entry.bearer_token_env_var === "string") take("header:Authorization", `Bearer \${${entry.bearer_token_env_var}}`, true);
    return { transport: { kind: "http", url: `${shown.origin}${path}${search}${shown.hash}` }, values, inClear, missing, fromEnv: [...fromEnv], disabled };
  }
  // Zed nests it, OpenCode spreads it in an array; the rest say command and args.
  const nested = record(entry.command);
  const array = strings(entry.command);
  const command = typeof entry.command === "string" ? entry.command : typeof nested.path === "string" ? nested.path : array[0];
  if (!command) return undefined;
  const args = array.length ? array.slice(1) : strings(entry.args).length ? strings(entry.args) : strings(nested.args);
  for (const [name, value] of Object.entries({ ...record(entry.env), ...record(entry.environment), ...record(nested.env) }))
    if (typeof value === "string") take(`env:${name}`, value, looksSecret(name));
  const stored = args.map((arg, index) => {
    const previous = args[index - 1] ?? "";
    const inline = /^(--?[\w-]+)=(.*)$/s.exec(arg);
    if (inline) {
      const header = HEADER_FLAG.test(inline[1]!);
      if (header || looksSecret(inline[1]!) || addressWithKey(inline[2]!) || scrubSecrets(inline[2]!) !== inline[2]) {
        take(`arg:${index}`, inline[2]!, header ? looksSecret(inline[2]!.split(":")[0] ?? "") : true);
        return `${inline[1]}=${secretPlaceholder(`arg:${index}`)}`;
      }
      return arg;
    }
    const header = HEADER_FLAG.test(previous);
    if (header || (previous.startsWith("-") && looksSecret(previous)) || addressWithKey(arg) || scrubSecrets(arg) !== arg) {
      take(`arg:${index}`, arg, header ? looksSecret(arg.split(":")[0] ?? "") : true);
      return secretPlaceholder(`arg:${index}`);
    }
    return arg;
  });
  return { transport: { kind: "stdio", command, args: stored }, values, inClear, missing, fromEnv: [...fromEnv], disabled };
}

export type FoundEntry = Normalized & { key: string; source: string; path: string; name: string; removable: boolean; container: string[]; untrusted?: boolean; root?: string };

/** The entry's content is part of its key: what was shown is what gets imported, or nothing. */
const entryKey = (path: string, container: string[], name: string, raw: unknown) =>
  `${path}\n${container.join("\u0000")}\n${name}\n${createHash("sha256").update(JSON.stringify(raw) ?? "").digest("hex").slice(0, 16)}`;
const OWN = (name: string) => name.startsWith("cadrega_") || name.startsWith(WALLET_SERVER_PREFIX) || name.startsWith(APP_SERVER_PREFIX);
/** A program inside an app bundle is that app's own plumbing (Codex's computer use), not a service to carry over. */
const BUNDLED = (entry: Normalized) => entry.transport.kind === "stdio" && /\.app\//.test(entry.transport.command);

/** A file too large for a config is not one. `.claude.json` keeps a history and runs to megabytes. */
const MAX_CONFIG_BYTES = 64_000_000;
async function readConfig(path: string) {
  try {
    if ((await stat(path)).size > MAX_CONFIG_BYTES) return undefined;
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** One odd entry costs that entry: the scan runs on opening the page, on any repository's files. */
function found(place: Place, where: ScanPlaces, container: string[], name: string, raw: unknown, removable: boolean, root: string | undefined): FoundEntry | undefined {
  if (OWN(name)) return undefined;
  try {
    const normalized = normalizeEntry(raw, where.env, { untrusted: place.untrusted });
    if (!normalized || BUNDLED(normalized)) return undefined;
    return {
      ...normalized,
      key: entryKey(place.path, container, name, raw),
      source: place.source,
      path: place.path,
      name,
      removable,
      container,
      ...(root ? { root } : {}),
      ...(place.untrusted ? { untrusted: true } : {}),
    };
  } catch {
    return undefined;
  }
}

export async function scanConfigs(where: ScanPlaces): Promise<FoundEntry[]> {
  const entries: FoundEntry[] = [];
  for (const place of await places(where)) {
    const text = await readConfig(place.path);
    if (text === undefined) continue;
    if (place.format === "toml") {
      const servers = readCodexServers(text);
      for (const [name, raw] of Object.entries(servers)) {
        // Written as an inline table or dotted keys it could not be cut by its lines.
        const entry = found(place, where, ["mcp_servers"], name, raw, !readCodexServers(cutTomlTables(text, [name]))[name], place.root);
        if (entry) entries.push(entry);
      }
      continue;
    }
    let parsed: unknown;
    let strict = true;
    try {
      parsed = JSON.parse(text);
    } catch {
      strict = false;
      try {
        parsed = JSON.parse(stripJsonc(text));
      } catch {
        continue;
      }
    }
    for (const shape of place.containers)
      for (const container of expand(parsed, shape))
        for (const [name, raw] of Object.entries(record(dig(parsed, container)))) {
          // A file with comments could not be written back as it was, so it stays untouched.
          const entry = found(place, where, container, name, raw, strict, place.root ?? (container[0] === "projects" ? container[1] : undefined));
          if (entry) entries.push(entry);
        }
  }
  return entries;
}
const dig = (value: unknown, path: string[]) => path.reduce<unknown>((at, key) => record(at)[key], value);
function expand(value: unknown, shape: string[]): string[][] {
  const star = shape.indexOf("*");
  if (star < 0) return [shape];
  const before = shape.slice(0, star);
  return Object.keys(record(dig(value, before))).flatMap((key) => expand(value, [...before, key, ...shape.slice(star + 1)]));
}

/**
 * Takes entries out of the file they came from. Only what Cadrega can rewrite whole
 * without changing anything else: strict JSON, and a TOML table cut by its lines, read
 * back afterwards to prove only those entries went. The copy goes to the Wallet's own
 * folder, not beside the file: it holds the secrets being moved, and beside a project's
 * `.mcp.json` it would be one `git add` away from a repository. Done immediately before
 * the rename, because apps like Claude Code rewrite their own file often.
 */
export async function removeEntries(path: string, entries: { name: string; container: string[] }[], backups: string) {
  // A symlink stays one: its target is the file with the secret.
  const target = await realpath(path);
  const text = await readFile(target, "utf8");
  const mode = (await stat(target)).mode & 0o777;
  let next: string;
  if (path.endsWith(".toml")) {
    const names = entries.map((entry) => entry.name);
    next = cutTomlTables(text, names);
    const before = readCodexServers(text),
      after = readCodexServers(next);
    const kept = Object.keys(before).filter((name) => !names.includes(name));
    if (names.some((name) => name in after) || kept.some((name) => JSON.stringify(before[name]) !== JSON.stringify(after[name])))
      throw new Error("Its entries could not be taken out safely.");
  } else {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    for (const entry of entries) {
      const holder = dig(parsed, entry.container);
      if (holder && typeof holder === "object") delete (holder as Record<string, unknown>)[entry.name];
    }
    next = JSON.stringify(parsed, null, 2) + (text.endsWith("\n") ? "\n" : "");
  }
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const backup = join(backups, `${Date.now()}-${basename(path)}`);
  await writeFile(backup, text, { mode: 0o600 });
  const temporary = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
  await writeFile(temporary, next, { mode });
  await rename(temporary, target);
  return backup;
}
export function cutTomlTables(text: string, names: string[]) {
  const out: string[] = [];
  let cutting = false;
  for (const line of text.split("\n")) {
    const header = TOML_HEADER.exec(tomlLine(line).trim());
    if (header || /^\s*\[\[/.test(line)) {
      const path = header ? tomlPath(header[1]!) : [];
      cutting = path[0] === "mcp_servers" && names.includes(path[1] ?? "");
    }
    if (!cutting) out.push(line);
  }
  return out.join("\n");
}
