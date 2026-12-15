import { Cell, type Client } from "@cadrega/client";
import type { ProviderVersions } from "@cadrega/contracts";
import type { ProviderUpdate } from "./derive";

/**
 * The providers' versions as the core last checked them (docs/notch.md), for
 * the island and for Settings › Providers: read once, then kept by the core's
 * `provider.versions` pushes. `check()` asks the core to look again (Settings ›
 * Providers opening); the core throttles it.
 */
export class ProviderVersionStore {
  readonly versions = new Cell<ProviderVersions | null>(null);
  private loaded = false;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      if (push.type === "provider.versions") this.versions.set(push.versions);
      if (push.type === "reset" && this.loaded) void this.read(false);
    });
  }
  load() {
    if (this.loaded) return;
    this.loaded = true;
    void this.read(false);
  }
  check() {
    this.loaded = true;
    void this.read(true);
  }
  private async read(check: boolean) {
    try {
      this.versions.set(await this.client.request<ProviderVersions>({ method: "provider.versions", check }));
    } catch {
      /* An older core, or none: no versions to show. */
    }
  }
  /** What has a newer version, as the island says it. */
  updates(): ProviderUpdate[] {
    return (this.versions.get()?.versions ?? [])
      .filter((v) => v.newer && v.installed && v.latest)
      .map((v) => ({ provider: v.provider, label: v.label, installed: v.installed!, latest: v.latest!, via: v.via }));
  }
  /** Follows the updates; returns the unsubscribe. */
  subscribe(fn: (updates: ProviderUpdate[]) => void) {
    this.load();
    const tell = () => fn(this.updates());
    tell();
    return this.versions.subscribe(tell);
  }
}

const stores = new WeakMap<Client, ProviderVersionStore>();
export function providerUpdates(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new ProviderVersionStore(client)));
  return store;
}
