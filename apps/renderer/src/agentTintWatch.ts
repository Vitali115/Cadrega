import type { Client } from "@cadrega/client";
import { instanceId } from "@cadrega/contracts";
import { appearanceStore } from "./appearance";
import { modelStore } from "./models";
import { agentPreset, presetById, providerEntries, type Adapter } from "./providers";
import { shades, type Shade } from "./agentShades";
import { agentTint } from "./agentTint";

let watched: { client: Client; stop: () => void } | undefined;

/**
 * Follows the switch and the accounts' colours for this window's marks: called
 * where a window makes its client (the app, each surface, the pill). A colour
 * changed in Settings reaches every mark at once; the shades of a colour are
 * computed once.
 */
export function watchAgentTint(client: Client) {
  if (watched?.client === client) return watched.stop;
  watched?.stop();
  let signature = "",
    asked = false;
  const update = () => {
    const prefs = appearanceStore(client).state.get().providers,
      catalog = modelStore(client).catalog.get();
    if (!prefs.subagentTint) {
      signature = "";
      agentTint.set(null);
      return;
    }
    // The catalogue says which accounts there are and their colours: a window
    // that has not read it yet asks once.
    if (!asked && !catalog.models.length && !catalog.accounts?.length) {
      asked = true;
      void modelStore(client).load();
    }
    const colours = new Map<string, string>();
    for (const e of providerEntries(catalog, prefs)) {
      // OpenCode's account with no colour chosen is not here: its sub-agents keep their graphite.
      const preset = agentPreset(e);
      if (preset) colours.set(e.id, preset.id);
    }
    const next = [...colours].map(([id, colour]) => `${id}=${colour}`).join(",");
    if (next === signature && agentTint.get()) return;
    signature = next;
    const cache = new Map<string, { dark: Shade[]; light: Shade[] }>();
    agentTint.set({
      shadesFor(conversationId, provider) {
        const chat = conversationId ? client.conversations.get().find((c) => c.id === conversationId) : undefined;
        const kind = (chat?.provider ?? provider) as Adapter | undefined;
        if (!kind) return undefined;
        const id = chat ? instanceId(chat) : `${kind}:default`;
        const preset = presetById(colours.get(id)) ?? agentPreset({ provider: kind });
        if (!preset) return undefined;
        let tones = cache.get(preset.id);
        if (!tones) cache.set(preset.id, (tones = { dark: shades(preset.mark, "dark"), light: shades(preset.light.mark, "light") }));
        return tones;
      },
    });
  };
  const offs = [appearanceStore(client).state.subscribe(update), modelStore(client).catalog.subscribe(update)];
  update();
  const stop = () => {
    for (const off of offs) off();
    if (watched?.client === client) watched = undefined;
  };
  watched = { client, stop };
  return stop;
}
