import type { Conversation, NotificationIdentity, NotificationGroup } from "@cadrega/contracts";
import { getLocale, t } from "../i18n";
import { askActivity, askFromApproval } from "../island/kinds/ask";
import { callActivity, type CallData, type CallHandlers } from "../island/kinds/call";
import { laterActivity } from "../island/kinds/later";
import { noticeActivity, type NoticeInput } from "../island/kinds/notice";
import { updateActivity } from "../island/kinds/update";
import type { IslandQueue } from "../island/queue";
import type { ActivityAction } from "../island/types";
import { LATER_PUT_OFF } from "../sidebarView";
import { notificationAllowed } from "./model";
import { providerLabel, type Moment, type NotchAnswer, type Standing } from "./derive";

/** What the island's buttons do in this window. */
export interface NotchActions {
  /** Brings a chat to the front. */
  open(conversationId: string): void;
  deliver?(chat: string, resume: boolean, since: string | undefined): void;
  resolve(approvalId: string, allow: boolean, optionId?: string): void;
  /** How much «Concedi» would give a tree, as its Orchestra rows offer it (read from the tree). */
  more(root: Conversation, what: "budget" | "chats"): Promise<number | null>;
  /** Allows a tree that many dollars or chats more. */
  allowMore(root: Conversation, what: "budget" | "chats", amount: number): void;
  /** Settings › Providers, at that account's row when one is named (an instance id). */
  openProviders(account?: string): void;
  /** Ends the voice chat of a conversation (from any window). */
  stopVoice(conversationId: string): void;
  /**
   * «Ricordamelo» taken («Apri», «Fatto»): the chat leaves «Per dopo» (`chat.later.take`). Every
   * window gives it (actions.ts `notchActions`); a host without the sidebar's document has none.
   */
  takeLater?(conversationId: string): void;
  /** «Fra 1 ora»: the reminder at `until` (`chat.remind`). */
  remind?(conversationId: string, until: number): void;
  /**
   * The window's own voice session, when the call is this window's: mute,
   * speaker and the levels live there. A call of another window shows its phase
   * and can be opened or ended.
   */
  ownCall?(conversationId: string): { data: Partial<CallData>; handlers: CallHandlers } | null;
}

const VOICE_PHASE: Record<string, CallData["phase"]> = { starting: "connecting", active: "live", stopping: "ending" };

/**
 * Puts the deriver's answers into the window's one queue, with their buttons:
 * what stands is pushed when it changes and removed when it is over; what the
 * person dismissed stays away while it stands; moments are pushed once.
 */
export class NotchBinder {
  /** Standing keys pushed, with what they were pushed with. */
  private pushed = new Map<string, string>();
  /**
   * Standing keys the person closed (or that were seen and left) while still true, with the
   * quota period they were closed in: a limit closed in one period is news again in the next,
   * even when the snapshots in between were missed (review R4).
   */
  private gone = new Map<string, string | undefined>();
  /** The quota period each standing notice was published with: a closing is counted for that one (review T2). */
  private periods = new Map<string, string | undefined>();
  /** The «Concedi» offer each key last asked for: an answer for an earlier one is dropped. */
  private offers = new Map<string, number>();
  private offered = 0;
  private call: { conversationId: string; data: CallData } | null = null;
  /**
   * The reminders said in this window, by key, with the time each was said for: one that comes
   * back with the same time (its take or its put-off never reached the core, the page went back to
   * what the core holds) returns as its resting pill, not as a new arrival.
   */
  private laterSaid = new Map<string, number>();

  private occurrences = new Map<string, string>();

  constructor(
    private queue: IslandQueue,
    private actions: NotchActions,
    private now: () => number = () => Date.now(),
    private receipts = false,
    private group?: (event: Omit<NotificationGroup, "consumer">) => Promise<{ granted: boolean; count: number }>,
  ) {}

