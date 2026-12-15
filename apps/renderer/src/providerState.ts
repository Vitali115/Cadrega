import { useMemo } from "react";
import { Client } from "@cadrega/client";
import { appearanceStore } from "./appearance";
import { modelStore } from "./models";
import { providerEntries, type ProviderPrefs } from "./providers";
import { useCell } from "./ui";

/** The catalogue and the saved preferences, read together. */
export function useProviders(client: Client) {
  const catalog = useCell(modelStore(client).catalog),
    prefs = useCell(appearanceStore(client).state).providers;
  const entries = useMemo(() => providerEntries(catalog, prefs), [catalog, prefs]);
  return { entries, prefs, catalog };
}
export function saveProviderPrefs(client: Client, change: Partial<ProviderPrefs>) {
  const store = appearanceStore(client);
  store.update({ providers: { ...store.state.get().providers, ...change } });
}
