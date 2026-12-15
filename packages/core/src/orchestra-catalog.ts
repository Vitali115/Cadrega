/**
 * orchestra_catalog, compact and whole on request (02-orchestra-scale-and-multidevice.md §3).
 *
 * A pure projection of the model catalog as an agent reads it. What `select` starts a chat with
 * is never narrowed by it: this only says what there is, in pages that fit one MCP result.
 *
 * - Allowed and available first, the accounts a started chat may run on too, then the query,
 *   then the grouping: a second account's model is found by its account's name.
 * - One entry per provider and id (`idOf`): the provider's default first, then the main models in
 *   the catalog's order, older ones only to a query. Efforts said per account when they differ,
 *   the ones every account has as `efforts`: never a combination no account takes.
 * - Without a query: up to 8 ids per provider, up to 3 accounts, `more` as before and `more_count`.
 *   With a query: up to 30 entries a page, and a cursor on to the last match.
 */
import type { PageInfo } from "./orchestra-pages";
import { CURSOR_TOKEN_LENGTH, PAGE_BYTES, hoistPage, resultBytes } from "./orchestra-pages";

/** What the catalog says of one model of one account (`ModelDescriptor`, the fields read here). */
export interface CatalogModel {
  provider: string;
  providerInstanceId?: string;
  model: string;
  resolvedModel?: string | null;
  aliases?: readonly string[];
  label: string;
  accountName?: string;
  isDefault: boolean;
  secondary?: boolean;
  efforts: readonly string[];
}
/** An account a started chat may run on, as the caller reads it (`usable`, `headroom`). */
export interface CatalogAccount {
  id: string;
  name: string;
  kind?: string;
  plan?: string;
  yours?: boolean;
  /** Nearly or wholly used, in the words the app says it with. */
  headroom?: string;
  exhausted?: boolean;
}
export interface CatalogEntry {
  model: string;
  label: string;
  /** The efforts every account of this id takes. */
  efforts: string[];
  /** Per account, when they differ. */
  efforts_by_account?: Array<{ account: string; efforts: string[] }>;
  /** The accounts that have it, when more than one does (in a query, the ones that matched). */
  accounts?: string[];
  default?: true;
  older?: true;
}
/** A provider as shown, beside its entries. */
export interface CatalogHead {
  provider: string;
  default_model?: string;
  accounts?: CatalogAccount[];
  more_accounts?: number;
  /** The words of before: how many more, and how to see them. */
  more?: string;
  more_count?: number;
  [extra: string]: unknown;
}
export interface CatalogProvider extends CatalogHead {
  models: CatalogEntry[];
}
export interface CatalogInput {
  models: readonly CatalogModel[];
  /** Providers in the order shown, those without models too (demo); else as the models come. */
  providers?: readonly string[];
  allowed(provider: string): boolean;
  /** Providers out of use now, and why. */
  down?: Readonly<Record<string, string>>;
  /** Whether a started chat may run on the account of this model. */
  admitted?(model: CatalogModel): boolean;
  /** The accounts of a provider a started chat may run on. */
  accounts?(provider: string): readonly CatalogAccount[];
  /** More fields of a provider's entry (`message_while_working`, `headroom`, `account_when_omitted`). */
  extra?(provider: string): Record<string, unknown>;
  query?: string;
  /** The order efforts are said in. */
  effortOrder?(efforts: readonly string[]): string[];
}
/** Most characters of a query; most ids a provider shows without one; most accounts it lists. */
export const CATALOG = { query: 80, ids: 8, accounts: 3, page: 30 } as const;

/** The id a model is started with: one whose own id is "default" by what it resolves to. */
export const catalogId = (m: Pick<CatalogModel, "model" | "resolvedModel">) =>
  m.model === "default" && m.resolvedModel ? m.resolvedModel : m.model;
