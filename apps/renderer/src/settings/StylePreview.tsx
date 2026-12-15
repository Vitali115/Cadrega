import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { stylePreviewVars, type Conversation, type StyleBody } from "@cadrega/contracts";
import { BotLight } from "../bots/BotLight";
import { BotMark, lookOf } from "../bots/BotMark";
import { ProviderMark } from "../ModelPicker";
import { PermissionIcon } from "../PermissionIcon";
import { RunFileSummaryDocumentIcon } from "../RunFileSummaryDocumentIcon";
import { BrandName } from "../BrandName";
import { SideIcon } from "../sidebarIcons";
import { Icon } from "../ui";
import { t, useT } from "../i18n";
import { TOOL_CARDS } from "../workspaceState";

/** A piece of the window the preview lets you pick. */
export type StylePart = "sidebar" | "row" | "message" | "events" | "turn" | "composer" | "menu" | "tabs";
const ORDER: StylePart[] = ["sidebar", "row", "message", "events", "turn", "composer", "menu", "tabs"];
/** Each piece's name, in the language of the moment: read when drawn. */
export const STYLE_PARTS = {} as Record<StylePart, string>;
for (const p of ORDER) Object.defineProperty(STYLE_PARTS, p, { enumerable: true, get: () => t(`settings.style.part.${p}`) });
/** The desktop behind the window: a neutral light rising from the bottom, darker than a light
 * window and lighter than a dark one. */
export const BACKDROP: Record<"dark" | "light", string> = {
  dark: "linear-gradient(to top, #75757b 0%, #45454a 52%, #2b2b2f 100%)",
  light: "linear-gradient(to top, #85858b 0%, #a9a9ae 52%, #c8c8cc 100%)",
};

/**
 * The window under one style: the app's own pieces, with their real classes, at
 * real size and scaled down. Custom properties inherit, so the wrapper is all it
 * takes, and the preview cannot drift from the app. Only the parts answer the pointer.
 */
