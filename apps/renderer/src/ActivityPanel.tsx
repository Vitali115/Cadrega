import { useT } from "./i18n";
import { inOtherWindow } from "./inWindow";
import { ChatRoutines } from "./bots/routines/ChatRoutines";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Client } from "@cadrega/client";
import type { ChatPullRequest, Conversation, EnvironmentResource, GitSummary } from "@cadrega/contracts";
import { basename, Icon, useCell, useConversationsWhere } from "./ui";
import { appsOff } from "./settings/appsStore";
import { workspaceStore } from "./workspaceState";
import { useAskPanel } from "./remoteWindow";
import { prefetchEnvironment, useEnvironment } from "./environment";
import { runRests } from "./runRest";
import { ActivityChats } from "./ActivityChats";
import { useDelegations } from "./delegations";
import { ActivityDelegations } from "./ActivityDelegations";
import { isBackgroundProcess } from "../../../packages/client/src/work-log";
import { Popover } from "./Popover";
import { useActivityMotion } from "./activityMotion";
import { PullRequestGlyph, useChatPullRequests, useLookAtPullRequests, viewPullRequest } from "./pullRequests";
import { PullRequestMenu } from "./PullRequestMenu";
import { openServerHere, openServerThere, serversOf, type ServerRow } from "./ServersSection";
import { useFooterData } from "./footerData";
import { TabParked } from "./tabParked";
import { PlanSection, planView } from "./PlanSection";
import { usePlanPlacement } from "./planPlacement";
import { useOpenSide } from "./orchestraChats";
import { isNoProject } from "./projectless";
import { useChatMedia } from "./media/chatMedia";
import { openImage } from "./media/viewer";
import { useWidgetFreshness, useWidgetPages } from "./widgets/widgetData";
import { openWidget } from "./widgets/openWidget";
import { agentsOf, artifactsOf, forkOf, isFolded, picturesOf, prState, processesOf, workOf } from "./activity/data";
import { allHidden, DEFAULT_PREFS, isDefaultPrefs, layoutCell, moveBy, SECTION_TITLES, setLayout, toggleSection, useRiepilogoLayout, visibleSections, type SectionKey, type SectionPrefs } from "./activity/prefs";
import { useSectionDrag } from "./activity/drag";
import { useAppSections } from "./activity/useApps";
import { SectionBlock, SectionTitle } from "./activity/Section";
import { BranchMenu, BranchRow, NoGitRow } from "./activity/BranchRow";
import { AgentsBlock, AppsBlock, ArtifactsBlock, attachmentURLOf, ForkRow, ProcessBlock, ServerBlock, WorkBlock } from "./activity/sections";
import { CheckGlyph, CustomizeGlyph, MoreGlyph } from "./activity/glyphs";
import "./activity-panel.css";

// Whether a chat's summary is pinned, and its switch (activityWindow.ts): this window's own for a
// chat of another Computer, the core's workspace for this Mac's.
export { toggleActivityPanel, useActivityOpen } from "./activityWindow";
import { toggleActivityPanel, useActivityOpen } from "./activityWindow";

/** The switch in the chat header: Codex's environment glyph (two rings, two lines). */
export function ActivityToggle({ client, conversationId }: { client: Client; conversationId: string }) {
  const t = useT();
  const open = useActivityOpen(client, conversationId);
  return (
    <button
      type="button"
      className="icon-button activity-toggle"
      data-tip={t("activity.activityPanel.togglePinnedSummary")}
      aria-label={t("activity.activityPanel.togglePinnedSummary")}
      aria-pressed={open}
      onClick={() => toggleActivityPanel(client, conversationId)}
    >
      <Icon name="environmentList" />
    </button>
  );
}

/**
 * The activity panel over the chat's top right corner: the project with its
 * branch and uncommitted lines, the chat's pull requests, the conversation's
 * background processes and its subagents. Docked when the pane has room (the chat moves to the centre of what
 * is left), floating otherwise. Its motion is in activityMotion.ts.
 */
