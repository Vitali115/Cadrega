import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type {
  CanvasArtifactSummary,
  Conversation,
  ExecutionSummary,
  ReviewFile,
} from "@cadrega/contracts";
import type { BrowserTab } from "../../../packages/contracts/src/browser";
import {
  EXECUTION_STATUS_LABEL,
  commandPreview,
  isBackgroundProcess,
  relativeTime,
} from "../../../packages/client/src/work-log";
import { Icon, basename, useCell, useConversation } from "./ui";
import {
  isOpenFileTab,
  tabTitle,
  workspaceStore,
  type WorkspaceTab,
} from "./workspaceState";
import { draftText } from "./Composer";
import { ExecutionMark } from "./AgentAvatar";
import { currentTerminal, resourceStatus, useEnvironment } from "./environment";
import { fileTabIcon } from "./code/fileKinds";
import { peekFileSession } from "./code/fileSession";
import {
  latestChangedRun,
  reviewFileKey,
  toDiffScope,
  useReviewSummary,
} from "./code/reviewStore";
import {
  effectiveLevel,
  fileStatus,
  isNotRepository,
  levelLabel,
} from "./code/reviewTabModel";
import { pageStill, tabStill, useStill, type Still } from "./tabStills";
import { formatNumber, tPlural, useLocale, useT } from "./i18n";
// xterm comes with the Terminale tab's chunk, not with the window.
const TerminalTail = lazy(() =>
  import("./TerminalPanel").then((m) => ({ default: m.TerminalTail })),
);

/**
 * What the card under a hovered tab shows, per kind of tab (the card itself,
 * its timing and its rail are TabPreview.tsx). Every card is a title, a line
 * under it and a body in the thumbnail's place. The body is a still where the
 * tab's content is something to look at and changes only while someone works
 * in it (a page, a canvas, a file, a side chat), and a summary read live where
 * it is state that moves while nobody looks (Revisione, Subagenti, Terminale):
 * an old picture of those would mislead. A new tool is one case here.
 */
export interface PreviewAnchor {
  element: HTMLElement;
  /** The tab under the pointer; absent for the chat's own tab of the full view. */
  tab?: WorkspaceTab;
  /** A browser tab's native page. */
  page?: BrowserTab;
  /** The chat the tab belongs to, and the folder it reads. */
  owner?: Conversation;
  cwd?: string;
  /** The chat's own tab in the full view: its title, and what is being typed in it. */
  chat?: { title: string; subtitle: string; draft: string };
}
/** One card per tab: sliding to another tab cross-fades two of them. */
export const previewKey = (anchor: PreviewAnchor) => anchor.tab?.id ?? "chat";

export function hasPreview(anchor: PreviewAnchor) {
  if (anchor.chat) return true;
  const tab = anchor.tab;
  if (!tab) return false;
  switch (tab.type) {
    case "browser":
    case "launcher":
    case "canvas":
    case "chat":
    case "review":
    case "agents":
    case "terminal":
      return true;
    case "files":
      // «Apri file» has none, as in Codex (docs/nuova-scheda-riferimento §3).
      return !isOpenFileTab(tab);
    default:
      return false;
  }
}
/** The tabs drawn in this page whose still is taken while they are in front. */
export const capturesStill = (tab: WorkspaceTab) =>
  tab.type === "canvas" ||
  tab.type === "chat" ||
  (tab.type === "files" && !!tab.file);

export function PreviewContent({
  client,
  anchor,
  freeze,
}: {
  client: Client;
  anchor: PreviewAnchor;
  freeze?: (pageId: string) => Promise<string | null>;
}) {
  if (anchor.chat) return <ChatTabPreview chat={anchor.chat} />;
  const tab = anchor.tab;
  switch (tab?.type) {
    case "browser":
    case "launcher":
      return <BrowserPreview tab={tab} page={anchor.page} freeze={freeze} />;
    case "canvas":
      return <CanvasPreview client={client} tab={tab} />;
    case "files":
      return <FilePreview client={client} tab={tab} cwd={anchor.cwd} />;
    case "chat":
      return <SideChatPreview client={client} tab={tab} />;
    case "review":
      return (
        <ReviewPreview
          client={client}
          tab={tab}
          owner={anchor.owner}
          cwd={anchor.cwd}
        />
      );
    case "agents":
      return <AgentsPreview client={client} tab={tab} owner={anchor.owner} />;
    case "terminal":
      return <TerminalPreview client={client} tab={tab} owner={anchor.owner} />;
    default:
      return null;
  }
}

// ── The parts every card shares ─────────────────────────────────────────────

