import { existsSync, readFileSync } from "node:fs";

/**
 * The arbiter's file of one Computer on this Mac, as the window checks read it (passo1-check.mjs, P5 and
 * p2-down; stage 3, wire 4). One arbiter per Computer, the helper's main process (apps/desktop/
 * drafts-store.ts), keeps in ONE file, `<data>/computers/<pin>/bozze.json`, per key (a chat's id, `new`
 * for the launcher): the typed draft and the attempt of a Return, each sealed by this Mac:
 * `{ version: 3, keys: { <key>: { draft?: { sealed, at }, attempt?: { sealed } } } }` (version 2 has
 * the same container). Read here: for each key, the sealed bytes of its draft and of its attempt, never
 * opened (a longer text seals longer, by whole blocks), and the file as it is (to look for text in
 * clear). A file in any other shape (P5's `{ drafts }` from before the arbiter, or one this reader does
 * not know) is said as such in `unknown`, never read as «nothing kept»; no file is nothing kept yet.
 */
export function readArbiterFile(file) {
  if (!existsSync(file)) return { raw: "", drafts: {}, attempts: {}, unknown: null };
  const raw = readFileSync(file, "utf8");
  const unknown = (why) => ({ raw, drafts: {}, attempts: {}, unknown: `the arbiter's file has a shape this check does not know (${why})` });
  let whole;
  try {
    whole = JSON.parse(raw);
  } catch {
    return unknown("not JSON");
  }
  const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);
  if (!plain(whole) || (whole.version !== 3 && whole.version !== 2) || !plain(whole.keys) || whole.drafts !== undefined)
    return unknown(`top: ${plain(whole) ? Object.keys(whole).join(", ") : typeof whole}; version ${plain(whole) ? whole.version : "-"}`);
  const drafts = {}, attempts = {};
  for (const [key, entry] of Object.entries(whole.keys)) {
    if (!plain(entry) || Object.keys(entry).some((part) => part !== "draft" && part !== "attempt"))
      return unknown(`key ${key.slice(0, 8)}…: ${plain(entry) ? Object.keys(entry).join(", ") : typeof entry}`);
    for (const [part, into] of [["draft", drafts], ["attempt", attempts]]) {
      if (entry[part] === undefined) continue;
      if (!plain(entry[part]) || typeof entry[part].sealed !== "string" || !entry[part].sealed)
        return unknown(`key ${key.slice(0, 8)}…: ${part} without its sealed bytes`);
      into[key] = Buffer.from(entry[part].sealed, "base64").length;
    }
  }
  return { raw, drafts, attempts, unknown: null };
}
