import { Cell, Client } from "@cadrega/client";
import { permissionModes, type Provider } from "@cadrega/contracts";
import type {
  Loadout,
  ModelCatalog,
  ModelDescriptor,
  ModelSelection,
} from "@cadrega/contracts";
export const effortLabel = (value: string) =>
  ({
    // Mistral Vibe's thinking switched off (its `thinking` levels: off, low, medium, high, max).
    off: "Off",
    none: "Off",
    minimal: "Light",
    low: "Light",
    medium: "Medium",
    high: "High",
    xhigh: "Extra high",
    max: "Max",
    ultra: "Ultra",
    // GPT-6.3 Astra's own level past Ultra (Codex 0.177): the model keeps at the task until it is done.
    persistent: "Persistent",
  })[value] ?? value;
export const thinkingLabel = (value: string) =>
  ({
    off: "Spento",
    none: "Immediato",
    minimal: "Immediato",
    low: "Immediato",
    medium: "Medio",
    high: "Alto",
    xhigh: "Molto alto",
    max: "Max",
    ultra: "Ultra",
    persistent: "Persistente",
  })[value] ?? (value || "Automatico");
/** Mistral Vibe's thinking levels, lightest first: the order its stops take whatever order they come in. */
export const MISTRAL_EFFORTS = ["off", "low", "medium", "high", "max"] as const;
const mistralRank = (level: string) => {
  const at = (MISTRAL_EFFORTS as readonly string[]).indexOf(level);
  return at < 0 ? MISTRAL_EFFORTS.length : at;
};
/** Mistral Vibe's levels in their order, off to max; one it does not know yet goes last. */
export const mistralEffortOrder = (levels: readonly string[]) => [...levels].sort((a, b) => mistralRank(a) - mistralRank(b));
/**
 * Antigravity's config, OpenCode's variants and Mistral Vibe's thinking levels are authoritative;
 * additional visual levels would imply unsupported choices. Vibe's are put in their order, off to max.
 */
export function pickerEffortLevels(model: ModelDescriptor, reported = model.efforts) {
  const levels = [...reported];
  if (!levels.length) levels.push("auto");
  if (model.provider === "mistral") return mistralEffortOrder(levels);
  if (model.provider === "antigravity" || model.provider === "opencode") return levels;
  if (!levels.includes("max")) levels.push("max");
  if (model.provider === "codex" && !levels.includes("ultra")) levels.push("ultra");
  return levels;
}
/**
 * The modes the picker offers: Antigravity only those its runtime advertised; Mistral Vibe its
 * three (ask, accept-edits, auto-approve), less any its runtime withholds (an organization's
 * policy, or `enable_auto_approve = false` takes auto-approve away) once it said which it has.
 */
export function pickerPermissionModes(provider: Provider, catalog: ModelCatalog) {
  const rows = permissionModes(provider);
  if (provider === "mistral") {
    const reported = catalog.permissionModes?.mistral;
    return reported?.length ? rows.filter((row) => reported.includes(row.id)) : rows;
  }
  if (provider !== "antigravity") return rows;
  const reported = catalog.permissionModes?.antigravity ?? [];
  return rows.filter((row) => reported.includes(row.id));
}
export const catalogModelLabel = (model: ModelDescriptor) =>
  model.provider === "antigravity" || model.provider === "mistral"
    ? model.label
    : model.provider === "opencode"
      ? opencodeModelLabel(model.model, model.label)
      : model.label
          .replace(/\s*\((low|medium|high)\)$/i, "")
          .replace(/\s*(?:with\s+\S+\s+context|\(\S+\s+context\))$/i, "")
          .trim();
/**
 * Native IDs stay distinct even when Antigravity uses the same display name, OpenCode
 * reaches one model through two providers (`anthropic/…` and `openrouter/…`), or Mistral Vibe
 * names two of its configured models alike (its aliases are the ids it switches to).
 */
export const catalogModelKey = (model: ModelDescriptor) =>
  model.provider === "antigravity" || model.provider === "opencode" || model.provider === "mistral" ? model.model : catalogModelLabel(model);

