import { useT } from "../i18n";
/**
 * The Riepilogo's sections as the native card draws them («Raffinata», card.rs): rows of 33 on one
 * grid, glyphs quieter than words until the pointer is on their row, and at rest only bare facts —
 * what the glyph says is not written again, what is needed less is behind a press or in a tooltip.
 * Each is drawn from data (data.ts) handed by the card, so the card says which sections have
 * something to show before it lays them out (their order, their band, their drop line).
 */
import { useState, type MouseEvent } from "react";
import type { Client } from "@cadrega/client";
import type { AppActivitySection, ChatMedia, EnvironmentResource } from "@cadrega/contracts";
import { heavyWords, usageLabel } from "../environment";
import { PlanMark } from "../PlanMark";
import { serverWords, type ServerRow } from "../ServersSection";
import { AgentAvatar } from "../AgentAvatar";
import { restClass } from "../runRest";
import { doneWords, forkWords, PROCESSES_SHOWN } from "./format";
import { milestoneWord, type AgentsView, type ArtifactsView, type ForkView, type WorkView } from "./data";
import { ArrowUpRightGlyph, ChevronGlyph, ForkChatGlyph, GlobeGlyph, InfoGlyph, TerminalGlyph } from "./glyphs";
import { SectionTitle, StopButton, TitleButton } from "./Section";

const Rule = () => <div className="activity-rule" />;

// ── The fork ────────────────────────────────────────────────────────────────────────────────────

/**
 * The chat as a fork (card.rs `fork`): the title of the chat it was made from, which opens it (beside
 * this one, with ⌘ in front); «Fork di «…»» and how many forks were made from this one in the tooltip.
 * Its source gone: «Fork», or «Chat d'origine» for the first of a family, with nothing to open.
 */
export function ForkRow({ fork, onOpen }: { fork: ForkView; onOpen?: (id: string, title: string, front: boolean) => void }) {
  const t = useT();
  const forks = forkWords(fork.forks);
  if (fork.parent) {
    const { id, title } = fork.parent;
    const tip = [t("activity.sections.forkOf", { title }), forks].filter(Boolean).join("\n");
    return (
      <div className="activity-row is-action act-fork-row" data-fork-row="parent">
        <button type="button" className="activity-row-body" title={tip} disabled={!onOpen} onClick={(e) => onOpen?.(id, title, e.metaKey)}>
          <ForkChatGlyph />
          <span className="activity-label">{title}</span>
        </button>
      </div>
    );
  }
  return (
    <div className="activity-row act-fork-row" data-fork-row={fork.of ? "fork" : "origin"}>
      <span className="activity-row-body" title={forks ?? undefined}>
        <ForkChatGlyph />
        <span className="activity-label">{fork.of ? "Fork" : t("activity.sections.originalChat")}</span>
      </span>
    </div>
  );
}

// ── «Obiettivo» ─────────────────────────────────────────────────────────────────────────────────

/**
 * «Obiettivo», as the plan (card.rs `work`): at rest only its milestones, a line each, their marks
 * in the glyph column. Its «i» on the title opens the whole goal above them and the decisions under
 * them; a milestone with a note (or a chat it stands for) opens them under its line, its chevron at
 * the right. Folded at rest once every milestone is done (the card's `folded`).
 */