function Card({
  title,
  meta,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="tab-preview-title">{title}</div>
      {meta && <div className="tab-preview-host">{meta}</div>}
      {children}
    </>
  );
}
/** The thumbnail's box: the still when there is one, what the tab knows otherwise. */
function Thumb({
  still,
  anchor = "top",
  children,
}: {
  still?: Still | null;
  /** Which part of a still taller than the box stays in sight. */
  anchor?: "top" | "center" | "bottom";
  children?: ReactNode;
}) {
  return (
    <div className={`tab-preview-thumb ${still ? "has-image" : ""}`}>
      {still ? (
        <img src={still.image} alt="" style={{ objectPosition: anchor }} />
      ) : (
        children
      )}
    </div>
  );
}
function Placeholder({ icon, label }: { icon: string; label: string }) {
  return (
    <div className="tab-preview-placeholder">
      <Icon name={icon} />
      <span>{label}</span>
    </div>
  );
}
const join = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" · ");

// ── Pages and the chat ──────────────────────────────────────────────────────

function BrowserPreview({
  tab,
  page,
  freeze,
}: {
  tab: WorkspaceTab;
  page?: BrowserTab;
  freeze?: (pageId: string) => Promise<string | null>;
}) {
  const t = useT();
  const live = !!page && page.url !== "about:blank";
  // The page as it looks now, or as it looked when it was last in front.
  const still = useStill(
    live ? pageStill(page.id) : null,
    live && freeze ? () => freeze(page.id) : undefined,
  );
  const newTabTitle = t("workspace.panel.newTab");
  const title = live ? page.title || tabTitle(tab) : newTabTitle;
  let host = "";
  if (live)
    try {
      host = new URL(page.url).host;
    } catch {
      host = page.url;
    }
  return (
    <Card title={title} meta={host}>
      <Thumb still={still}>
        <Placeholder icon="globe" label={live ? title : newTabTitle} />
      </Thumb>
    </Card>
  );
}

function ChatTabPreview({ chat }: { chat: NonNullable<PreviewAnchor["chat"]> }) {
  const t = useT();
  const draft = chat.draft.trim();
  return (
    <Card title={chat.title} meta={draft ? t("workspace.tabPreview.draft") : chat.subtitle}>
      {draft && <div className="tab-preview-bubble">{chat.draft}</div>}
    </Card>
  );
}

function SideChatPreview({ client, tab }: { client: Client; tab: WorkspaceTab }) {
  const t = useT();
  const id = tab.chat?.conversationId,
    conversation = useConversation(client, id),
    still = useStill(tabStill(tab.id)),
    draft = id ? draftText(id).trim() : "";
  const running =
    conversation?.state === "running" || conversation?.state === "approval";
  return (
    <Card
      title={conversation?.title ?? tabTitle(tab)}
      meta={join(conversation && basename(conversation.cwd), running && t("workspace.tabPreview.running"))}
    >
      {/* The end of the conversation: where it stands, and the composer. */}
      <Thumb still={still} anchor="bottom">
        {draft ? (
          <div className="tab-preview-bubble is-inset">{draft}</div>
        ) : (
          <Placeholder icon="cxChatPlus" label={t("workspace.state.tool.chat")} />
        )}
      </Thumb>
    </Card>
  );
}

// ── Canvas and files ────────────────────────────────────────────────────────

/** The artifacts' counts, asked once for the hovers of a few seconds. */
let canvasList: { at: number; list: Promise<CanvasArtifactSummary[]> } | null = null;
function useCanvasSummary(client: Client, artifactId: string | undefined) {
  const [summary, setSummary] = useState<CanvasArtifactSummary | null>(null);
  useEffect(() => {
    if (!artifactId) return setSummary(null);
    if (!canvasList || Date.now() - canvasList.at > 5000)
      canvasList = {
        at: Date.now(),
        list: client
          .request<CanvasArtifactSummary[]>({ method: "canvas.list" })
          .catch(() => []),
      };
    let stale = false;
    void canvasList.list.then((list) => {
      if (!stale) setSummary(list.find((a) => a.id === artifactId) ?? null);
    });
    return () => {
      stale = true;
    };
  }, [client, artifactId]);
  return summary;
}

function CanvasPreview({ client, tab }: { client: Client; tab: WorkspaceTab }) {
  const t = useT();
  const still = useStill(tabStill(tab.id)),
    summary = useCanvasSummary(client, tab.canvas?.artifactId);
  const meta = summary
    ? join(
        summary.pages > 1 &&
          tPlural("workspace.tabPreview.pages", summary.pages, {
            count: formatNumber(summary.pages),
          }),
        tPlural("workspace.tabPreview.boards", summary.boards, {
          count: formatNumber(summary.boards),
        }),
        summary.notes > 0 &&
          tPlural("workspace.tabPreview.notes", summary.notes, {
            count: formatNumber(summary.notes),
          }),
      )
    : t("workspace.state.tool.canvas");
  const title = summary?.title || tabTitle(tab);
  return (
    <Card title={title} meta={meta}>
      <Thumb still={still} anchor="center">
        <Placeholder icon="palette" label={title} />
      </Thumb>
    </Card>
  );
}