  apply(answer: NotchAnswer, conversations: readonly Conversation[]) {
    const byId = new Map(conversations.map((c) => [c.id, c]));
    const keys = new Set(answer.standing.map((s) => s.key));
    // What stood and is over: out of the queue (a call says «finita» first).
    for (const key of [...this.pushed.keys()]) {
      if (keys.has(key)) continue;
      this.pushed.delete(key);
      this.gone.delete(key);
      this.periods.delete(key);
      this.offers.delete(key);
      if (key === "call") this.endCall();
      else this.queue.remove(key);
      this.queue.forget(key);
    }
    for (const key of [...this.gone.keys()])
      if (!keys.has(key)) {
        this.gone.delete(key);
        this.periods.delete(key);
      }
    for (const key of this.occurrences.keys()) if (!keys.has(key)) this.occurrences.delete(key);
    for (const s of answer.standing) {
      const receipt = this.receipts ? standingIdentity(s) : undefined;
      if (receipt && this.occurrences.get(s.key) !== receipt.occurrence) {
        this.queue.remove(s.key);
        this.gone.delete(s.key);
        this.pushed.delete(s.key);
        this.occurrences.set(s.key, receipt.occurrence);
      }
      this.stand(s, byId, receipt);
    }
    for (const m of answer.moments) {
      const topic = m.notice.topic;
      const sender = m.notice.sender;
      if (this.group && sender?.kind === "orchestra" && sender.root && topic !== "orchestra-finished") {
        const held = ["orchestra-paused", "orchestra-held", "orchestra-delivery-failed"].includes(topic);
        const key = JSON.stringify([sender.root, topic, held ? m.occurrence : null]);
        const occurrence = JSON.stringify([m.conversationId, m.occurrence, m.notice.count]);
        void this.group({ key, occurrence, cooldown: held ? 120000 : topic === "orchestra-done" ? 60000 : 3000, count: m.notice.count })
          .then(result => { if (result.granted) this.moment({ ...m, notice: { ...m.notice, count: result.count } }); }).catch(() => {});
      } else this.moment(m);
    }
  }

  /** Re-reads the window's own call (mute, speaker): its session changed, not the core. */
  refreshCall() {
    if (!this.call) return;
    const c = { id: this.call.conversationId } as Conversation;
    this.pushCall(c, this.call.data.title, undefined);
  }