/** OpenCode names a model `provider/model`: the provider it reaches it through, «opencode» for its own Zen ones. */
export const opencodeProvider = (model: string) => (model.includes("/") ? model.slice(0, model.indexOf("/")) : "");
/** Words written in capitals in a model's id read as words. */
const ACRONYMS = new Set(["ai", "gpt", "glm", "llm", "oss", "vl"]);
/**
 * An OpenCode model's name: the one its catalogue gives, or, when it gives none (or only the id),
 * its id read as words: «opencode/big-pickle» → «Big Pickle», «anthropic/claude-sonnet-4-5» →
 * «Claude Sonnet 4.5», «zai/glm-5.3-flash-free» → «GLM 5.3 Flash Free».
 */
export function opencodeModelLabel(model: string, label?: string) {
  const named = label?.trim();
  if (named && named !== model && named !== model.split("/").at(-1)) return named;
  const words: string[] = [];
  for (const part of (model.split("/").at(-1) || model).split(/[-_\s]+/).filter(Boolean)) {
    const last = words.at(-1);
    // Version numbers split by dashes (4-5) read as one (4.5).
    if (/^\d+$/.test(part) && last && /^\d+(\.\d+)*$/.test(last)) words[words.length - 1] = `${last}.${part}`;
    else words.push(ACRONYMS.has(part.toLowerCase()) ? part.toUpperCase() : /^[a-z]/.test(part) ? part[0]!.toUpperCase() + part.slice(1) : part);
  }
  return words.join(" ") || model;
}
export function selectionFor(
  model: ModelDescriptor,
  previous?: ModelSelection,
): ModelSelection {
  return {
    provider: model.provider,
    providerInstanceId: model.providerInstanceId,
    model: model.model,
    effort:
      previous && model.efforts.includes(previous.effort)
        ? previous.effort
        : model.effort,
    fast: !!previous?.fast && !!model.fastTier,
  };
}
/**
 * The first read of a page's models and saved loadout: under way (never failed yet), done, or failed
 * (tried again by itself; a Return is refused meanwhile and said so). The page's check reader shows it
 * (`models`), so a scene waits for «read» rather than counting seconds.
 */