export function WorkBlock({ work, folded, onToggleFold, onOpenChat }: { work: WorkView; folded: boolean; onToggleFold: () => void; onOpenChat?: (id: string, title: string, front: boolean) => void }) {
  const t = useT();
  const [goalOpen, setGoalOpen] = useState(false);
  const [notes, setNotes] = useState<ReadonlySet<string>>(new Set());
  const toggleNote = (id: string) =>
    setNotes((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const info = !folded && (
    <TitleButton label={goalOpen ? t("chat.shared.hide") : t("activity.sections.goalAndDecisions")} on={goalOpen} onClick={() => setGoalOpen(!goalOpen)} data-work-info="">
      <InfoGlyph className="act-title-glyph" />
    </TitleButton>
  );
  return (
    <div className="activity-group act-work" data-group="work">
      <Rule />
      <SectionTitle label={t("chat.shared.goal")} count={work.head} folded={folded} onToggle={onToggleFold} right={info} />
      {!folded && (
        <>
          {goalOpen && (
            <div className="act-work-goal" data-work-goal="">
              {work.goal}
            </div>
          )}
          <ol className="act-lines" aria-label={t("activity.sections.goal", { head: work.head })}>
            {work.milestones.map((m) => {
              const chat = m.badge?.chat ? { id: m.badge.chat, title: m.badge.title || m.title } : null;
              const opens = !!m.note || !!chat;
              const open = opens && notes.has(m.id);
              const word = milestoneWord(m);
              const tip = word ? `${m.title}\n${word}` : m.title;
              const line = (
                <>
                  <PlanMark className="act-line-mark" state={m.mark} />
                  <span className="activity-label">{m.title}</span>
                  {opens && <ChevronGlyph className="act-line-chev" />}
                </>
              );
              return (
                <li key={m.id} className="act-line" data-state={m.mark} data-open={open ? "" : undefined} data-milestone={m.id}>
                  {opens ? (
                    <button type="button" className="act-line-body" title={tip} aria-expanded={open} onClick={() => toggleNote(m.id)}>
                      {line}
                    </button>
                  ) : (
                    <span className="act-line-body" title={tip}>
                      {line}
                    </span>
                  )}
                  {open && (
                    <div className="act-line-note" data-milestone-note="">
                      {m.note && <div>{m.note}</div>}
                      {chat && (
                        <button type="button" className="act-line-link" onClick={(e) => onOpenChat?.(chat.id, chat.title, e.metaKey)}>
                          {t("chat.shared.openChatLabel")}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {goalOpen && !!work.decisions.length && (
            <div className="act-work-decisions" data-work-decisions="">
              <div className="act-work-decisions-head">{t("activity.sections.decisions")}</div>
              {work.decisions.map((d, i) => (
                <div key={i} className="act-work-decision">
                  {d}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── «Server», «Processi in background» ──────────────────────────────────────────────────────────

/**
 * «Server» (card.rs `servers`): a row per port, on one line — its globe, its title and the port
 * standing on the card (`raised`), which gives way to its stop with the pointer; the row opens the
 * address in the chat's browser. Who started it and since when, and what it was told, in the tooltip.
 */
export function ServerBlock({
  servers,
  said,
  stopping,
  readOnly,
  onOpen,
  onStop,
}: {
  servers: readonly ServerRow[];
  said: Readonly<Record<string, string>>;
  stopping: ReadonlySet<string>;
  /** Another Computer's page: its stop is that Computer's to press. */
  readOnly: boolean;
  onOpen: (row: ServerRow, port: number) => void;
  onStop: (resourceId: string) => void;
}) {
  const t = useT();
  return (
    <div className="activity-group" data-group="servers">
      <Rule />
      <SectionTitle label="Server" />
      {servers.flatMap((row) =>
        row.ports.map(({ port }) => {
          const halting = stopping.has(row.resourceId);
          const told = said[row.resourceId] || null;
          const tip = [`localhost:${port}`, serverWords(row), told].filter(Boolean).join("\n");
          return (
            <div
              key={`${row.resourceId}:${port}`}
              className="activity-row is-action act-server"
              data-server-id={row.resourceId}
              data-server-port={port}
              data-stopping={halting ? "" : undefined}
              data-said={told ? "" : undefined}
            >
              <button type="button" className="activity-row-body" title={tip} aria-label={t("activity.sections.openLocalhost", { port })} onClick={() => onOpen(row, port)}>
                <GlobeGlyph />
                <span className="activity-label">{row.title}</span>
                <span className="act-chip" data-port-chip="">
                  :{port}
                </span>
              </button>
              {!readOnly && !halting && <StopButton label={t("chat.shared.stopWithValue", { title: row.title })} onClick={() => onStop(row.resourceId)} data-server-stop="" />}
            </div>
          );
        }),
      )}
    </div>
  );
}

/**
 * «Processi in background» (card.rs `processes`): a command's row opens its terminal; what it costs
 * at the right — amber past its bounds, no dot — which gives way to its stop with the pointer.
 */
export function ProcessBlock({
  processes,
  folded,
  onToggleFold,
  all,
  onToggleAll,
  stopping,
  readOnly,
  onOpen,
  onStop,
}: {
  processes: readonly EnvironmentResource[];
  folded: boolean;
  onToggleFold: () => void;
  all: boolean;
  onToggleAll: () => void;
  stopping: ReadonlySet<string>;
  readOnly: boolean;
  onOpen: (resource: EnvironmentResource) => void;
  onStop: (resource: EnvironmentResource) => void;
}) {
  const t = useT();
  const shown = all ? processes : processes.slice(0, PROCESSES_SHOWN);
  return (
    <div className="activity-group" data-group="processes">
      <Rule />
      <SectionTitle label={t("chat.shared.backgroundProcesses")} folded={folded} onToggle={onToggleFold} />
      {!folded &&
        shown.map((resource) => {
          const halting = resource.status === "stopping" || stopping.has(resource.id);
          const usage = resource.usage ? usageLabel(resource) : null;
          const tip = [
            resource.command ?? resource.title,
            resource.ports.length ? resource.ports.map((p) => `localhost:${p}`).join(", ") : "",
            [heavyWords(resource), usage].filter(Boolean).join(": "),
            resource.terminalId ? t("activity.sections.openItsTerminal") : t("activity.sections.logsAvailableInAgentActivity"),
          ]
            .filter(Boolean)
            .join("\n");
          return (
            <div key={resource.id} className="activity-row is-action act-process" data-process={resource.id} data-stopping={halting ? "" : undefined}>
              <button type="button" className="activity-row-body" title={tip} disabled={!resource.terminalId || readOnly} onClick={() => onOpen(resource)}>
                <TerminalGlyph />
                <span className="activity-label">{resource.title}</span>
                {usage && <span className={`act-usage${resource.usage?.heavy ? " is-heavy" : ""}`}>{usage}</span>}
              </button>
              {!readOnly && !halting && <StopButton label={t("chat.shared.stopWithValue", { title: resource.title })} onClick={() => onStop(resource)} data-process-stop="" />}
            </div>
          );
        })}
      {!folded && processes.length > PROCESSES_SHOWN && (
        <div className="activity-row is-action is-quiet">
          <button type="button" className="activity-row-body" aria-expanded={all} onClick={onToggleAll}>
            <span className="activity-glyph" />
            <span className="activity-label">{all ? t("chat.shared.showLess") : t("activity.sections.showMore", { value: processes.length - PROCESSES_SHOWN })}</span>
          </button>
        </div>
      )}
    </div>
  );
}

// ── «Subagenti» ────────────────────────────────────────────────────────────────────────────────

/**
 * «Subagenti» (card.rs `agents`): their marks in a row from the glyph column, each in its account's
 * colour (AgentAvatar reads the account's tint), those at work breathing (still while the chat
 * rests), those that ended dimmed; «N in esecuzione» while some work; how many ended in the tooltip.
 */
export function AgentsBlock({ agents, rests, disabled, onOpen }: { agents: AgentsView; rests: boolean; disabled: boolean; onOpen: () => void }) {
  const t = useT();
  const running = agents.running ? t("activity.sections.running", { running: agents.running }) : null;
  const tip = [running, agents.finished ? doneWords(agents.finished) : null].filter(Boolean).join(" · ");
  return (
    <div className="activity-group" data-group="subagents">
      <Rule />
      <SectionTitle label={t("chat.shared.subagents")} />
      <div className="activity-row is-action">
        <button
          type="button"
          className="activity-row-body activity-agents"
          data-card-subagents=""
          data-running={agents.running}
          data-finished={agents.finished}
          title={tip || undefined}
          disabled={disabled}
          onClick={onOpen}
        >
          <span className={`activity-avatars act-faces${restClass(rests)}`}>
            {agents.faces.map((e) => (
              <span key={e.id} className="act-face" data-live={e.status === "running" || e.status === "waiting" ? "" : undefined}>
                <AgentAvatar id={e.id} provider={e.provider} conversationId={e.conversationId} size={16} live={e.status === "running" || e.status === "waiting"} />
              </span>
            ))}
          </span>
          {running && <span className="activity-label">{running}</span>}
        </button>
      </div>
    </div>
  );
}

// ── «Artefatti» ─────────────────────────────────────────────────────────────────────────────────

/**
 * «Artefatti» (card.rs `artifacts`): the chat's pictures and widgets in four places from the glyph
 * column to the right edge, the latest first, the fourth counting the rest; a picture opens the image
 * viewer, a widget (a small poster on the raised ground, its title in the tooltip) the widget viewer;
 * the title's «↗» the gallery. Another Computer's page: shown, not opened.
 */
export function ArtifactsBlock({
  view,
  attachmentURL,
  folded,
  onToggleFold,
  readOnly,
  onGallery,
  onPicture,
  onWidget,
}: {
  view: ArtifactsView;
  attachmentURL?: (id: string) => string | undefined;
  folded: boolean;
  onToggleFold: () => void;
  readOnly: boolean;
  onGallery: () => void;
  onPicture: (media: ChatMedia, index: number, from: HTMLElement) => void;
  onWidget: (index: number) => void;
}) {
  const t = useT();
  const rest = Math.max(0, view.count - 4);
  const gallery = !folded && !readOnly && (
    <TitleButton label={t("activity.sections.gallery")} onClick={onGallery} data-gallery="">
      <ArrowUpRightGlyph className="act-title-glyph is-small" />
    </TitleButton>
  );
  return (
    <div className="activity-group" data-group="artifacts">
      <Rule />
      <SectionTitle label={t("chat.shared.artifacts")} folded={folded} onToggle={onToggleFold} right={gallery} />
      {!folded && (
        <div className="act-strip" data-artifacts={view.count}>
          {view.items.map((item, i) => {
            const more = i === 3 && rest > 0;
            const key = item.kind === "picture" ? `p:${item.media.id}` : `w:${item.entry.itemId}`;
            const title = item.kind === "picture" ? item.media.name : item.title;
            const open = (event: MouseEvent<HTMLButtonElement>) => {
              if (readOnly) return;
              if (more) return onGallery();
              if (item.kind === "picture") onPicture(item.media, item.index, event.currentTarget);
              else onWidget(item.index);
            };
            return (
              <button
                key={key}
                type="button"
                className="act-tile"
                data-kind={item.kind}
                data-more={more ? rest + 1 : undefined}
                aria-label={more ? t("activity.sections.moreArtifacts", { value: rest + 1 }) : readOnly ? title : t("chat.shared.openWithValue", { title })}
                title={item.kind === "widget" ? title : undefined}
                disabled={readOnly}
                onClick={open}
              >
                {item.kind === "picture" ? (
                  <img src={attachmentURL?.(item.media.id)} data-media-id={item.media.id} alt="" loading="lazy" decoding="async" draggable={false} />
                ) : (
                  <span className="act-poster" aria-hidden="true">
                    <i className="act-poster-line" />
                    <i className="act-poster-line is-mid" />
                    <i className="act-poster-line is-short" />
                    <span className="act-poster-bars">
                      <i style={{ height: 6 }} />
                      <i style={{ height: 11 }} />
                      <i style={{ height: 8 }} />
                      <i style={{ height: 14 }} />
                    </span>
                  </span>
                )}
                {more && <span className="act-tile-more">+{rest + 1}</span>}
              </button>
            );
          })}
          {Array.from({ length: Math.max(0, 4 - view.items.length) }, (_, i) => (
            <span key={`empty-${i}`} className="act-tile is-empty" aria-hidden="true" />
          ))}
        </div>
      )}
    </div>
  );
}

// ── The installed apps ──────────────────────────────────────────────────────────────────────────

/**
 * An installed app's section (card.rs `apps`) shows its name as the title and its rows with
 * their labels at 42 and their details at the right, underlined with the pointer when they open a link.
 */
export function AppsBlock({ sections }: { sections: readonly AppActivitySection[] }) {
  return (
    <>
      {sections.map((section) => (
        <div className="activity-group act-app" data-group="apps" data-app={section.appId} key={section.appId}>
          <Rule />
          <SectionTitle label={section.title} />
          {section.note && <div className="act-sub is-quiet">{section.note}</div>}
          {section.rows.map((row, i) => {
            const body = (
              <>
                <span className="act-sub-label">{row.label}</span>
                {row.detail && <span className={`act-sub-detail${row.status === "warn" ? " is-warn" : ""}`}>{row.detail}</span>}
              </>
            );
            return row.url ? (
              <a key={i} className="act-sub is-link" href={row.url} target="_blank" rel="noreferrer noopener">
                {body}
              </a>
            ) : (
              <div key={i} className="act-sub">
                {body}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

/** The client's attachment address, for the strip's pictures. */
export const attachmentURLOf = (client: Client) => (id: string) => client.transport.attachmentURL?.(id);