function FilePreview({
  client,
  tab,
  cwd,
}: {
  client: Client;
  tab: WorkspaceTab;
  cwd?: string;
}) {
  const t = useT();
  const file = tab.file!,
    root = file.cwd ?? cwd,
    still = useStill(tabStill(tab.id));
  // An open session knows the text and whether it is on disk yet.
  const session = root ? peekFileSession(client, root, file.path)?.get() : undefined;
  const slash = file.path.lastIndexOf("/"),
    folder = slash > 0 ? file.path.slice(0, slash) : root ? basename(root) : "";
  const text = session?.text ?? session?.base;
  const title = tabTitle(tab);
  return (
    <Card title={title} meta={join(folder, session?.dirty && t("workspace.tabPreview.unsaved"))}>
      <Thumb still={still}>
        {text ? (
          <div className="tab-preview-code">
            {text
              .split("\n", 12)
              .map((line, i) => (
                <div key={i}>{line || " "}</div>
              ))}
          </div>
        ) : (
          <Placeholder icon={fileTabIcon(file.path)} label={title} />
        )}
      </Thumb>
    </Card>
  );
}

// ── State that moves while nobody looks ─────────────────────────────────────

const STATUS_LETTER: Record<string, string> = {
  added: "A",
  deleted: "D",
  renamed: "R",
  modified: "M",
};
function ReviewRow({ file }: { file: ReviewFile }) {
  useLocale();
  const status = fileStatus(file),
    slash = file.path.lastIndexOf("/");
  return (
    <div className="tab-preview-row">
      <span className={`tab-preview-status is-${status}`}>
        {STATUS_LETTER[status] ?? "M"}
      </span>
      <span className="tab-preview-path">
        <span className="tab-preview-name">{file.path.slice(slash + 1)}</span>
        {slash > 0 && <span className="tab-preview-dir">{file.path.slice(0, slash)}</span>}
      </span>
      {file.additions !== null && file.deletions !== null && (
        <span className="tab-preview-counts">
          <span className="is-add">+{formatNumber(file.additions)}</span>
          <span className="is-del">−{formatNumber(file.deletions)}</span>
        </span>
      )}
    </div>
  );
}

function ReviewPreview({
  client,
  tab,
  owner,
  cwd,
}: {
  client: Client;
  tab: WorkspaceTab;
  owner?: Conversation;
  cwd?: string;
}) {
  const t = useT();
  // The comparison the tab shows, decided as ReviewTab decides it.
  const conversationId = owner?.id,
    latestRun = conversationId ? latestChangedRun(client, conversationId) : null,
    chosen = tab.review,
    level = effectiveLevel(chosen?.scope, !!owner, latestRun),
    pinnedRun = level === "turn" && chosen?.scope === "turn" ? chosen.runId : undefined,
    runId = level === "turn" ? (pinnedRun ?? latestRun ?? undefined) : undefined,
    scope = toDiffScope({ kind: level, conversationId, runId, cwd, base: chosen?.base });
  const { summary, error, loading } = useReviewSummary(client, scope);
  const files = summary?.files ?? [],
    shown = files.slice(0, 7);
  return (
    <Card
      title={tabTitle(tab)}
      meta={
        <>
          {join(
            levelLabel(level),
            summary &&
              tPlural("workspace.tabPreview.files", files.length, {
                count: formatNumber(files.length),
              }),
          )}
          {summary && files.length > 0 && (
            <span className="tab-preview-counts">
              <span className="is-add">+{formatNumber(summary.additions)}</span>
              <span className="is-del">−{formatNumber(summary.deletions)}</span>
            </span>
          )}
        </>
      }
    >
      <Thumb>
        {summary && files.length ? (
          <div className="tab-preview-list">
            {shown.map((file) => (
              <ReviewRow key={reviewFileKey(file)} file={file} />
            ))}
            {files.length > shown.length && (
              <div className="tab-preview-more">
                {t("workspace.tabPreview.andMore", {
                  count: formatNumber(files.length - shown.length),
                })}
              </div>
            )}
          </div>
        ) : (
          <Placeholder
            icon="cxReview"
            label={
              !scope
                ? t("workspace.tabPreview.chooseProject")
                : summary
                  ? t("workspace.tabPreview.noChanges")
                  : isNotRepository(error)
                    ? t("workspace.tabPreview.notGitRepo")
                    : error
                      ? t("workspace.tabPreview.comparisonUnavailable")
                      : loading
                        ? t("common.loading")
                        : t("workspace.tabPreview.noChanges")
            }
          />
        )}
      </Thumb>
    </Card>
  );
}

