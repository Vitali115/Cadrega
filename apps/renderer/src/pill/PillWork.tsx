import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Cell, Client, httpTransport } from "@cadrega/client";
import type { Approval, ChatPresence, Conversation, ExecutionSummary } from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { t, tPlural, useT } from "../i18n";
import { WaitActionsContext, WaitTasks, lineOf, type WaitActions } from "../AgentsStatusRow";
import { RunProgressGlyph } from "../RunProgressGlyph";
import { useNow } from "../AgentsView";
import { ChatMark, isElsewhere, parseNested, useOrchestraTree, moreChats, allowMore, treeFull } from "../orchestraChats";
import { askingChat, treeAsks } from "../orchestraAsks";
import { allowMoreBudget, budgetLabel, budgetReached, headSpent, moreBudget, rootVersion, treeSpend } from "../orchestraSpend";
import { OFFERED, askWord, durationWords, failureWord, tookWords } from "../orchestraWords";
import { Signs } from "../OrchestraRows";
import {
  buildNodes,
  cutsOf,
  figureOf,
  foldWords,
  forYouId,
  forYouOf,
  nodeState,
  notWell,
  openedOf,
  reportsOf,
  rowAlert,
  rowTone,
  rowWord,
  signsOf,
  stateAtWork,
  sumMoney,
  withUnder,
  type Cuts,
  type ForYouItem,
  type OrchestraNode,
} from "../orchestraTree";
import { consentShown, consentShownNow, fullRequest, pillRows, type PillCard } from "./pillModel";
import { ConsentButton } from "./ConsentButton";
import { approvalOfRun, runRests } from "../runRest";

/**
 * What a card of the pill says of a chat at work (docs/voice.md, «Pill»), as the design «D»
 * draws it in the app (docs/orchestra.md, «Finite, a livelli»): the line of the chat's timeline
 * (AgentsStatusRow.tsx's own, each subagent's and terminal's own mark, moving while it works, and
 * each started chat's provider mark with the marks of what it runs), then «Per te», what only the
 * person can unblock, each answered or opened with one press, then the chats its agent started on
 * one line each, the finished folded where they live and, past three, the others at work folded
 * too. Every press brings a chat in front in the app (`onOpen`): the pill has no side panel.
 */

const NO_EXECUTIONS = new Cell<ExecutionSummary[]>([]);

/**
 * A chat followed for its summaries while its card is in sight: a client of its own on a
 * connection of its own, reading none of its timeline (`Client.followLanes`), as a nested lane of
 * the Subagenti tab does. Following marks nothing as read. Gone out of sight, it is let go.
 */
export function useFollower(chatId: string, on: boolean) {
  const [follower, setFollower] = useState<Client | null>(null);
  useEffect(() => {
    if (!on) return;
    const other = new Client(httpTransport());
    let gone = false;
    other
      .followLanes(chatId)
      .then(() => !gone && setFollower(other))
      .catch(() => {});
    return () => {
      gone = true;
      setFollower(null);
      other.dispose();
    };
  }, [chatId, on]);
  return follower;
}

/** The marks of the line lead to the chat they are in: the pill brings it in front. */
function actionsFor(owner: string, onOpen: (id: string) => void): WaitActions {
  return {
    execution: (_client, id) => onOpen(parseNested(id)?.chatId ?? owner),
    chat: (_client, _owner, id) => onOpen(id),
  };
}

