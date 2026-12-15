import type { BrowserHolder, BrowserPageState } from "../../packages/contracts/src/browser-remote";
import { BROWSER_PASTE_MAX_BYTES, BROWSER_REFUSALS, type BrowserAccess, type BrowserRefusalCode } from "../../packages/contracts/src/browser-door";
import type { HelperToShell, ShellToHelper } from "../../packages/contracts/src/shell";
import { workspacePanel, type WorkspaceDoc } from "../../packages/contracts/src/workspace-state";

/**
 * Delivery 3, the OBSERVATION of another Computer's browser in this Mac's helper for that Computer
 * (the conductor's decision: neither the shell nor the catalog reads that Computer's workspace
 * document; this helper does, through that Computer's door). The shell says `browser.observe
 * {owner, watch}` (null: unmounted; a new watch also on a return A→B→A); this answers
 * `browser.tabs` and `browser.state`, `owner` and `watch` ALWAYS in them, and does the native bar's
 * `browser.control`, saying `browser.refused` for what that Computer did not do.
 *
 * Fed only by reads the door admits: the workspace (`workspace.get` and its `workspace` push: the
 * chat's tabs in its panel's order, each row's id, title, address and its live page's id), the
 * switch (`browser.access` and its push), and the pages' states (`browser.state` and the
 * `browserState` push: who holds a page, its control generation, loading, back and forward, whether
 * an agent waits). The events are subscribed BEFORE the workspace is read; the newest revision is
 * kept; a reconnection reads again. Nothing is kept beyond the one chat observed.
 */

/** The door of that Computer, as this helper reaches it (its own token): one request, and its events. */
export interface BrowserDoor {
  /** One command: the answer's `result`, or a refusal (its HTTP status, its `browser.code` when that Computer said one). */
  request(command: Record<string, unknown>): Promise<{ ok: true; result: unknown } | { ok: false; status: number; code?: BrowserRefusalCode }>;
  /** The door's events: each push; `open` on every (re)connection, `close` on each drop. Returns the way to stop. */
  events(on: { push(push: { type?: unknown } & Record<string, unknown>): void; open(): void; close?(): void }): () => void;
}

/** What the viewer's stream needs of the observation (browser-viewer.ts): a row's live page now, and its changes. */
export interface ViewedPage {
  conversationId: string;
  pageId: string;
  pageLife: number;
  document: number;
  geometry: number;
  controlGeneration: number;
  /** THIS window holds it (trusted: the holder against that Computer's `you`). */
  controlling: boolean;
}

/** This Mac's clipboard, through powers.ts (`clipboardTextFor`, `copyFromPage`), for a copy made while held from here and for «Incolla». */
export interface Clip {
  read(): Promise<string>;
  write(text: string): Promise<unknown>;
}

/** A download of a page this window holds, as that Computer said it (the push `browserDownload`). */
export interface OfferedDownload {
  conversationId: string;
  pageId: string;
  downloadId: string;
  name: string;
  size: number | null;
  done: boolean;
}

type Tabs = Extract<HelperToShell, { type: "browser.tabs" }>;
type Row = Tabs["rows"][number];
type Control = Extract<ShellToHelper, { type: "browser.control" }>;

/** The door's command for each operation of the native bar. */
const COMMAND: Record<Control["op"], string> = {
  take: "browser.take",
  release: "browser.release",
  navigate: "browser.navigate",
  back: "browser.back",
  forward: "browser.forward",
  reload: "browser.reload",
  close: "browser.close",
};