export function ActivityPanel({
  client,
  conversation,
}: {
  client: Client;
  conversation: Conversation;
}) {
  const open = useActivityOpen(client, conversation.id);
  const slot = useRef<HTMLDivElement>(null),
    card = useRef<HTMLElement>(null);
  // Its motion (activityMotion.ts): mounted already open, it lands open, without its entrance.
  const { shown, ready } = useActivityMotion(slot, card, open);
  // What the card shows first, read ahead while it is closed: the first opening of a chat's
  // card waited for these (up to 350 ms) before it came in. Once a chat, a moment after it
  // is laid out, so a swipe through it costs nothing.
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => {
      void prefetchEnvironment(client, conversation.id);
      if (conversation.cwd) void prefetchGitSummary(client, conversation.cwd);
    }, 800);
    return () => clearTimeout(timer);
  }, [client, conversation.id, conversation.cwd, open]);
  return (
    <div className="activity-clip">
      <div className="activity-slot" ref={slot}>
        {shown && (
          <ActivityCard
            key="card"
            client={client}
            conversation={conversation}
            cardRef={card}
            onReady={ready}
          />
        )}
      </div>
    </div>
  );
}

export function ActivityCard({
  client,
  conversation,
  cardRef,
  onReady,
}: {
  client: Client;
  conversation: Conversation;
  cardRef: RefObject<HTMLElement | null>;
  onReady: () => void;
}) {
  const t = useT();
  // Another Computer's page inside this Mac's window (inWindow.ts): the card reads only; its
  // terminals, processes, branch and its own place are that Computer's to change, and its layout is
  // not this window's (no workspace store is made for it: contract T1).
  const other = inOtherWindow();
  const store = other ? null : workspaceStore(client);
  // There, the Subagenti open in this window's panel, through its shell, as drawn.
  const ask = useAskPanel();
  const environment = useEnvironment(client, conversation.id);
  const git = useGitSummary(client, conversation.cwd, conversation.state),
    branch = git.value;
  const executions = useCell(useFooterData(client).executions);
  // The chats its «Obiettivo» and fork rows read (data.ts `workOf`, `forkOf`): those it started, its
  // source and its forks. The card draws again when one of them changes, not at every chat's.
  const related = useConversationsWhere(
    client,
    (c) => c.orchestra?.parent === conversation.id || c.forkOf === conversation.id || c.id === conversation.forkOf || c.id === conversation.forkRoot,
  );
  const parked = useContext(TabParked);
  const { rows: delegations, refresh: refreshDelegations } = useDelegations(client, conversation.id, parked);
  const independent = delegations.filter((row) => !row.orchestraKey);
  const planned = delegations.length - independent.length;
  const pullRequests = useChatPullRequests(client, conversation.id);
  const off = useCell(appsOff);
  const pullRequestsOn = !off.has("pull-requests");
  useLookAtPullRequests(client, pullRequestsOn ? conversation.id : undefined);
  const placement = usePlanPlacement(client);
  const media = useChatMedia(client, off.has("media") ? undefined : conversation.id);
  const fresh = useWidgetFreshness(client);
  const widgets = useWidgetPages(client, { conversationId: conversation.id }, fresh);
  const appSections = useAppSections(client, conversation.id);
  const openSide = useOpenSide(client);
  // The person's layout, the same for every chat (activity/prefs.ts), and what the eye chose here:
  // the sections folded, every process shown, the branch menu.
  const prefs = useRiepilogoLayout();
  const [toggled, setToggled] = useState<ReadonlySet<SectionKey>>(new Set());
  const [allProcesses, setAllProcesses] = useState(false);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [sectionsMenu, setSectionsMenu] = useState<HTMLElement | null>(null);
  const [branchOpen, setBranchOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const fold = (section: SectionKey) =>
    setToggled((now) => {
      const next = new Set(now);
      if (!next.delete(section)) next.add(section);
      return next;
    });
  // A branch menu belongs to the folder it was opened on.
  useEffect(() => setBranchOpen(false), [conversation.cwd]);

  // As in Codex, a pull request of the branch the folder is on sits under that branch; the others
  // (older branches, other worktrees) have their section.
  const onBranch = (c: ChatPullRequest) => !!branch && (c.branch || c.pullRequest.headBranch) === branch.branch;
  const branchPrs = pullRequestsOn ? pullRequests.filter(onBranch) : [],
    otherPrs = pullRequestsOn ? pullRequests.filter((c) => !onBranch(c)) : [];

  // What each section shows, derived once per change of what it is made of (activity/data.ts).
  const processes = useMemo(() => processesOf(environment.resources), [environment.resources]);
  const servers = useMemo(() => serversOf(environment.resources), [environment.resources]);
  const own = useMemo(() => executions.filter((e) => e.conversationId === conversation.id), [executions, conversation.id]);
  const agents = useMemo(() => agentsOf(own.filter((e) => !e.chat && !isBackgroundProcess(e))), [own]);
  // Whole chats its agent started (Orchestra): rows of their own.
  const chats = useMemo(() => own.filter((e) => !!e.chat), [own]);
  const work = useMemo(() => workOf(conversation, related), [t, conversation, related]);
  const fork = useMemo(() => forkOf(conversation, related), [t, conversation, related]);
  const pictures = useMemo(() => picturesOf(media), [media]);
  const artifacts = useMemo(() => artifactsOf(pictures, widgets.entries), [pictures, widgets.entries]);
  const routines = !other && (conversation.routines ?? []).some((r) => !r.deletedAt);
  const plan = placement === "panel" ? planView(conversation) : null;
  const noProject = !conversation.cwd || isNoProject(conversation.cwd);

  const present: Record<SectionKey, boolean> = {
    work: !!work,
    plan: !!plan,
    orchestra: chats.length > 0 || delegations.length > 0,
    agents: !!agents,
    pullRequests: otherPrs.length > 0,
    servers: servers.length > 0,
    processes: processes.length > 0,
    routines,
    artifacts: !!artifacts,
    apps: appSections.length > 0,
  };
  const shown = visibleSections(prefs).filter((s) => present[s]);
  const { drag, begin } = useSectionDrag(cardRef, shown, prefs, setLayout);
  const move = (section: SectionKey, delta: -1 | 1) => setLayout(moveBy(layoutCell().get(), section, shown, delta));

  const openTerminal = (resource: EnvironmentResource) => {
    if (resource.terminalId && store) {
      store.selectTerminal(conversation.id, resource.terminalId);
      store.showTool("terminal");
    }
  };
  const stop = async (resource: Pick<EnvironmentResource, "id">) => {
    setStopping((s) => new Set(s).add(resource.id));
    try {
      await client.request({
        method: "environment.stop",
        conversationId: conversation.id,
        id: resource.id,
      });
    } catch (error) {
      client.error.set(String(error));
      setStopping((s) => {
        const next = new Set(s);
        next.delete(resource.id);
        return next;
      });
    }
    environment.refresh();
  };
  const openServer = async (row: ServerRow, port: number) => {
    if (!other) return openServerHere(client, conversation.id, port);
    const words = await openServerThere(client, ask, { conversationId: conversation.id, resourceId: row.resourceId, port });
    setSaid((s) => ({ ...s, [row.resourceId]: words ?? "" }));
  };
  const newTerminal = async () => {
    setMenu(null);
    try {
      const terminal = await client.request<EnvironmentResource>({
        method: "terminal.open",
        conversationId: conversation.id,
      });
      store?.selectTerminal(conversation.id, terminal.id);
      store?.showTool("terminal");
    } catch (error) {
      client.error.set(String(error));
    }
  };
  const openChatBeside = other ? undefined : (id: string, title: string, front: boolean) => openSide(conversation.id, id, title, front);
  const ready = environment.loaded && git.loaded;
  useLayoutEffect(() => {
    if (ready) onReady();
  }, [ready]);

  const section = (key: SectionKey): ReactNode => {
    switch (key) {
      case "work":
        return work && <WorkBlock work={work} folded={isFolded(toggled.has("work"), work.finished)} onToggleFold={() => fold("work")} onOpenChat={openChatBeside} />;
      case "plan":
        return <PlanSection client={client} conversation={conversation} />;
      case "orchestra":
        return (
          <>
            {chats.length > 0 && (
              <ActivityChats
                client={client}
                ownerId={conversation.id}
                chats={chats}
                variant="rows"
                folded={toggled.has("orchestra")}
                onToggleFold={() => fold("orchestra")}
                rests={runRests(conversation)}
              />
            )}
            {planned > 0 && (
              <button type="button" className="activity-head" disabled={!store && !ask}
                onClick={() => store ? store.showExecution(null, undefined, conversation.id) : void ask?.({ op: "agents", executionId: null })}>
                <span className="activity-head-label">{t("chat.shared.orchestraOtherComputers")}</span>
                <span className="activity-count">{planned}</span>
              </button>
            )}
            {independent.length > 0 && (
              <details key={conversation.id} className="activity-assignments">
                <summary className="activity-head">
                  <span className="activity-head-label">{t("chat.shared.delegatedJobs")}</span>
                  <span className="activity-count">{independent.length}</span>
                  <Icon name="right" />
                </summary>
                <ActivityDelegations client={client} owner={conversation.id} rows={independent} onChanged={refreshDelegations} />
              </details>
            )}
          </>
        );
      case "agents":
        return (
          agents && (
            <AgentsBlock
              agents={agents}
              rests={runRests(conversation)}
              disabled={!store && !ask}
              onOpen={() => (store ? store.showExecution(null) : void ask?.({ op: "agents", executionId: null }))}
            />
          )
        );
      case "pullRequests":
        return (
          <div className="activity-group" data-group="pull-requests">
            <div className="activity-rule" />
            <SectionTitle label="Pull request" folded={toggled.has("pullRequests")} onToggle={() => fold("pullRequests")} />
            {!toggled.has("pullRequests") && otherPrs.map((c) => <PullRequestRow key={c.pullRequest.url} client={client} conversationId={conversation.id} item={c} />)}
          </div>
        );
      case "servers":
        return <ServerBlock servers={servers} said={said} stopping={stopping} readOnly={other} onOpen={(row, port) => void openServer(row, port)} onStop={(id) => void stop({ id })} />;
      case "processes":
        return (
          <ProcessBlock
            processes={processes}
            folded={toggled.has("processes")}
            onToggleFold={() => fold("processes")}
            all={allProcesses}
            onToggleAll={() => setAllProcesses(!allProcesses)}
            stopping={stopping}
            readOnly={other}
            onOpen={openTerminal}
            onStop={(r) => void stop(r)}
          />
        );
      case "routines":
        return <ChatRoutines client={client} conversation={conversation} />;
      case "artifacts":
        return (
          artifacts && (
            <ArtifactsBlock
              view={artifacts}
              attachmentURL={attachmentURLOf(client)}
              folded={toggled.has("artifacts")}
              onToggleFold={() => fold("artifacts")}
              readOnly={other}
              onGallery={() => store?.showTool(artifacts.tool)}
              onPicture={(_, index, from) => openImage({ conversationId: conversation.id, images: pictures.map((x) => ({ ...x, media: x })), index, from: from.querySelector("img") })}
              onWidget={(index) => {
                const entry = widgets.entries[index];
                if (entry)
                  openWidget({
                    conversationId: conversation.id,
                    itemId: entry.itemId,
                    list: { conversationId: conversation.id },
                    entries: widgets.entries,
                    ...(widgets.next !== undefined ? { next: widgets.next } : {}),
                    ...(widgets.done ? { done: widgets.done } : {}),
                    owner: conversation.id,
                  });
              }}
            />
          )
        );
      case "apps":
        return <AppsBlock sections={appSections} />;
    }
  };

  return (
    <aside
      className="activity-card"
      ref={cardRef}
      aria-label={t("chat.shared.activityPanel")}
      data-pip-obstacle
      data-card-chat={conversation.id}
      data-dragging={drag ? "" : undefined}
      onContextMenu={(event) => {
        // A right press anywhere on the card: which sections show (prefs.rs «Personalizza sezioni»).
        if ((event.target as HTMLElement).closest("input, textarea, a[href]")) return;
        event.preventDefault();
        setMenu(null);
        setSectionsMenu(more.current);
      }}
    >
      <div className="activity-group" data-group="project">
        <div className="activity-head act-project">
          <span className="activity-head-label" title={noProject ? undefined : conversation.cwd}>
            {noProject ? t("activity.activityPanel.noProject") : basename(conversation.cwd)}
          </span>
          <button
            ref={more}
            type="button"
            className="activity-more"
            aria-label={t("chat.shared.moreActions")}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(event) => setMenu(menu ? null : event.currentTarget)}
          >
            <MoreGlyph />
          </button>
        </div>
        {branch ? (
          <BranchRow summary={branch} open={branchOpen} readOnly={other} onToggle={() => setBranchOpen(!branchOpen)} />
        ) : (
          !noProject && git.loaded && <NoGitRow />
        )}
        {branch && branchOpen && !other && (
          <BranchMenu client={client} cwd={conversation.cwd} onClose={() => setBranchOpen(false)} onSwitched={(summary) => git.land(summary)} />
        )}
        {branchPrs.map((c) => (
          <PullRequestRow key={c.pullRequest.url} client={client} conversationId={conversation.id} item={c} />
        ))}
        {fork && <ForkRow fork={fork} onOpen={openChatBeside} />}
      </div>

      {/* The sections in the person's order (activity/prefs.ts), each a block its title or grip
          drags; the plan leaving after its run's regular end stays drawn a moment, unplaced. */}
      {shown.map((key, i) => (
        <SectionBlock key={key} section={key} index={i} count={shown.length} above drag={drag} onGripPointerDown={begin} onMove={move}>
          <div
            className="act-block-body"
            onPointerDown={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest(".act-title-main") && !target.closest(".act-title-right")) begin(key, event);
            }}
          >
            {section(key)}
          </div>
        </SectionBlock>
      ))}
      {placement === "panel" && !present.plan && !prefs.hidden.has("plan") && <PlanSection client={client} conversation={conversation} />}
      {allHidden(prefs) && (
        <div className="activity-group" data-group="customize">
          <div className="activity-rule" />
          <div className="activity-row is-action is-quiet">
            <button type="button" className="activity-row-body" onClick={(event) => setSectionsMenu(event.currentTarget)}>
              <CustomizeGlyph />
              <span className="activity-label">{t("activity.activityPanel.customizeSummary")}</span>
            </button>
          </div>
        </div>
      )}

      {menu && (
        <Popover
          anchor={menu}
          onClose={() => setMenu(null)}
          label={t("activity.activityPanel.activityPanelActions")}
          role="menu"
          placement="below"
          width={236}
        >
          {!other && (
            <button type="button" className="menu-item" role="menuitem" onClick={() => void newTerminal()}>
              <Icon name="terminal" />
              <span className="menu-label">{t("activity.activityPanel.newTerminal")}</span>
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              void navigator.clipboard
                .writeText(conversation.cwd)
                .catch((error) => client.error.set(String(error)));
            }}
          >
            <Icon name="copy" />
            <span className="menu-label">{t("activity.activityPanel.copyPath")}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            data-customize-sections=""
            onClick={() => {
              setMenu(null);
              setSectionsMenu(more.current);
            }}
          >
            <CustomizeGlyph className="icon" />
            <span className="menu-label">{t("activity.activityPanel.customizeSections")}</span>
          </button>
          {!other && <div className="menu-divider" />}
          {!other && (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                toggleActivityPanel(client, conversation.id);
              }}
            >
              <Icon name="activity" />
              <span className="menu-label">{t("activity.activityPanel.hidePanel")}</span>
            </button>
          )}
        </Popover>
      )}
      {sectionsMenu && <SectionsMenu anchor={sectionsMenu} prefs={prefs} onClose={() => setSectionsMenu(null)} />}
    </aside>
  );
}

