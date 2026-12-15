import { Cell, type Client } from "@cadrega/client";
import { historySettingsSchema, type HistorySettings } from "@cadrega/contracts";

/** How far an agent's history reaches, read once and written on change. */
class HistorySettingsStore {
  readonly state = new Cell<HistorySettings>(historySettingsSchema.parse({}));
  private loaded = false;
  constructor(private client: Client) {}
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      this.state.set(await this.client.request<HistorySettings>({ method: "history.settings.get" }));
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
    }
  }
  async update(change: Partial<HistorySettings>) {
    const previous = this.state.get();
    const settings = { ...previous, ...change };
    this.state.set(settings);
    try {
      await this.client.request({ method: "history.settings.save", settings });
    } catch (error) {
      this.state.set(previous);
      this.client.error.set(String(error));
    }
  }
}
const stores = new WeakMap<Client, HistorySettingsStore>();
export function historySettingsStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new HistorySettingsStore(client)));
  return store;
}