export function PillWork({
  client,
  card,
  follow,
  approvals,
  onOpen,
  meta,
}: {
  client: Client;
  card: PillCard;
  /** In sight, at work: its summaries are followed. */
  follow: boolean;
  approvals: Approval[];
  onOpen: (id: string) => void;
  /** Where the card's title puts the work's time and figure. */
  meta: (node: ReactNode) => void;
}) {
  const t = useT();
  const c = card.c;
  const follower = useFollower(c.id, follow);
  const executions = useCell(follower?.executions ?? NO_EXECUTIONS);
  const conversations = useCell(client.conversations);
  const started = useMemo(() => executions.filter((e) => e.chat), [executions]);
  const { tree, chats: read, reload } = useOrchestraTree(client, c.id, started, rootVersion(c));
  const reports = reportsOf(conversations);
  const nodes = buildNodes(started, read, reports);
  const cuts = cutsOf(conversations);
  const items = forYouOf(nodes, treeAsks(conversations, c.id, tree?.asks ?? card.asks), openedOf(conversations));
  const inForYou = new Set(items.map(forYouId));
  const reached = budgetReached(tree, c);
  const [moreOpen, setMoreOpen] = useState(false);
  const rows = pillRows(nodes, { cuts, inForYou, open: moreOpen });
  const { own, chats: lineChats } = lineOf(executions, reports);
  const ownRuns = c.state === "running" || c.state === "cancelling";
  // Its current turn says nothing, or waits for the person: the glyph, the shimmer and its own
  // marks rest. A question of an earlier run (recovered after a restart) rests nothing.
  const rest = runRests(c, approvalOfRun(c, approvals));
  const atWork = nodes.some((n) => stateAtWork(nodeState(n))) || card.atWork > 0;
  // The work's time, from its first minute, a minute at a time and only while it works.
  const now = Math.max(useNow(atWork && !!tree?.work, 30_000), Date.now());
  const figure = treeSpend(tree, headSpent(started.filter((e) => !isElsewhere(e)), tree, true));
  const work = tree?.work;
  const took = work ? (work.endedAt ?? now) - work.startedAt : 0;
  const time = took >= 60_000 ? durationWords(took) : "";
  const metaText = [time, figure.text].filter(Boolean).join(" · ");
  useEffect(() => {
    meta(
      metaText ? (
        <span className="pl-meta" data-warn={figure.warn || undefined} title={figure.text ? t("pill.work.spendTip", { amount: figure.text }) : undefined}>
          {metaText}
        </span>
      ) : null,
    );
  }, [metaText, figure.warn, figure.text, t]);
  const actions = useMemo(() => actionsFor(c.id, onOpen), [c.id, onOpen]);
  const lined = own.length > 0 || lineChats.length > 0;
  return (
    <WaitActionsContext.Provider value={actions}>
      <span className="pl-line" data-own={ownRuns || undefined} data-rest={rest || undefined}>
        {ownRuns && (
          <span className="wait-lead pl-lead">
            <RunProgressGlyph active={!rest} runId={c.runId} startedAt={null} />
          </span>
        )}
        {lined ? (
          <WaitTasks client={client} executions={executions} lead={!ownRuns} rest={rest} />
        ) : (
          <span className={ownRuns ? `pl-shimmer${rest ? " is-resting" : ""}` : "pl-quiet"}>{lineText(card)}</span>
        )}
      </span>
      {(items.length > 0 || reached || !!tree?.full) && (
        <PillForYou client={client} card={card} tree={tree} reached={reached} items={items} conversations={conversations} approvals={approvals} onOpen={onOpen} onMore={reload} />
      )}
      {rows.length > 0 && (
        <div className="pl-tree od-section" data-kind="pill">
          {rows.map((r) =>
            r.kind === "chat" ? (
              <PillRow key={r.node.chat.id} node={r.node} depth={r.depth} cuts={cuts} onOpen={onOpen} />
            ) : r.kind === "more" ? (
              <button key="more" type="button" className="od-fold pl-fold" aria-expanded={false} onClick={() => setMoreOpen(true)}>
                <span className="od-fold-chevron">
                  <Icon name="right" />
                </span>
                <span className="od-fold-label">{moreWords(r.nodes.flatMap(withUnder).length)}</span>
                <span className="od-figure">{sumMoney(r.nodes)}</span>
              </button>
            ) : (
              <DoneFold key={`done:${r.key}`} nodes={r.nodes} depth={r.depth} cuts={cuts} inForYou={inForYou} onOpen={onOpen} />
            ),
          )}
          {moreOpen && (
            <button type="button" className="od-fold pl-fold" aria-expanded onClick={() => setMoreOpen(false)}>
              <span className="od-fold-chevron">
                <Icon name="down" />
              </span>
              <span className="od-fold-label">{t("pill.work.showLess")}</span>
            </button>
          )}
        </div>
      )}
    </WaitActionsContext.Provider>
  );
}

/** «altre 6 al lavoro»: the chats at work folded past the first three. */
export const moreWords = (n: number) => tPlural("pill.work.moreRunning", n);

/** The line's words before the chat's summaries arrive, or when nothing else runs. */
function lineText(card: PillCard) {
  const c = card.c;
  if (c.state === "running" || c.state === "cancelling") return c.voice ? t("pill.status.voiceRunning") : t("pill.status.processing");
  if (card.atWork) return t("pill.work.chatsRunning", { count: card.atWork });
  return t("pill.work.waiting");
}

/** A started chat on one line (D's `compactRowD`): its mark, title, word in its ink, signs, figure. A press brings it in front. */
function PillRow({ node, depth, cuts, onOpen }: { node: OrchestraNode; depth: number; cuts: Cuts; onOpen: (id: string) => void }) {
  const t = useT();
  const chat = node.chat;
  const alert = rowAlert(node);
  const word = alert?.word ?? rowWord(node, cuts);
  const tone = alert?.tone ?? rowTone(node, cuts);
  const bad = tone === "failure" || tone === "faint";
  return (
    <button
      type="button"
      className="od-row od-row1 pl-row"
      data-tone={tone}
      style={{ paddingLeft: depth * 16 }}
      title={[chat.title || t("pill.work.chatFallback"), word, t("pill.work.openInCadrega")].join("\n")}
      onClick={() => onOpen(chat.id)}
    >
      <span className="od-row-body">
        <ChatMark provider={chat.provider ?? node.execution?.provider} size={16} />
        <span className="od-title">{chat.title || t("pill.work.chatFallback")}</span>
        <span className="od-spacer" />
        <span className="od-word">{word}</span>
        {!bad && <Signs {...signsOf(node, cuts)} size={11} />}
        <span className="od-figure">{figureOf(chat)}</span>
      </span>
    </button>
  );
}

