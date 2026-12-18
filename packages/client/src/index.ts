import {
  type Bootstrap,
  type ExecutionSummary,
  type Command,
  type Conversation,
  type Item,
  type Page,
  type Push,
  type SavedEvent,
  type Transport,
  type Turn,
  type WorkspaceDiff,
  type ContextView,
  type QueuedMessage,
  type BotPulse,
  type WorkspaceChangedPush,
  type UsageSnapshot,
  type PullRequestMap,
  type AccountNeeds,
  type DevicePush,
  describedQuery,
  describeResource,
  readCapability,
  type AssetSelectors,
  type CapabilityRoute,
  type ReadElement,
} from "@cadrega/contracts";
import { reduceContext } from "./context";
import { Cell } from "./cell";
import { LaneWindow } from "./lane";
import { cutRuns, fitWindow, TIMELINE_PAGE, TIMELINE_WINDOW } from "./window";
import {
  eventScope,
  isItemEvent,
  itemEventId,
  mergeItemEvent,
  type ItemEvent,
} from "./items";
export { isVoiceCallPush, mergeVoiceEntry, appendTranscript, encodeWav, VOICE_SAMPLE_RATE } from "./voice";
export { deviceRpc, deviceHttpUrl, deviceWsUrl, coreOrigin, type DeviceRpc, type DeviceRequester } from "./device";
export { Cell } from "./cell";
export { LaneWindow } from "./lane";
export { Replica, sameJson, type ReplicaOptions } from "./replica";
export { TIMELINE_WINDOW } from "./window";
/** The last pages of chats kept to show at once, and how long one read needs no reading again. */
/** The same accounts with the same needs: the cell is not set again for an equal push. */
const sameNeeds = (a: AccountNeeds, b: AccountNeeds) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};
const WARM_KEPT = 8,
  WARM_FRESH = 3000;
