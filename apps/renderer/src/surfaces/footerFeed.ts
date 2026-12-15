/**
 * The composer surface's narrow contract with the core (docs/shell.md, "The timeline: the
 * composer apart"): what a chat's footer reads beyond the chat's row, without a timeline.
 * No `Client.select`: the page follows the chat in front's events (`transport.watch`) and
 * reads its latest record once (`timeline.page`, one record), which brings the record's run,
 * that run's diff and the chat's context view, and its agents for the activity panel
 * (`executions.list`). Each chat's data is its own, kept for the
 * chats whose footers the page keeps; the events of the chat followed go to it by their
 * conversation, and a read answered after another chat came in front goes nowhere.
 */
import { Cell, type Client } from "@cadrega/client";
import type { ContextView, ExecutionSummary, Page, Push, SavedEvent, Turn, WorkspaceDiff } from "@cadrega/contracts";
import { reduceContext } from "../../../../packages/client/src/context";
import type { FooterData } from "../footerData";

const EMPTY: ContextView = { sessions: [], activeTurn: null, seq: 0 };

/** One chat's footer data, merged as the client merges its window's: by sequence and revision. */
export class ChatFooterData implements FooterData {
  readonly context = new Cell<ContextView>(EMPTY);
  readonly executions = new Cell<ExecutionSummary[]>([]);
  /** Counts the `executions` pushes: a list read before one of them is older than it. */
  pushedExecutions = 0;
  private readonly turns = new Map<string, Cell<Turn>>();
  private readonly diffs = new Map<string, Cell<WorkspaceDiff | null>>();
  turn(runId: string) {
    return this.turns.get(runId);
  }
  diffCell(runId: string) {
    let cell = this.diffs.get(runId);
    if (!cell) this.diffs.set(runId, (cell = new Cell<WorkspaceDiff | null>(null)));
    return cell;
  }
  /** A page read: never older than what the events already said. */
  merge(page: Pick<Page, "turns" | "diffs" | "context">) {
    for (const diff of page.diffs ?? []) this.takeDiff(diff);
    if (page.context && page.context.seq >= this.context.get().seq) this.context.set(page.context);
    for (const turn of page.turns ?? []) {
      const existing = this.turns.get(turn.runId);
      if (!existing) this.turns.set(turn.runId, new Cell(turn));
      else if ((existing.get().endSeq ?? 0) <= (turn.endSeq ?? 0))
        existing.set({
          ...turn,
          ...((existing.get().phaseSeq ?? 0) > (turn.phaseSeq ?? 0) ? { phase: existing.get().phase, phaseSeq: existing.get().phaseSeq } : {}),
        });
    }
  }
  /** One of the chat's live events, as the client's drain applies it. */
  apply(e: SavedEvent) {
    if (e.type === "workspace.diff") return this.takeDiff(e.diff);
    const turnEvent = e.type === "turn.started" || e.type === "turn.completed" || e.type === "turn.phase";
    const contextEvent = e.type === "context.updated" || e.type === "session.bound" || e.type === "turn.native";
    if (!turnEvent && !contextEvent) return;
    const find = (turnId: string) => [...this.turns.values()].find((c) => c.get().id === turnId);
    if (e.type === "turn.native") {
      const cell = find(e.turnId);
      if (cell) cell.set({ ...cell.get(), native: { ...cell.get().native, ...e.native }, checkpoint: e.checkpoint ?? cell.get().checkpoint });
    }
    this.context.set(reduceContext(this.context.get(), e));
    if (e.type === "turn.started") {
      if (!this.turns.has(e.turn.runId)) this.turns.set(e.turn.runId, new Cell<Turn>({ ...e.turn, startSeq: e.seq, endSeq: null }));
    } else if (e.type === "turn.phase") {
      const cell = find(e.turnId);
      if (cell && cell.get().status === "running" && (cell.get().phaseSeq ?? 0) < e.seq) cell.set({ ...cell.get(), phase: e.phase, phaseSeq: e.seq });
    } else if (e.type === "turn.completed") {
      const cell = find(e.turnId);
      if (cell && (cell.get().endSeq ?? 0) < e.seq) cell.set({ ...cell.get(), status: e.status, endedAt: e.endedAt, endSeq: e.seq });
    }
  }
  private takeDiff(diff: WorkspaceDiff) {
    const cell = this.diffCell(diff.runId);
    if (!cell.get() || cell.get()!.revision < diff.revision) cell.set(diff);
  }
}

