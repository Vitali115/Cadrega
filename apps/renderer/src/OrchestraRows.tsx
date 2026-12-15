import { t, useT } from "./i18n";
import { inOtherWindow } from "./inWindow";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { ChatPresence, Conversation, ExecutionSummary, OrchestraScore, OrchestraTreeState } from "@cadrega/contracts";
import { executionName, formatElapsed, isBackgroundProcess } from "../../../packages/client/src/work-log";
import { ExecutionMark } from "./AgentAvatar";
import { CxMenu, type CxItem } from "./CxMenu";
import { Icon, useCell } from "./ui";
import { OrchestraMark, ORCHESTRA_PATHS } from "./OrchestraMark";
import { TabParked } from "./tabParked";
import { orchestraSettingsStore } from "./settings/orchestraSettingsStore";
import {
  ChatMark,
  ChatMenu,
  allowMore,
  moreChats,
  nestedId,
  LIST_MOVED,
  stopChat,
  stopSaid,
  stopStartedChat,
  treeFull,
  treeUse,
  useChatExecutions,
  useOpenSide,
  useRoleOrModel,
  type StopSaid,
} from "./orchestraChats";
import { askingChat } from "./orchestraAsks";
import { allowMoreBudget, budgetItems, budgetLabel, moreBudget, ownBudget, setTreeBudget } from "./orchestraSpend";
import { MEMORY_WORD, OFFERED, askWord, counted, failureWord, stalledWord, taskWord, tookWords } from "./orchestraWords";
import {
  byScore,
  figureOf,
  foldWords,
  nodeState,
  notWell,
  presenceState,
  rowAlert,
  rowTone,
  rowWord,
  scoreDone,
  signsOf,
  splitLevel,
  stateAtWork,
  sumMoney,
  tokensOf,
  withUnder,
  type Cuts,
  type ForYouItem,
  type OrchestraNode,
} from "./orchestraTree";
import "./orchestra-d.css";

/**
 * The pieces of Orchestra's section that the activity panel's card and the Subagenti tab share,
 * as the design «D» draws them (.test-data/design-orchestra/designs.mjs, `placeD`): the heading,
 * «Per te», the tree level by level with the finished folded where they live, a score, a fork's
 * memories. `kind` says which place: the card draws a chat on one line (`compactRowD`), the tab
 * on two with what it runs under it (`rowD2`, `branchD`).
 */

export type Place = "card" | "tab";

/**
 * The chats «Per te» holds now: each chat once, so the tree does not draw them again while they
 * are there (the rule of 15 November 2026); their own chats stay in the tree, in their place.
 */
export const ForYouChats = createContext<ReadonlySet<string>>(new Set());

/** The folds a person opened, by place and chat in front, for as long as the app runs. */
const opened = new Set<string>();
function useFold(key: string, initial = false) {
  const [open, setOpen] = useState(() => opened.has(key) || initial);
  const toggle = () => {
    if (open) opened.delete(key);
    else opened.add(key);
    setOpen(!open);
  };
  return [open, toggle] as const;
}

// ── Glyphs ─────────────────────────────────────────────────────────────────────────────