/** The query as matched: lower case, its spaces one, at most 80 characters. */
export function normalizeQuery(query: string | undefined) {
  const text = (query ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return Array.from(text).slice(0, CATALOG.query).join("").trim();
}
const words = (query: string) => query.split(" ").filter(Boolean);
const haystack = (m: CatalogModel) =>
  [m.provider, m.model, catalogId(m), m.resolvedModel ?? "", ...(m.aliases ?? []), m.label, m.accountName ?? ""]
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();

/** One provider's id, with the instances that have it. */
interface Group {
  key: string;
  provider: string;
  id: string;
  instances: CatalogModel[];
  primary: boolean;
  isDefault: boolean;
  at: number;
}
/** One entry of the catalog as paged: what a cursor's selection is made of. */
export interface CatalogRecord {
  key: string;
  provider: string;
  entry: CatalogEntry;
  /** Its rank inside its provider: 0 is the provider's first. */
  rank: number;
}
export interface CatalogSelection {
  query: string;
  /** In the order pages take them. */
  records: CatalogRecord[];
  /** Every provider shown, in order, with what it says beside its models. */
  heads: Map<string, CatalogHead>;
}

/**
 * The entries a catalog shows, in the order pages take them: with a query, every match by
 * provider; without, each provider's first entry before any provider's second, so a page cut by
 * its bytes still shows every provider and its default.
 */
export function catalogSelection(input: CatalogInput): CatalogSelection {
  const down = input.down ?? {};
  const query = normalizeQuery(input.query);
  const want = words(query);
  const order = (efforts: readonly string[]) => (input.effortOrder ? input.effortOrder(efforts) : [...efforts]);
  // Allowed, available and admitted before anything else, every account apart.
  const usable = input.models.filter(
    (m) => input.allowed(m.provider) && !down[m.provider] && (input.admitted?.(m) ?? true),
  );
  const matching = want.length ? usable.filter((m) => want.every((w) => haystack(m).includes(w))) : usable;
  const groups = new Map<string, Group>();
  matching.forEach((m, at) => {
    const id = catalogId(m);
    const key = `${m.provider}\u0000${id}`;
    const group = groups.get(key) ?? { key, provider: m.provider, id, instances: [], primary: false, isDefault: false, at };
    group.instances.push(m);
    group.primary ||= !m.secondary;
    group.isDefault ||= m.isDefault && !m.providerInstanceId;
    groups.set(key, group);
  });
  // A provider's default: of its own account first, else of any.
  for (const group of groups.values())
    if (!group.isDefault && group.instances.some((m) => m.isDefault)) {
      const others = [...groups.values()].some((g) => g.provider === group.provider && g.isDefault);
      if (!others) group.isDefault = true;
    }
  const providers = [
    ...new Set([
      ...(input.providers ?? []),
      ...usable.map((m) => m.provider),
    ]),
  ].filter((p) => input.allowed(p) && !down[p]);
  const heads = new Map<string, CatalogHead>();
  const byProvider = new Map<string, CatalogRecord[]>();
  for (const provider of providers) {
    const own = [...groups.values()]
      .filter((g) => g.provider === provider && (want.length || g.primary))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(b.primary) - Number(a.primary) || a.at - b.at);
    // A query shows only the providers it finds something in, or names.
    if (want.length && !own.length && !want.every((w) => provider.toLowerCase().includes(w))) continue;
    const all = usable.filter((m) => m.provider === provider);
    const ids = new Set(all.map(catalogId));
    const shownIds = want.length ? own.length : Math.min(own.length, CATALOG.ids);
    const fallback = all.find((m) => m.isDefault && !m.providerInstanceId) ?? all.find((m) => m.isDefault);
    const accounts = [...(input.accounts?.(provider) ?? [])].sort((a, b) => Number(!!b.yours) - Number(!!a.yours));
    const omitted = want.length ? 0 : ids.size - shownIds;
    const older = want.length ? 0 : [...ids].filter((id) => !all.some((m) => catalogId(m) === id && !m.secondary)).length;
    heads.set(provider, {
      provider,
      ...(fallback ? { default_model: catalogId(fallback) } : {}),
      ...(input.extra?.(provider) ?? {}),
      ...(accounts.length ? { accounts: accounts.slice(0, CATALOG.accounts) } : {}),
      ...(accounts.length > CATALOG.accounts ? { more_accounts: accounts.length - CATALOG.accounts } : {}),
      ...(omitted > 0
        ? {
            more: `${omitted} more${older ? ", older ones included" : ""}: pass query`,
            more_count: omitted,
          }
        : {}),
    });
    byProvider.set(
      provider,
      own.slice(0, shownIds).map((group, rank) => ({
        key: group.key,
        provider,
        rank,
        entry: entryOf(group, order, want.length > 0),
      })),
    );
  }
  const records: CatalogRecord[] = [];
  if (want.length) for (const provider of heads.keys()) records.push(...(byProvider.get(provider) ?? []));
  else {
    // Round by round: every provider's first, then every provider's second…
    const longest = Math.max(0, ...[...byProvider.values()].map((r) => r.length));
    for (let rank = 0; rank < longest; rank++)
      for (const provider of heads.keys()) {
        const record = byProvider.get(provider)?.[rank];
        if (record) records.push(record);
      }
  }
  return { query, records, heads };
}

