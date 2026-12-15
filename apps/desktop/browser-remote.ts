import { t } from "@cadrega/i18n";
import {
  BROWSER_DOWNLOAD_MAX,
  BROWSER_REMOTE_GRACE_MS,
  type BrowserHolder,
  type BrowserPageState,
  type BrowserRemoteOp,
  type BrowserRemoteRefusal,
  type BrowserRemoteResult,
  type BrowserTarget,
} from "../../packages/contracts/src/browser-remote";
import type { PageHold } from "../../packages/browser/src/hold";

/**
 * Delivery 3, THIS COMPUTER'S BROWSER SEEN AND USED FROM A WINDOW ELSEWHERE, the helper's side (the
 * owner of the pages): the commands the core sends once its own checks passed (the pairing, the
 * switch, the tab of a chat of this Computer), checked again here where the page lives (the core's
 * checks come before these, never instead of them), and the states pushed to the core.
 *
 * - The SWITCH «Browser da altri Computer» (this Computer's Settings › Computer, off by default): off,
 *   every command is refused («off»), and turning it off drops every hold from elsewhere and ends
 *   every picture at once (`switched`).
 * - THE HOLD with a named holder (packages/browser/src/hold.ts): take at the generation the window
 *   saw, release only one's own; a window gone (its command session closed) gives its holds back
 *   after `BROWSER_REMOTE_GRACE_MS` unless it comes back.
 * - A TARGET (page, life, document, geometry, control generation) names what the window saw: one
 *   naming something else is stale, refused with which, nothing done.
 * - «OPEN A SERVER OF THIS CHAT» opens `http://localhost:<port>` and nothing else (the core checked
 *   that the port is that chat's now), already held by the asker, without moving this Computer's
 *   own panel forward.
 *
 * The pages themselves are BrowserHost's (browser-host.ts): reached through `RemoteHost` only.
 */

/** A live page as the remote side sees it. */
export interface RemotePage {
  id: string;
  conversationId: string;
  /** A new one each time a page is made for this id, or its process is made again. */
  life: number;
  /** A new one at every main-frame navigation, history included. */
  document: number;
  hold: PageHold;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** The page's CSS viewport and its scale, THIS Computer's. */
  viewport(): { width: number; height: number; scale: number };
}

/** What the remote side asks of the pages' owner (BrowserHost). */
export interface RemoteHost {
  pages(conversationId?: string): RemotePage[];
  page(id: string): RemotePage | undefined;
  /** A new tab of that chat at `url`, never moving this Computer's own panel forward. */
  open(conversationId: string, url: string): Promise<RemotePage>;
  navigate(id: string, url: string): Promise<void>;
  back(id: string): void;
  forward(id: string): void;
  reload(id: string): void;
  close(id: string): void;
  /** Text into the page as the person's paste would put it (text only). */
  paste(id: string, text: string): Promise<void>;
  /** The agent's command in flight on the page stops (the page changed hands). */
  interrupt(id: string): void;
  /**
   * A download of one of the pages: its page, name, size and where it is, and the window that held
   * the page when it started (the only one that may fetch it; none once that hold ended).
   */
  download(downloadId: string): { pageId: string; name: string; size: number; path: string; mime: string | null; done: boolean; holder: Asker } | undefined;
}

/**
 * The downloads a window elsewhere made on this Computer's pages, each with the hold it was made
 * under (that window): fetched only by it, and forgotten as soon as that hold ends or the switch goes
 * off (the reading of 24 Nov: kept for ever, a later holder of the page, of another Computer too,
 * could fetch a download made under an earlier hold).
 */
export class RemoteDownloads {
  private made = new Map<string, { pageId: string; holder: Asker }>();
  /** A download of a page a window elsewhere holds now; one of a page nobody holds from elsewhere is never recorded. */
  record(downloadId: string, pageId: string, holder: BrowserHolder) {
    if (holder.kind === "remote") this.made.set(downloadId, { pageId, holder: { computer: holder.computer, window: holder.window } });
  }
  get(downloadId: string) {
    return this.made.get(downloadId);
  }
  /** Each download whose hold ended (its page's holder is no longer that window, or the page is gone) is forgotten. */
  prune(holderOf: (pageId: string) => BrowserHolder | undefined) {
    for (const [id, made] of [...this.made]) {
      const holder = holderOf(made.pageId);
      if (holder?.kind !== "remote" || holder.computer !== made.holder.computer || holder.window !== made.holder.window) this.made.delete(id);
    }
  }
  clear() {
    this.made.clear();
  }
}

export class RemoteRefused extends Error {
  constructor(
    readonly refused: BrowserRemoteRefusal,
    words: string,
  ) {
    super(words);
    this.name = "RemoteRefused";
  }
}

