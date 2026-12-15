import { searchTerms } from "../../shared/src/search-terms";
import { HISTORY_NAME } from "../../shared/src/history-version";

export const USAGE = `${HISTORY_NAME}. Read Cadrega chat history. Output is JSON, newest first.

Actions:
  stats                     records and characters of the chat
  turns                     table of contents: what was asked and answered in each turn
  show                      the latest records, each as an excerpt
  show ITEM_ID              one record in full, paged by --offset
  search "terms"            records with all the words: "exact words" and prefix* work.
                            If none holds them all: the closest, marked "partial"
  chats ["terms"]           chats you can read, last active first
  help                      this text; --version says which version this is

Options:
  --chat ID                 read that chat instead of this one (any action but chats)
  --all                     search: every chat you can read
  --tail N, --limit N       how many rows, up to 50 (default 10)
  --offset N                rows to skip; with ITEM_ID, characters to skip
  --oldest                  show and turns: oldest first
  --dialog                  show and search: the messages alone, no tools or subagents
  --kind LIST               show and search: user,assistant,reasoning,tool,notice
  --turn TURN_ID            show and search: that turn only
  --around N                show ITEM_ID: up to 20 records before and after it
  --part PART_ID            show ITEM_ID: one part
  --after SEQ               turns ended or records changed after that sequence (turns, show, search)
  --any                     search: any of the words, the most relevant first
  --phrase                  search: the exact phrase
  --meaning                 search: by meaning as well, if the person has turned it on

Example after a switch: turns --after 81234 --oldest, then show ANSWER_ID`;

const values = ["--chat", "--tail", "--limit", "--offset", "--kind", "--turn", "--around", "--part", "--after"];
const switches = ["--all", "--oldest", "--dialog", "--any", "--phrase", "--meaning"];
const actions = ["stats", "turns", "show", "search", "chats"];

/** The command line as the /history route's request; throws what the person should read. */
export function parseHistoryArgs(argv: string[]) {
  const given = new Map<string, string>();
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (switches.includes(arg)) given.set(arg, "");
    else if (values.includes(arg)) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      given.set(arg, value);
    } else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}. Run: help`);
    else words.push(arg);
  }
  const action = words.shift() ?? "stats";
  if (!actions.includes(action)) throw new Error(`Unknown action ${action}. Run: help`);
  const number = (name: string, fallback: number) => {
    const raw = given.get(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) throw new Error(`${name} needs a whole number`);
    return value;
  };
  const text = words.join(" ");
  if (action === "search" && !text.trim()) throw new Error('search needs terms: search "terms"');
  const match = given.has("--phrase") ? "phrase" : given.has("--any") ? "any" : "all";
  if (action === "search") searchTerms(text, match);
  if (given.has("--all") && given.has("--chat")) throw new Error("Use --all or --chat, not both");
  return {
    action,
    query: action === "search" || action === "chats" ? text || undefined : undefined,
    itemId: action === "show" ? words[0] : undefined,
    partId: given.get("--part"),
    offset: number("--offset", 0),
    after: number("--after", 0),
    limit: Math.min(50, Math.max(1, number("--limit", number("--tail", 10)))),
    chat: given.get("--chat"),
    all: given.has("--all"),
    kinds: given.get("--kind")?.split(",").map((kind) => kind.trim()).filter(Boolean),
    dialog: given.has("--dialog"),
    turn: given.get("--turn"),
    around: given.has("--around") ? Math.min(20, Math.max(1, number("--around", 1))) : undefined,
    oldest: given.has("--oldest"),
    match,
    meaning: given.has("--meaning"),
  };
}

/**
 * A command line as an agent typed it, answered as text: the version and help without reading
 * anything, else the request it parses to, read by `read`. Both CLIs (crates/history-cli, and
 * index.ts where it is missing) only carry it here and print what comes back, so the words, the
 * checks and the output have one place, whatever the platform. `ok` false is the error to show.
 */
export async function answerHistory(argv: string[], read: (request: ReturnType<typeof parseHistoryArgs>) => Promise<unknown>): Promise<{ ok: boolean; text: string }> {
  try {
    if (argv.includes("--version")) return { ok: true, text: HISTORY_NAME };
    if (argv[0] === "help" || argv.includes("--help")) return { ok: true, text: USAGE };
    return { ok: true, text: historyOutput(await read(parseHistoryArgs(argv))) };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}

/** Rows one per line, still JSON: what reads back costs the model tokens. */
export const historyOutput = (result: unknown) =>
  Array.isArray(result)
    ? result.length
      ? `[\n${result.map((row) => JSON.stringify(row)).join(",\n")}\n]`
      : "[]"
    : JSON.stringify(result, null, 2);