const requestErrorText = (error: unknown) => error instanceof Error && (error as {status?: number}).status === 422 ? error.message : String(error);
export class Client {
  readonly bootstrap = new Cell<Bootstrap | null>(null);
  readonly conversations = new Cell<Conversation[]>([]);
  readonly approvals = new Cell<Bootstrap["approvals"]>([]);
  /** What each working Bot is doing, for every avatar in every window. */
  readonly pulses = new Cell<Record<string, BotPulse>>({});
  /** Limits and tokens per provider account (docs/usage.md). */
  readonly usage = new Cell<UsageSnapshot | null>(null);
  /**
   * Each account that needs the person (sign in again, a key, a payment), as the core keeps it
   * and says it on every `accounts` push: the island and Settings › Providers read this one cell.
   */
  readonly accountNeeds = new Cell<AccountNeeds>({});
  /** Each chat's pull requests, pushed by the core (docs/pull-requests.md). */
  readonly pullRequests = new Cell<PullRequestMap>({});
  /**
   * Dispositivo's last `device` push (its settings, the simulator open), null until one comes:
   * the panel and Settings › Dispositivo read `device.status` again on each. Never a ticket.
   */
  readonly device = new Cell<DevicePush | null>(null);
  readonly outbox = new Cell<QueuedMessage[]>([]);
  private outboxVersions = new Map<
    string,
    { revision: number; serial: number }
  >();
  private outboxSerial = 0;
  /** When each conversation last came by push, so an older snapshot cannot undo it. */
  private conversationPushes = new Map<string, number>();
  private conversationSerial = 0;
  mergeQueued(message: QueuedMessage) {
    if (
      (this.outboxVersions.get(message.id)?.revision ?? 0) >= message.revision
    )
      return;
    this.outboxVersions.set(message.id, {
      revision: message.revision,
      serial: ++this.outboxSerial,
    });
    const current = this.outbox.get();
    this.outbox.set(
      message.state === "sent" || message.state === "removed"
        ? current.filter((m) => m.id !== message.id)
        : current.some((m) => m.id === message.id)
          ? current.map((m) => (m.id === message.id ? message : m))
          : [...current, message],
    );
  }
  readonly ids = new Cell<string[]>([]);
  readonly items = new Map<string, Cell<Item>>();
  /** Agents and background work of the open conversation: summaries only, pushed by the core. */
  readonly executions = new Cell<ExecutionSummary[]>([]);
  /**
   * The chat whose `executions` have been read since it came in front (or was followed): until
   * then an empty list says nothing, and a view of it says neither «none» nor a row that is
   * gone. Null while another chat's are awaited; a read that failed counts as read (its error
   * is said by `error`).
   */
  readonly executionsListed = new Cell<string | null>(null);
  /** Moves when the chat in front gains an image (an attachment, an activity's
   * media), for the views that list them; the timeline's cells stay as they are. */
  readonly mediaRevision = new Cell(0);
  /** Each chat's images as the `media` push counts them, for the pages that show a chat's
   * images without reading the chat (`mediaRevision` moves for the chat read). */
  readonly chatMedia = new Cell<Record<string, number>>({});
  /** Lanes open in the panel. Their events never reach the root cells. */
  readonly lanes = new Map<string, LaneWindow>();
  /** How many views hold each lane: two tabs on one agent share it, and the
   * first to close must not take it from the other. */
  private laneHolds = new Map<string, number>();
  /** Summaries pushed for the chat in front: a list read before the last of them is older than it. */
  private executionsPushes = 0;
  /** The lanes told to the core, one request at a time (`syncScopes`). */
  private scopesRun?: Promise<boolean>;
  private scopesDirty = false;
  readonly diffs = new Map<string, Cell<WorkspaceDiff | null>>();
  diffCell(runId: string) {
    let cell = this.diffs.get(runId);
    if (!cell) {
      cell = new Cell<WorkspaceDiff | null>(null);
      this.diffs.set(runId, cell);
    }
    return cell;
  }
  readonly turns = new Map<string, Cell<Turn>>();
  /** Layout changes only: token/output deltas never notify this cell. */
  readonly layout = new Cell(0);
  readonly context = new Cell<ContextView>({
    sessions: [],
    activeTurn: null,
    seq: 0,
  });
  readonly error = new Cell<string | null>(null);
  readonly connected = new Cell(false);
  /** The live link to the core: false from a drop until it opens again (the transport's `onLink`). */
  readonly linked = new Cell(true);
  readonly before = new Cell<number | null>(null);
  /**
   * bot-remoto (REVISION 3): up to which of the selected chat's readable outcomes (wire 4,
   * continuity.ts `ReadState`) the latest page this client read holds the content: that page's own
   * marker (`Page.state.outcome`, the page and the pair of one snapshot), and nothing else: no event
   * of any kind moves it (a conversation record reaches every client, followed or not). null from a
   * selection until its latest page answers, and when that page has no marker (a chat not committed
   * yet, a core before wire 4). A Bot chat page of another Computer certifies with it what it drew.
   */
  readonly drawnOutcome = new Cell<number | null>(null);
  /** Newer records exist past the loaded window: it has slid away from the tail. */
  readonly after = new Cell<number | null>(null);
  readonly live = new Cell(true);
  /** Runs the window holds only in part, and which end of them is missing. */
  readonly cut = new Cell<ReadonlyMap<string, "head" | "tail">>(new Map());
  /** Records kept in memory; whole runs leave past it. */
  window = TIMELINE_WINDOW;
  /**
   * The view follows the tail. Only then does a full window let old runs go as
   * the live turn grows; a reader elsewhere keeps everything, and the live turn
   * keeps arriving.
   */
  followTail = true;
  private active = "";
  /** The conversation in front ("" for a new chat). */
  get selected() {
    return this.active;
  }
  private loading = false;
  private loadingEvents: SavedEvent[] = [];
  private loadingBytes = 0;
  private generation = 0;
  private stopped = false;
  private bootstrapGeneration = 0;
  private storageUnavailable = false;
  private restartNotice?: string;
  private pending: Push[] = [];
  private scheduled = false;
  private unsubscribe: () => void;
  private unlink?: () => void;
  /** Every push, before the transcript store consumes it: canvas and reset notices. */
  readonly pushes = new Set<(push: Push) => void>();
  constructor(
    readonly transport: Transport,
    private schedule: (fn: () => void) => void = (fn) =>
      requestAnimationFrame(fn),
  ) {
    this.unlink = transport.onLink?.((up) => {
      if (!up) this.replaceLeaseGrant();
      this.linked.set(up);
    });
    this.unsubscribe = transport.subscribe((p) => {
      for (const fn of this.pushes) {
        try {
          fn(p);
        } catch (error) {
          // Kept: the workspace and the sidebar follow the core through these, and one
          // subscriber's mistake must not leave a page deaf to them until it reloads.
          console.error("Cadrega: a push listener failed", error);
        }
      }
      if (p.type === "workspace.lease") {
        this.replaceLeaseGrant(p.leaseId);
        this.renewFolderLeases();
        return;
      }
      if (p.type === "reset") {
        this.bootstrapGeneration++;
        this.storageUnavailable = !!p.error;
        if (p.error) {
          this.restartNotice = p.error;
          this.connected.set(false);
          this.error.set(p.error);
          return;
        }
        if (!transport.streamLeases) this.renewFolderLeases();
        if (this.lanesOnly) void this.followLanes(this.active).catch(() => {});
        else void this.refresh();
        return;
      }
      if (p.type === "workspace.changed") {
        for (const fn of this.folderListeners.get(p.cwd) ?? []) {
          try {
            fn(p);
          } catch {
            /* One view's failure must not silence the others. */
          }
        }
        return;
      }
      if (p.type === "executions") {
        if (p.conversationId === this.active) {
          // Newer than any list still being read: that list, when it comes, is let go.
          this.executionsPushes++;
          this.executions.set(p.executions);
          this.executionsListed.set(p.conversationId);
        }
        return;
      }
      if (p.type === "usage") {
        this.usage.set(p.snapshot);
        return;
      }
      if (p.type === "accounts") {
        if (p.needs && !sameNeeds(p.needs, this.accountNeeds.get())) this.accountNeeds.set(p.needs);
        return;
      }
      // The window's documents are their stores', which listen on `pushes`.
      if (p.type === "workspace" || p.type === "sidebar" || p.type === "appearance" || p.type === "notifications.settings.changed") return;
      if (p.type === "pullRequests") {
        // Only the chats that changed; an empty list takes a chat out.
        const next = { ...this.pullRequests.get() };
        for (const [id, list] of Object.entries(p.conversations)) {
          if (list.length) next[id] = list;
          else delete next[id];
        }
        this.pullRequests.set(next);
        return;
      }
      if (p.type === "device") {
        // A new object each time: an agent opening the same simulator again is news too.
        this.device.set({ type: "device", settings: p.settings, openDeviceId: p.openDeviceId });
        return;
      }
      if (p.type === "media") {
        const next = { ...this.chatMedia.get() };
        for (const id of p.conversationIds) next[id] = (next[id] ?? 0) + 1;
        this.chatMedia.set(next);
        return;
      }
      if (p.type === "bot.pulse") {
        // Not batched: the avatars react on the frame the moment arrives.
        const { [p.conversationId]: _previous, ...rest } = this.pulses.get();
        this.pulses.set(p.pulse ? { ...rest, [p.conversationId]: p.pulse } : rest);
        return;
      }
      this.pending.push(p);
      if (this.pending.length > 200) {
        this.pending = [];
        if (this.lanesOnly) void this.followLanes(this.active).catch(() => {});
        else void this.refresh();
        return;
      }
      if (!this.scheduled) {
        this.scheduled = true;
        this.schedule(() => this.drain());
      }
    });
  }
  private unreadable?: { chat: string; method: string; message: string };
  request = async <T = unknown>(command: Command) => {
    const notice = this.unreadable;
    try {
      const result = await this.transport.request<T>(command);
      if (notice && this.unreadable === notice && notice.method === command.method && "conversationId" in command && notice.chat === command.conversationId) {
        if (this.error.get() === notice.message) this.error.set(null);
        this.unreadable = undefined;
      }
      return result;
    }
    catch (error) {
      if (error instanceof Error && (error as {status?:number}).status === 422 &&
          "conversationId" in command && command.conversationId === this.active) {
        this.unreadable = {chat: this.active, method: command.method, message: error.message};
        this.error.set(error.message);
      }
      throw error;
    }
  };
  private folderLeases = new Map<string, number>();
  private folderListeners = new Map<
    string,
    Set<(change: WorkspaceChangedPush) => void>
  >();
  /**
   * Change notices for a folder while some view of this window shows it
   * (Revisione, File, the live pill). Views share one lease per folder; the
   * returned function releases this view's share. `cwd` must be the folder
   * as the core resolves it (the chat's absolute cwd).
   */
  watchFolder(cwd: string, listener: (change: WorkspaceChangedPush) => void) {
    let listeners = this.folderListeners.get(cwd);
    if (!listeners) this.folderListeners.set(cwd, (listeners = new Set()));
    listeners.add(listener);
    const count = this.folderLeases.get(cwd) ?? 0;
    this.folderLeases.set(cwd, count + 1);
    if (!count) this.syncLease(cwd);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      listeners.delete(listener);
      if (!listeners.size) this.folderListeners.delete(cwd);
      const left = (this.folderLeases.get(cwd) ?? 1) - 1;
      if (left) this.folderLeases.set(cwd, left);
      else {
        this.folderLeases.delete(cwd);
        this.syncLease(cwd);
      }
    };
  }
  /** The window's last acknowledged intent. A missing entry is released.
   * A lost reply leaves the delivery uncertain until an explicit target is acknowledged. */
  private leaseSent = new Map<string, true | "uncertain">();
  private leaseLane = { chain: Promise.resolve(), cancel: new AbortController() };
  private leaseRevision = 0;
  private leaseId?: string;
  private leaseRetry?: ReturnType<typeof setTimeout>;
  private leaseDelay = RETRY_FIRST;
  private replaceLeaseGrant(id?: string) {
    if (id === this.leaseId) return;
    this.leaseLane.cancel.abort();
    clearTimeout(this.leaseRetry);
    this.leaseRetry = undefined;
    this.leaseDelay = RETRY_FIRST;
    this.leaseId = id;
    this.leaseLane = { chain: Promise.resolve(), cancel: new AbortController() };
  }
  private syncLease(cwd: string) {
    const leaseId = this.leaseId;
    if (this.transport.streamLeases && !leaseId) return;
    const lane = this.leaseLane;
    lane.chain = lane.chain.then(async () => {
      const clientId = this.transport.clientId;
      if (this.stopped || !clientId || lane.cancel.signal.aborted) return;
      const wanted = this.folderLeases.has(cwd);
      if ((this.leaseSent.get(cwd) ?? false) === wanted) return;
      this.leaseSent.set(cwd, "uncertain");
      try {
        const receipt = await this.transport.request<{ superseded?: number }>({
          method: wanted ? "workspace.watch" : "workspace.unwatch",
          clientId, cwd, leaseId, revision: ++this.leaseRevision,
        }, lane.cancel.signal);
        if (lane.cancel.signal.aborted) return;
        if (receipt?.superseded) {
          this.leaseRevision = Math.max(this.leaseRevision, receipt.superseded);
          this.retryLeases();
          return;
        }
        if (wanted) this.leaseSent.set(cwd, true);
        else this.leaseSent.delete(cwd);
      } catch (error) {
        if (this.stopped || lane.cancel.signal.aborted) return;
        this.error.set(`Monitoraggio della cartella ${cwd}: ${String(error)}`);
        this.retryLeases();
      }
    });
  }
  private retryLeases() {
    if (this.stopped || this.leaseRetry) return;
    const lane = this.leaseLane;
    this.leaseRetry = setTimeout(async () => {
      for (const [cwd, state] of this.leaseSent) if (state === "uncertain") this.syncLease(cwd);
      await lane.chain;
      if (lane.cancel.signal.aborted) return;
      this.leaseRetry = undefined;
      if ([...this.leaseSent.values()].includes("uncertain")) {
        this.leaseDelay = Math.min(this.leaseDelay * 2, RETRY_LAST);
        this.retryLeases();
      } else this.leaseDelay = RETRY_FIRST;
    }, this.leaseDelay);
  }
  private renewFolderLeases() {
    // A reconnect may reach the same core or a new one. An in-flight reply
    // belonged to the old connection; invalidate it in its own request lane.
    const folders = new Set([...this.leaseSent.keys(), ...this.folderLeases.keys()]);
    const lane = this.leaseLane;
    lane.chain = lane.chain.then(() => {
      if (lane.cancel.signal.aborted) return;
      for (const cwd of folders) this.leaseSent.set(cwd, "uncertain");
    });
    for (const cwd of folders) this.syncLease(cwd);
  }
  async refresh() {
    if (this.storageUnavailable) return;
    const generation = this.bootstrapGeneration;
    try {
      const outboxSerial = this.outboxSerial,
        conversationSerial = this.conversationSerial;
      const b = await this.request<Bootstrap>({ method: "bootstrap" });
      if (this.stopped || generation !== this.bootstrapGeneration) return;
      this.bootstrap.set(b);
      // A chat pushed while the snapshot was on its way keeps the pushed copy.
      const pushed = this.conversations
        .get()
        .filter(
          (c) =>
            (this.conversationPushes.get(c.id) ?? 0) > conversationSerial,
        );
      // A pushed copy whose time the snapshot holds unchanged (a reading, a live flag such as
      // `silent`) stands in its chat's place in the snapshot's order: nothing listed by position
      // moves (Astra's finding on the same merge in the shell, 27 Nov). One with a new time goes
      // first among its time, as before.
      const snapshotAt = new Map(b.conversations.map((c) => [c.id, c.updatedAt]));
      const inPlace = new Map(
        pushed
          .filter((c) => snapshotAt.get(c.id) === c.updatedAt)
          .map((c) => [c.id, c]),
      );
      const moved = pushed.filter((c) => !inPlace.has(c.id));
      const newer = new Set(moved.map((c) => c.id));
      this.conversations.set(
        [
          ...moved,
          ...b.conversations
            .filter((c) => !newer.has(c.id))
            .map((c) => inPlace.get(c.id) ?? c),
        ].sort((x, y) => y.updatedAt - x.updatedAt),
      );
      this.approvals.set(b.approvals);
      this.pulses.set(b.pulses ?? {});
      if (b.usage) this.usage.set(b.usage);
      if (b.pullRequests) this.pullRequests.set(b.pullRequests);
      const updated = new Set(
        [...this.outboxVersions]
          .filter(([, v]) => v.serial > outboxSerial)
          .map(([id]) => id),
      );
      this.outbox.set([
        ...(b.outbox ?? []).filter((m) => !updated.has(m.id)),
        ...this.outbox.get().filter((m) => updated.has(m.id)),
      ]);
      for (const message of b.outbox ?? [])
        if (!updated.has(message.id))
          this.outboxVersions.set(message.id, {
            revision: message.revision,
            serial: outboxSerial,
          });
      if (this.restartNotice === this.error.get()) this.error.set(null);
      this.restartNotice = undefined;
      this.connected.set(true);
      if (this.active) await this.select(this.active);
    } catch (e) {
      if (this.stopped || generation !== this.bootstrapGeneration) return;
      this.connected.set(false);
      this.error.set(String(e));
    }
  }
  /**
   * The last page of a few chats the person moves between (the Activity chats the
   * moveset warms, and those just left): switching to one shows it at once, then the
   * fresh page replaces it, so the timeline never goes blank in between. Few, and the
   * least recently read go first.
   */
  private warmPages = new Map<string, Page>();
  private warmedAt = new Map<string, number>();
  private rememberPage(id: string, page: Page) {
    this.warmPages.delete(id);
    this.warmPages.set(id, page);
    this.warmedAt.set(id, Date.now());
    while (this.warmPages.size > WARM_KEPT) {
      const oldest = this.warmPages.keys().next().value!;
      this.warmPages.delete(oldest);
      this.warmedAt.delete(oldest);
    }
  }
  /** Reads the latest page of chats that may come in front next, unless it was just read. */
  async warm(ids: string[]) {
    for (const id of ids) {
      if (!id || id === this.active || Date.now() - (this.warmedAt.get(id) ?? 0) < WARM_FRESH) continue;
      try {
        this.rememberPage(id, await this.request<Page>({ method: "timeline.page", conversationId: id, scope: "root", limit: TIMELINE_PAGE, wholeRuns: true }));
      } catch {
        /* a chat that cannot be read now is read when it comes in front */
      }
    }
  }
  async select(id: string) {
    // Returning to the tail of the open conversation keeps the old window on
    // screen until the latest page replaces it.
    const same = !!id && id === this.active;
    if (this.unreadable && this.unreadable.chat !== id) {
      if (this.error.get() === this.unreadable.message) this.error.set(null);
      this.unreadable = undefined;
    }
    this.active = id;
    const generation = ++this.generation;
    // What it holds is certified again by this read's page.
    this.drawnOutcome.set(null);
    // Images that came while another chat was in front are read again.
    if (!same) this.mediaRevision.set(this.mediaRevision.get() + 1);
    if (!same) {
      this.followTail = true;
      this.live.set(true);
      this.items.clear();
      this.turns.clear();
      this.diffs.clear();
      this.context.set({ sessions: [], activeTurn: null, seq: 0 });
      this.ids.set([]);
      this.before.set(null);
      this.after.set(null);
      this.cut.set(new Map());
      this.executions.set([]);
      this.executionsListed.set(null);
      for (const lane of this.lanes.values()) lane.dispose();
      this.lanes.clear();
      this.laneHolds.clear();
      // A chat read a moment ago shows at once; the fresh page follows.
      const warm = id ? this.warmPages.get(id) : undefined;
      if (warm) this.mergePage(warm, "latest");
    }
    this.loading = !!id;
    this.loadingEvents = [];
    this.loadingBytes = 0;
    try {
      await this.transport.watch?.(id);
      if (generation !== this.generation || !id) return;
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: id,
        scope: "root",
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation !== this.generation) return;
      this.mergePage(page, "latest");
      const marker = page.state?.outcome;
      this.drawnOutcome.set(typeof marker === "number" ? marker : null);
      this.rememberPage(id, page);
      this.replayLoading();
      void this.loadExecutions(id, generation);
      // Shown again (a parked tab back on screen, a connection made again, a stream that
      // overflowed): the core knows no lane of this connection, and what its lanes missed
      // meanwhile is read again, as `followLanes` does. Another chat holds only the lanes
      // opened while it was being followed, perhaps told to the core before it knew this
      // connection: they are told again too.
      if (this.lanes.size) await this.rereadLanes(generation);
    } catch (error) {
      // Switching chats replaces pending connections and snapshots. Their
      // failures belong to the old selection, just like their late results.
      // This selection's read failed: its loading ends, as a failed newer
      // page's does, so what was held back applies and live events come in
      // until the next read brings the page.
      if (generation === this.generation) {
        this.replayLoading();
        throw error;
      }
    }
  }
  /**
   * Set by `followLanes`: this client reads a chat's lanes and summaries, never its
   * timeline. Its root events are let go as they come.
   */
  private lanesOnly = false;
  /**
   * Follows a chat for its agents' lanes and its summaries only: no page of its timeline
   * is read and none of its root records is kept. For a lane of a chat this page does not
   * show (a subagent of a chat another agent started): a second client, on a connection of
   * its own, follows that chat this way while the lane is on screen, and is disposed after.
   * Its `lane` and `closeLane` work as on any client.
   */
  async followLanes(id: string) {
    // The same chat followed again (its page shown again, its connection made again): what was
    // read of it stays on screen while it is read again, its summaries as its lanes. Emptied
    // first, its list said «nothing» for the time of the read, each time the page came back.
    const same = this.lanesOnly && id === this.active;
    this.lanesOnly = true;
    if (this.unreadable && this.unreadable.chat !== id) {
      if (this.error.get() === this.unreadable.message) this.error.set(null);
      this.unreadable = undefined;
    }
    this.active = id;
    const generation = ++this.generation;
    if (!same) {
      this.executions.set([]);
      this.executionsListed.set(null);
      for (const lane of this.lanes.values()) lane.dispose();
      this.lanes.clear();
      this.laneHolds.clear();
    }
    await this.transport.watch?.(id);
    if (generation !== this.generation) return;
    // A connection made again: the core knows no lane of it, and what was missed is read again.
    // Asked once the connection is there, for every lane open now: one opened while it was being
    // made may have been told to a core that did not know this connection yet.
    if (this.lanes.size) await this.rereadLanes(generation);
    await this.loadExecutions(id, generation);
  }
  /**
   * The open lanes of the chat followed again: the core is told them first, so nothing of them
   * comes in between unheard, then each at the tail reads its latest page (a lane read empty
   * too: a parked tab heard none of its records). One whose reader scrolled away from the tail
   * (`followTail`, which the view keeps) or paged past its window stays where it is read, its
   * older records too; it reads what came after as the reader gets back to it.
   */
  private async rereadLanes(generation: number) {
    await this.syncScopes();
    if (generation !== this.generation) return;
    for (const lane of this.lanes.values())
      if ((lane.live.get() && lane.followTail) || !lane.ids.get().length) void lane.latest();
  }
  private async loadExecutions(id: string, generation: number) {
    const pushes = this.executionsPushes;
    try {
      const executions = await this.request<ExecutionSummary[]>({
        method: "executions.list",
        conversationId: id,
      });
      // A push that came while it was read is newer than it: a «completed» stays completed.
      if (generation === this.generation && this.executionsPushes === pushes) this.executions.set(executions);
    } catch (error) {
      if (generation === this.generation) this.error.set(requestErrorText(error));
    }
    if (generation === this.generation) this.executionsListed.set(id);
  }
  /** The window of one agent's lane, opened on first use; its events start flowing once the core knows. */
  /** A view takes a lane, opening it the first time; each `lane` wants its `closeLane`. */
  lane(scope: string): LaneWindow {
    let lane = this.lanes.get(scope);
    if (!lane) {
      lane = new LaneWindow(this.request, this.active, scope);
      this.lanes.set(scope, lane);
      void this.syncScopes().then(() => lane!.open());
    }
    this.laneHolds.set(scope, (this.laneHolds.get(scope) ?? 0) + 1);
    return lane;
  }
  /** A view lets a lane go; the last one to go closes it. */
  closeLane(scope: string) {
    const lane = this.lanes.get(scope);
    if (!lane) return;
    const holds = (this.laneHolds.get(scope) ?? 1) - 1;
    if (holds > 0) return void this.laneHolds.set(scope, holds);
    this.laneHolds.delete(scope);
    lane.dispose();
    this.lanes.delete(scope);
    void this.syncScopes();
  }
  /**
   * Tells the core the lanes open now. The core replaces the whole set with each request, so they
   * go one at a time, and a call made while one is on its way sends the set again once it is
   * back: an older set never lands after a newer one. Resolves when the set as it was at the call
   * (or a newer one) has been told; false when the last request failed or found no connection of
   * this page for the chat (one not made yet): a later call (the chat followed again, a
   * connection made again) tells it again.
   */
  private syncScopes(): Promise<boolean> {
    this.scopesDirty = true;
    return (this.scopesRun ??= Promise.resolve().then(() => this.sendScopes()));
  }
  private async sendScopes() {
    let told = true;
    try {
      while (this.scopesDirty) {
        this.scopesDirty = false;
        if (!this.active || !this.transport.clientId) continue;
        try {
          const answer = await this.request<{ subscribed?: boolean } | undefined>({
            method: "events.scopes",
            clientId: this.transport.clientId,
            conversationId: this.active,
            scopes: [...this.lanes.keys()],
          });
          told = answer?.subscribed !== false;
        } catch (error) {
          told = false;
          this.error.set(requestErrorText(error));
        }
      }
    } finally {
      this.scopesRun = undefined;
    }
    return told;
  }
  /** Back to the live tail of the open conversation. */
  latest() {
    return this.select(this.active);
  }
  private replayLoading() {
    this.loading = false;
    // Held back while the page loaded, so older than anything still waiting for a frame:
    // first, or a newer event would be applied before it and it would then be dropped as stale.
    this.pending.unshift({ type: "events", events: this.loadingEvents });
    this.loadingEvents = [];
    this.loadingBytes = 0;
    this.drain();
  }
  private paging = false;
  async older() {
    if (!this.active || !this.before.get() || this.paging || this.loading)
      return;
    const generation = this.generation;
    this.paging = true;
    try {
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: this.active,
        scope: "root",
        before: this.before.get()!,
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation === this.generation) this.mergePage(page, "older");
    } finally {
      this.paging = false;
    }
  }
  /** Slides a detached window forward; at the tail it rejoins the live turn. */
  async newer() {
    if (!this.active || !this.after.get() || this.paging || this.loading)
      return;
    const generation = this.generation;
    this.paging = true;
    // As in select: what the core saves after this read arrives as events.
    this.loading = true;
    try {
      const page = await this.request<Page>({
        method: "timeline.page",
        conversationId: this.active,
        scope: "root",
        after: this.after.get()!,
        limit: TIMELINE_PAGE,
        wholeRuns: true,
      });
      if (generation !== this.generation) return;
      this.mergePage(page, "newer");
      this.replayLoading();
    } catch (error) {
      if (generation === this.generation) this.replayLoading();
      throw error;
    } finally {
      this.paging = false;
    }
  }
  private mergePage(page: Page, direction: "latest" | "older" | "newer") {
    const older = direction === "older";
    if (direction === "latest") {
      // Items still in the new page keep their cells (a warm page replaced by the
      // fresh one redraws only what changed); the others go.
      const present = new Set(page.items.map((item) => item.id));
      for (const id of [...this.items.keys()]) if (!present.has(id)) this.items.delete(id);
    }
    for (const diff of page.diffs ?? []) {
      const cell = this.diffCell(diff.runId);
      if (!cell.get() || cell.get()!.revision < diff.revision) cell.set(diff);
    }
    if (!older && page.context && page.context.seq >= this.context.get().seq)
      this.context.set(page.context);
    for (const turn of page.turns ?? []) {
      const existing = this.turns.get(turn.runId);
      if (!existing) this.turns.set(turn.runId, new Cell(turn));
      else if ((existing.get().endSeq ?? 0) <= (turn.endSeq ?? 0))
        existing.set({
          ...turn,
          ...((existing.get().phaseSeq ?? 0) > (turn.phaseSeq ?? 0)
            ? { phase: existing.get().phase, phaseSeq: existing.get().phaseSeq }
            : {}),
        });
    }
    for (const item of page.items) {
      const existing = this.items.get(item.id);
      if (!existing) this.items.set(item.id, new Cell(item));
      else if (existing.get().seq < item.seq) existing.set(item);
    }
    const all = [...this.items.values()]
      .map((c) => c.get())
      .sort((a, b) => a.order - b.order);
    const kept = fitWindow(
      all,
      older ? "head" : "tail",
      this.window,
      this.activeRun(),
    );
    const keep = new Set(kept.map((i) => i.id));
    for (const id of this.items.keys())
      if (!keep.has(id)) this.items.delete(id);
    this.trimTurns(kept);
    // Bounds first: whoever observes the index reads a consistent window.
    const trimmed = all.length > kept.length;
    if (direction === "newer") {
      if (trimmed) this.before.set(kept[0]!.order);
      this.after.set(page.after ?? null);
    } else {
      this.before.set(page.before);
      if (direction === "latest") this.after.set(null);
      else if (trimmed) this.after.set(kept.at(-1)!.order);
    }
    this.live.set(this.after.get() === null);
    this.cut.set(cutRuns(this.cut.get(), page, direction, kept));
    this.ids.set(kept.map((i) => i.id));
    this.layout.set(this.layout.get() + 1);
  }
  private activeRun() {
    return this.conversations.get().find((c) => c.id === this.active)?.runId;
  }
  private trimTurns(items: Item[]) {
    const runs = new Set(items.map((item) => item.runId));
    // The composer observes this cell even when the user pages away from the live turn.
    const activeRun = this.activeRun();
    if (activeRun) runs.add(activeRun);
    for (const id of this.diffs.keys())
      if (!runs.has(id)) this.diffs.delete(id);
    for (const id of this.turns.keys())
      if (!runs.has(id)) this.turns.delete(id);
  }
  drain() {
    this.scheduled = false;
    const pending = this.pending;
    this.pending = [];
    const changed = new Map<string, Item>();
    const laneEvents = new Map<string, ItemEvent[]>();
    let ids = this.ids.get();
    let idsChanged = false;
    let layoutChanged = false;
    let mediaChanged = false;
    for (const p of pending) {
      if (p.type === "approvals") {
        this.approvals.set(p.approvals);
        continue;
      }
      if (p.type !== "events") continue;
      for (const e of p.events) {
        if (e.type === "outbox.updated") {
          this.mergeQueued(e.message);
          continue;
        }
        if (e.type === "conversation") {
          this.conversationPushes.set(
            e.conversation.id,
            ++this.conversationSerial,
          );
          const rows = this.conversations.get();
          // Its time unchanged (a reading, a live flag such as `silent`): the record keeps its
          // place, and nothing that lists chats by position moves (Sol's reading, 27 Nov: two chats
          // of the same time swapped when one fell silent). A new time sorts it again.
          const at = rows.findIndex((c) => c.id === e.conversation.id);
          if (at >= 0 && rows[at]!.updatedAt === e.conversation.updatedAt) {
            const next = rows.slice();
            next[at] = e.conversation;
            this.conversations.set(next);
            continue;
          }
          this.conversations.set(
            [
              e.conversation,
              ...rows.filter((c) => c.id !== e.conversation.id),
            ].sort((a, b) => b.updatedAt - a.updatedAt),
          );
          continue;
        }
        const turnEvent =
          e.type === "turn.started" ||
          e.type === "turn.completed" ||
          e.type === "turn.phase";
        const contextEvent =
          e.type === "context.updated" ||
          e.type === "session.bound" ||
          e.type === "turn.native";
        if (
          !turnEvent &&
          !contextEvent &&
          e.type !== "item.start" &&
          e.type !== "item.delta" &&
          e.type !== "item.complete" &&
          e.type !== "item.part" &&
          e.type !== "item.update" &&
          e.type !== "workspace.diff"
        )
          continue;
        const cid =
          e.type === "item.start" ? e.item.conversationId : e.conversationId;
        if (cid !== this.active) continue;
        if (
          (e.type === "item.start" &&
            (e.item.media?.length ||
              e.item.attachments?.some((a) => a.type.startsWith("image/")))) ||
          (e.type === "item.update" && e.patch.media?.length)
        )
          mediaChanged = true;
        // A child's events belong to its lane window, whether or not it is open.
        if (isItemEvent(e) && eventScope(e) !== "root") {
          const scope = eventScope(e);
          if (this.lanes.has(scope))
            (
              laneEvents.get(scope) ?? laneEvents.set(scope, []).get(scope)!
            ).push(e);
          continue;
        }
        if (this.lanesOnly) continue;
        if (this.loading) {
          this.loadingBytes += JSON.stringify(e).length;
          if (this.loadingBytes > 2_000_000) {
            void this.select(this.active).catch((error) =>
              this.error.set(requestErrorText(error)),
            );
          } else this.loadingEvents.push(e);
          continue;
        }
        if (e.type === "workspace.diff") {
          const cell = this.diffCell(e.diff.runId);
          if (!cell.get() || cell.get()!.revision < e.diff.revision)
            cell.set(e.diff);
          continue;
        }
        if (e.type === "turn.native") {
          const cell = [...this.turns.values()].find(
            (c) => c.get().id === e.turnId,
          );
          if (cell)
            cell.set({
              ...cell.get(),
              native: { ...cell.get().native, ...e.native },
              checkpoint: e.checkpoint ?? cell.get().checkpoint,
            });
        }
        if (turnEvent || contextEvent)
          this.context.set(reduceContext(this.context.get(), e));
        if (contextEvent) continue;
        if (e.type === "turn.started") {
          if (!this.live.get()) continue;
          if (!this.turns.has(e.turn.runId)) {
            this.turns.set(
              e.turn.runId,
              new Cell({ ...e.turn, startSeq: e.seq, endSeq: null }),
            );
            layoutChanged = true;
          }
          continue;
        }
        if (e.type === "turn.phase") {
          const cell = [...this.turns.values()].find(
            (c) => c.get().id === e.turnId,
          );
          if (
            cell &&
            cell.get().status === "running" &&
            (cell.get().phaseSeq ?? 0) < e.seq
          ) {
            cell.set({ ...cell.get(), phase: e.phase, phaseSeq: e.seq });
            layoutChanged = true;
          }
          continue;
        }
        if (e.type === "turn.completed") {
          const cell = [...this.turns.values()].find(
            (cell) => cell.get().id === e.turnId,
          );
          if (cell && (cell.get().endSeq ?? 0) < e.seq) {
            cell.set({
              ...cell.get(),
              status: e.status,
              endedAt: e.endedAt,
              endSeq: e.seq,
            });
            layoutChanged = true;
          }
          continue;
        }
        const id = itemEventId(e);
        const merged = mergeItemEvent(
          changed.get(id) ?? this.items.get(id)?.get(),
          e,
        );
        if (merged === "stale" || merged === undefined) continue;
        if (merged === "resync") {
          void this.select(this.active).catch((error) =>
            this.error.set(requestErrorText(error)),
          );
          continue;
        }
        if (e.type === "item.start") {
          if (!this.live.get()) continue;
          if (!this.items.has(id)) {
            this.items.set(id, new Cell(merged));
            ids = [...ids, id];
            idsChanged = true;
          }
        } else if (e.type === "item.update" || e.type === "item.complete")
          layoutChanged = true;
        changed.set(id, merged);
      }
    }
    for (const [scope, events] of laneEvents)
      this.lanes.get(scope)?.apply(events);
    for (const [id, item] of changed) this.items.get(id)?.set(item);
    if (mediaChanged) this.mediaRevision.set(this.mediaRevision.get() + 1);
    if (idsChanged) {
      // Old runs leave only while the view follows the tail. A reader elsewhere
      // keeps what they read and the live turn keeps arriving: the window trims
      // once they are back.
      if (ids.length > this.window && this.followTail) {
        const all = ids.map((id) => this.items.get(id)!.get());
        const kept = fitWindow(all, "tail", this.window, this.activeRun());
        if (kept.length < all.length) {
          const keep = new Set(kept.map((i) => i.id));
          for (const id of ids) if (!keep.has(id)) this.items.delete(id);
          ids = kept.map((i) => i.id);
          this.trimTurns(kept);
          this.before.set(kept[0]!.order);
          const runs = new Set(kept.map((i) => i.runId));
          this.cut.set(
            new Map([...this.cut.get()].filter(([run]) => runs.has(run))),
          );
        }
      }
      this.ids.set(ids);
    }
    if (layoutChanged) this.layout.set(this.layout.get() + 1);
  }
  dispose() {
    this.stopped = true;
    this.leaseLane.cancel.abort();
    clearTimeout(this.leaseRetry);
    this.unsubscribe();
    this.unlink?.();
    this.pending = [];
  }
}
/**
 * The live events as an EventSource has them, over a WebSocket: a browser keeps six
 * connections to a host, an event stream holds one of them for good, and seven pages of
 * the same core (the shell's surfaces) left the seventh's requests waiting. A WebSocket
 * is not counted among the six. Dropped, it opens again, as an EventSource would.
 */
