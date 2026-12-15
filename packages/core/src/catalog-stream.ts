import {
  askedChats,
  catalogRowBound,
  CATALOG_EMPTY_BYTES,
  catalogOrder,
  catalogPulse,
  catalogRow,
  isWaiting,
  CATALOG_MAX_BYTES,
  CATALOG_MAX_ROWS,
  type Approval,
  type Asked,
  type BotPulse,
  type CatalogActivity,
  type CatalogFrame,
  type CatalogProjects,
  type CatalogPulse,
  type CatalogRow,
  type Conversation,
  type Push,
} from "@cadrega/contracts";
import type { LiveClient } from "./live-socket";

/**
 * The directory stream of this core (`GET /events?conversationId=&catalog=1`;
 * `.test-data/connect/guscio-centrale.md`, §5, §19.6, §20): what a paired Mac's broker reads to list
 * this Computer's chats in its own sidebar.
 *
 * A client attached here receives catalog frames and nothing else, ever: no shared state, no item,
 * no approval, no other push. The rule is the structure: a catalog client is held in this hub only,
 * never among the core's other live clients, and the only thing that writes to it is `deliver`
 * below, with frames this module makes.
 *
 * - At attach, synchronously and before the client is held: `catalog {rows, pulses, total}`, built
 *   from the records in memory at that instant. Every later push reaches it in order on the same
 *   connection, so a change already queued arrives after the baseline and does no harm.
 * - After `conversation` events (a run's silence beginning or ending among them: the engine pushes
 *   the chat's committed record then), approval changes and arrangement changes: `catalog.rows {upsert,
 *   remove, total}`, built from the records as they are WHEN SENT, never from an event's copy, so
 *   the rows only move forward (Astra's second reading, 6: a flush can broadcast an older copy after
 *   the baseline took a newer one).
 * - `catalog.pulse` for a Bot whose row the client holds, and `reset`.
 *
 * The limits hold across deltas: a client holds at most `CATALOG_MAX_ROWS` rows taking at most
 * `CATALOG_MAX_BYTES`, the most recent first (ties by id); a chat pushed out is removed, one that
 * comes back in is sent again, and `total` says how many chats there are.
 */
export interface CatalogSource {
  /** The chats as they are in memory now. */
  readonly conversations: ReadonlyMap<string, Conversation>;
  /** The approvals open now. */
  approvals(): Iterable<Approval>;
  /** The performance session: the chat's run is silent now (silence.ts); absent, never. */
  silent?(id: string, runId: string | null): boolean;
  /**
   * When the chat's last turn began (`Conversation.turnStartedAt`, derived, never on the record);
   * absent: the row has none. Known before the turn's `conversation` event is pushed.
   */
  turnStartedAt?(id: string): number | undefined;
  /** The sidebar's arrangement now, once read: which chats are archived or pinned, which projects hidden. */
  arrangement(): { archived: readonly string[]; pinned: readonly string[]; hiddenProjects: readonly string[] } | undefined;
  /** What each working Bot is doing now. */
  pulses(): ReadonlyMap<string, BotPulse>;
  /**
   * Delivery 2: the Computer's projects in its owner's order and its activity, as they are now
   * (projects-projector.ts); `json` the projects' block as sent, to tell a change. Absent: neither
   * is sent (a core before delivery 2 is read the same way).
   */
  projects?(): { projects: CatalogProjects; activity: CatalogActivity; json: string };
  /** A reader attached (after its base was sent): what is read outside a base may be read again now. */
  attached?(): void;
}

/** A backlog past this is a client that stopped reading: dropped, as every live client is. */
const BACKLOG = 1_000_000;

interface Entry {
  row: CatalogRow;
  json: string;
  bytes: number;
}

/** What one client holds: each row as it was last sent, the total it was told, the projects and activity it holds. */
interface Held {
  rows: Map<string, string>;
  total: number;
  /** Delivery 4: the live Bots it was told of (catalog.ts `catalogBotsSchema`). */
  bots: number;
  projects?: string;
  activity?: string;
}

export class CatalogHub {
  private readonly clients = new Map<LiveClient, Held>();
  /** Every chat's row, as last made from its record; kept only while a client is attached. */
  private rows = new Map<string, Entry>();
  /** The chats whose own approval was open when the rows were last made, and what it said (`askedChats`). */
  private approving = new Map<string, Asked>();
  /** The rows with a run on them: the only ones whose live `silent` can move without their record. */
  private running = new Set<string>();