/** «N finite», folded where they live: opened, each with how long it took and what it used. */
function DoneFold({ nodes, depth, cuts, inForYou, onOpen }: { nodes: OrchestraNode[]; depth: number; cuts: Cuts; inForYou: ReadonlySet<string>; onOpen: (id: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="od-fold pl-fold" aria-expanded={open} style={{ paddingLeft: depth * 16 }} onClick={() => setOpen(!open)}>
        <span className="od-fold-chevron">
          <Icon name={open ? "down" : "right"} />
        </span>
        <span className="od-fold-label">{foldWords(nodes, cuts, inForYou)}</span>
        <span className="od-figure">{sumMoney(nodes)}</span>
      </button>
      {open &&
        nodes.flatMap(withUnder).map((n) => {
          const chat = n.chat;
          const took = n.startedAt && n.endedAt && n.endedAt > n.startedAt ? tookWords(n.endedAt - n.startedAt) : "";
          const bad = notWell(n, cuts);
          return (
            <button
              key={chat.id}
              type="button"
              className="od-row od-finished pl-row"
              data-tone={bad ? rowTone(n, cuts) : undefined}
              style={{ paddingLeft: depth * 16 + 20 }}
              title={[chat.title || t("pill.work.chatFallback"), bad && nodeState(n) === "failed" && chat.failure ? failureWord(chat.failure, chat.account) : "", t("pill.work.openInCadrega")].filter(Boolean).join("\n")}
              onClick={() => onOpen(chat.id)}
            >
              <ChatMark provider={chat.provider} size={16} />
              <span className="od-title">{chat.title || t("pill.work.chatFallback")}</span>
              {bad && <span className="od-word od-finished-why">{rowWord(n, cuts)}</span>}
              <span className="od-spacer" />
              <span className="od-took">{took}</span>
              <span className="od-figure">{figureOf(chat)}</span>
            </button>
          );
        })}
    </>
  );
}

/**
 * «Per te»: the work's budget used up and a full tree, each with the button that lets the work
 * go on; then each chat that asks, with its answer at hand: a permission is given or refused
 * here, a question is answered in its chat («Rispondi» brings it in front), an account to sign in
 * again opens its chat. Each chat once.
 */
function PillForYou({
  client,
  card,
  tree,
  reached,
  items,
  conversations,
  approvals,
  onOpen,
  onMore,
}: {
  client: Client;
  card: PillCard;
  tree: ReturnType<typeof useOrchestraTree>["tree"];
  reached: boolean;
  items: ForYouItem[];
  conversations: Conversation[];
  approvals: Approval[];
  onOpen: (id: string) => void;
  onMore: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const c = card.c;
  const budget = reached && !(tree && !(tree.budget && tree.budget.limit > 0));
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      onMore();
    }
  };
  const limit = tree?.budget?.limit ?? (c.orchestraBudget ? c.orchestraBudget + (c.orchestraBudgetMore ?? 0) : undefined);
  const more = moreBudget(tree, c);
  return (
    <div className="pl-foryou od-section" data-kind="pill" role="group" aria-label={t("pill.forYou.title")}>
      <div className="od-label">{t("pill.forYou.title")}</div>
      {budget && (
        <div className="od-allow pl-allow" role="status">
          <span className="od-allow-text">{limit ? t("pill.forYou.budgetReachedAmount", { amount: budgetLabel(limit) }) : t("pill.forYou.budgetReached")}</span>
          <button type="button" className="od-pill" disabled={busy} onClick={() => void run(() => allowMoreBudget(client, c.id, more))}>
            {t("pill.forYou.allowMoreBudget", { amount: budgetLabel(more) })}
          </button>
        </div>
      )}
      {tree?.full && (
        <div className="od-allow pl-allow" role="status">
          <span className="od-allow-text">{treeFull(tree)}</span>
          <button type="button" className="od-pill" disabled={busy} onClick={() => void run(() => allowMore(client, c.id, moreChats(tree)))}>
            {t("pill.forYou.allowMoreChats", { count: moreChats(tree) })}
          </button>
        </div>
      )}
      {items.map((item) => (
        <PillAsk key={`${item.kind}:${forYouId(item)}:${item.kind === "ask" ? (item.ask.approval ?? item.ask.at) : ""}`} client={client} item={item} conversations={conversations} approvals={approvals} onOpen={onOpen} />
      ))}
    </div>
  );
}

