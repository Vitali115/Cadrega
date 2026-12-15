import { Cell, type Client } from "@cadrega/client";
import type { WalletSnapshot } from "@cadrega/contracts";

/** The Wallet as a window holds it: read when looked at, kept current by `wallet` pushes. */
class WalletStore {
  readonly state = new Cell<WalletSnapshot | null>(null);
  private serial = 0;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      if ((push.type === "wallet" || push.type === "reset") && this.state.get()) void this.refresh();
    });
  }
  async refresh() {
    const serial = ++this.serial;
    const snapshot = await this.client.request<WalletSnapshot>({ method: "wallet.snapshot" });
    if (serial === this.serial) this.state.set(snapshot);
    return snapshot;
  }
}
const stores = new WeakMap<Client, WalletStore>();
export function walletStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new WalletStore(client)));
  return store;
}