  constructor(private readonly source: CatalogSource) {}

  /** A client starts reading the catalog: its baseline, then it is held. The answer lets it go. */
  attach(client: LiveClient): () => void {
    // The baseline is made from the records as they are now, and whoever is attached already is
    // brought to the same rows first: every client holds rows of the same instant.
    this.remakeAll();
    this.deliverChanges();
    const chosen = this.chosen();
    const rows = chosen.map((e) => e.row);
    const pulses: Record<string, CatalogPulse> = {};
    for (const e of chosen) {
      const pulse = catalogPulse(this.source.pulses().get(e.row.id) ?? null);
      if (pulse) pulses[e.row.id] = pulse;
    }
    const extra = this.source.projects?.();
    const held: Held = {
      rows: new Map(chosen.map((e) => [e.row.id, e.json])),
      total: this.rows.size,
      bots: this.botCount(),
      ...(extra ? { projects: extra.json, activity: JSON.stringify(extra.activity) } : {}),
    };
    const frame: CatalogFrame = {
      type: "catalog",
      rows,
      pulses,
      total: held.total,
      ...(extra ? { projects: extra.projects, activity: extra.activity } : {}),
      bots: { total: held.bots },
    };
    if (!this.deliver(client, frame)) return () => {};
    this.clients.set(client, held);
    this.source.attached?.();
    return () => this.leave(client);
  }

  /** Every push of the core passes here; only what changes a catalog becomes a frame. */
  push(push: Push) {
    if (!this.clients.size) return;
    switch (push.type) {
      case "events": {
        const ids = new Set<string>();
        for (const event of push.events) if (event.type === "conversation") ids.add(event.conversation.id);
        if (!ids.size) return;
        // Every row whose live `silent` moved since it was made, made again in this same update:
        // the deadlines of one tick go out together, however the source tells them.
        if (this.source.silent)
          for (const id of this.running) {
            const held = this.rows.get(id);
            if (held && !!held.row.silent !== this.source.silent(id, held.row.runId ?? null)) ids.add(id);
          }
        // Approval pushes own changes to the waiting state sourced from approvals.
        const facts = this.facts(this.approving);
        for (const id of ids) this.remake(id, facts);
        this.deliverChanges();
        return;
      }
      case "approvals": {
        // The chats whose own approval opened or closed, or whose oldest changed: their `waiting`
        // and `asked` may have changed.
        const facts = this.facts();
        const now = facts.approvals;
        const said = (a: Asked | undefined) => (a ? `${a.since ?? ""}:${a.permission}` : "");
        const changed = [...new Set([...now.keys(), ...this.approving.keys()])].filter((id) => said(now.get(id)) !== said(this.approving.get(id)));
        if (!changed.length) return;
        for (const id of changed) this.remake(id, facts);
        this.approving = now;
        this.deliverChanges();
        return;
      }
      case "sidebar":
        // Archived and pinned chats, hidden projects, as they are NOW in the document (never the
        // push's copy): rare, made by the person; every row is made again, and those that moved go.
        this.remakeAll();
        this.deliverChanges();
        return;
      case "projects":
        // The projects moved without a chat's record (a folder's Git identity, a reorder told late).
        this.deliverChanges();
        return;
      case "bot.pulse": {
        const pulse = catalogPulse(push.pulse);
        for (const [client, held] of this.clients)
          if (held.rows.has(push.conversationId)) this.deliver(client, { type: "catalog.pulse", conversationId: push.conversationId, pulse });
        return;
      }
      case "reset":
        for (const client of [...this.clients.keys()]) this.deliver(client, { type: "reset" });
        return;
      default:
        return;
    }
  }

  beat() {
    for (const client of this.clients.keys()) client.beat();
  }

  end() {
    for (const client of this.clients.keys()) client.end();
  }

  get size() {
    return this.clients.size;
  }

  private leave(client: LiveClient) {
    this.clients.delete(client);
    if (!this.clients.size) {
      this.rows = new Map();
      this.approving = new Map();
      this.running = new Set();
    }
  }

  /** What the core adds to a record, read now. */
  private facts(approvals = askedChats(this.source.approvals())) {
    const arrangement = this.source.arrangement();
    return {
      approvals,
      archived: new Set(arrangement?.archived ?? []),
      pinned: new Set(arrangement?.pinned ?? []),
      hidden: new Set(arrangement?.hiddenProjects ?? []),
    };
  }

