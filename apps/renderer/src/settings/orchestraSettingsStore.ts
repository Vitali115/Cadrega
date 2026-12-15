import { Cell, type Client } from "@cadrega/client";
import {
  applyOrchestraPatch,
  mergeOrchestraPatches,
  orchestraSettingsSchema,
  type OrchestraSettings,
  type OrchestraSettingsPatch,
} from "@cadrega/contracts";

/** What the core answers to a read or a patch: the whole settings, their revision, its run. */
interface Answer {
  settings: OrchestraSettings;
  revision: number;
  run?: string;
}

/**
 * Orchestra's settings (docs/orchestra.md), read once and changed by patches. A slider moved
 * writes once it rests a moment, not at every step; a size's tile writes at once. Apart from
 * the settings page so that the pages that only read a setting (the fork's choice reads
 * `forkChats`, the card's budget menu reads `budget`) do not load that page.
 *
 * A change is a patch of exactly what the person changed (one field, one account, a provider's
 * switch), never the whole settings (Sol's second review, 18 November 2026): the core applies it
 * to what the file holds, one at a time for the file, and answers with the whole settings, a
 * revision and its run. So the page never has to have read before it writes, and nothing it does
 * not know, or knows late, is overwritten: a first read slow or failed, another window's change.
 *
 * - What the page shows is the core's newest answer with the person's patches not yet answered
 *   laid over it. A revision counts only within one run of the core: answers of the run the page
 *   holds are compared by revision, an older one dropped. A run id says only that two revisions
 *   cannot be compared, not which answer is newer (Sol's fourth review): for that the page uses
 *   the order of its own questions. Every request gets a number that only grows, and an answer of
 *   another run is taken only if it answers a request sent after the one whose answer is held.
 * - One patch is on its way at a time; what is changed meanwhile leaves after it, as one.
 *   Before the first read has answered (or failed) changes wait for it, then leave as one.
 * - A patch that fails is said (`client.error`), its control goes back to the saved value, and it
 *   is not sent again over newer changes. A core that does not take patches is no exception: the
 *   page and its core ship together (Sol's third review), so nothing is ever written whole here.
 */
class OrchestraSettingsStore {
  readonly state = new Cell<OrchestraSettings>(orchestraSettingsSchema.parse({}));
  /**
   * The core's settings as last answered, the run they came from, their revision in it, and the
   * number of the request that answer answered.
   */
  private base: OrchestraSettings = this.state.get();
  private run: string | undefined;
  private revision = -1;
  private held = 0;
  /** The requests sent, numbered: the last number given. */
  private asked = 0;
  private answered = false;
  private loaded = false;
  /** The first read is on its way: changes wait for it. */
  private reading = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Changes not sent yet, and the one on its way. */
  private pending: OrchestraSettingsPatch | null = null;
  private sending: OrchestraSettingsPatch | null = null;
  constructor(private client: Client) {}

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    const first = !this.answered;
    if (first) this.reading = true;
    const asked = ++this.asked;
    try {
      this.take(await this.client.request<Answer>({ method: "orchestra.settings.read" }), asked);
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
    } finally {
      if (first) this.reading = false;
    }
    // What was changed while the first read was on its way leaves now: a patch carries no
    // default, so it goes even when the read failed.
    void this.flush();
  }
  /**
   * Read again, for a menu that opens and shows a setting the settings page, another page of
   * the native shell, may have changed since. Always safe: the person's changes not yet answered
   * stay laid over what is read, and an answer older than one already here is dropped.
   */
  async refresh() {
    this.loaded = false;
    await this.load();
  }
  update(change: OrchestraSettingsPatch, soon = false) {
    this.pending = mergeOrchestraPatches(this.pending, change);
    this.show();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (soon)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush();
      }, 300);
    else void this.flush();
  }

  /**
   * An answer of the core to request number `asked`: kept if it is newer than the one held. In
   * the same run its revision decides; from another run, the order of the questions does.
   */
  private take({ settings, revision, run }: Answer, asked: number) {
    const newer = this.answered && run === this.run ? revision >= this.revision : asked > this.held;
    if (newer) {
      this.run = run;
      this.revision = revision;
      this.held = Math.max(this.held, asked);
      this.base = orchestraSettingsSchema.parse(settings);
      this.answered = true;
    }
    this.show();
  }
  /** What the page shows: the core's settings with the patches not yet answered over them. */
  private show() {
    let shown = this.base;
    if (this.sending) shown = applyOrchestraPatch(shown, this.sending);
    if (this.pending) shown = applyOrchestraPatch(shown, this.pending);
    this.state.set(shown);
  }
  /** Sends what waits, one patch at a time. */
  private async flush(): Promise<void> {
    if (this.sending || !this.pending || this.timer !== undefined || this.reading) return;
    const patch = this.pending;
    this.pending = null;
    this.sending = patch;
    const asked = ++this.asked;
    try {
      const answer = await this.client.request<Answer>({ method: "orchestra.settings.patch", patch });
      this.sending = null;
      this.take(answer, asked);
    } catch (error) {
      // Said, and its control back to what is saved; never sent again over newer changes.
      this.sending = null;
      this.client.error.set(String(error));
      this.show();
    }
    void this.flush();
  }
}

const stores = new WeakMap<Client, OrchestraSettingsStore>();
export function orchestraSettingsStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new OrchestraSettingsStore(client)));
  return store;
}