export function StyleWindow({
  doc,
  mode,
  conversations,
  botLight,
  part,
  onPart,
  bare = false,
  children,
}: {
  doc: StyleBody;
  mode: "dark" | "light";
  conversations: Conversation[];
  botLight: boolean;
  part: StylePart;
  onPart: (part: StylePart) => void;
  /** The window alone, for a caller that has a desktop of its own to put it on (Aspetto's banner): no backdrop, nothing after it. */
  bare?: boolean;
  children?: ReactNode;
}) {
  const t = useT();
  // The person's own Bots, three at most, and only faces with no group to compose.
  const bots = conversations.filter((c) => c.bot && !c.botDeletedAt && !c.group).slice(0, 3);
  const pick = (p: StylePart, base: string) => ({
    role: "radio" as const,
    "aria-checked": part === p,
    "aria-label": STYLE_PARTS[p],
    tabIndex: part === p ? 0 : -1,
    "data-part": p,
    className: `${base} st-sw-part${part === p ? " is-picked" : ""}`,
    onClick: (e: { stopPropagation: () => void }) => {
      e.stopPropagation();
      onPart(p);
    },
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        e.preventDefault();
        e.stopPropagation();
        const next = ORDER[(ORDER.indexOf(p) + step + ORDER.length) % ORDER.length]!;
        onPart(next);
        (e.currentTarget.closest(".st-sw-window") as HTMLElement | null)?.querySelector<HTMLElement>(`[data-part="${next}"]`)?.focus();
      }
    },
  });
  const chip = (p: StylePart) => <span className="st-sw-chip">{STYLE_PARTS[p]}</span>;
  // The window itself: what `bare` asks for alone.
  const frame = (
      <div className="st-sw-window" role="radiogroup" aria-label={t("settings.appearance.preview.parts")} style={stylePreviewVars(doc, mode) as CSSProperties}>
        <div className="st-sw-stage">
          <div {...pick("sidebar", "st-sw-side")}>
            {chip("sidebar")}
            <aside className="st-preview-side">
              {botLight && bots.length > 0 && <BotLight bots={bots} all={conversations} mode={mode} />}
              <div className="sidebar-top st-sw-top">
                <span className="traffic-lights st-sw-lights" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
                <BrandName />
              </div>
              <div className="sb-new-chat">
                <div className="sb-row sb-primary">
                  <span className="sb-leading">
                    <SideIcon name="newThread" size={18} />
                  </span>
                  <span className="sb-label">New Chat</span>
                </div>
              </div>
              {bots.length > 0 && (
                <section className="sb-bots">
                  <div className="sb-bot-grid">
                    {bots.map((c) => (
                      <span key={c.id} className="sb-bot-tile">
                        <span className="sb-bot-tile-avatar" data-bot-avatar={c.id}>
                          <BotMark look={lookOf(c.bot!)} size={44} />
                        </span>
                        <span className="sb-bot-tile-name">{c.bot!.name || c.title}</span>
                      </span>
                    ))}
                  </div>
                </section>
              )}
              <ViewSwitch />
              <div className="sb-row sb-project-row">
                <span className="sb-leading sb-folder">
                  <SideIcon name="folderOpen" size={18} />
                </span>
                <span className="sb-project-name">Cadrega-3</span>
                <span className="sb-group-count">79</span>
              </div>
              <PreviewDeck />
              <div {...pick("row", "st-sw-row")}>
                {chip("row")}
                <PreviewRow title={t("settings.style.preview.selectedChat")} active />
              </div>
              <PreviewRow title={t("settings.style.preview.otherChat")} />
            </aside>
          </div>
          <div className="st-sw-chat">
            <div className="st-sw-title">{t("settings.style.preview.title")}</div>
            <div {...pick("message", "st-sw-message")}>
              {chip("message")}
              <div className="user-message">{t("settings.style.preview.message")}</div>
            </div>
            <div {...pick("events", "st-sw-events")}>
              {chip("events")}
              <div className="work-turn work-flow">
                <div className="flow-card" data-kind="file.change">
                  <div className="flow-card-label">Edited</div>
                  <div className="flow-card-path">apps/renderer/src/styles.css</div>
                  <div className="flow-diff" role="table">
                    <div className="flow-diff-row" data-kind="del" role="row">
                      <span className="flow-diff-n">12</span>
                      <span className="flow-diff-text">  background: #1d1d1d;</span>
                    </div>
                    <div className="flow-diff-row" data-kind="add" role="row">
                      <span className="flow-diff-n">12</span>
                      <span className="flow-diff-text">  background: var(--sheet);</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div {...pick("turn", "st-sw-turn")}>
              {chip("turn")}
              <article className="diff-card" inert>
                <header className="diff-card__header">
                  <span className="diff-card__icon">
                    <RunFileSummaryDocumentIcon />
                  </span>
                  <span className="diff-card__heading">
                    <span className="diff-card__title">{t("settings.style.preview.filesChanged")}</span>
                    <span className="diff-card__summary">
                      <span className="diff-numbers">
                        <span>+12</span>
                        <span>-4</span>
                      </span>
                    </span>
                  </span>
                  <button type="button" className="diff-card__review">
                    {t("settings.style.preview.review")}
                  </button>
                </header>
              </article>
            </div>
            <div {...pick("composer", "st-sw-composer")}>
              {chip("composer")}
              <div inert className="leaf st-sw-composer-body">
                <Composer />
              </div>
            </div>
          </div>
          <div className="st-sw-panel">
            <div {...pick("tabs", "st-sw-tabs")}>
              {chip("tabs")}
              <header className="tools-header" inert>
                <div className="tabs">
                  <div className="tool-tab active">
                    <Icon name="codexCanvas" />
                    <span className="tab-title">Canvas</span>
                  </div>
                  <div className="tool-tab">
                    <Icon name="codexDiffTab" />
                    <span className="tab-title">{t("settings.style.preview.changes")}</span>
                  </div>
                </div>
              </header>
            </div>
            <section className="browser-view is-new" inert>
              <div className="browser-chrome">
                <div className="browser-navigation">
                  <div className="browser-pill browser-nav">
                    <button type="button" aria-label={t("common.back")}>
                      <Icon name="back" />
                    </button>
                    <button type="button" aria-label={t("settings.style.preview.forward")}>
                      <Icon name="forward" />
                    </button>
                  </div>
                  <div className="browser-address" data-empty="" data-placeholder={t("settings.style.preview.address")} />
                </div>
              </div>
              <div className="newtab-tools st-preview-tools">
                {TOOL_CARDS.slice(0, 4).map((card) => (
                  <button key={card.type} type="button" className="newtab-card">
                    <Icon name={card.icon} />
                    <span className="newtab-card-label">{card.label}</span>
                  </button>
                ))}
              </div>
            </section>
            <div {...pick("menu", "st-sw-menu")}>
              {chip("menu")}
              <div className="cx-menu st-preview-menu">
                <div className="cx-item">
                  <span className="cx-item-label">{t("settings.appearance.preview.menu.rename")}</span>
                </div>
                <div className="cx-item">
                  <span className="cx-item-label">{t("settings.appearance.preview.menu.pin")}</span>
                </div>
                <div className="cx-sep" />
                <div className="cx-item">
                  <span className="cx-item-label">{t("settings.appearance.preview.menu.archive")}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
  );
  if (bare) return frame;
  return (
    <div className="st-preview st-style-hero" style={{ background: BACKDROP[mode] }}>
      {frame}
      {children}
    </div>
  );
}