  private remake(id: string, facts: ReturnType<CatalogHub["facts"]>) {
    const c = this.source.conversations.get(id);
    const row =
      c &&
      catalogRow(c, {
        waiting: isWaiting(c, facts.approvals),
        silent: this.source.silent?.(c.id, c.runId) ?? false,
        turnStartedAt: this.source.turnStartedAt?.(c.id),
        asked: facts.approvals.get(c.id),
        archived: facts.archived.has(c.id),
        pinned: facts.pinned.has(c.id),
        hidden: !c.projectless && facts.hidden.has(c.projectCwd ?? c.cwd),
      });
    if (!row) {
      this.rows.delete(id);
      this.running.delete(id);
      return;
    }
    const json = JSON.stringify(row);
    // The bounds never count the live state, the flag and `asked` (catalog.ts `catalogRowBound`):
    // it never changes which rows a reader holds.
    this.rows.set(id, { row, json, bytes: catalogRowBound(row, json) });
    if (row.runId) this.running.add(id);
    else this.running.delete(id);
  }

  private remakeAll() {
    const facts = this.facts();
    this.rows = new Map();
    this.running = new Set();
    for (const id of this.source.conversations.keys()) this.remake(id, facts);
    this.approving = facts.approvals;
  }

  /** Delivery 4: the live Bots and groups, deleted ones never rows (catalog.ts `catalogBotsSchema`). */
  private botCount() {
    let n = 0;
    for (const e of this.rows.values()) if (e.row.bot) n++;
    return n;
  }

  /**
   * The rows every client holds, within both limits: delivery 4, the Bots first (a Bot at rest is a
   * row like the others, and its Computer's section lists them all: `bots.total` says whether a
   * reader holds every one), the most recent first, then the other chats, the most recent first.
   * Sent in the catalog's order.
   */
  private chosen(): Entry[] {
    const all = [...this.rows.values()].sort((a, b) => catalogOrder(a.row, b.row));
    const out: Entry[] = [];
    let bytes = CATALOG_EMPTY_BYTES;
    for (const bots of [true, false])
      for (const e of all) {
        if (!!e.row.bot !== bots) continue;
        if (out.length >= CATALOG_MAX_ROWS || bytes + e.bytes > CATALOG_MAX_BYTES) break;
        out.push(e);
        bytes += e.bytes;
      }
    return out.sort((a, b) => catalogOrder(a.row, b.row));
  }

  /** Each client is told what differs between the rows it holds and the rows chosen now. */
  private deliverChanges() {
    if (!this.clients.size) return;
    const chosen = this.chosen();
    const total = this.rows.size;
    const bots = this.botCount();
    // Delivery 2: the projects and the activity ride the same delta when they changed for that
    // client, a reorder alone included (an empty upsert and remove then).
    const extra = this.source.projects?.();
    const activity = extra ? JSON.stringify(extra.activity) : undefined;
    for (const [client, held] of [...this.clients]) {
      const upsert: CatalogRow[] = [];
      const keep = new Set<string>();
      for (const e of chosen) {
        keep.add(e.row.id);
        if (held.rows.get(e.row.id) !== e.json) upsert.push(e.row);
      }
      const remove = [...held.rows.keys()].filter((id) => !keep.has(id));
      const projects = extra && held.projects !== extra.json;
      const active = extra && held.activity !== activity;
      const botsMoved = held.bots !== bots;
      if (!upsert.length && !remove.length && held.total === total && !projects && !active && !botsMoved) continue;
      const frame: CatalogFrame = {
        type: "catalog.rows",
        upsert,
        remove,
        total,
        ...(projects ? { projects: extra.projects } : {}),
        ...(active ? { activity: extra.activity } : {}),
        // Delivery 4: said whenever it moves, with the removal of a deleted Bot in the same frame.
        ...(botsMoved ? { bots: { total: bots } } : {}),
      };
      if (!this.deliver(client, frame)) continue;
      for (const id of remove) held.rows.delete(id);
      for (const row of upsert) held.rows.set(row.id, this.rows.get(row.id)!.json);
      held.total = total;
      held.bots = bots;
      if (projects) held.projects = extra.json;
      if (active) held.activity = activity;
    }
  }

  /** The one place a catalog client is written to. A client that stopped reading is dropped. */
  private deliver(client: LiveClient, frame: CatalogFrame): boolean {
    if (client.backlog > BACKLOG) {
      client.destroy();
      this.leave(client);
      return false;
    }
    client.send(JSON.stringify(frame));
    return true;
  }
}