class LiveSocket {
  onopen?: () => void;
  onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  private socket?: WebSocket;
  private retry?: ReturnType<typeof setTimeout>;
  private delay = RETRY_FIRST;
  private closed = false;
  constructor(private readonly url: string) {
    this.open();
  }
  private open() {
    const socket = (this.socket = new WebSocket(this.url));
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.delay = RETRY_FIRST;
      this.onopen?.();
    };
    socket.onmessage = (event) => {
      if (this.socket === socket) this.onmessage?.({ data: String(event.data) });
    };
    socket.onclose = () => {
      if (this.closed || this.socket !== socket) return;
      this.onerror?.();
      this.retry = setTimeout(() => this.open(), this.delay);
      this.delay = Math.min(this.delay * 2, RETRY_LAST);
    };
  }
  close() {
    this.closed = true;
    clearTimeout(this.retry);
    this.socket?.close();
  }
}
/** What `canvas.access` answers a window that reads at its client: not a key, a mark that one is made per resource. */
const AT_CLIENT = "at-client";
const RETRY_FIRST = 250,
  RETRY_LAST = 3000;

export function httpTransport(): Transport {
  const key = "cadrega-local-session";
  const token = location.hash.slice(1) || sessionStorage.getItem(key) || "";
  if (location.hash) {
    sessionStorage.setItem(key, token);
    history.replaceState(null, "", location.pathname);
  }
  const clientId = crypto.randomUUID();
  /**
   * Set once the core said this window reads boards at its Connect client (another Computer's):
   * each URL of a board or widget then carries a capability for that resource of that element,
   * never a key that opens others. Without the element (an older caller), the key as given.
   */
  let readsAtClient = false;
  /**
   * The query of a board's or widget's URL: its capability where the boards are read at the
   * client (signed over the resource's one description, its selectors included), else the key as
   * given; then the selectors themselves, as the description writes them.
   */
  const readQuery = (key: string, element: ReadElement | undefined, route: CapabilityRoute, params: Record<string, string>, selectors: AssetSelectors = {}) => {
    const asked = { hash: selectors.hash, bridge: selectors.bridge ? "1" : undefined };
    const description = describeResource(element ?? { kind: "stream", item: "-" }, route, params, asked);
    const rest = description ? describedQuery(description) : "";
    const capability = readsAtClient && element && description ? readCapability(token, description) : key;
    return `key=${encodeURIComponent(capability)}${rest ? `&${rest}` : ""}`;
  };
  let source: LiveSocket | undefined,
    listener: ((push: Push) => void) | undefined,
    activeId = "";
  const linkListeners = new Set<(up: boolean) => void>();
  const link = (up: boolean) => {
    for (const l of linkListeners) l(up);
  };
  let ready = Promise.resolve();
  let cancelConnection = () => {};
  const connect = (id: string) => {
    cancelConnection();
    source?.close();
    activeId = id;
    source = new LiveSocket(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/events?token=${encodeURIComponent(token)}&conversationId=${encodeURIComponent(id)}&client=${encodeURIComponent(clientId)}&leases=1`,
    );
    const current = source;
    let opened = false;
    let timedOut = false;
    ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new Error("Live event connection timed out"));
      }, 10000);
      cancelConnection = () => {
        clearTimeout(timer);
        reject(new Error("Live event connection replaced"));
      };
      current.onopen = () => {
        if (source !== current) return;
        clearTimeout(timer);
        // A timed-out promise cannot be resolved. Replace it before notifying
        // the client so late first opens can take a fresh committed snapshot.
        ready = Promise.resolve();
        if (opened || timedOut) listener?.({ type: "reset" });
        opened = true;
        link(true);
        resolve();
      };
      // It opens again; snapshot on open. Meanwhile the link is down.
      current.onerror = () => {
        if (source === current) link(false);
      };
    });
    void ready.catch(() => {});
    current.onmessage = (event) => {
      if (source !== current) return;
      const push: Push = JSON.parse(event.data);
      const computer = (globalThis as { cadregaDesktop?: { computer?: string | null } }).cadregaDesktop?.computer;
      listener?.(push.type === "reset" && push.error && computer
        ? { type: "reset", error: `${computer} non riesce ad aprire il suo archivio.` } : push);
    };
    return ready;
  };
  return {
    clientId,
    streamLeases: true,
    onLink(fn) {
      linkListeners.add(fn);
      return () => linkListeners.delete(fn);
    },
    attachmentURL(id) {
      return `/attachments/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
    },
    canvasExportURL(artifactId) {
      return `/canvas/${encodeURIComponent(artifactId)}/export.zip?token=${encodeURIComponent(token)}`;
    },
    pageExportURL(pageId) {
      return `/spazio/${encodeURIComponent(pageId)}/export.md?token=${encodeURIComponent(token)}`;
    },
    storeAssetURL(path) {
      if (!path) return "";
      if (/^https:\/\//i.test(path)) return path;
      const sep = path.includes("?") ? "&" : "?";
      return `${path}${sep}token=${encodeURIComponent(token)}`;
    },
    async loadDocument(id) {
      const response = await fetch(`/documents/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(data.error ?? `HTTP ${response.status}`);
      return data.result;
    },
    canvasAssetURL(artifactId, board, key, selectors) {
      return `/canvas/${encodeURIComponent(artifactId)}/assets/${encodeURIComponent(board)}?${readQuery(key, { kind: "board", canvas: artifactId, board }, "canvas.assets", { id: artifactId, name: board }, selectors)}`;
    },
    canvasPreviewURL(artifactId, file, key, board) {
      return `/canvas/${encodeURIComponent(artifactId)}/previews/${encodeURIComponent(file)}?${readQuery(key, board === undefined ? undefined : { kind: "board", canvas: artifactId, board }, "canvas.previews", { id: artifactId, name: file })}`;
    },
    canvasPosterURL(artifactId, file, key, board) {
      return `/canvas/${encodeURIComponent(artifactId)}/posters/${encodeURIComponent(file)}?${readQuery(key, board === undefined ? undefined : { kind: "board", canvas: artifactId, board }, "canvas.posters", { id: artifactId, name: file })}`;
    },
    widgetURL(path, key, sha256, selectors) {
      const [first, ...rest] = path.split("/");
      const read: [ReadElement | undefined, CapabilityRoute, string] =
        first === "stream" ? [{ kind: "stream", item: rest.join("/") }, "widgets.stream", rest.join("/")]
        : first === "posters" ? [sha256 === undefined ? undefined : { kind: "widget", sha256 }, "widgets.poster", rest.join("/")]
        : [{ kind: "widget", sha256: path.replace(/\.html$/, "") }, "widgets.page", path];
      return `/widgets/${path.split("/").map(encodeURIComponent).join("/")}?${readQuery(key, read[0], read[1], { name: read[2] }, selectors)}`;
    },
    async putCanvasAsset(artifactId, board, data, signal) {
      const response = await fetch(
        `/canvas/${encodeURIComponent(artifactId)}/assets/${encodeURIComponent(board)}`,
        {
          method: "PUT",
          body: data,
          signal,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type":
              typeof data === "string"
                ? "text/html"
                : data.type || "application/octet-stream",
          },
        },
      );
      const result = await response.json();
      if (!response.ok || result.error)
        throw new Error(result.error ?? `HTTP ${response.status}`);
    },
    async deleteCanvasAsset(artifactId, board) {
      const response = await fetch(
        `/canvas/${encodeURIComponent(artifactId)}/assets/${encodeURIComponent(board)}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } },
      );
      const result = await response.json();
      if (!response.ok || result.error)
        throw new Error(result.error ?? `HTTP ${response.status}`);
    },
    async saveDocument(id, document) {
      const response = await fetch(`/documents/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(document),
      });
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(data.error ?? `HTTP ${response.status}`);
    },
    async upload(file, signal) {
      const response = await fetch(
        `/attachments?name=${encodeURIComponent(file.name)}`,
        {
          method: "POST",
          body: file,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": file.type || "application/octet-stream",
          },
          signal,
        },
      );
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(data.error ?? `HTTP ${response.status}`);
      return data.result;
    },
    async importPath(path, signal) {
      const response = await fetch("/attachments/import", {
        method: "POST",
        body: JSON.stringify({ path }),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        signal,
      });
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(data.error ?? `HTTP ${response.status}`);
      return data.result;
    },
    async uploadInline(id, image, signal) {
      const response = await fetch(
        `/attachments/${encodeURIComponent(id)}/inline`,
        {
          method: "PUT",
          body: image,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": image.type || "application/octet-stream",
          },
          signal,
        },
      );
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(data.error ?? `HTTP ${response.status}`);
    },
    async transcribe(audio, cwd, accountId, options) {
      const response = await fetch(
        `/voice/transcribe?cwd=${encodeURIComponent(cwd)}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ""}${options?.engine ? `&engine=${options.engine}` : ""}`,
        {
          method: "POST",
          body: audio,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "audio/wav",
          },
          signal: options?.signal,
        },
      );
      const data = await response.json();
      // Which engine failed, and how, travel with the error: the capsule names
      // it and offers ChatGPT only as the person's own choice.
      if (!response.ok || data.error)
        throw Object.assign(new Error(data.error ?? `HTTP ${response.status}`), {
          engine: data.engine,
          failure: data.failure,
        });
      return data.result;
    },
    async prepareDictation() {
      await fetch("/voice/clean", {
        method: "POST",
        body: JSON.stringify({ prepare: true }),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      }).catch(() => {});
    },
    async cleanDictation(text, options) {
      const response = await fetch("/voice/clean", {
        method: "POST",
        body: JSON.stringify({ text }),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        signal: options?.signal,
      });
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}`);
      return data.result;
    },
    watch(id) {
      return id === activeId && source ? ready : connect(id);
    },
    async request<T>(command: Command, signal?: AbortSignal): Promise<T> {
      const deadline = AbortSignal.timeout(command.method === "fork.create" || command.method === "app.update.download" ? 30 * 60_000 : 60000);
      // A saved file can outgrow the /rpc body limit: it has its own route.
      const response = await fetch(command.method === "files.write" ? "/files" : "/rpc", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(command),
        // A fork answers once its whole history is copied: a long chat takes
        // minutes, and the core keeps going whether or not this waits.
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      const data = await response.json();
      if (!response.ok || data.error)
        throw Object.assign(
          new Error(data.error ?? `HTTP ${response.status}`),
          { status: response.status },
          // A save conflict: { code: "conflict", current } for reload/overwrite.
          data.conflict ?? {},
          // Delivery 2: a refusal of the folder rule (contracts folders.ts, HTTP 403): its code.
          data.folder && typeof data.folder.code === "string" ? { folder: { code: data.folder.code } } : {},
        );
      // A window on another Computer: each board and widget is read with a capability for that
      // one resource, signed here with this page's own token, never with the core's asset key
      // (contracts/src/read-capability.ts). The callers go on as with a key.
      if (command.method === "canvas.access" && data.result?.atClient === true && token) {
        readsAtClient = true;
        return { key: AT_CLIENT } as T;
      }
      return data.result;
    },
    subscribe(fn) {
      listener = fn;
      void connect("");
      return () => {
        cancelConnection();
        source?.close();
        source = undefined;
        listener = undefined;
      };
    },
  };
}
