import type { AccountNeed, AccountNeeds, Approval, Conversation, Later, TurnFailure, UsageSnapshot } from "@cadrega/contracts";
import { modelSwapWords } from "@cadrega/contracts";
import { intlLocale, t, tPlural } from "../i18n";
import type { NoticeInput } from "../island/kinds/notice";
import { failureWord } from "../orchestraWords";
import { adapterLabel, adapterOf } from "../providers";

/**
 * What the window's island holds, worked out from what the window already
 * knows (docs/notch.md): the core's pushes as the client keeps them (every
 * conversation, every approval, the usage), the network, the link to the core,
 * the provider versions, and which chat is in front. Pure: the same snapshot in
 * gives the same answer out, and nothing here detects anything twice — each
 * event has one source, read where it already arrives.
 *
 * Two kinds of answer:
 * - `standing`: what is true now and stays while it is (a permission waiting, a
 *   call, the network down, a limit reached, a budget used up). The binder adds
 *   what is new and removes what is gone.
 * - `moments`: what just happened (a chat failed, a started chat finished, a
 *   fork is ready, the network is back). Pushed once.
 *
 * The chat in front speaks for itself (its approval card, its red notice, its
 * Orchestra rows): what concerns it is left out.
 */
export interface NotchInput {
  now: number;
  orchestraFinished?: "end" | "each";
  /** The conversation in front ("" for none). */
  front: string;
  conversations: readonly Conversation[];
  approvals: readonly Approval[];
  usage: UsageSnapshot | null;
  /** The Mac's network, as the page sees it. */
  online: boolean;
  /** The live link to the core. */
  linked: boolean;
  /** Providers whose command has a newer version (core `provider.versions`). */
  updates?: readonly ProviderUpdate[];
  /** Each account that needs the person (the core's `accounts` push, `Client.accountNeeds`). */
  needs?: AccountNeeds;
  /** The accounts' names as Settings › Providers shows them (`Lavoro`), by instance id. */
  accountNames?: Readonly<Record<string, string>>;
  /** P1b: the paired Computers' chats waiting for the person, as the shell says them. */
  elsewhere?: readonly ElsewhereChat[];
  /**
   * «Ricordamelo»: the saved chats whose reminder has come, as the sidebar's document says them
   * (the filter aside), and when the next one comes (null: none to come).
   */
  reminders?: Reminders;
}

/** The reminders that have come, with their chats, and the next to come (docs/sidebar.md «Per dopo»). */
export interface Reminders {
  rows: readonly { chat: Conversation; later: Later }[];
  next: number | null;
}

/**
 * A paired Computer's chat waiting for the person (an approval, a question), as the shell says it
 * (apps/shell/src/notch.rs `notch_elsewhere`): its qualified key, title and Computer's name. Its
 * notice opens it here; nothing of it is answered from the island.
 */
export interface ElsewhereChat {
  key: string;
  title: string;
  computer: string;
}

export interface ProviderUpdate {
  provider: string;
  /** What the person reads: «Codex», «Claude Code». */
  label: string;
  installed: string;
  latest: string;
  via: "cli" | "cadrega" | "self";
}

export type Standing =
  | { key: string; kind: "ask"; approval: Approval; chat: Conversation | undefined }
  | { key: string; kind: "call"; conversation: Conversation }
  /**
   * `period`: the quota period it belongs to (a limit's reset time): a closing holds for it alone.
   * `account`: the account it is about (an instance id): «Apri» opens Settings › Providers there.
   * `need`: what that account needs: the word its «Apri» stands for, and the period a closing holds for.
   */
  | { key: string; kind: "notice"; notice: NoticeInput; root?: string; provider?: string; period?: string; account?: string; need?: AccountNeed }
  | { key: string; kind: "update"; update: ProviderUpdate }
  | { key: string; kind: "elsewhere"; chat: ElsewhereChat }
  /** A saved chat's reminder that has come: it stands until taken or put off. */
  | { key: string; kind: "later"; chat: Conversation; later: Later & { until: number } };