function PillAsk({
  client,
  item,
  conversations,
  approvals,
  onOpen,
}: {
  client: Client;
  item: ForYouItem;
  conversations: Conversation[];
  approvals: Approval[];
  onOpen: (id: string) => void;
}) {
  const id = forYouId(item);
  const chat: Partial<ChatPresence> = item.node?.chat ?? {};
  const known = item.kind === "ask" ? askingChat(conversations, item.ask) : undefined;
  const title = chat.title || known?.title || t("pill.ask.startedChatFallback");
  const provider = chat.provider ?? known?.provider;
  // A permission is answered here, with the approval's own choices, only when what it asks is
  // shown whole (pillModel.ts `fullRequest`); longer, and a question, in its chat.
  const approval = item.kind === "ask" && item.ask.kind === "permission" ? approvals.find((a) => a.id === item.ask.approval || (!item.ask.approval && a.conversationId === id)) : undefined;
  const request = approval ? fullRequest(approval) : undefined;
  // Shown whole when short enough; allowed or refused here only when also plainly readable.
  const whole = !!request?.whole;
  const inline = !!request?.fits;
  const allow = approval?.options?.find((o) => o.allow && o.scope === "once") ?? approval?.options?.find((o) => o.allow);
  // What the buttons answer: the permission drawn now, by its id, as drawn; «Consenti» arms on its
  // own time on screen (ConsentButton.tsx).
  const drawn = approval?.id ?? "";
  const shownText = inline ? request!.parts.map((part) => part.text).join("\n") : "";
  const place = `ask:${id}`;
  if (inline) consentShown(place, drawn, shownText);
  const resolve = (yes: boolean) => {
    if (!consentShownNow(place, drawn, shownText)) return;
    void client
      .request({ method: "approval.resolve", conversationId: approval?.conversationId ?? "", runId: approval?.runId ?? "", id: drawn, allow: yes, ...(yes && allow ? { optionId: allow.id } : {}) })
      .catch((err) => client.error.set(String(err)));
  };
  const line =
    whole ? (
      approval!.title
    ) : item.kind === "ask" ? (
      <>
        {askWord(item.ask)}
        {item.ask.offered && <span className="od-foryou-extra"> · {OFFERED}</span>}
      </>
    ) : (
      chat.failure ? t("pill.ask.failedWithReason", { reason: failureWord(chat.failure, chat.account) }) : t("pill.ask.failed")
    );
  return (
    // A different permission is a different row: a press begun on one never ends as a click on another.
    <div key={drawn || `${item.kind}:${id}`} className="od-ask pl-ask" data-tone={item.kind === "auth" ? "failure" : "attention"} data-full={whole || undefined}>
      <ChatMark provider={provider} size={16} />
      <span className="od-ask-text">
        <span className="od-ask-l1">
          <span className="od-ask-title">{title}</span>
        </span>
        <span className="od-ask-l2" title={typeof line === "string" ? line : item.kind === "ask" ? (item.ask.question ?? "") : ""}>
          {line}
        </span>
        {whole &&
          request!.parts.map((part, i) => (
            <span key={i} className={part.code ? "pl-ask-code" : "pl-ask-resource"}>
              {part.text}
            </span>
          ))}
      </span>
      <span className="pl-ask-acts">
        {inline ? (
          <>
            <button type="button" className="pl-opt pl-opt-sm" onClick={() => resolve(false)}>
              {t("pill.approval.deny")}
            </button>
            <ConsentButton key={`${drawn}\u0000${shownText}`} id={drawn} text={shownText} className="pl-opt pl-opt-sm is-main" label={allow?.label ?? t("pill.approval.allow")} onConsent={() => resolve(true)} />
          </>
        ) : (
          <button type="button" className="pl-opt pl-opt-sm is-main" title={approval ? (whole ? t("pill.ask.hiddenCharsTip") : t("pill.ask.longRequestTip")) : undefined} onClick={() => onOpen(id)}>
            {approval ? t("common.open") : item.kind === "ask" ? t("pill.ask.reply") : t("common.open")}
          </button>
        )}
      </span>
    </div>
  );
}

/** «Finito · 4 chat in 25 min»: a finished work's words, from what the conversations say. */
export function finishedWords(card: PillCard) {
  const n = card.started.length;
  if (!n) return "";
  const first = Math.min(...card.started.map((s) => s.createdAt ?? s.updatedAt));
  const last = Math.max(...card.started.map((s) => s.turnEndedAt ?? s.updatedAt));
  return last > first ? t("pill.work.finishedIn", { count: n, duration: durationWords(last - first) }) : t("pill.work.finished", { count: n });
}