const isLive = (e: ExecutionSummary) =>
  e.status === "running" || e.status === "waiting";
function AgentsPreview({
  client,
  tab,
  owner,
}: {
  client: Client;
  tab: WorkspaceTab;
  owner?: Conversation;
}) {
  const t = useT();
  const all = useCell(client.executions).filter(
    (e) => !!owner && e.conversationId === owner.id,
  );
  // A tab on one agent previews that agent, then what it started.
  const focus = tab.agents && all.find((e) => e.id === tab.agents!.executionId),
    executions = focus ? all.filter((e) => e.parentId === focus.id) : all;
  const active = executions.filter(isLive).sort((a, b) => b.lastSeq - a.lastSeq),
    finished = executions
      .filter((e) => !isLive(e))
      .sort((a, b) => (b.endedAt ?? b.lastSeq) - (a.endedAt ?? a.lastSeq)),
    rows = [...(focus ? [focus] : []), ...active, ...finished].slice(0, 6),
    processes = finished.filter(isBackgroundProcess).length,
    now = Date.now();
  return (
    <Card
      title={tabTitle(tab)}
      meta={
        focus
          ? join(
              EXECUTION_STATUS_LABEL[focus.status],
              executions.length > 0 &&
                tPlural("workspace.tabPreview.subagents", executions.length, {
                  count: formatNumber(executions.length),
                }),
            )
          : executions.length
          ? join(
              active.length > 0 &&
                t("workspace.tabPreview.runningCount", {
                  count: formatNumber(active.length),
                }),
              finished.length > processes &&
                tPlural("workspace.tabPreview.subagents", finished.length - processes, {
                  count: formatNumber(finished.length - processes),
                }),
              processes > 0 &&
                tPlural("workspace.tabPreview.processes", processes, {
                  count: formatNumber(processes),
                }),
            )
          : t("workspace.tabPreview.noSubagents")
      }
    >
      <Thumb>
        {rows.length ? (
          <div className="tab-preview-list">
            {rows.map((e) => (
              <div key={e.id} className="tab-preview-row is-agent">
                <span className="tab-preview-avatar">
                  <ExecutionMark execution={e} size={15} />
                </span>
                <span className="tab-preview-name">{e.name}</span>
                <span className="tab-preview-dir">
                  {isLive(e)
                    ? isBackgroundProcess(e) && e.command
                      ? commandPreview(e.command)
                      : (e.lastProgress ?? e.lastActivity ?? t("workspace.tabPreview.processing"))
                    : e.status !== "completed"
                      ? EXECUTION_STATUS_LABEL[e.status]
                      : e.endedAt !== null
                        ? relativeTime(e.endedAt, now)
                        : ""}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Placeholder icon="automation" label={t("workspace.tabPreview.noSubagents")} />
        )}
      </Thumb>
    </Card>
  );
}

function TerminalPreview({
  client,
  tab,
  owner,
}: {
  client: Client;
  tab: WorkspaceTab;
  owner?: Conversation;
}) {
  const t = useT();
  if (!owner)
    return (
      <Card title={tabTitle(tab)}>
        <Thumb>
          <Placeholder icon="terminal" label={t("workspace.tabPreview.noConversation")} />
        </Thumb>
      </Card>
    );
  return <ChatTerminalPreview client={client} tab={tab} conversationId={owner.id} />;
}
function ChatTerminalPreview({
  client,
  tab,
  conversationId,
}: {
  client: Client;
  tab: WorkspaceTab;
  conversationId: string;
}) {
  const t = useT();
  const environment = useEnvironment(client, conversationId),
    selected = useCell(workspaceStore(client).terminalSelection(conversationId)),
    current = currentTerminal(environment.resources, selected);
  const ports = current?.ports.map((port) => `:${port}`).join(" ");
  return (
    <Card
      title={current?.title ?? tabTitle(tab)}
      meta={
        current
          ? join(resourceStatus(current), ports, current.cwd && basename(current.cwd))
          : t("workspace.terminal.none")
      }
    >
      <Thumb>
        {current ? (
          <Suspense fallback={null}>
            <TerminalTail client={client} conversationId={conversationId} id={current.id} />
          </Suspense>
        ) : (
          <Placeholder
            icon="terminal"
            label={
              environment.loaded
                ? t("workspace.tabPreview.noOpenTerminals")
                : t("common.loading")
            }
          />
        )}
      </Thumb>
    </Card>
  );
}