/** A subagent, small: the creature the app draws each one's face from. */
export function AgentGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg className="od-glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="9.5" cy="12" r="1.5" fill="currentColor" />
      <circle cx="14.5" cy="12" r="1.5" fill="currentColor" />
    </svg>
  );
}
/** A process left in the background, small: a terminal. */
export function ProcessGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg className="od-glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="M7.5 10l2.5 2-2.5 2M12.5 15h4" />
    </svg>
  );
}
/** Orchestra's mark at rest, small: a chat's own chats. Drawn still: no beat at this size. */
export function ChatsGlyph({ size = 11 }: { size?: number }) {
  return (
    <svg className="od-glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d={ORCHESTRA_PATHS.squircle} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
function GaugeGlyph() {
  return (
    <svg className="od-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 17a8 8 0 1 1 15 0" />
      <path d="M12 13l3.5-3.5" />
    </svg>
  );
}
function ListGlyph() {
  return (
    <svg className="od-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r=".6" />
      <circle cx="4.5" cy="12" r=".6" />
      <circle cx="4.5" cy="18" r=".6" />
    </svg>
  );
}

/**
 * The live work a chat runs itself, as signs with their counts: subagents, processes, its own
 * chats at work. Separate signs because they are different things; nothing where a count is zero.
 */
export function Signs({ agents, jobs, chats, size = 12 }: { agents: number; jobs: number; chats: number; size?: number }) {
  const t = useT();
  if (!agents && !jobs && !chats) return null;
  return (
    <span className="od-signs">
      {agents > 0 && (
        <span className="od-sign" title={counted(agents, t("chat.orchestraRows.activeSubagent"), t("chat.orchestraRows.activeSubagents"))}>
          <AgentGlyph size={size} />
          {agents}
        </span>
      )}
      {jobs > 0 && (
        <span className="od-sign" title={counted(jobs, t("chat.orchestraRows.openProcess"), t("chat.orchestraRows.openProcesses"))}>
          <ProcessGlyph size={size} />
          {jobs}
        </span>
      )}
      {chats > 0 && (
        <span className="od-sign" title={counted(chats, t("chat.orchestraRows.activeChildChat"), t("chat.orchestraRows.activeChildChats"))}>
          <ChatsGlyph size={size - 1} />
          {chats}
        </span>
      )}
    </span>
  );
}

// ── The heading ────────────────────────────────────────────────────────────────────────

/**
 * Orchestra's heading: its mark (beating while a chat under it works), «Orchestra», the states
 * counted (the first to give way), what the work used against its budget (amber from three
 * quarters; a press opens the budget), and a «⋯» in sight with «Budget di questo lavoro» and
 * «Ferma tutte». In the card, a chevron says whether the tree under it is open.
 */
export function OrchestraHead({
  kind,
  client,
  owner,
  root,
  rootConversation,
  tree,
  words,
  figure,
  working,
  open,
  onToggle,
  onChange,
  onStopAll,
}: {
  kind: Place;
  client: Client;
  /** The chat in front: «Ferma tutte» stops every chat it started. */
  owner: string;
  /** The tree's first chat: its budget is kept there. */
  root: string;
  rootConversation: Conversation | undefined;
  tree: OrchestraTreeState | undefined;
  words: string;
  figure: { text: string; warn: boolean };
  working: boolean;
  /** The card only: whether the tree under the heading is open, and its press. */
  open?: boolean;
  onToggle?: () => void;
  /** The tree to read again after a choice. */
  onChange: () => void;
  /** Delivery 4: unified «Ferma tutte» when delegated jobs are also shown. */
  onStopAll?: () => Promise<void> | void;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ anchor: HTMLElement; budget: boolean } | null>(null);
  const use = treeUse(tree);
  const counts = [words, use].filter(Boolean).join(" · ");
  const title = (
    <>
      <OrchestraMark size={kind === "tab" ? 16 : 15} working={working} className="od-head-mark" />
      <span className="od-head-name">Orchestra</span>
      <span className="od-head-counts" title={counts || undefined}>
        {counts}
      </span>
    </>
  );
  return (
    <div className="od-head" data-kind={kind} data-working={working || undefined}>
      {onToggle ? (
        <button type="button" className="od-head-title" data-section-head="" aria-expanded={!!open} onClick={onToggle}>
          {title}
        </button>
      ) : (
        <span className="od-head-title">{title}</span>
      )}
      {figure.text && (
        <button
          type="button"
          className="od-head-figure"
          data-warn={figure.warn || undefined}
          aria-label={t("chat.orchestraRows.budgetForThisJob", { text: figure.text })}
          aria-haspopup="menu"
          onClick={(event) => setMenu(menu ? null : { anchor: event.currentTarget, budget: true })}
        >
          {figure.text}
        </button>
      )}
      {onToggle && (
        <button type="button" className="od-head-chevron" aria-label={open ? t("chat.orchestraRows.hideChats") : t("chat.orchestraRows.showChats")} onClick={onToggle}>
          <Icon name={open ? "down" : "right"} />
        </button>
      )}
      {/* Its budget and its stop are that Computer's in another Computer's page inside this
          Mac's window (inWindow.ts): no menu. */}
      {!inOtherWindow() && <button
        type="button"
        className="od-head-more"
        aria-label={t("chat.orchestraRows.orchestraActions")}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => setMenu(menu ? null : { anchor: event.currentTarget, budget: false })}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="5" cy="12" r="1.9" fill="currentColor" />
          <circle cx="12" cy="12" r="1.9" fill="currentColor" />
          <circle cx="19" cy="12" r="1.9" fill="currentColor" />
        </svg>
      </button>}
      {menu && (
        <HeadMenu
          client={client}
          owner={owner}
          root={root}
          rootConversation={rootConversation}
          tree={tree}
          working={working}
          anchor={menu.anchor}
          budgetOnly={menu.budget}
          onClose={() => setMenu(null)}
          onChange={onChange}
          onStopAll={onStopAll}
        />
      )}
    </div>
  );
}

/**
 * The heading's menu: «Budget di questo lavoro ›» with its sizes (the figure opens them
 * directly), and «Ferma tutte». The setting is read again as it opens: Settings may be another
 * page of the shell.
 */
function HeadMenu({
  client,
  owner,
  root,
  rootConversation,
  tree,
  working,
  anchor,
  budgetOnly,
  onClose,
  onChange,
  onStopAll,
}: {
  client: Client;
  owner: string;
  root: string;
  rootConversation: Conversation | undefined;
  tree: OrchestraTreeState | undefined;
  working: boolean;
  anchor: HTMLElement;
  budgetOnly: boolean;
  onClose: () => void;
  onChange: () => void;
  onStopAll?: () => Promise<void> | void;
}) {
  const t = useT();
  const store = orchestraSettingsStore(client);
  const settings = useCell(store.state);
  useEffect(() => void store.refresh(), [store]);
  const sizes = budgetItems({
    setting: settings.budget,
    own: ownBudget(rootConversation, tree),
    choose: (budget) => void setTreeBudget(client, root, budget).then(onChange),
  });
  // Another Computer's page inside this Mac's window: nothing of its budget or its stop here.
  const items: CxItem[] = inOtherWindow()
    ? []
    : budgetOnly
    ? sizes
    : [
        { key: "budget", label: t("chat.shared.budgetForThisJob"), submenu: sizes.filter((i) => i.kind !== "heading") },
        { kind: "separator", key: "sep" },
        { key: "stop-all", label: t("chat.shared.stopAll"), icon: "stop", disabled: !working, onSelect: () => void (onStopAll ? onStopAll() : stopChat(client, owner)) },
      ];
  return <CxMenu anchor={anchor} label="Orchestra" align="end" width={budgetOnly ? 300 : 260} onClose={onClose} items={items} />;
}

// ── «Per te» ───────────────────────────────────────────────────────────────────────────

/**
 * What only the person can unblock, on top and in sight also while the card is closed: a spent
 * budget or a full tree with the button that lets the work go on, then the chats that ask and
 * those whose account needs them to sign in again, each with «Apri». A chat that failed for any
 * other reason, stands still or went past its budget is its starter's to decide: it is on its own
 * row in the tree, in its ink.
 */
export function ForYou({
  kind,
  client,
  owner,
  root,
  rootConversation,
  tree,
  reached,
  items,
  conversations,
  onMore,
}: {
  kind: Place;
  client: Client;
  owner: string;
  root: string;
  rootConversation: Conversation | undefined;
  tree: OrchestraTreeState | undefined;
  /** The budget is spent: the core says it on the tree or on its first chat. */
  reached: boolean;
  items: ForYouItem[];
  conversations: Conversation[];
  onMore: () => void;
}) {
  const t = useT();
  const openSide = useOpenSide(client);
  const now = Date.now();
  const budget = reached && !(tree && !(tree.budget && tree.budget.limit > 0));
  const full = !!tree?.full;
  if (!budget && !full && !items.length) return null;
  return (
    <div className="od-foryou" data-kind={kind} role="group" aria-label={t("chat.orchestraRows.forYou")}>
      <div className="od-label">{t("chat.orchestraRows.forYou")}</div>
      {budget && <BudgetRow client={client} root={root} rootConversation={rootConversation} tree={tree} onMore={onMore} />}
      {full && tree && <FullRow client={client} owner={owner} tree={tree} onMore={onMore} />}
      {items.map((item) => {
        const chat: Partial<ChatPresence> = item.node?.chat ?? {};
        const id = item.kind === "ask" ? item.ask.chat : item.node.chat.id;
        const known = item.kind === "ask" && !item.node ? askingChat(conversations, item.ask) : undefined;
        const title = chat.title || known?.title || t("chat.shared.startedChat");
        const provider = chat.provider ?? known?.provider;
        let line: ReactNode;
        let tone: "attention" | "failure" = "attention";
        if (item.kind === "ask") {
          line = (
            <>
              <span className="od-foryou-what">{askWord(item.ask)}</span>
              {item.ask.offered && <span className="od-foryou-extra"> · {OFFERED}</span>}
            </>
          );
        } else {
          // An account that needs the person: «Non riuscita · l'account ha bisogno di te».
          tone = "failure";
          line = t("chat.orchestraRows.failed", { value: chat.failure ? ` · ${failureWord(chat.failure, chat.account, now)}` : "" });
        }
        return (
          <button
            key={`${item.kind}:${id}:${item.kind === "ask" ? (item.ask.approval ?? item.ask.at) : ""}`}
            type="button"
            className="od-ask"
            data-tone={tone}
            data-ask-id={id}
            // A chat that asks is drawn here, and only here (TabNode): for the window scenes' look
            // (apps/desktop/check-t1-page.ts) it is that chat's row, its «Apri» this button.
            data-row-id={id}
            data-row-nature="chat"
            data-row-state={item.node ? nodeState(item.node) : "approval"}
            title={t("chat.orchestraRows.openOnTheRight", { title })}
            onClick={(event) => openSide(owner, id, title, event.metaKey)}
          >
            <ChatMark provider={provider} size={kind === "tab" ? 18 : 16} />
            <span className="od-ask-text">
              <span className="od-ask-l1">
                <span className="od-ask-title">{title}</span>
                <span className="od-ask-open">{t("chat.shared.open")}</span>
              </span>
              <span className="od-ask-l2">{line}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** «Il budget di $15 è finito.» with «Concedi altri $15», which lets the work go on. */
function BudgetRow({
  client,
  root,
  rootConversation,
  tree,
  onMore,
}: {
  client: Client;
  root: string;
  rootConversation: Conversation | undefined;
  tree: OrchestraTreeState | undefined;
  onMore: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const own = rootConversation?.orchestraBudget;
  const limit = tree?.budget?.limit ?? (own ? own + (rootConversation?.orchestraBudgetMore ?? 0) : undefined);
  const more = moreBudget(tree, rootConversation);
  // Another Computer's page inside this Mac's window: its budget is that Computer's to raise.
  if (inOtherWindow()) return null;
  return (
    <div className="od-allow orchestra-budget-over" role="status">
      <GaugeGlyph />
      <span className="od-allow-text">{limit ? t("chat.orchestraRows.theBudgetHasRunOut", { budgetLabel: budgetLabel(limit) }) : t("chat.orchestraRows.theBudgetForThisJobHasRun")}</span>
      <button
        type="button"
        className="od-pill"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await allowMoreBudget(client, root, more);
          setBusy(false);
          onMore();
        }}
      >
        {t("chat.orchestraRows.allowAnother")} {budgetLabel(more)}
      </button>
    </div>
  );
}

/** «L'albero è arrivato a 24 chat.» with «Concedi altre 24». */
function FullRow({ client, owner, tree, onMore }: { client: Client; owner: string; tree: OrchestraTreeState; onMore: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const more = moreChats(tree);
  return (
    <div className="od-allow orchestra-full" role="status">
      <GaugeGlyph />
      <span className="od-allow-text">{treeFull(tree)}</span>
      <button
        type="button"
        className="od-pill"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await allowMore(client, owner, more);
          setBusy(false);
          onMore();
        }}
      >
        {t("chat.orchestraRows.allowAnotherLabel")} {more}
      </button>
    </div>
  );
}

export const Rule = () => <div className="od-rule" aria-hidden="true" />;

// ── A chat's row ───────────────────────────────────────────────────────────────────────

/** Its stop (while it works) and its «⋯», with the pointer, over the figure. */
function RowActions({ client, owner, chat, working }: { client: Client; owner: string; chat: ChatPresence; working: boolean }) {
  const t = useT();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [stopping, setStopping] = useState(false);
  // What the stop of this one job came to, said on its row until the row changes.
  const [said, setSaid] = useState<StopSaid>(null);
  useEffect(() => setSaid(null), [chat.stop?.kind, chat.stop?.parent]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 8000);
    return () => clearTimeout(timer);
  }, [said]);
  const box = useRef<HTMLSpanElement>(null);
  // A press on the stop refused because the list changed under it (surfaces/arming.ts): said here.
  useEffect(() => onArmRefused(box.current, () => setSaid(stopSaid("moved", LIST_MOVED))), []);
  const title = chat.title || "Chat";
  // The subject as this row was drawn: the stop names it, whatever the row shows by the time it lands.
  const subject = chat.stop;
  return (
    <span ref={box} className="od-actions" data-open={menu || said ? "" : undefined}>
      {said && (
        <span className="od-said" role="status" data-row-said={said.key}>
          {said.words}
        </span>
      )}
      {working && subject && (
        <button
          type="button"
          className="od-action"
          data-row-stop=""
          {...armControl}
          aria-label={t("chat.shared.stopWithValue", { title })}
          title={t("chat.orchestraRows.stopChatAndEverythingItStarted")}
          disabled={stopping}
          onClick={async () => {
            setStopping(true);
            setSaid(await stopStartedChat(client, { id: chat.id, stop: subject }));
            setStopping(false);
          }}
        >
          <Icon name="stop" />
        </button>
      )}
      <button
        type="button"
        className="od-action"
        aria-label={t("chat.shared.actionsFor", { title })}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={() => setMenu(menu ? null : box.current)}
      >
        <Icon name="more" />
      </button>
      {menu && <ChatMenu client={client} chat={chat} owner={owner} anchor={menu} onClose={() => setMenu(null)} />}
    </span>
  );
}

/**
 * What the window scenes' look reads of a started chat's row (apps/desktop/check-t1-page.ts): its
 * id, that it is a chat, its state, and whether it is at work. Never its title.
 */
const rowMarks = (node: OrchestraNode) => {
  const state = nodeState(node);
  return {
    "data-row-id": node.chat.id,
    "data-row-nature": "chat",
    "data-row-state": state,
    ...(stateAtWork(state) ? { "data-row-at-work": "" } : {}),
  };
};
/** A job's row as the anchor of its stop (surfaces/arming.ts): the chat as drawn, with its stop subject. */
const jobAnchor = (node: OrchestraNode) => armAnchor(`job:${node.chat.id}:${JSON.stringify(node.chat.stop ?? null)}`);

/**
 * A press opens it at the right of the chat in front; with ⌘ it comes in front (this Mac's chats).
 * `openSide` is the row's own (`useOpenSide`), bound to what the row was drawn with.
 */
type OpenSide = ReturnType<typeof useOpenSide>;
const press = (openSide: OpenSide, owner: string, chat: ChatPresence) => (event: MouseEvent) =>
  openSide(owner, chat.id, chat.title || "Chat", event.metaKey);

/** How long it worked, or has been at it, in the row's tip: the rows have no clock of their own. */
function tipOf(n: OrchestraNode, word: string) {
  const title = n.chat.title || "Chat";
  const start = n.startedAt ?? undefined;
  const span = start ? formatElapsed((n.endedAt ?? Date.now()) - start) : "";
  // Why it failed, which the card's one line has no room for.
  const why = nodeState(n) === "failed" && n.chat.failure ? failureWord(n.chat.failure, n.chat.account) : "";
  return [title, [word, why, span].filter(Boolean).join(" · "), t("chat.orchestraRows.openOnTheRightLabel")].filter(Boolean).join("\n");
}

/**
 * A chat on one line, as the card draws its tree (`compactRowD`): the provider's mark, the title
 * (it keeps nine letters), its role (the first to give way), its word in its ink, the signs of
 * what it runs, and what its branch used at the right.
 */
export function CompactRow({ client, owner, node, indent, cuts }: { client: Client; owner: string; node: OrchestraNode; indent: number; cuts: Cuts }) {
  const openSide = useOpenSide(client);
  const chat = node.chat;
  // Standing still or past its budget is said on the row, in amber: it is the starter's to decide, not in «Per te».
  const alert = rowAlert(node);
  const word = alert?.word ?? rowWord(node, cuts);
  const tone = alert?.tone ?? rowTone(node, cuts);
  const bad = tone === "failure" || tone === "faint";
  const signs = signsOf(node, cuts);
  const role = useRoleOrModel(client, chat);
  return (
    <div className="od-row od-row1" data-tone={tone} style={{ paddingLeft: indent }} {...rowMarks(node)} {...jobAnchor(node)}>
      <button type="button" className="od-row-body" data-row-open="" title={tipOf(node, word)} onClick={press(openSide, owner, chat)}>
        <ChatMark provider={chat.provider ?? node.execution?.provider} size={16} />
        <span className="od-title">{chat.title || "Chat"}</span>
        {role && <span className="od-role">{role}</span>}
        <span className="od-spacer" />
        <span className="od-word">{word}</span>
        {!bad && <Signs {...signs} />}
        <span className="od-figure">{figureOf(chat)}</span>
      </button>
      {nodeState(node) !== "detached" && <RowActions client={client} owner={owner} chat={chat} working={stateAtWork(nodeState(node))} />}
    </div>
  );
}

/**
 * A chat on two lines, as the tab draws it (`rowD2`): above, the title, its role and the figure;
 * below, its word, what it does while it works, the signs in their inks (why it failed, standing
 * still, past its budget), its notes, the signs of what it runs, the tokens.
 */
export function TwoLineRow({ client, owner, node, cuts }: { client: Client; owner: string; node: OrchestraNode; cuts: Cuts }) {
  const t = useT();
  const openSide = useOpenSide(client);
  const chat = node.chat;
  const state = nodeState(node);
  const now = Date.now();
  const word = rowWord(node, cuts);
  const tone = rowTone(node, cuts);
  const bad = tone === "failure" || tone === "faint";
  const doing = state === "running" && !chat.lingers ? (chat.doing ?? node.execution?.lastActivity) : undefined;
  const signs: Array<[string, "attention" | "failure"]> = [];
  if (state === "failed" && chat.failure) signs.push([failureWord(chat.failure, chat.account, now), "failure"]);
  if (chat.stalled !== undefined && stateAtWork(state)) signs.push([stalledWord(now - chat.stalled), "attention"]);
  if (chat.overBudget && chat.budget) signs.push([t("chat.orchestraRows.overTheBudget", { budgetLabel: budgetLabel(chat.budget) }), "attention"]);
  const role = useRoleOrModel(client, chat);
  return (
    <div className="od-row od-row2" data-tone={tone} {...rowMarks(node)} {...jobAnchor(node)}>
      <button type="button" className="od-row-body" data-row-open="" title={tipOf(node, word)} onClick={press(openSide, owner, chat)}>
        <ChatMark provider={chat.provider ?? node.execution?.provider} size={18} />
        <span className="od-lines">
          <span className="od-l1">
            <span className="od-title">{chat.title || "Chat"}</span>
            {role && <span className="od-role">{role}</span>}
            <span className="od-spacer" />
            <span className="od-figure">{figureOf(chat)}</span>
          </span>
          <span className="od-l2">
            <span className="od-word">{word}</span>
            {doing && <span className="od-doing"> · {doing}</span>}
            {signs.map(([text, ink]) => (
              <span key={text} className="od-mark-word" data-tone={ink}>
                {" "}
                · {text}
              </span>
            ))}
            {!!chat.notes && <span className="od-quiet"> · {counted(chat.notes, t("chat.orchestraRows.note"), t("chat.shared.notes"))}</span>}
            <span className="od-spacer" />
            {!bad && <Signs {...signsOf(node, cuts)} />}
            <span className="od-figure od-tokens">{tokensOf(chat)}</span>
          </span>
        </span>
      </button>
      {state !== "detached" && <RowActions client={client} owner={owner} chat={chat} working={stateAtWork(state)} />}
    </div>
  );
}

/** A folded line: its chevron, its words, and what what it holds used. */
function FoldLine({
  label,
  money,
  open,
  onToggle,
  indent = 0,
  finished,
}: {
  label: string;
  money?: string;
  open: boolean;
  onToggle: () => void;
  indent?: number;
  /** «N finite»: how many it says, for the window scenes' look (`data-finished-count`). */
  finished?: number;
}) {
  return (
    <button type="button" className="od-fold" aria-expanded={open} style={{ paddingLeft: indent }} onClick={onToggle} data-finished-count={finished}>
      <span className="od-fold-chevron">
        <Icon name={open ? "down" : "right"} />
      </span>
      <span className="od-fold-label">{label}</span>
      {money && <span className="od-figure">{money}</span>}
    </button>
  );
}

/**
 * A finished chat, opened from «N finite»: its title, how long it took and what it cost. One that
 * did not end well keeps its red word and why («Non riuscita · limite d'uso…»).
 */
export function FinishedRow({ client, owner, node, indent, cuts }: { client: Client; owner: string; node: OrchestraNode; indent: number; cuts: Cuts }) {
  const t = useT();
  const openSide = useOpenSide(client);
  const chat = node.chat;
  const under = withUnder(node).length - 1;
  const took = node.startedAt && node.endedAt && node.endedAt > node.startedAt ? tookWords(node.endedAt - node.startedAt) : "";
  const bad = notWell(node, cuts);
  const why = bad ? [rowWord(node, cuts), nodeState(node) === "failed" && chat.failure ? failureWord(chat.failure, chat.account) : ""].filter(Boolean).join(" · ") : "";
  return (
    <button
      type="button"
      className="od-row od-finished"
      data-tone={bad ? rowTone(node, cuts) : undefined}
      {...rowMarks(node)}
      data-row-finished=""
      data-row-open=""
      style={{ paddingLeft: indent }}
      title={[chat.title || "Chat", why, t("chat.orchestraRows.openOnTheRightLabel")].filter(Boolean).join("\n")}
      onClick={press(openSide, owner, chat)}
    >
      <ChatMark provider={chat.provider ?? node.execution?.provider} size={16} />
      <span className="od-title">
        {chat.title || "Chat"}
        {under > 0 && <span className="od-quiet"> · {under === 1 ? t("chat.orchestraRows.with1ChildChat") : t("chat.orchestraRows.withChildChats", { under })}</span>}
      </span>
      {why && <span className="od-word od-finished-why">{why}</span>}
      <span className="od-spacer" />
      <span className="od-took">{took}</span>
      <span className="od-figure">{figureOf(chat)}</span>
    </button>
  );
}

/** «N finite», folded at the level where they live («5 finite · 1 non riuscita»): what they used together, and opened, each. */
function FinishedFold({ client, owner, done, foldKey, indent, cuts }: { client: Client; owner: string; done: OrchestraNode[]; foldKey: string; indent: number; cuts: Cuts }) {
  const [open, toggle] = useFold(foldKey);
  // A chat in «Per te» (an account to sign in again, read and settled) is drawn there only.
  const inForYou = useContext(ForYouChats);
  const shown = done.filter((n) => !inForYou.has(n.chat.id));
  if (!shown.length) return null;
  return (
    <>
      <FoldLine label={foldWords(shown, cuts, inForYou)} money={sumMoney(shown)} open={open} onToggle={toggle} indent={indent} finished={shown.length} />
      {open && shown.map((n) => <FinishedRow key={n.chat.id} client={client} owner={owner} node={n} indent={indent + 20} cuts={cuts} />)}
    </>
  );
}

// ── The card's tree ────────────────────────────────────────────────────────────────────

/** A level of the card's tree: the active, each with the level under it, then the ended badly, then «N finite». */
export function CardLevel({ client, owner, nodes, depth, cuts, parent }: { client: Client; owner: string; nodes: OrchestraNode[]; depth: number; cuts: Cuts; parent: string }) {
  const { active, bad, done } = splitLevel(nodes, cuts);
  const indent = depth * 16;
  return (
    <>
      {active.map((n) => (
        <CardBranch key={n.chat.id} client={client} owner={owner} node={n} depth={depth} cuts={cuts} />
      ))}
      {bad.map((n) => (
        <CardBranch key={n.chat.id} client={client} owner={owner} node={n} depth={depth} cuts={cuts} />
      ))}
      <FinishedFold client={client} owner={owner} done={done} foldKey={`${owner}:card:done:${parent}`} indent={indent} cuts={cuts} />
    </>
  );
}
function CardBranch({ client, owner, node, depth, cuts }: { client: Client; owner: string; node: OrchestraNode; depth: number; cuts: Cuts }) {
  // In «Per te» now: its row is there, its own chats stay here, where it would be.
  const shown = !useContext(ForYouChats).has(node.chat.id);
  return (
    <>
      {shown && <CompactRow client={client} owner={owner} node={node} indent={depth * 16} cuts={cuts} />}
      {node.children.length > 0 && <CardLevel client={client} owner={owner} nodes={node.children} depth={shown ? depth + 1 : depth} cuts={cuts} parent={node.chat.id} />}
    </>
  );
}

// ── The tab's tree ─────────────────────────────────────────────────────────────────────

/**
 * A level of the tab's tree: each active chat on two lines with what it runs under it (its
 * subagents and processes at work, the ended ones folded, its own chats), then the ended badly,
 * then «N finite».
 */
export function TabLevel({
  client,
  owner,
  nodes,
  cuts,
  parent,
  onOpen,
}: {
  client: Client;
  owner: string;
  nodes: OrchestraNode[];
  cuts: Cuts;
  parent: string;
  onOpen: (id: string, name?: string) => void;
}) {
  const { active, bad, done } = splitLevel(nodes, cuts);
  return (
    <>
      {active.map((n) => (
        <TabNode key={n.chat.id} client={client} owner={owner} node={n} cuts={cuts} onOpen={onOpen} />
      ))}
      {bad.map((n) => (
        <TabNode key={n.chat.id} client={client} owner={owner} node={n} cuts={cuts} onOpen={onOpen} />
      ))}
      <FinishedFold client={client} owner={owner} done={done} foldKey={`${owner}:tab:done:${parent}`} indent={0} cuts={cuts} />
    </>
  );
}

/** What says a chat's own list may have changed: its state and how much it runs. */
const listVersion = (n: OrchestraNode) =>
  `${nodeState(n)}|${n.chat.agents ?? 0}|${n.chat.agentsTotal ?? 0}|${n.chat.jobs ?? 0}|${n.chat.jobsTotal ?? 0}|${n.chat.chats ?? 0}`;

function TabNode({ client, owner, node, cuts, onOpen }: { client: Client; owner: string; node: OrchestraNode; cuts: Cuts; onOpen: (id: string, name?: string) => void }) {
  // In «Per te» now: its row is there; its own chats stay here, in its place.
  if (useContext(ForYouChats).has(node.chat.id))
    return node.children.length > 0 ? <TabLevel client={client} owner={owner} nodes={node.children} cuts={cuts} parent={node.chat.id} onOpen={onOpen} /> : null;
  return <TabChat client={client} owner={owner} node={node} cuts={cuts} onOpen={onOpen} />;
}

function TabChat({ client, owner, node, cuts, onOpen }: { client: Client; owner: string; node: OrchestraNode; cuts: Cuts; onOpen: (id: string, name?: string) => void }) {
  const chat = node.chat;
  const parked = useContext(TabParked);
  // Its own list (its subagents and processes, and the chats it started with their presences):
  // read when it shows, and again only when its presence says it changed.
  const list = useChatExecutions(client, chat.id, !parked, listVersion(node));
  const own = (list ?? []).filter((e) => !e.chat);
  const live = own.filter((e) => e.status === "running" || e.status === "waiting");
  const ended = own.filter((e) => !live.includes(e));
  // The chats under it: the tree read says them; before it, its own list does.
  const children = node.children.length
    ? node.children
    : (list ?? [])
        .filter((e) => e.chat && !e.chat.elsewhere)
        .sort((a, b) => a.startSeq - b.startSeq)
        .map((e) => ({ chat: e.chat!, startedAt: e.startedAt, endedAt: e.endedAt, depth: node.depth + 1, children: [] }));
  const endedCount = list ? ended.length : Math.max(0, (chat.agentsTotal ?? 0) - (chat.agents ?? 0)) + Math.max(0, (chat.jobsTotal ?? 0) - (chat.jobs ?? 0));
  const hasBranch = live.length > 0 || endedCount > 0 || children.length > 0;
  return (
    <>
      <TwoLineRow client={client} owner={owner} node={node} cuts={cuts} />
      {hasBranch && (
        <div className="od-branch">
          {live.map((e) => (
            <SubRow key={e.id} execution={e} onOpen={() => onOpen(nestedId(chat.id, e.id), executionName(e))} />
          ))}
          {endedCount > 0 && <EndedFold chatId={chat.id} owner={owner} ended={ended} count={endedCount} onOpen={onOpen} />}
          {children.length > 0 && <TabLevel client={client} owner={owner} nodes={children} cuts={cuts} parent={chat.id} onOpen={onOpen} />}
        </div>
      )}
    </>
  );
}

/** «3 subagenti terminati · 1 processo terminato», folded with the chat they belong to. */
function EndedFold({ chatId, owner, ended, count, onOpen }: { chatId: string; owner: string; ended: ExecutionSummary[]; count: number; onOpen: (id: string, name?: string) => void }) {
  const t = useT();
  const [open, toggle] = useFold(`${owner}:tab:ended:${chatId}`);
  const agents = ended.filter((e) => !isBackgroundProcess(e)).length;
  const processes = ended.length - agents;
  const label = ended.length
    ? [agents ? counted(agents, t("chat.orchestraRows.finishedSubagent"), t("chat.orchestraRows.finishedSubagents")) : "", processes ? counted(processes, t("chat.orchestraRows.finishedProcess"), t("chat.orchestraRows.finishedProcesses")) : ""]
        .filter(Boolean)
        .join(" · ")
    : t("chat.orchestraRows.finished", { count });
  return (
    <>
      <FoldLine label={label} open={open} onToggle={toggle} />
      {open && ended.map((e) => <SubRow key={e.id} execution={e} onOpen={() => onOpen(nestedId(chatId, e.id), executionName(e))} />)}
    </>
  );
}

/** A subagent's or a process's word, at the end of its line. */
function subWord(e: ExecutionSummary) {
  const process = isBackgroundProcess(e);
  switch (e.status) {
    case "running":
      return process ? t("chat.shared.runningLabelAlt") : t("chat.shared.runningLabel");
    case "waiting":
      return t("chat.shared.waitingLabel");
    case "completed":
      return process ? t("chat.orchestraRows.finishedLabel") : t("chat.shared.completed");
    case "failed":
      return t("chat.orchestraRows.failedLabel");
    case "stopped":
      return t("chat.orchestraRows.stopped");
    default:
      return "";
  }
}

/** A subagent or a process of a started chat, on one line: its mark, its name, what it does, its word. A press opens its lane. */
function SubRow({ execution: e, onOpen }: { execution: ExecutionSummary; onOpen: () => void }) {
  const t = useT();
  const process = isBackgroundProcess(e);
  const live = e.status === "running" || e.status === "waiting";
  const doing = live ? (process ? (e.command ?? e.name) : (e.lastProgress ?? e.lastActivity)) : undefined;
  return (
    <button
      type="button"
      className="od-sub"
      data-live={live || undefined}
      data-status={e.status}
      data-row-id={nestedId(e.conversationId, e.id)}
      data-row-nature={process ? "process" : "subagent"}
      data-row-state={e.status}
      data-row-open=""
      title={t("chat.orchestraRows.openInSubagents", { executionName: executionName(e) })}
      onClick={onOpen}
    >
      <ExecutionMark execution={e} size={16} />
      <span className="od-sub-name">{process ? t("chat.shared.backgroundProcess") : executionName(e)}</span>
      {doing && <span className="od-sub-doing">{doing}</span>}
      <span className="od-spacer" />
      <span className="od-sub-word">{subWord(e)}</span>
    </button>
  );
}

// ── A score, and a fork's memories ─────────────────────────────────────────────────────

/** A score: its title and how far it has got, its chats as a level of the tree, its tasks not started, then a rule. */
export function ScoreBlock({ score, all, children }: { score: OrchestraScore; all: OrchestraNode[]; children: ReactNode }) {
  const t = useT();
  return (
    <>
      <div className="od-score" title={score.title}>
        <ListGlyph />
        <span className="od-score-title">{score.title}</span>
        <span className="od-figure">{score.endedAt ? t("chat.orchestraRows.finishedWithValue", { scoreDone: scoreDone(score, all) }) : scoreDone(score, all)}</span>
      </div>
      {children}
      {score.tasks
        .filter((t) => t.state !== "started")
        .map((task) => (
          <div key={task.id} className="od-task" data-state={task.state}>
            <span className="od-task-ring" aria-hidden="true" />
            <span className="od-task-title">{task.title}</span>
            <span className="od-task-why">{taskWord(score, task)}</span>
          </div>
        ))}
      <Rule />
    </>
  );
}

/** «N ricordi della chat originale», folded: a fork's memories of the chats that stayed there, each opening that chat. */
export function MemoryFold({ client, owner, kind, memories }: { client: Client; owner: string; kind: Place; memories: ExecutionSummary[] }) {
  const t = useT();
  const [open, toggle] = useFold(`${owner}:${kind}:memories`);
  const openSide = useOpenSide(client);
  if (!memories.length) return null;
  return (
    <>
      <FoldLine label={counted(memories.length, t("chat.orchestraRows.memoryFromTheOriginalChat"), t("chat.orchestraRows.memoriesFromTheOriginalChat"))} open={open} onToggle={toggle} />
      {open &&
        memories.map((e) => {
          const chat = e.chat!;
          const title = chat.title || e.name || "Chat";
          return (
            <button
              key={e.id}
              type="button"
              className="od-row od-memory"
              title={t("chat.orchestraRows.inTheOriginalChatOpenOnThe", { title })}
              onClick={() => openSide(owner, chat.elsewhere!, title)}
            >
              <ChatMark provider={chat.provider ?? e.provider} size={16} />
              <span className="od-title">{title}</span>
              <span className="od-spacer" />
              <span className="od-word">{MEMORY_WORD[presenceState(chat, e.status)]}</span>
            </button>
          );
        })}
    </>
  );
}

/** The scores' chats as their own levels, then the rest of the first level. */
export function TreeBody({
  nodes,
  scores,
  level,
  all,
}: {
  nodes: OrchestraNode[];
  scores: OrchestraScore[];
  level: (nodes: OrchestraNode[], key: string) => ReactNode;
  all: OrchestraNode[];
}) {
  const { groups, rest } = byScore(nodes, scores);
  return (
    <>
      {groups.map(({ score, nodes: list }) => (
        <ScoreBlock key={score.id} score={score} all={all}>
          {level(list, `score:${score.id}`)}
        </ScoreBlock>
      ))}
      {level(rest, "root")}
    </>
  );
}