export class BrowserObservation {
  private owner: string | null = null;
  private watch = 0;
  private doc: { workspace: WorkspaceDoc; revision: number } | null = null;
  /** The states of the observed chat's pages, by page id (pages of a pinned row's chat too). */
  private states = new Map<string, BrowserPageState>();
  /**
   * Whether `state` was made BEFORE the one this observation already holds of that page. A page's life,
   * its document, its geometry and its control generation only grow on its own Computer, so a state in
   * which one of them is smaller is an earlier one. A command's answer and the pushes travel on
   * different streams: on a road with a round trip the push of what a command did (a reload's new
   * document) can arrive BEFORE that command's own answer, made a moment earlier. Taken, the answer
   * put the page back on its old document, and the bar went on aiming at a document that no longer
   * was (the two real Macs, 24 Nov: «Ricarica» from the bar, the picture on document 5 and the bar's
   * target on 4 until the next change; simulation has no round trip and never showed it).
   */
  private earlier(state: BrowserPageState) {
    const held = this.states.get(state.pageId);
    if (!held) return false;
    if (state.pageLife !== held.pageLife) return state.pageLife < held.pageLife;
    return state.document < held.document || state.geometry < held.geometry || state.controlGeneration < held.controlGeneration;
  }
  private access: Tabs["access"] = "off";
  /** This helper's own count inside one observation (the shell's `revision`): never the document's revision. */
  private revision = 0;
  /**
   * Who this window is, as THAT Computer says it (the `you` of its state answer): the only ground for
   * `controlling`. Unknown: this window holds nothing.
   */
  private you: { computer: string; window: string } | null = null;
  private stopEvents?: () => void;
  /** Numbers every read, so an older one's answer is not taken. */
  private reading = 0;
  /** Chats whose pages' states are being read for a row that came before its state. */
  private asking = new Set<string>();
  /** Pages a read of their chat did not find live: not asked again for each workspace push (a row with only its address). */
  private absent = new Set<string>();
  /** The commands' session (the door's events socket stands for it): down, the pictures and the input close. */
  private commands = false;
  private changes = new Set<() => void>();
  /** This window's own last press, copy or cut on each page it holds (the viewers' envelopes), by page id. */
  private gestures = new Map<string, number>();
  /** The copies this window accepted from each page (count, the last one's UTF-16 length, its push's delay after the gesture): never their text. */
  private accepted = new Map<string, { count: number; units: number; afterMs: number }>();
  /** Each stage of a copy on this side, counted per page (the scenes' trail): never a text. */
  private trails = new Map<string, CopyTrail>();
  private offers = new Set<(offer: OfferedDownload) => void>();

  constructor(
    private readonly door: BrowserDoor,
    private readonly say: (message: HelperToShell) => void,
    private readonly clip?: Clip,
    private readonly now: () => number = () => performance.now(),
    /**
     * `check`: a shielded check window (the helper's `isShielded()`, decided where this is made): this
     * Mac's clipboard is never touched for that Computer and its two consents never asked: a copy is
     * accepted and counted, never written; «Incolla» is refused without reading. `system`: the product.
     */
    private readonly clipboard: "system" | "check" = "system",
  ) {}

  /** Whether this window writes and reads this Mac's clipboard for that Computer (`system`) or never (`check`). */
  clipboardMode() {
    return this.clipboard;
  }