function entryOf(group: Group, order: (efforts: readonly string[]) => string[], query: boolean): CatalogEntry {
  const first = group.instances.find((m) => !m.secondary) ?? group.instances[0]!;
  const named = (m: CatalogModel) => m.accountName ?? m.providerInstanceId ?? "default";
  const byAccount = new Map<string, string[]>();
  for (const m of group.instances) {
    const name = named(m);
    byAccount.set(name, [...new Set([...(byAccount.get(name) ?? []), ...m.efforts])]);
  }
  const sets = [...byAccount.values()];
  const common = sets.length ? sets.reduce((acc, set) => acc.filter((e) => set.includes(e))) : [];
  const differ = sets.some((set) => set.length !== common.length);
  return {
    model: group.id,
    label: first.label,
    efforts: order(common),
    ...(differ
      ? { efforts_by_account: [...byAccount].map(([account, efforts]) => ({ account, efforts: order(efforts) })) }
      : {}),
    ...(byAccount.size > 1 || (query && group.instances.some((m) => m.accountName)) ? { accounts: [...byAccount.keys()] } : {}),
    ...(group.isDefault ? { default: true as const } : {}),
    ...(group.primary ? {} : { older: true as const }),
  };
}

/**
 * The providers of some records, each with its head and its entries in their rank. `heads`: also
 * the providers the selection has no entry of (demo), as the first page shows them.
 */
export function catalogProviders(selection: CatalogSelection, records: readonly CatalogRecord[], heads = false): CatalogProvider[] {
  const out: CatalogProvider[] = [];
  for (const [provider, head] of selection.heads) {
    const own = records.filter((r) => r.provider === provider).sort((a, b) => a.rank - b.rank);
    if (!own.length && !(heads && !selection.records.some((r) => r.provider === provider))) continue;
    out.push({ ...head, models: own.map((r) => r.entry) });
  }
  return out;
}

/**
 * One page of the catalog: entries from `start` while the whole result (`shape`, with `you`,
 * `limits` and the rest of the caller's) stays within the budget, 30 at most with a query.
 * A catalog that fits whole has no page info, as before.
 */
export function composeCatalog<R>(options: {
  selection: CatalogSelection;
  /** A cursor's frozen order of record keys: those gone since count as changed. */
  order?: readonly string[];
  start?: number;
  budget?: number;
  limit?: number;
  shape(providers: CatalogProvider[], page?: PageInfo): R;
  mint?(next: number): string;
  snapshotAt?: number;
}): { result: R; page?: PageInfo; next?: number; returned: CatalogRecord[]; bytes: number } {
  const { selection } = options;
  const budget = Math.min(options.budget ?? PAGE_BYTES, PAGE_BYTES);
  const byKey = new Map(selection.records.map((r) => [r.key, r]));
  const keys = options.order ?? selection.records.map((r) => r.key);
  const limit = options.limit ?? (selection.query ? CATALOG.page : Number.MAX_SAFE_INTEGER);
  const start = Math.max(0, options.start ?? 0);
  const first = start === 0;
  let changed = 0;
  const placed: Array<{ record: CatalogRecord; at: number }> = [];
  const taken = () => placed.map((p) => p.record);
  const pageOf = (next: number | undefined, cursor?: string): PageInfo | undefined =>
    next === undefined && first && !changed
      ? undefined
      : {
          matched: keys.length,
          returned: placed.length,
          remaining: next === undefined ? 0 : keys.length - next,
          ...(cursor ? { next_cursor: cursor } : {}),
          snapshot_at: options.snapshotAt ?? 0,
          ...(changed ? { changed } : {}),
        };
  const placeholder = "x".repeat(CURSOR_TOKEN_LENGTH);
  const weigh = (records: readonly CatalogRecord[], next: number | undefined) =>
    resultBytes(hoistPage(options.shape(catalogProviders(selection, records, first), pageOf(next, next === undefined ? undefined : placeholder))));
  let index = start;
  while (index < keys.length && placed.length < limit) {
    const record = byKey.get(keys[index]!);
    if (!record) {
      changed++;
      index++;
      continue;
    }
    const after = index + 1 < keys.length ? index + 1 : undefined;
    if (placed.length && weigh([...taken(), record], after) > budget) break;
    placed.push({ record, at: index });
    index++;
  }
  let next = index < keys.length ? index : undefined;
  // Measured again as sent: an entry that no longer fits starts the next page.
  while (placed.length > 1 && weigh(taken(), next) > budget) next = placed.pop()!.at;
  const cursor = next !== undefined && options.mint ? options.mint(next) : undefined;
  const page = pageOf(next, cursor);
  const result = hoistPage(options.shape(catalogProviders(selection, taken(), first), page));
  return { result, ...(page ? { page } : {}), ...(next !== undefined ? { next } : {}), returned: taken(), bytes: resultBytes(result) };
}