/** The words of each refusal, for the window that asked (it may say them its own way). */
function remoteWords(code: BrowserRemoteRefusal): string {
  switch (code) {
    case "off": return t("desktop.browserRemote.off");
    case "gone": return t("desktop.browserRemote.gone");
    case "life": return t("desktop.browserRemote.life");
    case "document": return t("desktop.browserRemote.document");
    case "geometry": return t("desktop.browserRemote.geometry");
    case "control": return t("desktop.browserRemote.control");
    case "held": return t("desktop.browserRemote.held");
    case "notHolder": return t("desktop.browserRemote.notHolder");
    case "url": return t("desktop.browserRemote.url");
    case "download": return t("desktop.browserRemote.download");
    case "field": return t("desktop.browserRemote.field");
  }
}

const refuse = (refused: BrowserRemoteRefusal): never => {
  throw new RemoteRefused(refused, remoteWords(refused));
};

type Asker = { computer: string; window: string };
const holds = (page: RemotePage, who: Asker) => {
  const holder = page.hold.holder;
  return holder.kind === "remote" && holder.computer === who.computer && holder.window === who.window;
};

export interface RemoteBrowserOptions {
  /** The switch «Browser da altri Computer», as this Computer's own store says it now. */
  enabled(): boolean;
  /** A page's state changed (or it closed): to the core. */
  push(state: BrowserPageState): void;
  /** Every picture of that window ends (gone past the grace), or every picture (the switch off). */
  endStreams?(who?: Asker): void;
  /** The holders changed by a command from elsewhere (take, release, open): the pictures' file chooser follows. */
  holdersChanged?(): void;
  /** Timers (fake ones in tests). */
  setTimeout?: (run: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
}

export class RemoteBrowser {
  /** Per page: the geometry counter and what it was counted for (`w×h×s` of its life). */
  private geometries = new Map<string, { life: number; key: string; n: number }>();
  /** What was last pushed for each page (only a change is pushed again). */
  private pushed = new Map<string, string>();
  /** Windows gone, until the grace ends. */
  private graces = new Map<string, unknown>();
  constructor(
    private host: RemoteHost,
    private options: RemoteBrowserOptions,
  ) {}

  /** The geometry of a page now: a new one whenever its CSS viewport's size or scale changed. */
  geometry(page: RemotePage) {
    const v = page.viewport();
    const key = `${Math.round(v.width)}x${Math.round(v.height)}x${v.scale}`;
    const was = this.geometries.get(page.id);
    if (!was || was.life !== page.life) {
      this.geometries.set(page.id, { life: page.life, key, n: (was?.n ?? 0) + 1 });
    } else if (was.key !== key) {
      was.key = key;
      was.n++;
    }
    return this.geometries.get(page.id)!.n;
  }

  state(page: RemotePage): BrowserPageState {
    const local = page.hold.state;
    const v = page.viewport();
    return {
      pageId: page.id,
      pageLife: page.life,
      conversationId: page.conversationId,
      url: page.url.slice(0, 8192),
      title: page.title.slice(0, 200),
      document: page.document,
      geometry: this.geometry(page),
      viewport: { width: Math.max(1, v.width), height: Math.max(1, v.height), scale: v.scale > 0 ? v.scale : 1 },
      controlGeneration: page.hold.controlGeneration,
      holder: page.hold.holder as BrowserHolder,
      held: local.mode === "held" ? { until: local.until, ...(local.field ? { field: true } : {}) } : null,
      takenOver: local.mode === "taken",
      agentWaiting: page.hold.agentWaiting,
      back: page.canBack,
      forward: page.canForward,
      loading: page.loading,
    };
  }

  /**
   * Pushes the state of every page that changed since its last push, and the last state of a page
   * gone (`closed`). Nothing while the switch is off: no state beyond the workspace's reads.
   */
  publish() {
    if (!this.options.enabled()) return;
    const live = new Set<string>();
    for (const page of this.host.pages()) {
      live.add(page.id);
      const state = this.state(page);
      const said = JSON.stringify(state);
      if (this.pushed.get(page.id) === said) continue;
      this.pushed.set(page.id, said);
      this.options.push(state);
    }
    for (const [id, said] of [...this.pushed]) {
      if (live.has(id)) continue;
      this.pushed.delete(id);
      this.geometries.delete(id);
      this.options.push({ ...(JSON.parse(said) as BrowserPageState), closed: true });
    }
  }

  /**
   * The switch turned off: every hold from elsewhere drops and every picture ends, at once; turned
   * on, the states are said again from scratch.
   */
  switched(on: boolean) {
    if (on) {
      this.pushed.clear();
      this.publish();
      return;
    }
    for (const timer of this.graces.values()) this.clear(timer);
    this.graces.clear();
    this.options.endStreams?.();
    for (const page of this.host.pages()) page.hold.dropRemote();
    this.pushed.clear();
  }