  /** Told after every change of the rows, a page's state, the switch or the commands' session. */
  onChange(listener: () => void): () => void {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  /** Told of each download of a page this window holds. */
  onDownload(listener: (offer: OfferedDownload) => void): () => void {
    this.offers.add(listener);
    return () => this.offers.delete(listener);
  }

  private changed() {
    for (const listener of this.changes) listener();
  }

  /** «Ricarica la pagina su …» from the viewer's waiting words: the row's page reloaded there, only while this window holds it. */
  async reload(row: string) {
    const page = this.page(row);
    if (!page?.controlling) return null;
    const target = { pageId: page.pageId, pageLife: page.pageLife, document: page.document, geometry: page.geometry, controlGeneration: page.controlGeneration };
    const answer = await this.door.request({ method: "browser.reload", conversationId: page.conversationId, target });
    return answer.ok ? null : (answer.code ?? "unavailable");
  }

  /** Reads that Computer's switch and pages' states again (a picture refused as off, gone or held). */
  refresh() {
    if (this.owner) void this.read();
  }

  /**
   * This window pressed, copied or cut on that page now (browser-viewer.ts, from its own envelopes):
   * the only ground on which a copy that page reports may reach this Mac's clipboard.
   */
  gestured(pageId: string, at = this.now()) {
    this.gestures.set(pageId, at);
    this.trail(pageId).gestures++;
    if (this.gestures.size > 64) this.gestures.delete(this.gestures.keys().next().value!);
  }

  /** The stages of the copies of that page on this side (the scenes' reader); null before any gesture or push. */
  copyTrail(pageId: string): CopyTrail | null {
    return this.trails.get(pageId) ?? null;
  }

  private trail(pageId: string): CopyTrail {
    let trail = this.trails.get(pageId);
    if (!trail) {
      trail = { gestures: 0, pushes: 0, dropped: { notHolding: 0, pageUnknown: 0, noGesture: 0, late: 0, noText: 0, lostHold: 0 }, reads: 0, texts: 0, accepted: 0, pasteRefusedCheck: 0 };
      this.trails.set(pageId, trail);
      if (this.trails.size > 64) this.trails.delete(this.trails.keys().next().value!);
    }
    return trail;
  }

  /** The copies this window accepted from that page (the scenes' reader): how many, the last one's length, its delay; never the text. */
  copies(pageId: string) {
    return this.accepted.get(pageId) ?? null;
  }

  /** Whether the commands' session is up now. */
  commandsUp() {
    return this.commands;
  }

  /**
   * A row of the observed chat and its live page NOW, for its viewer; null when the row is not
   * listed, has no live page, or the switch is not on (the card says why).
   */
  page(row: string): ViewedPage | null {
    if (this.access !== "on") return null;
    const found = this.rows().find((r) => r.id === row);
    const state = found?.pageId ? this.states.get(found.pageId) : undefined;
    if (!found || !state) return null;
    return {
      conversationId: found.pageChat,
      pageId: state.pageId,
      pageLife: state.pageLife,
      document: state.document,
      geometry: state.geometry,
      controlGeneration: state.controlGeneration,
      controlling: this.holds(state.holder),
    };
  }

  /**
   * «Incolla» on a page this window holds: this Mac's clipboard TEXT, sent to that page with the
   * target as aimed. Null when done, else what was not done.
   */
  async paste(conversationId: string, target: Record<string, unknown>): Promise<BrowserRefusalCode | "empty" | "large" | "consent" | "check" | null> {
    // A shielded check window: this Mac's clipboard is not read for that Computer; refused, counted.
    if (this.clipboard === "check") {
      if (typeof target.pageId === "string") this.trail(target.pageId).pasteRefusedCheck++;
      return "check";
    }
    let text: string;
    try {
      text = (await this.clip?.read()) ?? "";
    } catch {
      // This Mac's clipboard not granted to that Computer: said, nothing sent.
      return "consent";
    }
    if (!text) return "empty";
    if (Buffer.byteLength(text, "utf8") > BROWSER_PASTE_MAX_BYTES) return "large";
    const answer = await this.door.request({ method: "browser.paste", conversationId, target, text });
    return answer.ok ? null : (answer.code ?? "unavailable");
  }

  /** `browser.observe`: the chat to observe, or none. */
  observe(owner: string | null, watch: number) {
    this.owner = owner;
    this.watch = watch;
    this.revision = 0;
    this.states.clear();
    if (!owner) {
      this.stopEvents?.();
      this.stopEvents = undefined;
      this.commands = false;
      this.doc = null;
      this.reading++;
      return this.changed();
    }
    this.changed();
    // Subscribed before the first read: nothing between the read and the subscription is lost.
    if (!this.stopEvents)
      this.stopEvents = this.door.events({
        push: (push) => this.push(push),
        open: () => {
          this.commands = true;
          void this.read();
        },
        close: () => {
          // Lost: the pictures and the input close; taken up again only on a consent and a generation read again.
          this.commands = false;
          this.states.clear();
          this.changed();
        },
      });
    void this.read();
  }

  /** The tabs as last published, for the registry's check that a row belongs to the chat (`tab@…/browser/<id>`). */
  hasRow(owner: string, id: string): boolean {
    return this.owner === owner && this.rows().some((row) => row.id === id);
  }

  /** Reads everything again: the workspace, the switch, and the pages' states of every chat a row shows. */
  private async read() {
    const owner = this.owner,
      watch = this.watch,
      asked = ++this.reading;
    if (!owner) return;
    const current = () => asked === this.reading && this.owner === owner && this.watch === watch;
    const [workspace, access] = await Promise.all([this.door.request({ method: "workspace.get" }), this.door.request({ method: "browser.access" })]);
    if (!current()) return;
    if (workspace.ok && workspace.result) {
      const got = workspace.result as { workspace: WorkspaceDoc; revision: number };
      if (!this.doc || got.revision >= this.doc.revision) this.doc = got;
    }
    this.access = accessOf(access);
    // The observed chat's own states always, its list empty or not: who this window is (`you`) is
    // known before its first tab comes; then each chat a row shows (a pinned row's too).
    const chats = [...new Set([owner, ...this.rows().map((row) => row.pageChat)])];
    const states = this.access === "on" ? await Promise.all(chats.map((chat) => this.door.request({ method: "browser.state", conversationId: chat }))) : [];
    if (!current()) return;
    this.states.clear();
    this.absent.clear();
    for (const answer of states) {
      if (!answer.ok) continue;
      const got = answer.result as { states?: BrowserPageState[]; you?: { computer: string; window: string } };
      if (got.you) this.you = got.you;
      for (const state of got.states ?? []) if (!state.closed) this.states.set(state.pageId, state);
    }
    for (const page of this.pagesWithoutState().keys()) this.absent.add(page);
    this.publish();
    this.changed();
  }

  /** The pages the observed panel's browser rows name that have no state here, with their chats. */
  private pagesWithoutState(): Map<string, string> {
    const pages = new Map<string, string>();
    if (!this.doc || !this.owner) return pages;
    for (const tab of workspacePanel(this.doc.workspace, this.owner).tabs)
      if (tab.type === "browser" && tab.browser?.tabId && !this.states.has(tab.browser.tabId)) pages.set(tab.browser.tabId, tab.browser.conversationId);
    return pages;
  }

  /**
   * A row that came before its page's state (an agent opened the chat's first tab: the state's push
   * may have gone by before the row existed): its chat's states are read, once per page, instead of
   * waiting for a push that will not come again.
   */
  private readMissing() {
    if (this.access !== "on") return;
    const chats = new Set<string>();
    for (const [page, chat] of this.pagesWithoutState()) if (!this.absent.has(page)) chats.add(chat);
    for (const chat of chats) if (!this.asking.has(chat)) void this.readChat(chat);
  }

  private async readChat(chat: string) {
    const owner = this.owner,
      watch = this.watch,
      reading = this.reading;
    this.asking.add(chat);
    try {
      const answer = await this.door.request({ method: "browser.state", conversationId: chat });
      if (owner !== this.owner || watch !== this.watch || reading !== this.reading || !answer.ok) return;
      const got = answer.result as { states?: BrowserPageState[]; you?: { computer: string; window: string } };
      if (got.you) this.you = got.you;
      const live = this.liveRows();
      for (const state of got.states ?? []) if (!state.closed && !this.earlier(state)) this.states.set(state.pageId, state);
      for (const [page, of] of this.pagesWithoutState()) if (of === chat) this.absent.add(page);
      this.publishCame(live);
      this.changed();
    } finally {
      this.asking.delete(chat);
    }
  }

  /** The rows with a live page now. */
  private liveRows() {
    return new Set(this.rows().filter((row) => row.pageId).map((row) => row.id));
  }

  /** After the rows or the states changed: the list again when a row's page came or went, and the state of each row whose page just came. */
  private publishCame(before: Set<string>) {
    const rows = this.rows();
    const now = rows.filter((row) => row.pageId);
    if (now.length !== before.size || now.some((row) => !before.has(row.id))) this.publishTabs();
    for (const row of now) if (!before.has(row.id)) this.publishState(this.states.get(row.pageId!)!);
  }

  private push(push: { type?: unknown } & Record<string, unknown>) {
    if (!this.owner) return;
    if (push.type === "workspace") {
      const revision = push.revision as number;
      if (this.doc && revision < this.doc.revision) return;
      const live = this.liveRows();
      this.doc = { workspace: push.workspace as WorkspaceDoc, revision };
      this.publishTabs();
      // A row whose page's state came first (kept below): its state now, for the row.
      for (const row of this.rows()) if (row.pageId && !live.has(row.id)) this.publishState(this.states.get(row.pageId)!);
      this.readMissing();
    } else if (push.type === "reset") void this.read();
    else if (push.type === "browserAccess") {
      const was = this.access;
      this.access = (push.access as BrowserAccess).allowed ? "on" : "off";
      if (this.access !== was) void this.read();
    } else if (push.type === "browserState") {
      const state = push.state as BrowserPageState;
      // The observed chat's own pages are kept even before their row exists (the push may come first).
      if (state.conversationId !== this.owner && !this.rows().some((row) => row.pageChat === state.conversationId)) return;
      // An earlier state than the one held (a push overtaken by a command's answer): not taken.
      if (!state.closed && this.earlier(state)) return;
      if (!state.closed) this.absent.delete(state.pageId);
      const lived = this.states.has(state.pageId);
      if (state.closed) this.states.delete(state.pageId);
      else this.states.set(state.pageId, state);
      // A page that came or went changes the rows (their live page); a state, the bar.
      if (lived !== !state.closed) this.publishTabs();
      this.publishState(state);
    } else if (push.type === "browserCopied") {
      // Text a page this window holds copied: to this Mac's clipboard, only while it is held from here
      // AND only right after this window's own press, copy or cut on that page (once per gesture).
      // Otherwise that Computer could write this Mac's clipboard at will: nothing is read, nothing written.
      const holder = push.holder as BrowserHolder;
      const conversationId = String(push.conversationId),
        pageId = String(push.pageId);
      const trail = this.trail(pageId);
      trail.pushes++;
      if (!this.holds(holder)) return void trail.dropped.notHolding++;
      if (!this.states.has(pageId)) return void trail.dropped.pageUnknown++;
      const gesture = this.gestures.get(pageId);
      if (gesture === undefined) return void trail.dropped.noGesture++;
      const afterMs = this.now() - gesture;
      if (afterMs > COPY_AFTER_GESTURE_MS) return void trail.dropped.late++;
      this.gestures.delete(pageId);
      trail.reads++;
      void this.door.request({ method: "browser.clipboard", conversationId, pageId }).then((answer) => {
        const text = answer.ok ? (answer.result as { text?: unknown } | null)?.text : null;
        if (typeof text !== "string") return void trail.dropped.noText++;
        trail.texts++;
        if (!this.page(this.rowOf(pageId) ?? "")?.controlling) return void trail.dropped.lostHold++;
        // Counted as accepted whether or not this Mac's clipboard is written (its consent may be refused;
        // in a shielded check window the write is not even attempted).
        trail.accepted++;
        const was = this.accepted.get(pageId);
        this.accepted.set(pageId, { count: (was?.count ?? 0) + 1, units: text.length, afterMs: Math.round(afterMs) });
        if (this.clipboard === "system") void this.clip?.write(text).catch(() => {});
      });
      return;
    } else if (push.type === "browserDownload") {
      const holder = push.holder as BrowserHolder;
      const pageId = String(push.pageId);
      if (!this.holds(holder) || !this.states.has(pageId)) return;
      const offer = {
        conversationId: String(push.conversationId),
        pageId,
        downloadId: String(push.downloadId),
        name: String(push.name),
        size: typeof push.size === "number" ? push.size : null,
        done: push.done === true,
      };
      for (const listener of this.offers) listener(offer);
      return;
    }
    this.changed();
  }

  /** The row showing a live page. */
  private rowOf(pageId: string) {
    return this.rows().find((row) => row.pageId === pageId)?.id;
  }

  /** The chat's browser tabs in its panel's order (that Computer's), each with its live page if it has one. */
  private rows(): Row[] {
    if (!this.doc || !this.owner) return [];
    return workspacePanel(this.doc.workspace, this.owner)
      .tabs.filter((tab) => tab.type === "browser" && !!tab.browser)
      .map((tab) => {
        const page = tab.browser!.tabId ?? null;
        return {
          id: tab.id,
          tabOwner: tab.owner ?? this.owner!,
          pageChat: tab.browser!.conversationId,
          pageId: page && this.states.has(page) ? page : null,
          pinned: !!tab.pinned,
          title: tab.title.slice(0, 200),
          url: tab.browser!.url ?? null,
        };
      })
      .slice(0, 256);
  }

  private publish() {
    this.publishTabs();
    // In the panel's order, each live page once.
    for (const page of new Set(this.rows().flatMap((row) => (row.pageId ? [row.pageId] : [])))) this.publishState(this.states.get(page)!);
  }

  private publishTabs() {
    if (!this.owner || !this.doc) return;
    this.say({ type: "browser.tabs", owner: this.owner, watch: this.watch, revision: ++this.revision, access: this.access, rows: this.rows() });
  }

  private publishState(state: BrowserPageState) {
    if (!this.owner) return;
    for (const row of this.rows())
      if (row.pageId === state.pageId)
        this.say({
          type: "browser.state",
          owner: this.owner,
          watch: this.watch,
          revision: ++this.revision,
          id: row.id,
          pageId: state.pageId,
          pageLife: state.pageLife,
          document: state.document,
          geometry: state.geometry,
          controlGeneration: state.controlGeneration,
          holder: state.holder,
          controlling: this.holds(state.holder),
          held: state.held,
          takenOver: state.takenOver,
          agentWaiting: state.agentWaiting,
          back: state.back,
          forward: state.forward,
          loading: state.loading,
          ...(state.closed ? { closed: true } : {}),
        });
  }

  /** Whether THIS window holds a page: the holder against who that Computer says this window is, nothing else. */
  private holds(holder: BrowserHolder) {
    return holder.kind === "remote" && !!this.you && holder.computer === this.you.computer && holder.window === this.you.window;
  }

  /**
   * `browser.control`: the native bar's command, for the observation it was drawn in only, sent on to
   * that Computer with the target as drawn (less this window's exposure: the shell checked that). Its
   * answer is the page as it is now; a refusal is said in its words.
   */
  async control(m: Control) {
    if (m.owner !== this.owner || m.watch !== this.watch) return;
    const row = this.rows().find((r) => r.id === m.id);
    if (!row) return this.refuse(m, "gone");
    const { exposure: _exposure, ...target } = m.target;
    const conversationId = row.pageChat;
    const command =
      m.op === "take" || m.op === "release"
        ? { method: COMMAND[m.op], conversationId, pageId: target.pageId, pageLife: target.pageLife, controlGeneration: target.controlGeneration }
        : m.op === "navigate"
          ? { method: COMMAND[m.op], conversationId, target, url: m.url ?? "" }
          : { method: COMMAND[m.op], conversationId, target };
    const answer = await this.door.request(command);
    const got = answer.ok ? (answer.result as { state?: BrowserPageState; you?: { computer: string; window: string } } | null) : null;
    // For the checks only: the bar's command as sent and what that Computer answered (never an address).
    if (process.env.CADREGA_SHELL_CHECK === "1")
      console.error(`t3.control ${JSON.stringify({ op: m.op, page: m.id, sent: { document: target.document, geometry: target.geometry, controlGeneration: target.controlGeneration }, ok: answer.ok, code: answer.ok ? null : (answer.code ?? "unavailable"), answered: got?.state ? { document: got.state.document, controlGeneration: got.state.controlGeneration } : null })}`);
    if (!answer.ok) return this.refuse(m, answer.code ?? "unavailable");
    if (got?.you) this.you = got.you;
    const state = got?.state;
    // An answer made before a push already taken (what the command did, come first): the newer one stays.
    if (state && m.owner === this.owner && m.watch === this.watch && (state.closed || !this.earlier(state))) {
      if (state.closed) this.states.delete(state.pageId);
      else this.states.set(state.pageId, state);
      this.publishState(state);
      this.changed();
    }
  }

  private refuse(m: Control, reason: BrowserRefusalCode) {
    this.say({ type: "browser.refused", owner: m.owner, watch: m.watch, id: m.id, op: m.op, reason });
  }
}

/**
 * The stages of a copy on this window's side, counted per page, for the scenes (never a text):
 * this window's gestures there; the browserCopied pushes that arrived; those dropped and why (not
 * held by this window, a page not known here, no gesture, a gesture too old, a read with no text,
 * the hold lost before the write); the door reads made, those that gave text; the copies accepted.
 */
export type CopyTrail = {
  gestures: number;
  pushes: number;
  dropped: { notHolding: number; pageUnknown: number; noGesture: number; late: number; noText: number; lostHold: number };
  reads: number;
  texts: number;
  accepted: number;
  /** «Incolla» refused because the window is a shielded check window (this Mac's clipboard not read). */
  pasteRefusedCheck: number;
};

/** How long after this window's own press, copy or cut on a page a copy that page reports is taken (the mini reads the copy 300 ms after a release). */
export const COPY_AFTER_GESTURE_MS = 1500;

/** The switch as that Computer answered: on, off, or an older Computer whose door knows no such read. */
function accessOf(answer: Awaited<ReturnType<BrowserDoor["request"]>>): Tabs["access"] {
  if (answer.ok) return (answer.result as BrowserAccess | null)?.allowed ? "on" : "off";
  if (answer.code === "off") return "off";
  // No browser refusal at all: a door with no row for it, an older Computer.
  return answer.code ? "off" : "old";
}

/** The refusal codes a `browser.refused` may carry. */
export const isBrowserRefusal = (code: unknown): code is BrowserRefusalCode => (BROWSER_REFUSALS as readonly unknown[]).includes(code);

/** A frame's text, whether the socket gave a string, an ArrayBuffer or a byte view. */
export function frameText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return String(data);
}