const Plus = () => (
  <button type="button" className="icon-button attachment-button" aria-label={t("settings.style.preview.add")}>
    <Icon name="plus" />
  </button>
);
const Permission = () => (
  <div className="permission-picker">
    <button type="button" className="permission-mode-button" data-mode="ask">
      <PermissionIcon mode="ask" />
      <span>{t("settings.style.preview.manual")}</span>
      <Icon name="down" className="permission-chevron" />
    </button>
  </div>
);
const Model = () => (
  <button type="button" className="model-button" data-model-control>
    <ProviderMark provider="claude" />
    <span className="model-name">Opus 5.5</span>
    <Icon name="down" className="model-chevron" />
  </button>
);
function Composer() {
  return (
    <form className="composer-form" onSubmit={(e) => e.preventDefault()}>
      <div className="composer chat-composer is-followup is-compact has-permissions has-stash has-secondary-mic">
        <textarea className="composer-input" rows={1} readOnly tabIndex={-1} placeholder="Send follow-up" />
        <div className="composer-controls">
          <Plus />
          <Permission />
          <Model />
          <button type="button" className="stash-pill" aria-label={t("settings.style.preview.savedPrompts")}>
            <Icon name="stash" />
            <span className="stash-pill__count">59</span>
          </button>
          <span className="control-spacer" />
          <button type="button" className="dictation-button" aria-label={t("settings.style.preview.dictate")}>
            <Icon name="mic" />
          </button>
          <button type="button" className="submit-button" aria-label={t("settings.style.preview.send")}>
            <Icon name="send" />
          </button>
        </div>
      </div>
    </form>
  );
}
/** A chat's row as the sidebar draws it (SidebarChatRow.tsx), still: its classes, its end. */
function PreviewRow({ title, active = false, card, tail }: { title: string; active?: boolean; card?: "top" | "fork"; tail?: string }) {
  return (
    <div className={`sb-thread-row sb-chat sb-row-solo ${card ? `sb-card is-${card}` : ""} ${active ? "is-active" : ""}`}>
      <span className="sb-thread">
        <span className="sb-leading sb-status-lead" />
        <span className="sb-marquee sb-title">
          <span className="sb-marquee-inner">{title}</span>
        </span>
      </span>
      <span className="fr" data-level={card === "top" ? "originale" : card === "fork" ? "fork" : "solo"} data-void={!tail || undefined}>
        {tail && (
          <span className="fr-tail" data-rest>
            {card === "top" ? <span className="fr-count">{tail}</span> : <span className="fr-age">{tail}</span>}
          </span>
        )}
      </span>
    </div>
  );
}

/** A fork family as the sidebar's deck: the original's card, a fork out under it, one more in
 * the deck as an edge. Its tones are the sidebar's ink in this style's ground (sidebar.css). */
function PreviewDeck() {
  return (
    <div className="sb-deck st-sw-deck">
      <PreviewRow title={t("settings.style.preview.forkedChat")} card="top" tail="+1" />
      <div className="sb-slot" data-out style={{ zIndex: 40 }}>
        <PreviewRow title={t("settings.style.preview.fork")} card="fork" tail="2d" />
      </div>
      <div className="sb-deck-edges" data-under-fork style={{ "--m": 1 } as CSSProperties}>
        <span className="sb-deck-edge e1" data-on />
      </div>
    </div>
  );
}

function ViewSwitch() {
  return (
    <div className="sb-section-label st-sw-views">
      <div className="sb-view-switch" style={{ "--sb-pill-w": "67px", "--sb-pill-x": "0px" } as CSSProperties}>
        <span className="sb-view-pill" aria-hidden="true" />
        <button type="button" tabIndex={-1} aria-pressed="true">
          Projects
        </button>
        <button type="button" tabIndex={-1} aria-pressed="false">
          Activity
        </button>
      </div>
    </div>
  );
}

/** The art of a shape's choices: the same pieces, under the style with that shape. */
export function SelectionArt() {
  return (
    <div className="st-preview-side st-shape-rows" inert>
      <div className="sb-row sb-thread is-active">
        <span className="sb-leading sb-status-lead" />
        <span className="sb-thread-text">
          <span className="sb-title">{t("settings.style.preview.selectedChat")}</span>
        </span>
      </div>
      <div className="sb-row sb-thread">
        <span className="sb-leading sb-status-lead" />
        <span className="sb-thread-text">
          <span className="sb-title">{t("settings.style.preview.otherChat")}</span>
        </span>
      </div>
    </div>
  );
}
export function RunArt() {
  return (
    <div className="st-shape-run" inert>
      <div className="composer chat-composer is-home is-expanded has-permissions">
        <div className="composer-controls">
          <Plus />
          <Permission />
          <Model />
        </div>
      </div>
    </div>
  );
}
export function CornersArt() {
  return (
    <div className="st-shape-corner" inert>
      <div className="composer chat-composer is-home is-expanded">
        <textarea className="composer-input new-prompt" rows={1} readOnly tabIndex={-1} placeholder="Plan, Build…" />
      </div>
    </div>
  );
}
export function ViewsArt() {
  return (
    <div className="st-preview-side st-shape-views" inert>
      <ViewSwitch />
    </div>
  );
}