export type ModelsRead = "reading" | "read" | "failed";
/** The waits before each automatic try of a failed first read; past the last one, a trigger tries again. */
export const MODELS_RETRY_MS = [1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000] as const;
const stores = new WeakMap<Client, ModelStore>();
export function modelStore(client: Client) {
  let store = stores.get(client);
  if (!store) {
    store = new ModelStore(client);
    stores.set(client, store);
  }
  return store;
}
export class ModelStore {
  readonly catalog = new Cell<ModelCatalog>({ models: [], errors: {} });
  readonly loadout = new Cell<Loadout>({
    slots: [null, null, null, null, null],
    defaultSlot: 0,
  });
  readonly loading = new Cell(false);
  /** The first read's state (`ModelsRead`). */
  readonly readState = new Cell<ModelsRead>("reading");
  private loaded = false;
  /** The automatic tries of a failed first read: the next one's timer, and how many were made. */
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private reading?: Promise<void>;
  private refreshQueued = false;
  /** An `accounts` push or a reset came while a read was under way: one more read once it ends. */
  private stale = false;
  private writing = Promise.resolve();
  constructor(private client: Client) {
    // Another page added, renamed or signed an account in or out, or the connection came back
    // (what changed meanwhile was not told): the catalog is read again, and with it the colour
    // each account wears (docs/settings.md). During a read, marked: exactly one more read follows
    // it, however many came. A window that never read the catalog does not start to.
    client.pushes?.add((push) => {
      if (push.type !== "accounts" && push.type !== "reset") return;
      // What the accounts need changed, nothing of the accounts themselves: no catalog to read.
      if (push.type === "accounts" && push.only === "needs") return;
      if (this.reading) this.stale = true;
      else if (this.loaded) void this.reread();
      // A first read that FAILED: tried again now (the connection came back, or the accounts changed).
      // A window that never read the catalog still does not start to.
      else if (this.readState.get() === "failed") void this.retry();
    });
  }
  load(refresh = false): Promise<void> {
    if (this.reading) {
      if (refresh) this.refreshQueued = true;
      return this.reading;
    }
    if (this.loaded && !refresh) return Promise.resolve();
    this.loading.set(true);
    this.reading = this.read(refresh).finally(() => {
      this.reading = undefined;
      this.loading.set(false);
      this.settled();
      this.again();
    });
    return this.reading;
  }
  /**
   * A read ended: read, or the first read failed, in which case it is tried again by itself after a
   * short wait growing up to 30 s (`MODELS_RETRY_MS`), so one hiccup of the connection never leaves the
   * page refusing every Return until it is made again. Past those tries, the next trigger (the
   * connection back, the accounts changed, a Return refused for it: `retry`) starts them over.
   */
  private settled() {
    if (this.loaded) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.retries = 0;
      this.readState.set("read");
      return;
    }
    this.readState.set("failed");
    if (this.retryTimer || this.retries >= MODELS_RETRY_MS.length) return;
    const wait = MODELS_RETRY_MS[this.retries++]!;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.load();
    }, wait);
  }
  /**
   * A failed first read tried again NOW, its tries starting over: a Return refused for it (a second
   * Return a moment later can go), the connection back. Nothing when read, or a read is under way.
   */
  retry(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (this.reading) return this.reading;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.retries = 0;
    return this.load();
  }
  /**
   * The core's catalog read again as it holds it (it asks no provider before its five minutes
   * are up): another page may have changed the accounts. What shows stays until the answer,
   * and no spinner turns (the Usage panel, opened again).
   */
  reread(): Promise<void> {
    if (!this.loaded) return this.load();
    return (this.reading ??= this.read(false).finally(() => {
      this.reading = undefined;
      this.again();
    }));
  }
  /**
   * The read that ended was asked before the accounts changed: one more, a read of its own (who
   * waits for the one that ended is not held by it), never a provider asked for it (`refresh`
   * false: the core made its catalog anew already). Reads follow one another, so an older answer
   * never stands over a newer one.
   */
  private again() {
    if (!this.stale) return;
    this.stale = false;
    void this.reread();
  }
  private async read(refresh: boolean) {
    do {
      this.refreshQueued = false;
      await this.readOnce(refresh);
      refresh = true;
    } while (this.refreshQueued);
  }
  private async readOnce(refresh: boolean) {
    try {
      const [catalog, saved] = await Promise.all([
        this.client.request<ModelCatalog>({ method: "models.list", refresh }),
        this.loaded
          ? Promise.resolve(this.loadout.get())
          : this.client.request<Loadout | null>({ method: "loadout.get" }),
      ]);
      // The same catalog again changes nothing on screen: the lists it feeds are not drawn again.
      if (JSON.stringify(catalog) !== JSON.stringify(this.catalog.get())) this.catalog.set(catalog);
      if (!this.loaded && saved) this.loadout.set(saved);
      else if (!this.loaded) {
        const defaults = ["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"].flatMap((provider) => {
          // The provider's own account first; without it (a Gemini first account removed), its first account that has one.
          const m =
            catalog.models.find(
              (m) => m.provider === provider && (!m.providerInstanceId || m.providerInstanceId === `${provider}:default`) && m.isDefault,
            ) ?? (provider === "antigravity" ? catalog.models.find((m) => m.provider === provider && m.isDefault) : undefined);
          return m ? [selectionFor(m)] : [];
        }).slice(0, 5);
        this.loadout.set({
          slots: [...defaults, ...Array(5 - defaults.length).fill(null)],
          defaultSlot: 0,
        });
      }
      this.loaded = true;
    } catch (error) {
      // Said once for a first read that keeps failing (its tries are not each a new banner); a later
      // read's failure as before.
      if (this.loaded || this.readState.get() !== "failed") this.client.error.set(String(error));
    }
  }
  save(value: Loadout) {
    this.loadout.set(value);
    this.writing = this.writing
      .then(async () => {
        await this.client.request({ method: "loadout.save", loadout: value });
      })
      .catch((error) => this.client.error.set(String(error)));
  }
  /** Whether the saved loadout has been read (stage 3: a Return to another Computer waits for no model it has not read). */
  isLoaded(): boolean {
    return this.loaded;
  }
  defaultSelection(): ModelSelection {
    const p = this.loadout.get();
    return (
      p.slots[p.defaultSlot] ?? {
        provider: "codex",
        model: "",
        effort: "",
        fast: false,
      }
    );
  }
}