  private stand(s: Standing, byId: Map<string, Conversation>, receipt?: NotificationIdentity) {
    const period = s.kind === "notice" ? s.period : undefined;
    if (this.pushed.has(s.key) && !this.queue.get(s.key) && s.kind !== "call" && this.queue.ending(s.key)) {
      // The person closed it, or it was seen and left: counted for the period of the notice AS IT
      // WAS PUBLISHED, not of this snapshot, which may already be the next one (review T2). One
      // taken by its group (another occurrence of the same thing) or trimmed is pushed again.
      this.gone.set(s.key, this.periods.get(s.key));
      this.pushed.delete(s.key);
      this.queue.forget(s.key);
    }
    if (this.gone.has(s.key)) {
      // Closed in this period: not again while it stands in it.
      if (this.gone.get(s.key) === period) return;
      // Another period: what was closed belonged to the one before.
      this.gone.delete(s.key);
    }
    const known = this.pushed.get(s.key);
    if (known !== undefined && !this.queue.get(s.key)) this.pushed.delete(s.key);
    // Something else holds its id (a moment of the same account: «near the limit» before
    // «reached»): the standing one comes as a new occurrence, so it arrives as itself.
    if (known === undefined && this.queue.get(s.key) && s.kind !== "call") this.queue.remove(s.key);
    const sign = signature(s);
    if (this.pushed.get(s.key) === sign && s.kind !== "call") return;
    this.pushed.set(s.key, sign);
    this.periods.set(s.key, period);
    switch (s.kind) {
      case "ask": {
        const chat = s.chat;
        const activity = askActivity(
            askFromApproval(s.approval, { id: s.approval.conversationId, title: chat?.title ?? t("notch.chatFallback"), provider: chat ? providerLabel(chat.provider) : undefined, orchestra: !!chat?.orchestra }),
            {
              onOpen: () => this.actions.open(s.approval.conversationId),
              onAllow: () => {
                const option = s.approval.options?.find((o) => o.allow && o.scope === "once") ?? s.approval.options?.find((o) => o.allow);
                this.actions.resolve(s.approval.id, true, option?.id);
              },
              onDeny: () => this.actions.resolve(s.approval.id, false),
            },
          );
        this.queue.push({ ...activity, receipt, occurrence: receipt?.occurrence ?? activity.occurrence });
        return;
      }
      case "call":
        this.pushCall(s.conversation, s.conversation.title, s.conversation.voice);
        return;
      case "update":
        this.queue.push({
          ...updateActivity(
            { phase: "available", providerId: s.update.provider, provider: s.update.label, installed: s.update.installed, latest: s.update.latest, via: s.update.via },
            { onSettings: () => this.actions.openProviders() },
          ), receipt, occurrence: receipt?.occurrence,
        });
        return;
      case "later": {
        // «Ricordamelo»: its document takes it away (taken, put off, archived, the chat taken up
        // elsewhere), in every window; no button closes it by itself.
        const id = s.chat.id;
        const again = !this.queue.get(s.key) && this.laterSaid.get(s.key) === s.later.until;
        this.laterSaid.delete(s.key);
        this.laterSaid.set(s.key, s.later.until);
        if (this.laterSaid.size > LATER_SAID_KEPT) this.laterSaid.delete(this.laterSaid.keys().next().value!);
        const activity = laterActivity(
          { conversationId: id, chat: s.chat.title || t("notch.chatFallback"), note: s.later.note, until: s.later.until },
          {
            onOpen: () => {
              this.actions.open(id);
              this.actions.takeLater?.(id);
            },
            onPutOff: () => this.actions.remind?.(id, this.now() + LATER_PUT_OFF),
            onDone: () => this.actions.takeLater?.(id),
          },
        );
        this.queue.push({ ...activity, receipt, occurrence: String(s.later.until), alert: again ? false : activity.alert });
        return;
      }
      case "elsewhere":
        // P1b: a paired Computer's chat waiting for the person: «Apri» brings it in front here (by
        // its qualified key, which the shell takes only from its own list); nothing of it is
        // answered from the island (its permission is decided on its card, by a click).
        this.queue.push(
          noticeActivity({
            topic: "chat-elsewhere",
            id: s.key,
            chat: s.chat.key,
            title: s.chat.title || t("notch.chatFallback"),
            sender: { kind: "connect", computer: s.chat.computer },
            body: t("notch.elsewhere.body", { computer: s.chat.computer }),
            short: t("notch.elsewhere.short"),
            actions: [{ id: "open", label: t("common.open"), tone: "primary", compact: true, key: `elsewhere:${s.chat.key}`, run: () => this.actions.open(s.chat.key) }],
          }),
        );
        return;
      case "notice": {
        const root = s.root ? byId.get(s.root) : undefined;
        this.queue.push(noticeActivity({ ...s.notice, occurrence: s.period, id: s.key, actions: this.noticeActions(s.notice, root, s.account, s.need) }));
        if (root && (s.notice.topic === "orchestra-budget" || s.notice.topic === "orchestra-full")) this.offerMore(s.key, root, s.notice.topic === "orchestra-budget" ? "budget" : "chats");
        return;
      }
    }
  }

