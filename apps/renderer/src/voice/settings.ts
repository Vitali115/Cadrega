import { Cell, Client } from "@cadrega/client";
import { voiceSettingsSchema, type VoiceSettings } from "@cadrega/contracts";

/** Settings → Voice, shared by the composer, the stage, the pill and the settings page. */
export class VoiceSettingsStore {
  readonly state = new Cell<VoiceSettings>(voiceSettingsSchema.parse({}));
  private loaded?: Promise<boolean>;
  /** The last read asked: an older one that answers after it is stale and changes nothing. */
  private reads = 0;
  constructor(private client: Client) {}
  /**
   * Read from the core, once; `again` reads anew: another window (the pill) does
   * not hear what Settings saved meanwhile, so it reads again when it shows.
   * Resolves whether the read came: a failed one keeps what was there, and the
   * pill does not start a call on it (pill/voiceStart.ts).
   */
  load(again = false) {
    if (again) this.loaded = undefined;
    if (!this.loaded) {
      const read = ++this.reads;
      this.loaded = this.client
        .request<VoiceSettings>({ method: "voice.settings.get" })
        .then((saved) => {
          if (read === this.reads) this.state.set(voiceSettingsSchema.parse(saved ?? {}));
          return true;
        })
        .catch(() => false);
    }
    return this.loaded;
  }
  async save(patch: Partial<VoiceSettings>) {
    const next = voiceSettingsSchema.parse({ ...this.state.get(), ...patch });
    this.state.set(next);
    try {
      await this.client.request({ method: "voice.settings.save", settings: next });
    } catch (error) {
      this.client.error.set(String(error));
    }
  }
}

const stores = new WeakMap<Client, VoiceSettingsStore>();
export function voiceSettings(client: Client) {
  let s = stores.get(client);
  if (!s) stores.set(client, (s = new VoiceSettingsStore(client)));
  return s;
}