/**
 * «Personalizza sezioni» (prefs.rs `summary_sections_menu`): each section with its check while
 * shown, and «Ripristina predefiniti». A choice changes every card at once and is kept.
 */
export function SectionsMenu({ anchor, prefs, onClose }: { anchor: HTMLElement; prefs: SectionPrefs; onClose: () => void }) {
  const t = useT();
  return (
    <Popover anchor={anchor} onClose={onClose} label={t("activity.activityPanel.summarySections")} role="menu" placement="below" width={248}>
      {prefs.order.map((key) => {
        const on = !prefs.hidden.has(key);
        return (
          <button key={key} type="button" className="menu-item act-section-item" role="menuitemcheckbox" aria-checked={on} data-section-toggle={key} onClick={() => setLayout(toggleSection(layoutCell().get(), key))}>
            <span className="act-menu-check">{on && <CheckGlyph className="icon" />}</span>
            <span className="menu-label">{SECTION_TITLES[key]}</span>
          </button>
        );
      })}
      <div className="menu-divider" />
      <button type="button" className="menu-item" role="menuitem" data-sections-reset="" disabled={isDefaultPrefs(prefs)} onClick={() => setLayout(DEFAULT_PREFS)}>
        <span className="act-menu-check" />
        <span className="menu-label">{t("activity.activityPanel.restoreDefaults")}</span>
      </button>
    </Popover>
  );
}

