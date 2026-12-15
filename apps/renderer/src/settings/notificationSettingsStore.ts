import { Cell, type Client } from "@cadrega/client";
import {
  applyNotificationPatch,
  mergeNotificationPatches,
  notificationSettingsSchema,
  type NotificationSettings,
  type NotificationSettingsPatch,
} from "@cadrega/contracts";

/** What the core answers to a read or a patch: the whole settings, their revision, its run. */
interface Answer {
  settings: NotificationSettings;
  revision: number;
  run?: string;
}

/**
 * Settings › Notifiche (packages/contracts/src/notifications.ts), read once and changed by patches,
 * exactly as Orchestra's settings store does (orchestraSettingsStore.ts, which explains the rules:
 * a patch carries only what the person changed, one patch on its way at a time, answers compared by
 * revision within a run of the core). Shared by the settings page, which changes them, and the
 * notification engine (notch/), which reads them. The store itself reads again when the core says
 * another window changed them (`notifications.settings.changed`), so no page listens for that.
 */
class NotificationSettingsStore {
  readonly state = new Cell<NotificationSettings>(notificationSettingsSchema.parse({}));
  /**
   * The core's settings as last answered, the run they came from, their revision in it, and the
   * number of the request that answer answered.
   */
  private base: NotificationSettings = this.state.get();
  private run: string | undefined;
  private revision = -1;
  private held = 0;
  /** The requests sent, numbered: the last number given. */
  private asked = 0;
  private answered = false;
  private loaded = false;
  private loadRequested = false;
  /** The first read is on its way: changes wait for it. */
  private reading = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Changes not sent yet, and the one on its way. */
  private pending: NotificationSettingsPatch | null = null;
  private sending: NotificationSettingsPatch | null = null;
  constructor(private client: Client) {
    // Another window changed them (the settings page, the capsule's own «Silenzia»), or the core
    // started again: read again, once for every page that holds this store. A client with no
    // pushes (a test's) is simply never told.
    client.pushes?.add((push) => {
      if ((push.type === "notifications.settings.changed" || push.type === "reset") && this.loadRequested) void this.refresh();
    });
  }

  async load() {
    this.loadRequested = true;
    if (this.loaded) return;
    this.loaded = true;
    const first = !this.answered;
    if (first) this.reading = true;
    const asked = ++this.asked;
    try {
      this.take(await this.client.request<Answer>({ method: "notifications.settings.read" }), asked);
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
  update(change: NotificationSettingsPatch, soon = false) {
    this.pending = mergeNotificationPatches(this.pending, change);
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
      this.base = notificationSettingsSchema.parse(settings);
      this.answered = true;
    }
    this.show();
  }
  /** What the page shows: the core's settings with the patches not yet answered over them. */
  private show() {
    let shown = this.base;
    if (this.sending) shown = applyNotificationPatch(shown, this.sending);
    if (this.pending) shown = applyNotificationPatch(shown, this.pending);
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
      const answer = await this.client.request<Answer>({ method: "notifications.settings.patch", patch });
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

const stores = new WeakMap<Client, NotificationSettingsStore>();
export function notificationSettingsStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new NotificationSettingsStore(client)));
  return store;
}