  private noticeActions(n: NoticeInput, root?: Conversation, account?: string, need?: string): ActivityAction[] {
    const open = (id: string, compact = false): ActivityAction => ({ id: "open", label: t("common.open"), compact, run: () => this.actions.open(id) });
    switch (n.topic) {
      case "orchestra-budget":
      case "orchestra-full":
        // «Concedi» joins once the tree says how much (offerMore).
        return root ? [{ ...open(root.id, true), tone: "primary" }] : [];
      case "login-expired":
      case "key-invalid":
      case "billing-refused":
        // An account that needs the person: «Apri» opens Settings › Providers at its row, and stands
        // for that account and that need: a press armed on «accesso scaduto» does nothing once the
        // same notice says «pagamento rifiutato».
        if (account) return [{ id: "open", label: t("common.open"), tone: "primary", compact: true, key: `account:${account}:${need ?? ""}`, run: () => this.actions.openProviders(account) }];
        return [{ id: "providers", label: t("notch.providers"), tone: "primary", run: () => this.actions.openProviders() }];
      case "limit-reached":
      case "credits-out":
        return [{ id: "providers", label: t("notch.providers"), tone: "primary", run: () => this.actions.openProviders() }];
      default:
        return n.chat ? [open(n.chat, true)] : [];
    }
  }

