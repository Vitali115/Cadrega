import { readFile } from "node:fs/promises";
import { atomicWrite } from "../../packages/shared/src/io";
import { join } from "node:path";
import { z } from "zod";
import type { BrowserVisit } from "../../packages/contracts/src/browser";
import { fold, searchQuery } from "../../packages/browser/src/omnibox";

const visitSchema = z.object({
  url: z.string().url().max(8192),
  title: z.string().max(300),
  visitedAt: z.number(),
  favicon: z.string().max(200000).optional(),
  visits: z.number().int().min(0).optional(),
  typed: z.number().int().min(0).optional(),
});
/**
 * One browser's worth: the address field's suggestions in every chat, «Più viste» and
 * «Cronologia». 2000 pages, each in a few hundred bytes, their sites' icons kept once per site
 * beside them (a page's own was 3.2 KB on average in a person's 335 visits over 75 chats on
 * 2026-10-27, when each page carried it): the file stays around a megabyte, rewritten whole at
 * each visit with an atomic rename.
 */
export const HISTORY_MAX = 2000;
const MAX = HISTORY_MAX;
const ICON_MAX = 200000;
const fileSchema = z.object({
  version: z.literal(2),
  visits: z.array(visitSchema.omit({ favicon: true })).max(MAX),
  icons: z.record(z.string().max(300), z.string().max(ICON_MAX)),
});
type Stored = { visits: Omit<BrowserVisit, "favicon">[]; icons: Record<string, string> };

/** Over the limit a page seen once goes first, the oldest of them: what the person keeps coming back to stays. */
function within<T extends { visits?: number; typed?: number }>(visits: T[]) {
  if (visits.length <= MAX) return visits;
  const out = [...visits];
  while (out.length > MAX) {
    const once = out.findLastIndex((v) => (v.visits ?? 1) <= 1 && !v.typed);
    out.splice(once < 0 ? out.length - 1 : once, 1);
  }
  return out;
}
const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/**
 * Bounded, local history. Credential URLs and recognized OAuth callbacks are omitted. Only the
 * person's own navigations count as visits (typed, clicked by them, opened by them); a page an
 * agent opened or drove is kept at 0 visits, never suggested.
 */