export type Moment =
  /**
   * `conversationId`: where its «Apri» goes. `occurrence`: which happening it tells (a fork's
   * failure by its own id, a swap by its turn): «Apri» stands for both, so a press armed on one
   * happening never acts on the next one pushed under the same id (rule 4, docs/notch.md).
   */
  | { kind: "notice"; notice: NoticeInput; conversationId?: string; occurrence?: string; provider?: string };

export interface NotchAnswer {
  standing: Standing[];
  moments: Moment[];
}

const PROVIDER_LABEL: Record<string, string> = { codex: "Codex", claude: "Claude", grok: "Grok", meta: "Meta", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe" };
export const providerLabel = (p: string) => PROVIDER_LABEL[p] ?? p;

/** The tree a chat belongs to: its root, or itself. */
const treeOf = (c: Conversation) => c.orchestra?.root ?? c.id;

/** «18:40», or «gio 20 nov alle 18:40» on another day. */
export function resetWords(at: number, now: number) {
  const locale = intlLocale();
  const time = new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time;
  return t("notch.resetDateAt", { date: new Date(at).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" }), time });
}

/** What each need is called on the island, and what it means for the account's chats. */
function needWords(need: AccountNeed): { topic: NoticeInput["topic"]; what: string; body: string } {
  switch (need) {
    case "signin":
      return { topic: "login-expired", what: t("notch.need.signinWhat"), body: t("notch.need.signinBody") };
    case "key":
      return { topic: "key-invalid", what: t("notch.need.keyWhat"), body: t("notch.need.keyBody") };
    case "billing":
      return { topic: "billing-refused", what: t("notch.need.billingWhat"), body: t("notch.need.billingBody") };
  }
}

/** The account's name as Settings › Providers shows it, else its provider's. */
export const accountName = (id: string, names?: Readonly<Record<string, string>>) => names?.[id] ?? adapterLabel(adapterOf(id) || id);

/** «Lavoro: accesso scaduto»: one standing notice per account, keyed by its id (two accounts of one provider are two). */
function needNotice(account: string, need: AccountNeed, names?: Readonly<Record<string, string>>): Standing {
  const name = accountName(account, names);
  const w = needWords(need);
  const provider = adapterLabel(adapterOf(account) || account);
  return {
    key: `account:${account}`,
    kind: "notice",
    account,
    need,
    // What the person closed is remembered with its word: a need that turns into another shows again.
    period: need,
    provider: adapterOf(account) || undefined,
    // The provider above the headline only when the account's own name is not already it.
    notice: { sender: { kind: "provider", provider: adapterOf(account) || account, account, accountLabel: name }, topic: w.topic, ...(name !== provider ? { provider } : {}), source: account, title: `${name}: ${w.what}`, short: `${name}: ${w.what}`, body: w.body },
  };
}

/** How long the link to the core may be down before it is said: a quick reconnect is not news. */
export const LINK_GRACE_MS = 2500;

const failedNow = (c: Conversation) => c.state === "failed";
const finishedNow = (c: Conversation) => c.state === "completed";
const busy = (c: Conversation) => c.state === "running" || c.state === "approval" || c.state === "cancelling";

function failureBody(f: TurnFailure | undefined, now: number) {
  if (!f) return undefined;
  const word = failureWord(f, undefined, now);
  return word ? word.charAt(0).toUpperCase() + word.slice(1) + "." : undefined;
}

/**
 * The deriver: holds the previous snapshot, so that a change of state is told
 * once (a chat that turns failed), and a first snapshot after a start tells
 * nothing that merely is (every chat that failed yesterday).
 */
export class NotchDeriver {
  private prev: NotchInput | null = null;

  private linkDownSince: number | null = null;
  private linkSaid = false;
  private netSaid = false;
  private failedTransport = new Map<string, string>();
  /** When the next reminder comes, as the last snapshot said. */
  private reminderNext: number | null = null;

  /**
   * When it next needs to look again by itself, or null: the link's grace, or the next reminder to
   * come (the window's one timer for both; nothing polls).
   */
  wakeAt(): number | null {
    const grace = this.linkDownSince !== null && !this.linkSaid ? this.linkDownSince + LINK_GRACE_MS : null;
    if (grace === null) return this.reminderNext;
    return this.reminderNext === null ? grace : Math.min(grace, this.reminderNext);
  }

  update(input: NotchInput): NotchAnswer {
    const prev = this.prev;
    const { now, front } = input;
    const byId = new Map(input.conversations.map((c) => [c.id, c]));
    const frontTree = byId.get(front) ? treeOf(byId.get(front)!) : front;
    const standing: Standing[] = [];
    const moments: Moment[] = [];

    /* The agent needs you: every approval of a chat not in front. */
    for (const a of input.approvals) {
      if (a.conversationId === front) continue;
      standing.push({ key: `ask:${a.id}`, kind: "ask", approval: a, chat: byId.get(a.conversationId) });
    }

    /* A paired Computer's chat waiting for the person: told by the shell, opened here (P1b). */
    for (const chat of input.elsewhere ?? []) standing.push({ key: `elsewhere:${chat.key}`, kind: "elsewhere", chat });

    /* «Ricordamelo»: every reminder that has come, its chat in front too: the person asked to be
       told, and nothing else says it (docs/notch.md, the one rule's exception). */
    for (const { chat, later } of input.reminders?.rows ?? [])
      if (later.until !== undefined) standing.push({ key: `later:${chat.id}`, kind: "later", chat, later: { ...later, until: later.until } });
    this.reminderNext = input.reminders?.next ?? null;

    /* A call: the chat that has a voice session on. */
    const calling = input.conversations.find((c) => c.voice);
    if (calling) standing.push({ key: "call", kind: "call", conversation: calling });

    /* Orchestra: a tree whose budget or chats are used up, when the tree is not in front. */
    for (const c of input.conversations) {
      if (c.orchestra || c.id === frontTree) continue;
      if (c.orchestraOver)
        standing.push({
          key: `orchestra-budget:${c.id}`,
          kind: "notice",
          root: c.id, period: String(c.orchestraOver.at),
          notice: { topic: "orchestra-budget", count: Math.max(1, input.conversations.filter(child => treeOf(child) === c.id && child.orchestraHeld?.reason === "budget").reduce((n, child) => n + (child.orchestraHeld?.count ?? 0), 0)), chat: c.id, chatName: c.title, title: t("notch.orchestra.budgetTitle"), short: t("notch.orchestra.budgetShort"), body: t("notch.orchestra.budgetBody") },
        });
      if (c.orchestraFull)
        standing.push({
          key: `orchestra-full:${c.id}`,
          kind: "notice",
          root: c.id, period: String(c.orchestraFull.at),
          notice: { topic: "orchestra-full", chat: c.id, chatName: c.title, title: t("notch.orchestra.fullTitle"), short: t("notch.orchestra.fullShort"), body: t("notch.orchestra.fullBody") },
        });
    }

    /* Accounts that need the person: one standing notice each, while the core says it stands. */
    for (const [account, need] of Object.entries(input.needs ?? {})) standing.push(needNotice(account, need, input.accountNames));

    /* The network. */
    if (!input.online) {
      standing.push({ key: "net", kind: "notice", notice: { topic: "net-down", title: t("notch.net.downTitle"), short: t("notch.net.downTitle"), body: t("notch.net.downBody") } });
      this.netSaid = true;
    } else if (this.netSaid) {
      this.netSaid = false;
      moments.push({ kind: "notice", notice: { topic: "net-back", title: t("notch.net.backTitle"), short: t("notch.net.backTitle") } });
    }

    /* The core: said only once it has been down longer than a quick reconnect. */
    if (!input.linked) {
      this.linkDownSince ??= now;
      if (now - this.linkDownSince >= LINK_GRACE_MS) this.linkSaid = true;
      if (this.linkSaid)
        standing.push({ key: "core", kind: "notice", notice: { topic: "core-down", title: t("notch.core.downTitle"), short: t("notch.core.downShort"), body: t("notch.core.downBody") } });
    } else {
      this.linkDownSince = null;
      if (this.linkSaid) {
        this.linkSaid = false;
        moments.push({ kind: "notice", notice: { topic: "core-back", title: t("notch.core.backTitle"), short: t("notch.core.backShort") } });
      }
    }

    /* Updates of the providers' commands. */
    for (const u of input.updates ?? []) standing.push({ key: `update:${u.provider}`, kind: "update", update: u });

    /* Changes since the last snapshot: what failed, finished, was forked. */
    if (prev) {
      const before = new Map(prev.conversations.map((c) => [c.id, c]));
      for (const c of input.conversations) {
        const was = before.get(c.id);
        const inFront = c.id === front || (!!c.orchestra && treeOf(c) === frontTree);
        // A chat entering the list announces nothing: a fork's tab appears while its history is
        // still being copied, and only the outcome of its command says how it went (below).
        if (!was) continue;
        // Another model than asked: once per turn (the turn of the field, `modelSwap`), when the chat is not in front.
        const swap = c.modelSwap;
        if (swap && swap.turnId !== was.modelSwap?.turnId && c.id !== front) {
          const got = swap.gotNames.join(", ");
          moments.push({
            kind: "notice",
            conversationId: c.id,
            occurrence: `turn:${swap.turnId}`,
            notice: {
              topic: "model-swapped",
              chat: c.id,
              chatName: c.title,
              title: t("notch.swap.title", { got }),
              short: t("notch.swap.short", { got, asked: swap.askedName }),
              body: t("notch.swap.body", { words: modelSwapWords(swap), asked: swap.askedName }),
            },
          });
        }
        // A fork's one outcome (`forkOutcome`, made once its whole command ended), said once, by its id,
        // from the record alone: it names the fork and its title, and where «Apri» goes. Nothing waits
        // for the fork's tab to reach this window, and nothing is said when no end can be opened.
        const outcome = c.forkOutcome;
        if (outcome && outcome.id !== was.forkOutcome?.id && outcome.open) {
          if (outcome.ok) {
            // «Fork riuscito», unless the fork itself is in front.
            if (outcome.fork && outcome.fork !== front)
              moments.push({
                kind: "notice",
                conversationId: outcome.open,
                occurrence: `fork-done:${outcome.id}`,
                notice: { topic: "fork-done", chat: outcome.fork, chatName: outcome.forkTitle ?? c.title, title: t("notch.fork.doneTitle"), short: t("notch.fork.doneTitle"), body: t("notch.fork.doneBody") },
              });
          } else if (c.id !== front && outcome.fork !== front)
            // «Fork non riuscito», when neither the chat that asked it nor the fork itself is in front
            // (forks take time and the person moves on): «Apri» goes where the banner or its card is.
            moments.push({
              kind: "notice",
              conversationId: outcome.open,
              occurrence: `fork-failed:${outcome.id}`,
              notice: { topic: "fork-failed", chat: c.id, chatName: c.title, title: t("notch.fork.failedTitle"), short: t("notch.fork.failedTitle"), body: outcome.fork ? t("notch.fork.failedBodyWithTab") : t("notch.fork.failedBody") },
            });
        }
        const work = c.orchestraWork;
        if (input.orchestraFinished !== "each" && c.id !== frontTree && !busy(c) && work?.endedAt !== undefined &&
            was.orchestraWork && (was.orchestraWork.endedAt !== work.endedAt || busy(was))) {
          const minutes = Math.max(1, Math.round((work.endedAt - work.startedAt) / 60000));
          moments.push({ kind: "notice", conversationId: c.id, occurrence: String(work.endedAt), notice: {
            topic: "orchestra-finished", chat: c.id, chatName: c.title, title: t("notch.orchestra.finishedTitle", { chats: work.chats, minutes }),
          } });
        }
        const held = c.orchestraHeld;
        if (!inFront && held && (held.since !== was.orchestraHeld?.since || held.reason !== was.orchestraHeld?.reason || held.count !== was.orchestraHeld?.count) && !["quota", "budget", "quiet"].includes(held.reason)) {
          const topic = held.reason === "paused" ? "orchestra-paused" : held.reason.includes("failed") ? "orchestra-delivery-failed" : "orchestra-held";
          moments.push({
            kind: "notice",
            conversationId: c.id,
            occurrence: String(held.since),
            notice: {
              topic,
              chat: c.id,
              chatName: c.title,
              count: held.count,
              title: topic === "orchestra-delivery-failed" ? t("notch.orchestra.deliveryFailed") : tPlural("notch.orchestra.repliesWaiting", held.count),
            },
          });
        }
        const report = c.orchestra?.report;
        if (!inFront && report?.status === "interrupted" && report.turnId !== was.orchestra?.report?.turnId && (report.reason === "time" || report.reason === "lost"))
          moments.push({ kind: "notice", conversationId: c.id, occurrence: report.turnId, notice: { topic: "orchestra-failed", chat: c.id, chatName: c.title, title: report.reason === "time" ? t("notch.orchestra.timedOut") : t("notch.orchestra.sessionInterrupted") } });
        if (!inFront && c.orchestra?.stalled && c.orchestra.stalled.turnId !== was.orchestra?.stalled?.turnId)
          moments.push({ kind: "notice", conversationId: c.id, occurrence: c.orchestra.stalled.turnId, notice: { topic: "orchestra-stalled", chat: c.id, chatName: c.title, title: t("notch.orchestra.stalled") } });
        const failure = c.resume?.failure;
        if (failedNow(c) && !failedNow(was)) {
          if (failure?.class === "transport" && input.online) {
            this.failedTransport.set(c.provider, c.id);
            const provider = providerLabel(c.provider);
            moments.push({
              kind: "notice",
              provider: c.provider,
              notice: { topic: "provider-down", provider, source: c.provider, title: t("notch.provider.downTitle", { provider }), short: t("notch.provider.downTitle", { provider }), body: t("notch.provider.downBody") },
            });
          }
          if (inFront || failure?.class === "usage_limit") continue;
          // The account's standing notice says it (its need comes with this failure): not twice.
          if (failure?.class === "auth" && failure.need) continue;
          moments.push({
            kind: "notice",
            conversationId: c.id,
            occurrence: c.lastTurnId ?? c.resume?.turnId,
            notice: c.orchestra
              ? { topic: "orchestra-failed", word: t("notch.orchestra.failedWord"), chat: c.id, title: t("notch.orchestra.failedTitle", { title: c.title }), short: t("notch.orchestra.failedShort", { title: c.title }), body: failureBody(failure, now) }
              : { topic: "chat-failed", word: t("notch.chat.stoppedWord"), chat: c.id, title: t("notch.chat.stoppedTitle", { title: c.title }), short: t("notch.chat.stoppedShort", { title: c.title }), body: failureBody(failure, now) },
          });
        } else if (finishedNow(c) && busy(was)) {
          if (this.failedTransport.has(c.provider)) {
            this.failedTransport.delete(c.provider);
            const provider = providerLabel(c.provider);
            moments.push({ kind: "notice", provider: c.provider, notice: { topic: "provider-back", provider, source: c.provider, title: t("notch.provider.backTitle", { provider }), short: t("notch.provider.backShort", { provider }) } });
          }
          // A long-running background turn, or an individual child when requested.
          if (!c.orchestra && !inFront && c.turnStartedAt !== undefined && (c.turnEndedAt ?? now) - c.turnStartedAt >= 30000)
            moments.push({ kind: "notice", conversationId: c.id, occurrence: c.lastTurnId, notice: { topic: "chat-finished", chat: c.id, chatName: c.title, title: t("notch.chat.finishedTitle"), sender: { kind: "provider", provider: c.provider } } });
          if (c.orchestra && !inFront && input.orchestraFinished === "each")
            moments.push({ kind: "notice", conversationId: c.id, occurrence: c.lastTurnId ?? String(c.turnEndedAt ?? c.updatedAt), notice: { topic: "orchestra-done", chat: c.id, title: t("notch.orchestra.doneTitle", { title: c.title }), short: t("notch.orchestra.doneShort", { title: c.title }) } });
        }
      }
    }

    for (const m of moments) {
      const c = byId.get(m.conversationId ?? "");
      if (m.notice.topic.startsWith("orchestra-") && c) m.notice.sender = { kind: "orchestra", root: treeOf(c) };
      else if (c) m.notice.sender ??= { kind: "provider", provider: c.provider };
      if (c) m.notice.chatName ??= c.title;
    }
    this.prev = input;
    return { standing, moments };
  }
}
