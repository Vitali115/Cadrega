import { useLocale } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { ExecutionSummary } from "@cadrega/contracts";
import { useCell } from "./ui";
import { rootOf, treeAsks } from "./orchestraAsks";
import { budgetReached, headSpent, rootVersion, treeSpend } from "./orchestraSpend";
import { isElsewhere, useOrchestraTree } from "./orchestraChats";
import { anyAtWork, buildNodes, copiesOf, cutsOf, flatten, forYouId, forYouOf, headWords, memoriesOf, nodeState, openedOf, reportsOf, rowTone, rowWord } from "./orchestraTree";
import { CardLevel, ForYou, ForYouChats, MemoryFold, OrchestraHead, Rule, TreeBody } from "./OrchestraRows";
import { ActivityDelegations } from "./ActivityDelegations";
import { isDelegationOpen, stopAllWorkOut, type DelegationRowView, type StopAllReport } from "./delegations";
import { drawnOf, useRemoteWindow } from "./remoteWindow";
import { inOtherWindow } from "./inWindow";
import { useOpenSide } from "./orchestraChats";
import { startedRow } from "./activity/data";
import { StartedRows, StartedSection, useAccountPresets } from "./activity/StartedRows";
import type { StartedRow } from "./activity/data";

/** The cards a person opened, by the chat in front, for as long as the app runs. */
const openCards = new Set<string>();

/**
 * Orchestra in the activity panel's card, as the design «D» draws it (15 November 2026):
 * closed by default, one line when nothing waits for the person (the mark, the states counted
 * or «Finito · 4 chat in 25 min», what the work used against its budget, the «⋯» with the budget
 * and «Ferma tutte»); under it, also while closed, «Per te», what waits for the person, each with
 * «Apri». Opened with its chevron, the whole tree, not only its first level, one line per chat in
 * the order they were made: the active in sight, each with its own chats under it, then what
 * ended badly, then «N finite» folded where they live. A score heads its own chats; a fork's
 * memories of the original's chats are one folded line at the end.
 */