/** The chat a saved event belongs to, as the client's drain reads it. */
const conversationOf = (e: SavedEvent) => (e.type === "item.start" ? e.item.conversationId : (e as { conversationId?: string }).conversationId);

export class FooterFeed {
  private readonly chats = new Map<string, ChatFooterData>();
  private following = "";
  /** Every chat followed is a new generation: a read answered for an earlier one is dropped. */
  private generation = 0;
  private readonly stop: () => void;
  constructor(private readonly client: Pick<Client, "transport" | "request" | "pushes">) {
    const hear = (push: Push) => this.hear(push);
    client.pushes.add(hear);
    this.stop = () => client.pushes.delete(hear);
  }
  /** A chat's footer data, made the first time it is asked for. */
  data(conversationId: string) {
    let data = this.chats.get(conversationId);
    if (!data) this.chats.set(conversationId, (data = new ChatFooterData()));
    return data;
  }
  /** The chats whose footers are gone from the page: their data goes too. */
  keepOnly(conversationIds: Iterable<string>) {
    const kept = new Set(conversationIds);
    for (const id of [...this.chats.keys()]) if (!kept.has(id) && id !== this.following) this.chats.delete(id);
  }
  get followed() {
    return this.following;
  }
  /**
   * The chat in front from now on: its events, then its latest record (its run, the run's
   * diff, the context view). A new chat's page ("new", "new:<n>") and "" follow no chat.
   */
  async follow(conversationId: string) {
    const chat = conversationId === "new" || conversationId.startsWith("new:") ? "" : conversationId;
    if (chat === this.following && this.generation) return;
    this.following = chat;
    const generation = ++this.generation;
    // Its events count from now, before its record is read.
    const pushed = chat ? this.data(chat).pushedExecutions : 0;
    await this.client.transport.watch?.(chat);
    if (generation !== this.generation || !chat) return;
    const [page, executions] = await Promise.all([
      this.client.request<Page>({ method: "timeline.page", conversationId: chat, scope: "root", limit: 1 }),
      this.client.request<ExecutionSummary[]>({ method: "executions.list", conversationId: chat }).catch(() => null),
    ]);
    if (generation !== this.generation) return;
    this.data(chat).merge(page);
    if (executions && this.data(chat).pushedExecutions === pushed) this.data(chat).executions.set(executions);
  }
  /** The chats beside the one followed whose record was read (delivery 1: a chat shown beside its parent). */
  private beside = new Set<string>();
  /**
   * A chat shown beside the one followed (another Computer's page, its second band): its latest
   * record read once (its run, the run's diff, the context view, its subagents), as `follow` reads
   * the followed chat's; read again after a reset. Its run, its queue and its requests come to every
   * page live; its turn's own events only to the chat followed (the native timeline beside shows
   * them).
   */
  async read(conversationId: string) {
    if (!conversationId || conversationId === "new" || conversationId.startsWith("new:") || conversationId === this.following) return;
    this.beside.add(conversationId);
    const generation = this.generation;
    const pushed = this.data(conversationId).pushedExecutions;
    const [page, executions] = await Promise.all([
      this.client.request<Page>({ method: "timeline.page", conversationId, scope: "root", limit: 1 }),
      this.client.request<ExecutionSummary[]>({ method: "executions.list", conversationId }).catch(() => null),
    ]);
    if (generation !== this.generation && this.following === conversationId) return;
    if (!this.chats.has(conversationId)) return;
    this.data(conversationId).merge(page);
    if (executions && this.data(conversationId).pushedExecutions === pushed) this.data(conversationId).executions.set(executions);
  }
  private hear(push: Push) {
    if (push.type === "reset") {
      // A new connection: what was missed is read again.
      const chat = this.following;
      this.following = "";
      void this.follow(chat).catch(() => {});
      for (const beside of [...this.beside]) {
        if (this.chats.has(beside)) void this.read(beside).catch(() => {});
        else this.beside.delete(beside);
      }
      return;
    }
    if (push.type === "executions") {
      const data = this.chats.get(push.conversationId);
      if (data) {
        data.pushedExecutions++;
        data.executions.set(push.executions);
      }
      return;
    }
    if (push.type !== "events") return;
    for (const e of push.events) {
      const chat = conversationOf(e);
      if (chat && this.chats.has(chat)) this.chats.get(chat)!.apply(e);
    }
  }
  dispose() {
    this.stop();
    this.generation++;
  }
}
