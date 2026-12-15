/**
 * The history command where its native build (crates/history-cli) is missing: the same pipe,
 * the command line to the core and its text back (docs/cronologia.md). Started by Electron as
 * Node, about 90 ms and 79 MB a call where the native one takes a few milliseconds.
 */
const url = process.env.CADREGA_HISTORY_URL,
  token = process.env.CADREGA_HISTORY_TOKEN;
try {
  if (!url || !token) throw new Error("Run cadrega-history from a Cadrega provider session");
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ argv: process.argv.slice(2) }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  // What the core refuses before reading the line (a session's key that is gone) is JSON.
  const refused = response.headers.get("content-type")?.startsWith("application/json") ? (JSON.parse(text) as { error?: string }).error : undefined;
  if (!response.ok) throw new Error(refused ?? (text || `HTTP ${response.status}`));
  console.log(text);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
export {};
