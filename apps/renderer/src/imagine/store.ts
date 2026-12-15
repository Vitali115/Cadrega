import { Cell, Client } from "@cadrega/client";
import {
  defaultImagineSettings,
  imagineSettingsSchema,
  type ImagineGeneration,
  type ImagineLibrary,
  type ImagineSettings,
  type ImagineTag,
} from "@cadrega/contracts";

/** Where the Immagini page is: its home, one prompt's results, one output in the viewer. */
export type ImagineView =
  | { page: "home" }
  | { page: "results"; id: string }
  /** Every creation, as grok.com's library: views, filters, selection. */
  | { page: "library" }
  | { page: "viewer"; id: string; outputId: string; from?: "home" | "results" | "library" };

const SETTINGS_KEY = "cadrega.imagine.settings";

/** Every generation of this Mac, newest first, kept current by `imagine` pushes. */
export class ImagineStore {
  readonly generations = new Cell<ImagineGeneration[]>([]);
  readonly view = new Cell<ImagineView>({ page: "home" });
  readonly settings = new Cell<ImagineSettings>(readSettings());
  readonly library = new Cell<ImagineLibrary>({ liked: [], tags: [] });
  private loading?: Promise<void>;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      // A new connection: the core may have restarted, what it knows is read again.
      if (push.type === "reset") {
        this.loading = this.libraryLoading = undefined;
        if (this.loaded) void this.load();
        return;
      }
      if (push.type === "imagine.library") return this.library.set(push.library);
      if (push.type !== "imagine") return;
      const g = push.generation;
      // One generation changed in a list of thousands: replaced or put in its
      // place, not the whole list sorted again for every image that arrives.
      const list = this.generations.get();
      const at = list.findIndex((x) => x.id === g.id);
      if (push.deleted) {
        if (at >= 0) this.generations.set([...list.slice(0, at), ...list.slice(at + 1)]);
      } else if (at >= 0) {
        const next = list.slice();
        next[at] = g;
        this.generations.set(next);
      } else {
        const place = list.findIndex((x) => x.createdAt < g.createdAt);
        this.generations.set(place < 0 ? [...list, g] : [...list.slice(0, place), g, ...list.slice(place)]);
      }
      if (push.deleted) {
        const v = this.view.get();
        if ((v.page === "results" || v.page === "viewer") && v.id === g.id) this.view.set(v.page === "viewer" && v.from === "library" ? { page: "library" } : { page: "home" });
      }
    });
  }
  private libraryLoading?: Promise<void>;
  private loaded = false;
  /** Every generation, newest first, in pages of 500 (the core keeps up to 5000):
   * the library shows all of them, not the latest page only. */
  load() {
    this.loaded = true;
    this.libraryLoading ??= this.client
      .request<ImagineLibrary>({ method: "imagine.library" })
      .then((l) => this.library.set(l))
      .catch(() => {
        this.libraryLoading = undefined;
      });
    return (this.loading ??= (async () => {
      const PAGE = 500, started = Date.now();
      // The core's copy wins: after a reconnect the local one may be stale or deleted.
      const fresh = new Map<string, ImagineGeneration>();
      const merge = () => {
        const local = this.generations.get().filter((g) => !fresh.has(g.id));
        this.generations.set([...fresh.values(), ...local].sort((a, b) => b.createdAt - a.createdAt));
      };
      for (let before: number | undefined; ; ) {
        const page = await this.client.request<ImagineGeneration[]>({ method: "imagine.list", limit: PAGE, ...(before !== undefined ? { before } : {}) });
        let added = 0;
        for (const g of page) if (!fresh.has(g.id)) (fresh.set(g.id, g), added++);
        merge();
        if (page.length < PAGE || !added) break;
        // One millisecond past the last one: generations sharing it are not skipped.
        before = page[page.length - 1]!.createdAt + 1;
      }
      // What the core no longer has goes, except what was created meanwhile.
      this.generations.set(this.generations.get().filter((g) => fresh.has(g.id) || g.createdAt >= started));
    })().catch((error) => {
      this.loading = undefined;
      this.client.error.set(String(error));
    }));
  }
  get(id: string) {
    return this.generations.get().find((g) => g.id === id);
  }
  setSettings(change: Partial<ImagineSettings>) {
    const next = { ...this.settings.get(), ...change };
    this.settings.set(next);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  }
  async generate(input: { prompt: string; settings: ImagineSettings; sources: string[]; parentId?: string; parentOutputId?: string }) {
    const g = await this.client.request<ImagineGeneration>({ method: "imagine.generate", ...input });
    if (!this.get(g.id)) this.generations.set([g, ...this.generations.get()]);
    return g;
  }
  cancel(id: string) {
    return this.client.request({ method: "imagine.cancel", id });
  }
  remove(id: string) {
    return this.client.request({ method: "imagine.delete", id });
  }
  like(outputIds: string[], liked: boolean) {
    // The core pushes the library after every change; an answer may be older.
    return this.client.request({ method: "imagine.like", outputIds, liked });
  }
  createTag(name: string, outputIds: string[] = []) {
    return this.client.request<ImagineTag>({ method: "imagine.tag.create", name, outputIds });
  }
  assignTag(tagId: string, outputIds: string[], remove = false) {
    return this.client.request({ method: "imagine.tag.assign", tagId, outputIds, remove });
  }
  deleteTag(tagId: string) {
    return this.client.request({ method: "imagine.tag.delete", tagId });
  }
  deleteOutputs(outputIds: string[]) {
    return this.client.request({ method: "imagine.outputs.delete", outputIds });
  }
  /** The chain the viewer's strip shows: from the first prompt to the latest change,
   * one entry per output that was edited and per output that came of it. */
  lineage(id: string, outputId: string) {
    const all = this.generations.get();
    const byId = new Map(all.map((g) => [g.id, g]));
    let root = byId.get(id);
    let rootOutput = outputId;
    while (root?.parentId && byId.has(root.parentId)) {
      rootOutput = root.parentOutputId ?? rootOutput;
      root = byId.get(root.parentId);
    }
    if (!root) return [];
    const chain: { generation: ImagineGeneration; outputId?: string }[] = [];
    const walk = (g: ImagineGeneration, output: string | undefined) => {
      chain.push({ generation: g, outputId: output ?? g.outputs[0]?.id });
      const children = all
        .filter((c) => c.parentId === g.id && (!output || !c.parentOutputId || c.parentOutputId === output))
        .sort((a, b) => a.createdAt - b.createdAt);
      for (const c of children) walk(c, undefined);
    };
    walk(root, root.id === id ? outputId : rootOutput);
    return chain;
  }
}

function readSettings(): ImagineSettings {
  try {
    const parsed = imagineSettingsSchema.safeParse({ ...defaultImagineSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") });
    if (parsed.success) return parsed.data;
  } catch {}
  return defaultImagineSettings;
}

const stores = new WeakMap<Client, ImagineStore>();
export function imagineStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new ImagineStore(client)));
  return store;
}