  /**
   * Whether an input or a command aimed in `target` by `who` may act now: the page, its life, the
   * hold (that window's, at that generation), the document and the geometry it was aimed in. The
   * page, or the refusal that says which changed.
   */
  check(who: Asker, target: BrowserTarget): RemotePage {
    if (!this.options.enabled()) refuse("off");
    const page = this.host.page(target.pageId);
    if (!page) return refuse("gone");
    if (page.life !== target.pageLife) refuse("life");
    if (!holds(page, who)) refuse(page.hold.holder.kind === "agent" ? "notHolder" : "held");
    if (page.hold.controlGeneration !== target.controlGeneration) refuse("control");
    if (page.document !== target.document) refuse("document");
    if (this.geometry(page) !== target.geometry) refuse("geometry");
    return page;
  }

  /** A command of the core for a window elsewhere. */
  async handle(op: BrowserRemoteOp): Promise<BrowserRemoteResult> {
    if (!this.options.enabled()) refuse("off");
    switch (op.op) {
      case "state": {
        const pages = this.host.pages(op.conversationId).filter((p) => !op.pageId || p.id === op.pageId);
        return { states: pages.map((p) => this.state(p)) };
      }
      case "take": {
        const page = this.live(op.pageId, op.pageLife);
        const taken = page.hold.takeRemote(op, op.controlGeneration);
        if (!taken.ok) refuse(taken.refused);
        // The agent's command in flight stops, as when the person here takes the page.
        this.host.interrupt(page.id);
        this.publish();
        this.options.holdersChanged?.();
        return { state: this.state(page) };
      }
      case "release": {
        const page = this.live(op.pageId, op.pageLife);
        const released = page.hold.releaseRemote(op, op.controlGeneration);
        if (!released.ok) refuse(released.refused);
        this.publish();
        this.options.holdersChanged?.();
        return { state: this.state(page) };
      }
      case "navigate": {
        const page = this.check(op, op.target);
        await this.host.navigate(page.id, op.url);
        return { state: this.state(page) };
      }
      case "back":
      case "forward":
      case "reload": {
        const page = this.check(op, op.target);
        this.host[op.op](page.id);
        return { state: this.state(page) };
      }
      case "close": {
        const page = this.check(op, op.target);
        this.host.close(page.id);
        this.publish();
        return { done: true };
      }
      case "paste": {
        const page = this.check(op, op.target);
        await this.host.paste(page.id, op.text);
        return { done: true };
      }
      case "open": {
        // `http://localhost:<port>` and nothing else: the port is a number in range (the schema), the
        // address is made here.
        if (!Number.isInteger(op.port) || op.port < 1 || op.port > 65535) refuse("url");
        const page = await this.host.open(op.conversationId, `http://localhost:${op.port}/`);
        const taken = page.hold.takeRemote(op, page.hold.controlGeneration);
        if (!taken.ok) refuse(taken.refused);
        this.publish();
        return { state: this.state(page) };
      }
      case "download": {
        const download = this.host.download(op.downloadId);
        const page = download && this.host.page(download.pageId);
        // Only the window that held the page when the download started, and holds it still (the
        // reading of 24 Nov: a download made under an earlier hold is never another holder's).
        const mine = !!download && download.holder.computer === op.computer && download.holder.window === op.window;
        if (!download || !page || !mine || !holds(page, op) || !download.done || download.size > BROWSER_DOWNLOAD_MAX) refuse("download");
        return { download: { name: download!.name, size: download!.size, path: download!.path, mime: download!.mime } };
      }
      case "gone": {
        const key = this.key(op);
        if (!this.graces.has(key))
          this.graces.set(
            key,
            (this.options.setTimeout ?? setTimeout)(() => this.expire({ computer: op.computer, window: op.window }), BROWSER_REMOTE_GRACE_MS),
          );
        return { done: true };
      }
      case "back.window": {
        const timer = this.graces.get(this.key(op));
        if (timer !== undefined) this.clear(timer);
        this.graces.delete(this.key(op));
        return { done: true };
      }
    }
  }

  /** That window stayed gone past the grace: its holds go back to the agents, its pictures end. */
  private expire(who: Asker) {
    this.graces.delete(this.key(who));
    this.options.endStreams?.(who);
    let any = false;
    for (const page of this.host.pages()) any = page.hold.dropRemote((h) => h.computer === who.computer && h.window === who.window) || any;
    if (any) this.publish();
  }
  private live(id: string, life: number) {
    const page = this.host.page(id);
    if (!page) return refuse("gone");
    if (page.life !== life) refuse("life");
    return page;
  }
  private key(who: Asker) {
    return `${who.computer}/${who.window}`;
  }
  private clear(timer: unknown) {
    (this.options.clearTimeout ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>)))(timer);
  }
}
