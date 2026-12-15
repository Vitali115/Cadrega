import type { Client } from "@cadrega/client";
import type { ModelSelection, VoiceSettings } from "@cadrega/contracts";
import { t } from "../i18n";
import { modelStore } from "../models";
import { voiceSession } from "../voice/session";
import { voiceSettings } from "../voice/settings";

/** Why a call from the pill did not start when Settings › Voice could not be read again. */
export const voiceUnread = () => t("pill.voice.settingsUnread");

/**
 * A voice call started from the pill. Settings › Voice is another window, which tells this one
 * nothing: the engine (and the orb's look) is read again from the core as the call starts, so a
 * change made in the app's window a moment ago is the one the call uses, not what the pill read
 * when it opened. The session reads the same fresh settings (`load` keeps the newest read). If
 * that read fails, the store keeps what the pill read before and the call does not start: it
 * resolves with why, for the pill to say. Started, it resolves with null.
 */
export async function startPillVoice(
  client: Client,
  deps: {
    settings?: Pick<ReturnType<typeof voiceSettings>, "load" | "state">;
    start?: (options: { selection: ModelSelection }) => Promise<void>;
    selection?: (engine: VoiceSettings["realtime"]["engine"]) => ModelSelection;
  } = {},
): Promise<string | null> {
  const settings = deps.settings ?? voiceSettings(client);
  if (!(await settings.load(true))) return voiceUnread();
  const engine = settings.state.get().realtime.engine;
  const selection = (deps.selection ?? ((e) => pillVoiceSelection(client, e)))(engine);
  await (deps.start ?? ((options) => voiceSession(client).start(options)))({ selection });
  return null;
}

/**
 * With a voice in front of the agent (Settings › Voice), the chat starts with the loadout's
 * default, whatever its provider; with Codex's own voice, on Codex: the default selection if it
 * is Codex, else Codex's slot of the loadout, else Codex's default.
 */
export function pillVoiceSelection(client: Client, engine: VoiceSettings["realtime"]["engine"]): ModelSelection {
  const models = modelStore(client);
  const s = models.defaultSelection();
  if (engine !== "codex" || s.provider === "codex") return s;
  const slot = models.loadout.get().slots.find((x) => x?.provider === "codex");
  return slot ?? { provider: "codex", model: "", effort: "", fast: false };
}