/**
 * A pull request of the chat (Codex's row): its glyph (whose colours say merged, checks passed), its
 * title, at rest nothing at the right but an alarm («conflitti», «check falliti»), which gives way
 * to its «⋯» with the pointer; its number and state in the tooltip. The row opens it.
 */
function PullRequestRow({ client, conversationId, item }: { client: Client; conversationId: string; item: ChatPullRequest }) {
  const t = useT();
  const pr = item.pullRequest;
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const title = pr.title || `PR #${pr.number}`;
  const state = prState(item);
  return (
    <div ref={row} className="activity-row is-action pr-row" data-open={menu ? "" : undefined} data-alarm={state.alarm ? "" : undefined}>
      <button
        type="button"
        className="activity-row-body"
        title={[title, `${pr.repository} #${pr.number}`, state.word].filter(Boolean).join("\n")}
        onClick={() => viewPullRequest(client, conversationId, pr.url)}
      >
        <PullRequestGlyph pr={pr} tone="summary" className="activity-glyph" />
        <span className="activity-label pr-row-label">{title}</span>
        {state.alarm && state.word && <span className="act-pr-alarm">{state.word}</span>}
      </button>
      <button
        type="button"
        className="activity-more pr-row-more"
        aria-label={t("chat.shared.actionsFor", { title })}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        data-tip={t("activity.activityPanel.pRActions")}
        onClick={() => setMenu(menu ? null : row.current)}
      >
        <MoreGlyph />
      </button>
      {menu && (
        <PullRequestMenu client={client} conversationId={conversationId} pr={pr} pending={!!item.pending} anchor={menu} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}

/** The last summary per folder, for a card that opens again. */
const summaries = new Map<string, GitSummary | null>();
/** A folder's summary read once ahead, while the card is closed (`ActivityPanel`). */
async function prefetchGitSummary(client: Client, cwd: string) {
  if (summaries.has(cwd)) return;
  try {
    summaries.set(cwd, await client.request<GitSummary | null>({ method: "git.summary", cwd }));
  } catch {
    // The card asks again when it opens.
  }
}
/** A folder that keeps changing (a build, an agent at work) is read this often at most. */
const GIT_SUMMARY_PACE = 4000;
/** With no notice from the core, the summary is still read again this often. */
const GIT_SUMMARY_SAFETY = 30_000;
/**
 * Branch and uncommitted lines, while the panel is open and on screen; again when a turn
 * changes state. Each read costs the core near a third of a second of git, so it follows the
 * core's notices of the folder (`workspace.changed`) rather than a clock: a folder at rest is
 * read twice a minute, as a safety net. A card parked out of sight (the composer page keeps
 * several chats' mounted) reads nothing, and reads again when it shows.
 */
function useGitSummary(client: Client, cwd: string, state: string) {
  const [summary, setSummary] = useState<{ cwd: string; value: GitSummary | null }>();
  const parked = useContext(TabParked);
  useEffect(() => {
    if (parked) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>,
      reading = false,
      changed = false,
      last = 0,
      unwatch: (() => void) | undefined;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void poll(), ms);
    };
    // Only a folder with a summary is followed: outside Git there is no row to keep, and the
    // core would watch the whole folder for it, whatever it holds. A notice during a read is
    // answered by one more read, a pace later.
    const follow = (on: boolean) => {
      if (on)
        unwatch ??= client.watchFolder(cwd, () => {
          if (reading) changed = true;
          else arm(Math.max(0, last + GIT_SUMMARY_PACE - Date.now()));
        });
      else {
        unwatch?.();
        unwatch = undefined;
      }
    };
    const poll = async () => {
      clearTimeout(timer);
      // A hidden page reads when it shows again (`shown`, below).
      if (reading || document.hidden) return;
      reading = true;
      changed = false;
      last = Date.now();
      let value: GitSummary | null = null;
      try {
        value = await client.request<GitSummary | null>({ method: "git.summary", cwd });
      } catch {
        // A core without git.summary, or no git: the row stays away.
      }
      reading = false;
      summaries.set(cwd, value);
      if (disposed) return;
      setSummary({ cwd, value });
      follow(!!value);
      arm(changed ? GIT_SUMMARY_PACE : GIT_SUMMARY_SAFETY);
    };
    // From before the first read, so nothing changes unseen between the two; not a folder
    // already known to have no summary.
    follow(!!cwd && summaries.get(cwd) !== null);
    void poll();
    const shown = () => {
      if (!document.hidden) void poll();
    };
    // Outside the front-only rule: the page's visibility, no key and no pointer; shown again, it
    // reads the folder's git summary again (a read), front or not.
    document.addEventListener("visibilitychange", shown);
    return () => {
      disposed = true;
      clearTimeout(timer);
      follow(false);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [client, cwd, state, parked]);
  const fresh = summary?.cwd === cwd;
  return {
    value: fresh ? summary.value : (summaries.get(cwd) ?? null),
    loaded: fresh || summaries.has(cwd),
    /**
     * A summary read right after a change made here (the branch menu's switch): landed at once, not
     * at the next round. None (a read that failed) leaves it to that round.
     */
    land: (value: GitSummary | null) => {
      if (!value || typeof value !== "object") return;
      summaries.set(cwd, value);
      setSummary({ cwd, value });
    },
  };
}