export class BrowserHistory {
  private writing = Promise.resolve();
  /** What each profile's file holds, once read or written: a keystroke's suggestions do not read
   *  the disk. Only this class writes the files. */
  private held = new Map<string, Stored>();
  /** Goes up at each change written, so what is derived from the list knows when to redo it. */
  revision = 0;
  constructor(private directory: string) {}
  async list(profile: string): Promise<BrowserVisit[]> {
    await this.writing;
    const { visits, icons } = await this.read(profile);
    return visits.map((v) => {
      const icon = icons[originOf(v.url)];
      return icon ? { ...v, favicon: icon } : v;
    });
  }
  /** The file as it is: this version's, or the list of visits that came before it (their icons
   *  each with its page), read into this one. */
  private async read(profile: string): Promise<Stored> {
    const held = this.held.get(profile);
    if (held) return { visits: held.visits, icons: { ...held.icons } };
    let raw: string;
    try {
      raw = await readFile(join(this.directory, profile + ".json"), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { visits: [], icons: {} };
      throw error;
    }
    const value = JSON.parse(raw);
    if (Array.isArray(value)) {
      const legacy = z.array(visitSchema).parse(value);
      const icons: Record<string, string> = {};
      for (const v of [...legacy].reverse()) if (v.favicon) icons[originOf(v.url)] = v.favicon;
      const stored = { visits: legacy.slice(0, MAX).map(({ favicon: _, ...v }) => v), icons };
      this.held.set(profile, stored);
      return { visits: stored.visits, icons: { ...icons } };
    }
    const stored = fileSchema.parse(value);
    this.held.set(profile, stored);
    return { visits: stored.visits, icons: { ...stored.icons } };
  }
  private enqueue(task: () => Promise<void>) {
    const operation = this.writing.then(task);
    this.writing = operation.catch(error => console.error("Browser history could not be saved", error));
    return operation;
  }
  /** Explicit actions reject on failure; the internal queue remains usable. */
  forget(profile: string, rawUrl: string) {
    return this.enqueue(async () => {
      const stored = await this.read(profile);
      const next = stored.visits.filter(v => v.url !== rawUrl);
      if (next.length !== stored.visits.length) await this.write(profile, { ...stored, visits: next });
    });
  }
  /** A search forgotten: every page of the engine's for that query. */
  forgetSearch(profile: string, query: string) {
    const key = fold(query.trim()).text;
    return this.enqueue(async () => {
      const stored = await this.read(profile);
      const next = stored.visits.filter((v) => {
        const q = searchQuery(v.url);
        return q === null || fold(q).text !== key;
      });
      if (next.length !== stored.visits.length) await this.write(profile, { ...stored, visits: next });
    });
  }
  clear(profile: string) { return this.enqueue(() => this.write(profile, { visits: [], icons: {} })); }
  /** The page's icon arrived after the visit: its site's, without moving the visit. */
  decorate(profile: string, rawUrl: string, favicon: string) {
    const value = this.key(rawUrl);
    if (!value || favicon.length > ICON_MAX) return;
    this.writing = this.writing
      .then(async () => {
        const stored = await this.read(profile);
        const origin = originOf(value);
        if (!stored.visits.some((v) => v.url === value) || stored.icons[origin] === favicon) return;
        stored.icons[origin] = favicon;
        await this.write(profile, stored);
      })
      .catch((error) =>
        console.error("Browser history could not be saved", error),
      );
  }
  private key(rawUrl: string) {
    const SENSITIVE = new Set(["code", "token", "access_token", "id_token", "state", "password"]);
    let url: URL;
    try { url = new URL(rawUrl); } catch { return null; }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    if (/[?&#](?:code|token|access_token|id_token|state|password)=/i.test(rawUrl)) return null;
    // The same names written with percent escapes («%61ccess_token»), in the query or the fragment.
    const names = [...url.searchParams.keys(), ...new URLSearchParams(url.hash.slice(1)).keys()];
    if (names.some((name) => SENSITIVE.has(name.trim().toLowerCase()))) return null;
    url.hash = "";
    return url.href.length <= 8192 ? url.href : null;
  }
  /** Written whole, atomically; the icons of sites no page is left of go with them. */
  private async write(profile: string, stored: Stored) {
    const visits = stored.visits.slice(0, MAX);
    const origins = new Set(visits.map((v) => originOf(v.url)));
    const icons = Object.fromEntries(Object.entries(stored.icons).filter(([origin]) => origins.has(origin)));
    const checked = fileSchema.parse({ version: 2, visits, icons });
    await atomicWrite(join(this.directory, profile + ".json"), JSON.stringify(checked));
    this.held.set(profile, { visits: checked.visits, icons: checked.icons });
    this.revision++;
  }
  /**
   * `visit` is false for what only refreshes a page already seen, or for an agent's; `typed`, the
   * person typed the address or chose it from the field's suggestions (a search typed is the
   * engine's page for it, typed): it counts only with a visit.
   */
  record(profile: string, rawUrl: string, title: string, favicon?: string, visit = true, typed = false) {
    const value = this.key(rawUrl);
    if (!value) return;
    if (favicon && favicon.length > ICON_MAX) favicon = undefined;
    this.writing = this.writing
      .then(async () => {
        const stored = await this.read(profile);
        const previous = stored.visits.find((v) => v.url === value);
        const before = previous ? (previous.visits ?? 1) : 0;
        const typedBefore = previous?.typed ?? 0;
        const typedNow = typedBefore + (visit && typed ? 1 : 0);
        const next = within([
          {
            url: value,
            title: title.slice(0, 300),
            visitedAt: Date.now(),
            visits: visit ? before + 1 : before,
            ...(typedNow ? { typed: typedNow } : {}),
          },
          ...stored.visits.filter((v) => v.url !== value),
        ]);
        if (favicon) stored.icons[originOf(value)] = favicon;
        await this.write(profile, { visits: next, icons: stored.icons });
      })
      .catch((error) =>
        console.error("Browser history could not be saved", error),
      );
  }
  /** Each chat's own history in one, the latest visit of each page first. */
  merge(target: string, sources: string[]) {
    return this.enqueue(async () => {
      // A target that cannot be read is left exactly as it is: merging into «nothing» would
      // write over a file a person may still recover. A source that cannot be read is skipped.
      let own: Stored;
      try {
        own = await this.read(target);
      } catch (error) {
        console.error("Browser history could not be read; left as it is", error);
        return;
      }
      const all = [own, ...(await Promise.all(sources.map((p) => this.read(p).catch(() => ({ visits: [], icons: {} }) as Stored))))];
      const seen = new Set<string>();
      const merged = all
        .flatMap((s) => s.visits)
        .sort((a, b) => b.visitedAt - a.visitedAt)
        .filter((v) => !seen.has(v.url) && seen.add(v.url))
        .slice(0, MAX);
      const icons = Object.assign({}, ...[...all].reverse().map((s) => s.icons));
      if (merged.length) await this.write(target, { visits: merged, icons });
    });
  }
}
