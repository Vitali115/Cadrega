import { Cell, type Client } from "@cadrega/client";
import type { BinaryProvider, ProviderVersions, VersionedProvider } from "@cadrega/contracts";
import { modelStore } from "../models";
import type { ProviderUpdate } from "./derive";

/**
 * The providers' versions as the core last checked them (docs/notch.md), for
 * the island and for Settings › Providers: read once, then kept by the core's
 * `provider.versions` pushes. `check()` asks the core to look again (Settings ›
 * Providers opening); the core throttles it, unless the person asked (`force`).
 * `updateCli` and `setBinary` change the command a provider runs on; the models it
 * lists may change with it, so the catalog is read again once they are done.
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
  /** `force`: «Controlla aggiornamenti», pressed: the channels are asked now, however recent the last look. */
  check(force = false) {
    this.loaded = true;
    return this.read(true, force);
  }
  private async read(check: boolean, force = false) {
    try {
      this.versions.set(await this.client.request<ProviderVersions>({ method: "provider.versions", check, ...(force ? { force: true } : {}) }));
    } catch {
      /* An older core, or none: no versions to show. */
    }
  }
  /** Updates a provider's command in place, or installs it. The core's pushes say how it goes; a refusal is thrown. */
  updateCli(provider: VersionedProvider, action: "update" | "install" = "update") {
    return this.changed(this.client.request<ProviderVersions>({ method: "provider.cli.update", provider, action }));
  }
  /** The copy of a provider's command Cadrega runs: a path on this computer, or null for the one it finds by itself. */
  setBinary(provider: BinaryProvider, path: string | null) {
    return this.changed(this.client.request<ProviderVersions>({ method: "provider.cli.binary.set", provider, path }));
  }
  private async changed(request: Promise<ProviderVersions>) {
    const versions = await request;
    this.loaded = true;
    this.versions.set(versions);
    // Another version of the command may list other models: the picker and the welcome show them at once.
    void modelStore(this.client).load(true).catch(() => {});
    return versions;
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