  /**
   * Adds «Concedi altri $15» / «Concedi altre 24» once the tree has said the amount its rows
   * offer. The answer belongs to this offer and this occurrence of the notice: one that comes
   * back after a newer offer, or for a notice that left and came again, is dropped.
   */
  private offerMore(key: string, root: Conversation, what: "budget" | "chats") {
    const offer = ++this.offered;
    this.offers.set(key, offer);
    const occurrence = this.queue.get(key)?.seq;
    void this.actions.more(root, what).then((amount) => {
      if (!amount || this.offers.get(key) !== offer || this.queue.get(key)?.seq !== occurrence || occurrence === undefined) return;
      const label =
        what === "budget"
          ? t("notch.orchestra.allowMoreBudget", { amount: Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}` })
          : t("notch.orchestra.allowMoreChats", { count: amount });
      this.queue.update(key, {
        actions: [
          { id: "open", label: t("common.open"), compact: true, run: () => this.actions.open(root.id) },
          // Stands for this amount: a press acts only while the button shows it (Island.tsx `press`).
          { id: "more", label, tone: "primary", key: `${what}:${amount}`, dismisses: true, run: () => this.actions.allowMore(root, what, amount) },
        ],
      });
    });
  }

  private moment(m: Moment) {
    if (!notificationAllowed(m.notice.topic, this.queue.settings, this.now())) return;
    const id = m.conversationId;
    const owner = m.notice.sender?.kind === "orchestra" ? m.notice.sender.root : undefined;
    if (owner) {
      const group = JSON.stringify([owner, m.notice.topic]);
      const old = this.queue.get(group);
      if (old && this.now() - old.createdAt >= 3000) this.queue.remove(group);
      m = { ...m, notice: { ...m.notice, id: group, count: m.notice.count ?? ((this.queue.get(group)?.presentation?.count ?? 0) + 1) } };
    }
    // «Apri» stands for where it goes and for the happening it tells (Moment `occurrence`).
    const actions: ActivityAction[] = id ? [{ id: "open", label: t("common.open"), tone: "primary", compact: true, dismisses: true, key: `open:${id}:${m.occurrence ?? ""}`, run: () => this.actions.open(id) }] : [];
    if (id && ["orchestra-held", "orchestra-paused", "orchestra-delivery-failed"].includes(m.notice.topic)) {
      const resume = m.notice.topic === "orchestra-paused";
      actions.unshift({ id: resume ? "resume" : "deliver", key: m.occurrence, label: resume ? t("notch.orchestra.resume") : t("notch.orchestra.deliverNow"), compact: true, run: () => this.actions.deliver?.(id, resume, m.occurrence) });
    }
    const receipt = this.receipts ? momentIdentity(m) : undefined;
    this.queue.push({ ...noticeActivity({ ...m.notice, occurrence: receipt?.occurrence ?? (owner ? undefined : m.occurrence), actions }), receipt });
  }

  private pushCall(c: Conversation, title: string, phase: Conversation["voice"]) {
    // A call to another chat, or a new call after one ended: a new occurrence, so nothing armed
    // for the call before carries over (review R2/R2b).
    if ((!this.call || this.call.conversationId !== c.id) && this.queue.get("call")) this.queue.remove("call");
    const own = this.actions.ownCall?.(c.id) ?? null;
    const previous = this.call?.conversationId === c.id ? this.call.data : undefined;
    const data: CallData = {
      phase: phase ? (VOICE_PHASE[phase] ?? "live") : (previous?.phase ?? "live"),
      title,
      muted: false,
      speaker: true,
      talker: "none",
      startedAt: previous?.startedAt ?? null,
      ...own?.data,
    };
    if (data.phase === "live" && !data.startedAt) data.startedAt = this.now();
    const handlers: CallHandlers = own?.handlers ?? {};
    handlers.onOpen ??= () => this.actions.open(c.id);
    handlers.onEnd ??= () => this.actions.stopVoice(c.id);
    this.call = { conversationId: c.id, data };
    const activity = callActivity("call", data, handlers, previous);
    // A call of another window: its mute and speaker live there, not here.
    if (!own) activity.actions = activity.actions?.filter((a) => a.id !== "mute" && a.id !== "speaker");
    // Each action names the call it acts on: a press for a call no longer shown does nothing.
    activity.actions = activity.actions?.map((a) => ({ ...a, key: callKey(c.id) }));
    this.queue.push(activity);
  }

  private endCall() {
    const last = this.call;
    this.call = null;
    if (!last || !this.queue.settings.enabled) return this.queue.remove("call");
    const data: CallData = { ...last.data, phase: "ended", endedAt: this.now() };
    const ended = callActivity("call", data, {}, last.data);
    ended.actions = ended.actions?.map((a) => ({ ...a, key: callKey(last.conversationId) }));
    this.queue.push(ended);
  }
}

/** The reminders said in a window that are remembered (the oldest forgotten past it). */
const LATER_SAID_KEPT = 200;

/** What a call's actions stand for: the chat whose voice session they act on. */
const callKey = (conversationId: string) => `call:${conversationId}`;

/** What a standing item was pushed with: pushed again only when it changes. */
function signature(s: Standing) {
  const loc = getLocale();
  switch (s.kind) {
    case "ask":
      return `${loc}\u0000${s.approval.id}\u0000${s.approval.title}\u0000${s.approval.detail}\u0000${s.approval.resource ?? ""}\u0000${s.chat?.title ?? ""}`;
    case "call":
      return `${loc}\u0000${s.conversation.voice}\u0000${s.conversation.title}`;
    case "update":
      return `${loc}\u0000${s.update.installed}\u0000${s.update.latest}`;
    case "notice":
      return `${loc}\u0000${s.notice.topic}\u0000${s.notice.title}\u0000${s.notice.body ?? ""}\u0000${s.notice.count ?? 1}\u0000${s.notice.badge ?? ""}`;
    case "elsewhere":
      return `${loc}\u0000${s.chat.key}\u0000${s.chat.title}\u0000${s.chat.computer}`;
    case "later":
      return `${loc}\u0000${s.later.until}\u0000${s.chat.title}\u0000${s.later.note ?? ""}`;
  }
}

export function standingIdentity(s: Standing): NotificationIdentity | undefined {
  if (s.kind === "later") return { key: s.key, occurrence: String(s.later.until) };
  if (s.kind === "ask") return { key: `ask:${s.approval.conversationId}:${s.approval.id}`, occurrence: s.approval.id };
  if (s.kind === "update") return { key: JSON.stringify(["provider", s.update.provider, s.update.latest]), occurrence: s.update.latest };
}

export function momentIdentity(m: Moment): NotificationIdentity | undefined {
  if (m.occurrence && ["chat-failed", "chat-finished", "orchestra-finished"].includes(m.notice.topic))
    return { key: m.notice.topic + ":" + m.conversationId, occurrence: m.occurrence };
}
