import { Cell, type Client } from "@cadrega/client";
import type { DictationEngine, DictationEngines, RealtimeEngine, VoiceEngineStatus } from "@cadrega/contracts";

// Two stores, one per kind of voice: who speaks in a voice chat (voice.engines) and who
// transcribes and cleans a dictation (dictation.engines).

/**
 * Which realtime voices can work here now, and why not (voice.engines). Read when a
 * page needs it (Settings › Voice, a composer or the pill with an engine other than
 * Codex), never on a clock: Settings reads it again each time it opens.
 */
export class VoiceEnginesStore {
  readonly state = new Cell<VoiceEngineStatus[] | null>(null);
  private loading?: Promise<void>;
  constructor(private client: Client) {}
  load(again = false) {
    if (again) this.loading = undefined;
    this.loading ??= this.client
      .request<VoiceEngineStatus[]>({ method: "voice.engines" })
      .then((list) => this.state.set(list))
      .catch(() => {
        // Unread is not «unavailable»: the next page that needs it asks again.
        this.loading = undefined;
      });
    return this.loading;
  }
  status(engine: RealtimeEngine) {
    return this.state.get()?.find((e) => e.engine === engine);
  }
}

const realtimeStores = new WeakMap<Client, VoiceEnginesStore>();
export function voiceEngines(client: Client) {
  let s = realtimeStores.get(client);
  if (!s) realtimeStores.set(client, (s = new VoiceEnginesStore(client)));
  return s;
}

/**
 * Who can transcribe and who can clean, as the core last said (`dictation.engines`:
 * files and the Keychain, no request leaves the Mac). Read when Settings or a
 * composer needs it, and again when they open: a sign-in made meanwhile shows.
 */
export class DictationEnginesStore {
  readonly state = new Cell<DictationEngines | null>(null);
  private loading?: Promise<void>;
  private at = 0;
  constructor(private client: Client) {}
  /** Asks again unless the last answer is a few seconds old. */
  load(force = false) {
    if (!force && this.loading && Date.now() - this.at < 5_000) return this.loading;
    this.at = Date.now();
    this.loading = this.client
      .request<DictationEngines>({ method: "dictation.engines" })
      .then((value) => this.state.set(value))
      .catch(() => {});
    return this.loading;
  }
  engine(engine: DictationEngine): VoiceEngineStatus | undefined {
    return this.state.get()?.engines.find((e) => e.engine === engine);
  }
}

const stores = new WeakMap<Client, DictationEnginesStore>();
export function dictationEngines(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new DictationEnginesStore(client)));
  return store;
}

/** The engines by the names the person reads; the mark is the provider's. */
export const ENGINE_LABELS: Record<DictationEngine, string> = {
  codex: "ChatGPT",
  claude: "Claude Code",
  grok: "Grok",
  meta: "Meta (Muse Code)",
  gemini: "Gemini",
};
export const ENGINE_MARKS: Record<DictationEngine, string> = {
  codex: "codex",
  claude: "claude",
  grok: "grok",
  meta: "meta",
  gemini: "antigravity",
};
/** Short names, for the capsule. */
export const ENGINE_SHORT: Record<DictationEngine, string> = {
  codex: "ChatGPT",
  claude: "Claude",
  grok: "Grok",
  meta: "Meta",
  gemini: "Gemini",
};