/** How long a dropped events socket waits before trying again, first and at most. */
const RETRY_FIRST = 250,
  RETRY_LAST = 3000;

/**
 * That Computer's door as this helper reaches it: its local origin and the token its link gave.
 * Commands are `POST /rpc`; a refusal reads its `browser.code` when that Computer said one. The
 * events are the door's `/events` socket (the same the pages read), opened again after a drop with a
 * growing wait; every (re)connection says `open`, for the observation to read everything again.
 */
export function doorOf(
  url: string,
  token: string,
  fetcher: typeof fetch = fetch,
  socket: (url: string) => WebSocket = (u) => new WebSocket(u),
): BrowserDoor {
  return {
    async request(command) {
      try {
        const response = await fetcher(`${url}/rpc`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(command),
          signal: AbortSignal.timeout(15_000),
        });
        const body = (await response.json().catch(() => null)) as { result?: unknown; browser?: { code?: unknown } } | null;
        if (response.ok) return { ok: true, result: body?.result };
        const code = body?.browser?.code;
        return { ok: false, status: response.status, ...(isBrowserRefusal(code) ? { code } : {}) };
      } catch {
        return { ok: false, status: 0, code: "unavailable" };
      }
    },
    events(on) {
      const address = `${url.replace(/^http/, "ws")}/events?token=${encodeURIComponent(token)}&conversationId=`;
      let current: WebSocket | undefined,
        retry: ReturnType<typeof setTimeout> | undefined,
        delay = RETRY_FIRST,
        stopped = false;
      const open = () => {
        const ws = (current = socket(address));
        ws.onopen = () => {
          if (current !== ws) return;
          delay = RETRY_FIRST;
          on.open();
        };
        // A push in a binary frame is read as its text too (never "[object Blob]": dropped in silence).
        (ws as { binaryType?: string }).binaryType = "arraybuffer";
        ws.onmessage = (event) => {
          if (current !== ws) return;
          try {
            on.push(JSON.parse(frameText(event.data)));
          } catch {
            // Not a push: nothing to take.
          }
        };
        ws.onclose = () => {
          if (stopped || current !== ws) return;
          on.close?.();
          retry = setTimeout(open, delay);
          delay = Math.min(delay * 2, RETRY_LAST);
        };
      };
      open();
      return () => {
        stopped = true;
        clearTimeout(retry);
        current?.close();
      };
    },
  };
}