export function ActivityChats({
  client,
  chats,
  ownerId,
  delegations = [],
  onDelegationsChange,
  variant = "tree",
  folded = false,
  onToggleFold,
  rests = false,
}: {
  client: Client;
  chats: ExecutionSummary[];
  /** The asking chat's id (needed when only delegated jobs exist and `chats` is empty). */
  ownerId?: string;
  /** Delegated jobs of this asking chat (delivery 4), shown in the same Riepilogo section. */
  delegations?: DelegationRowView[];
  onDelegationsChange?: () => void;
  /** Kept for the callers of an earlier round: what is below is read on the tree's own version now. */
  version?: unknown;
  /**
   * How the section is drawn: «tree», the design «D» (the default: the Subagenti tab's sibling and
   * every caller of an earlier round); «rows», the native card's «Raffinata» (card.rs `orchestra`):
   * a row per started chat in its account's colour, its stop with the pointer, the counts in the
   * title's tooltip. The Riepilogo draws «rows».
   */
  variant?: "tree" | "rows";
  /** «rows»: the section folded (the card keeps it), and its switch. */
  folded?: boolean;
  onToggleFold?: () => void;
  /** «rows»: the chat in front rests (its marks stand still). */
  rests?: boolean;
}) {
  useLocale();
  const owner = ownerId ?? chats[0]?.conversationId ?? "";
  const remoteWindow = useRemoteWindow();
  const drawn = drawnOf(remoteWindow);
  const visitStillCurrent = () => {
    if (!drawn || !remoteWindow.current) return !inOtherWindow();
    const now = remoteWindow.current();
    return !!now && now.owner === drawn.owner && now.exposure === drawn.exposure;
  };
  const [stopAllReport, setStopAllReport] = useState<StopAllReport | null>(null);
  const [open, setOpen] = useState(() => openCards.has(owner));
  const toggle = () => {
    if (open) openCards.delete(owner);
    else openCards.add(owner);
    setOpen(!open);
  };
  // The conversations come with their own push: the tree's first chat keeps its asks and its
  // budget there, and a copy a fork brought along says on its own why it stopped.
  const conversations = useCell(client.conversations);
  const rootId = rootOf(conversations, owner);
  const root = conversations.find((c) => c.id === rootId);
  const { scores, tree, chats: read, reload } = useOrchestraTree(client, owner, chats, rootVersion(root));
  // A report read shows at once: its own conversation says it before the summaries do.
  const nodes = buildNodes(chats, read, reportsOf(conversations));
  const cuts = cutsOf(conversations);
  const first = owner === rootId;
  // Only what the person alone can unblock (an ask, an account to sign in again until they open it); each chat once.
  const items = forYouOf(nodes, treeAsks(conversations, owner, tree?.asks), openedOf(conversations));
  const inForYou = new Set(items.map(forYouId));
  const reached = budgetReached(tree, root);
  const waits = items.length > 0 || reached || !!tree?.full;
  const working = anyAtWork(nodes);
  const openDelegations = delegations.filter((d) => isDelegationOpen(d) && !!d.stopSubject);
  const startedChats = flatten(nodes)
    .map((n) => n.chat)
    .filter((c) => !c.elsewhere && !c.detached);
  const activeStarted = startedChats.filter((c) => !!c.stop);
  // Only delegated jobs (no local Orchestra started chats): render the unified section directly.
  if (!chats.length) {
    if (!delegations.length) return null;
    return (
      <ActivityDelegations
        client={client}
        owner={owner}
        rows={delegations}
        standalone
        onChanged={onDelegationsChange}
      />
    );
  }
  if (variant === "rows") {
    // The native card's rows: every chat of the tree that is still this work's, in its order.
    const rows = flatten(nodes)
      .filter((n) => !n.chat.elsewhere && !n.chat.detached && nodeState(n) !== "detached")
      .map((n) => startedRow(n.chat, n.depth, rowWord(n, cuts), rowTone(n, cuts), nodeState(n), n.execution?.provider));
    const counts = headWords(nodes, cuts, first ? tree?.work : undefined, copiesOf(conversations), inForYou);
    return (
      <div className="activity-group act-orchestra" data-kind="card" data-group="orchestra" data-variant="rows">
        <div className="activity-rule" />
        <StartedSection counts={counts} folded={folded} onToggleFold={() => onToggleFold?.()}>
          <TintedRows client={client} owner={owner} rows={rows} rests={rests} />
        </StartedSection>
        {delegations.length > 0 && !folded && (
          <ActivityDelegations
            client={client}
            owner={owner}
            rows={delegations}
            startedChats={startedChats.map((c) => ({ id: c.id, stop: c.stop }))}
            onChanged={() => {
              reload();
              onDelegationsChange?.();
            }}
          />
        )}
      </div>
    );
  }
  const stopAllFromMenu =
    delegations.length > 0
      ? async () => {
          if (!visitStillCurrent()) return;
          const report = await stopAllWorkOut(client, owner, {
            startedChats: activeStarted.map((c) => ({ id: c.id, stop: c.stop })),
            delegations: openDelegations.map((d) => ({ ...d })),
          });
          setStopAllReport(report);
          reload();
          onDelegationsChange?.();
        }
      : undefined;
  return (
    <div className="activity-group activity-orchestra od-section" data-kind="card" data-group="orchestra">
      <div className="activity-rule" />
      <OrchestraHead
        kind="card"
        client={client}
        owner={owner}
        root={rootId}
        rootConversation={root}
        tree={tree}
        words={headWords(nodes, cuts, first ? tree?.work : undefined, copiesOf(conversations), inForYou)}
        figure={treeSpend(tree, headSpent(chats.filter((e) => !isElsewhere(e)), tree, first))}
        working={working || openDelegations.length > 0}
        open={open}
        onToggle={toggle}
        onChange={reload}
        onStopAll={stopAllFromMenu}
      />
      <ForYou
        kind="card"
        client={client}
        owner={owner}
        root={rootId}
        rootConversation={root}
        tree={tree}
        reached={reached}
        items={items}
        conversations={conversations}
        onMore={reload}
      />
      {open && (
        <>
          {waits && <Rule />}
          <ForYouChats.Provider value={inForYou}>
            <TreeBody
              nodes={nodes}
              scores={scores}
              all={flatten(nodes)}
              level={(list, key) => <CardLevel client={client} owner={owner} nodes={list} depth={0} cuts={cuts} parent={key} />}
            />
          </ForYouChats.Provider>
          <MemoryFold client={client} owner={owner} kind="card" memories={memoriesOf(chats)} />
        </>
      )}
      {stopAllReport && (
        <div
          className="activity-delegation-notice"
          role="status"
          data-stop-all-report=""
        >
          {stopAllReport.summary}
        </div>
      )}
      {delegations.length > 0 && (
        <ActivityDelegations
          client={client}
          owner={owner}
          rows={delegations}
          startedChats={startedChats.map((c) => ({ id: c.id, stop: c.stop }))}
          onChanged={() => {
            reload();
            onDelegationsChange?.();
          }}
        />
      )}
    </div>
  );
}

/** The native card's rows, each mark in its account's colour, each opening its chat beside this one. */
function TintedRows({ client, owner, rows, rests }: { client: Client; owner: string; rows: StartedRow[]; rests: boolean }) {
  const presetOf = useAccountPresets(client);
  const openSide = useOpenSide(client);
  return <StartedRows client={client} rows={rows} presetOf={presetOf} rests={rests} onOpen={(id, title, front) => openSide(owner, id, title, front)} />;
}
