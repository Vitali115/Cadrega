import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import type { BotProfile, Conversation } from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { CxMenu } from "../CxMenu";
import { BotMark, lookOf } from "./BotMark";
import { GroupAvatar } from "./GroupAvatar";
import { inOtherWindow, otherComputer, servesOtherComputer } from "../inWindow";
import { armAnchor, armControl, useArming } from "../surfaces/arming";
import { AvatarEditor } from "./AvatarEditor";
import { classifyRemoteBotUpdateError } from "./remoteBotPanelModel";
import { BotDetails, GroupDetails } from "./BotDetails";
import { BotLibrary } from "./BotLibrary";
import { RemoteBotPanel } from "./RemoteBotPanel";
import { BotActivity } from "./routines/BotActivity";
import { RoutineDetail } from "./routines/RoutineDetail";
import { openSettings } from "./routines/openSettings";
import "./routines/routines.css";
import { modelStore } from "../models";
import "./panel.css";
import { Confirm } from "../Confirm";
import { t, useT } from "../i18n";

/*
 * The panel on the right of a Bot's chat, as Grok Bot 0.75.8 has it (spec
 * .test-data/bot-v2-reference/ui-spec-panel.md): a column of its own at the
 * chat's background, the chat re-centred at once, the panel sliding in over
 * it in 300 ms; the face, the name and the label, then tabs.
 */
/** Where the panel's state is kept: open or closed (App.tsx), and its width. */
export const OPEN_KEY = "cadrega.botPanel.open";
export const WIDTH_KEY = "cadrega.botPanel.width";
export const DEFAULT_WIDTH = 360,
  MIN_WIDTH = 300,
  CLOSE_BELOW = 264;
const LINGER = 300;
/** The panel's width as it was left. */
export const savedWidth = () => Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH;
/** Escape closes the panel, unless a menu, a dialog or the avatar's editor has it. */
export const closesOnEscape = (e: KeyboardEvent) =>
  e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".cx-backdrop, .bp-editor, .cx-menu");

type Tab = "activity" | "library" | "members";
/**
 * A page over the tabs: the Bot's settings (the wheel) or one routine. A Bot of a paired Computer
 * opens its settings at the field the person pointed at (its name, its label, its face).
 */
type Page = { kind: "settings"; at?: "name" | "label" | "look" } | { kind: "routine"; id: string };

/**
 * bot-remoto (rule 2): the words of what a group of Bots of a paired Computer keeps at home, said
 * where its control would be: its members and its settings change on that Computer (its core takes
 * no change of a group from afar, and the door refuses `bot.group.members`).
 */
export const GROUP_HOME_ONLY = t("bots.panel.groupHomeOnly");
const lastTab = new Map<string, Tab>();

export function BotPanel({
  client,
  conversation,
  open,
  onClose,
  onSelect,
}: {
  client: Client;
  conversation: Conversation | undefined;
  open: boolean;
  onClose(): void;
  onSelect(id: string): void;
}) {
  const t = useT();
  // closed → open at once; open → closing (slides out over the chat) → closed.
  const [phase, setPhase] = useState<"open" | "closing" | "closed">(open ? "open" : "closed");
  useLayoutEffect(() => {
    if (open) return setPhase("open");
    setPhase((p) => (p === "open" ? "closing" : p));
    const t = setTimeout(() => setPhase((p) => (p === "closing" ? "closed" : p)), LINGER);
    return () => clearTimeout(t);
  }, [open]);
  const [width, setWidth] = useState(savedWidth);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (closesOnEscape(e)) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose]);
  const shown = conversation?.bot ? conversation : undefined;
  return (
    <aside
      className="bp"
      data-phase={phase}
      aria-label={t("bots.panel.detailsLabel")}
      aria-hidden={!open}
      inert={!open}
      style={{ "--bp-w": `${width}px` } as React.CSSProperties}
    >
      <div className="bp-inner">
        <div
          className="bp-resize"
          role="separator"
          aria-label={t("bots.panel.resizeLabel")}
          aria-orientation="vertical"
          onPointerDown={(e) => {
            const el = e.currentTarget;
            el.setPointerCapture(e.pointerId);
            const right = el.closest(".bp")!.getBoundingClientRect().right;
            document.body.classList.add("resizing");
            let next = width;
            const move = (ev: PointerEvent) => {
              next = Math.round(right - ev.clientX);
              if (next >= MIN_WIDTH) setWidth(Math.min(next, Math.max(MIN_WIDTH, innerWidth - 640)));
            };
            const end = () => {
              document.body.classList.remove("resizing");
              el.removeEventListener("pointermove", move);
              el.removeEventListener("pointerup", end);
              if (next < CLOSE_BELOW) onClose();
              else localStorage.setItem(WIDTH_KEY, String(Math.max(MIN_WIDTH, next)));
            };
            el.addEventListener("pointermove", move);
            el.addEventListener("pointerup", end);
          }}
        />
        {shown && phase !== "closed" && (
          <BotPanelBody key={shown.id} client={client} conversation={shown} onClose={onClose} onSelect={onSelect} />
        )}
      </div>
    </aside>
  );
}

/**
 * What the panel shows of a Bot: its top row, its face and names, then its tabs.
 *
 * bot-remoto (rule 2): the SAME panel for a Bot of a paired Computer, drawn by that Computer's helper
 * in this window (surfaces/TabSurface.tsx `ComputerBotSurface`, `tab@<pin>/<chat>/bot`), in a remote
 * mode (`inOtherWindow()`) that keeps delivery 4's rules: every change of the profile goes through
 * its settings page, the remote editor (RemoteBotPanel: one armed «Salva» with `expectedRevision`, a
 * stale save reread with «Rileggi profilo», «Legge le chat» only through its explicit consent, the
 * photo uploaded there then saved, what stays at home said with `BOT_HOME_ONLY`'s words). The name,
 * the label and the face look as here and open that page at their field. A group's members and
 * settings stay at home (`GROUP_HOME_ONLY`). The «Apri» window on that Computer keeps its own mode
 * (BotDetails' remote branch), unchanged.
 */
export function BotPanelBody({
  client,
  conversation: c,
  onClose,
  onSelect,
  shown = true,
}: {
  client: Client;
  conversation: Conversation;
  onClose(): void;
  onSelect(id: string): void;
  /** On screen (a paired Computer's page parked or away: false): its remote editor saves nothing meanwhile. */
  shown?: boolean;
}) {
  const t = useT();
  const conversations = useCell(client.conversations);
  const group = !!c.group;
  const tabs: [Tab, string][] = group
    ? [
        ["activity", t("bots.panel.tab.activity")],
        ["library", t("bots.panel.tab.library")],
        ["members", t("bots.panel.tab.members")],
      ]
    : [
        ["activity", t("bots.panel.tab.activity")],
        ["library", t("bots.panel.tab.library")],
      ];
  const [tab, setTabState] = useState<Tab>(() => {
    const last = lastTab.get(c.id);
    return last && tabs.some(([t]) => t === last) ? last : "activity";
  });
  const setTab = (t: Tab) => {
    lastTab.set(c.id, t);
    setTabState(t);
  };
  const [page, setPage] = useState<Page | null>(null);
  const routine = page?.kind === "routine" ? c.routines?.find((r) => r.id === page.id && !r.deletedAt) : undefined;
  // A routine deleted meanwhile (here or by its agent) takes its page with it.
  useEffect(() => {
    if (page?.kind === "routine" && !routine) setPage(null);
  }, [page, routine]);
  const pageTitle = page?.kind === "settings" ? (group ? t("bots.panel.groupSettings") : t("bots.panel.botSettings")) : routine?.name;
  const remote = servesOtherComputer();
  // A paired Computer's page inside this window (the «Apri» window is not one).
  const paired = inOtherWindow();
  useArming();
  const [editing, setEditing] = useState(false);
  const [share, setShare] = useState<HTMLElement | null>(null);
  const save = (patch: Partial<BotProfile>) =>
    client
      .request({
        method: "bot.update",
        conversationId: c.id,
        ...(remote ? { expectedRevision: c.botRevision ?? 0 } : {}),
        patch,
      } as never)
      .then(() => (remote ? client.refresh().catch(() => {}) : undefined))
      .catch((e) =>
        client.error.set(remote ? classifyRemoteBotUpdateError(e, otherComputer()).message : String(e)),
      );
  const duplicate = async () => {
    try {
      const copy = await client.request<Conversation>({
        method: "bot.create",
        ...(remote ? { createId: crypto.randomUUID() } : {}),
        profile: remote
          ? {
              name: t("bots.panel.copyName", { name: c.bot!.name || c.title }),
              shape: c.bot!.shape,
              color: c.bot!.color,
              ...(c.bot!.description ? { description: c.bot!.description } : {}),
              ...(c.bot!.label ? { label: c.bot!.label } : {}),
              ...(c.bot!.display ? { display: c.bot!.display } : {}),
              ...(c.bot!.photo ? { photo: c.bot!.photo } : {}),
            }
          : { ...c.bot!, name: t("bots.panel.copyName", { name: c.bot!.name || c.title }) },
        selection: {
          provider: c.provider === "demo" ? "codex" : c.provider,
          ...(c.providerInstanceId ? { providerInstanceId: c.providerInstanceId } : {}),
          model: c.model,
          effort: c.effort ?? "",
          fast: c.fast ?? false,
        },
      } as never);
      await client.refresh();
      onSelect(copy.id);
    } catch (e) {
      client.error.set(String(e));
    }
  };
  const scroller = useRef<HTMLDivElement>(null);
  // The face turns toward the pointer while it is over the header (Grok Bot's hover gaze).
  const head = useRef<HTMLDivElement>(null);
  return (
    <>
      {/* The panel's own mark (its chat) for the window scenes' reader (check-t4-bot-page.ts), on a paired Computer's panel too. */}
      <header className={`bp-top${page ? " has-page" : ""}`} data-bot-panel-body={c.id}>
        {page && (
          <>
            <span className="bp-actions is-start">
              <button type="button" className="bp-circle" aria-label={t("common.back")} data-tip={t("common.back")} data-tip-style="cc" onClick={() => setPage(null)}>
                <Icon name="back" />
              </button>
            </span>
            <span className="bp-page-title">{pageTitle}</span>
          </>
        )}
        <span className="bp-actions">
          {!group && !page && (
            <button
              type="button"
              className="bp-circle"
              aria-label={t("bots.panel.share")}
              aria-haspopup="menu"
              aria-expanded={!!share}
              data-tip={t("bots.panel.share")}
              data-tip-style="cc"
              onClick={(e) => setShare(share ? null : e.currentTarget)}
            >
              <Icon name="upload" />
            </button>
          )}
          {!page && !(paired && group) && (
            <button
              type="button"
              className="bp-circle"
              aria-label={group ? t("bots.panel.groupSettings") : t("bots.panel.botSettings")}
              data-tip={t("common.settings")}
              data-tip-style="cc"
              data-bot-settings=""
              onClick={() => setPage({ kind: "settings" })}
            >
              <Icon name="settings" />
            </button>
          )}
          <button type="button" className="bp-circle" aria-label={t("common.close")} data-tip={t("common.close")} data-tip-style="cc" onClick={onClose}>
            <Icon name="close" />
          </button>
        </span>
      </header>
      {share && (
        <CxMenu anchor={share} label={t("bots.panel.share")} className="bp-share-menu" align="end" offset={4} onClose={() => setShare(null)}>
          <button
            type="button"
            role="menuitem"
            className="bp-share-item"
            // A copy made on a paired Computer is a consequential press (arming.ts): a menu just opened is still first.
            {...(paired ? { ...armAnchor(`bot-copy:${c.id}`), ...armControl } : {})}
            onClick={() => {
              setShare(null);
              void duplicate();
            }}
          >
            <CopyTile look={lookOf(c.bot!)} />
            <span className="bp-share-text">
              <span className="bp-share-title">{t("bots.panel.createCopy")}</span>
              <span className="bp-share-detail">{t("bots.panel.createCopyDetail")}</span>
            </span>
          </button>
        </CxMenu>
      )}
      {page ? (
        <div className="bp-scroll" ref={scroller} data-bot-page={page.kind}>
          {page.kind === "settings" ? (
            <div className="bp-settings">
              {paired && !group ? (
                <RemoteBotPanel key={c.id} client={client} conversation={c} computerName={otherComputer()} shown={shown} focus={page.at} />
              ) : group ? (
                <GroupDetails client={client} conversation={c} />
              ) : (
                <BotDetails client={client} conversation={c} />
              )}
            </div>
          ) : routine ? (
            <RoutineDetail client={client} conversation={c} routine={routine} onBack={() => setPage(null)} />
          ) : null}
        </div>
      ) : (
      <div className="bp-scroll" ref={scroller}>
        <div className="bp-head" ref={head}>
          <div className="bp-avatar-row">
            {group ? (
              <span className="bp-group-face">
                <GroupAvatar conversations={conversations} members={c.group!.members} size={72} />
              </span>
            ) : (
              <button
                type="button"
                className="bp-avatar"
                aria-label={t("bots.panel.editAvatarAria")}
                aria-expanded={paired ? undefined : editing}
                data-tip={editing ? undefined : t("bots.panel.editAvatarTip")}
                data-tip-style="cc"
                // A paired Computer's Bot: its face changes in its settings (character and photo, one armed «Salva»).
                onClick={() => (paired ? setPage({ kind: "settings", at: "look" }) : setEditing((v) => !v))}
              >
                <span className="bp-avatar-mark">
                  <BotMark look={lookOf(c.bot!)} size={72} hover={head} seed={c.id} />
                </span>
                <span className="bp-avatar-overlay" aria-hidden="true">
                  <Icon name="edit" />
                </span>
              </button>
            )}
            {editing && !group && !paired && (
              <AvatarEditor client={client} conversation={c} onClose={() => setEditing(false)} />
            )}
          </div>
          <div className="bp-names">
            {paired ? (
              // The same name and label, which open the settings page at their field (one save, its revision).
              <>
                <button
                  type="button"
                  className="bp-name"
                  aria-label={group ? t("bots.group.nameLabel") : t("bots.nameLabel")}
                  disabled={group || undefined}
                  data-bot-panel-name=""
                  onClick={() => !group && setPage({ kind: "settings", at: "name" })}
                >
                  {c.bot!.name || c.title}
                </button>
                {!group && (
                  <button type="button" className={`bp-label ${c.bot!.label ? "" : "is-empty"}`} data-bot-panel-label="" onClick={() => setPage({ kind: "settings", at: "label" })}>
                    {c.bot!.label || t("bots.panel.addLabel")}
                  </button>
                )}
              </>
            ) : (
              <>
                <NameField
                  value={c.bot!.name}
                  placeholder={group ? c.title : t("bots.panel.namePlaceholder")}
                  label={group ? t("bots.group.nameLabel") : t("bots.nameLabel")}
                  onCommit={(name) => void save({ name })}
                />
                {!group && <LabelField value={c.bot!.label} onCommit={(label) => void save({ label })} />}
              </>
            )}
          </div>
        </div>
        <div className="bp-tabs-bar">
          <div
            className="bp-tabs"
            role="tablist"
            aria-label={t("bots.panel.conversationDetails")}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              const i = tabs.findIndex(([t]) => t === tab);
              const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]![0];
              setTab(next);
              requestAnimationFrame(() => e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus());
            }}
          >
            {tabs.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                data-tab={id}
                className="bp-tab"
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="bp-tabs-fade" aria-hidden="true" />
        </div>
        <div className="bp-tabpanel" role="tabpanel">
          {tab === "activity" && (
            <BotActivity
              client={client}
              conversation={c}
              group={group}
              onRoutine={(id) => setPage({ kind: "routine", id })}
              onSettings={(section) => void openSettings(section)}
              parked={!shown}
            />
          )}
          {tab === "library" && (
            <BotLibrary client={client} cwd={c.cwd} empty={group ? t("bots.library.emptyGroup") : t("bots.library.emptyBot")} />
          )}
          {tab === "members" && group && <Members client={client} conversation={c} conversations={conversations} onSelect={onSelect} readOnly={paired} />}
        </div>
      </div>
      )}
    </>
  );
}

/** The share menu's tile: the Bot, and a dashed copy of its outline behind it. */
function CopyTile({ look }: { look: ReturnType<typeof lookOf> }) {
  return (
    <span className="bp-copy-tile" aria-hidden="true">
      <span className="bp-copy-ghost" />
      <span className="bp-copy-face">
        <BotMark look={look} size={22} />
      </span>
    </span>
  );
}

/** The name: always a field, hugging its text; Enter or leaving saves, Escape restores. */
function NameField({ value, placeholder, label, onCommit }: { value: string; placeholder: string; label: string; onCommit(v: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (!next || next === value) return setText(value);
    onCommit(next);
  };
  return (
    <input
      className="bp-name"
      aria-label={label}
      value={text}
      placeholder={placeholder}
      spellCheck={false}
      maxLength={160}
      size={Math.max(4, (text || placeholder).length + 1)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          setText(value);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
    />
  );
}

/** "Aggiungi un'etichetta": a line of text that turns into a field on click. */
function LabelField({ value, onCommit }: { value: string; onCommit(v: string): void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  if (!editing)
    return (
      <button type="button" className={`bp-label ${value ? "" : "is-empty"}`} onClick={() => setEditing(true)}>
        {value || t("bots.panel.addLabel")}
      </button>
    );
  const done = (save: boolean) => {
    setEditing(false);
    if (save && text.trim() !== value) onCommit(text.trim());
    else setText(value);
  };
  return (
    <input
      className="bp-label-input"
      aria-label={t("bots.labelFieldAria")}
      autoFocus
      value={text}
      maxLength={160}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") {
          e.preventDefault();
          done(false);
        }
      }}
    />
  );
}

/** Membri: who is in the group, Rimuovi on hover (after a confirmation), and "Aggiungi membro". */
function Members({
  client,
  conversation: c,
  conversations,
  onSelect,
  readOnly = false,
}: {
  client: Client;
  conversation: Conversation;
  conversations: Conversation[];
  onSelect(id: string): void;
  /** A group of a paired Computer: its members are shown and open, and change only there. */
  readOnly?: boolean;
}) {
  const t = useT();
  const members = c.group!.members.flatMap((id) => {
    const m = conversations.find((x) => x.id === id);
    return m?.bot ? [m] : [];
  });
  const candidates = conversations.filter((x) => x.bot && !x.group && !x.botDeletedAt && !c.group!.members.includes(x.id));
  const [removing, setRemoving] = useState<Conversation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const change = async (add: string[], remove: string[]) => {
    setBusy(true);
    setError("");
    try {
      await client.request({ method: "bot.group.members", conversationId: c.id, add, remove } as never);
      await client.refresh();
      return true;
    } catch {
      setError(t("bots.group.memberUpdateFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const name = (m: Conversation) => m.bot!.name || m.title;
  return (
    <section className="bp-members">
      <ul className="bp-member-list">
        {members.map((m) => (
          <li key={m.id} className="bp-member">
            <button type="button" className="bp-member-open" aria-label={t("bots.group.openMemberChat", { name: name(m) })} onClick={() => onSelect(m.id)}>
              <BotMark look={lookOf(m.bot!)} size={30} />
              <span className="bp-member-name">{name(m)}</span>
            </button>
            {!readOnly && (
              <span className="bp-member-remove">
                <button
                  type="button"
                  className="bp-danger-pill"
                  aria-label={t("bots.group.removeMemberAria", { name: name(m) })}
                  disabled={busy || members.length < 2}
                  onClick={() => setRemoving(m)}
                >
                  {t("bots.group.remove")}
                </button>
              </span>
            )}
          </li>
        ))}
        {readOnly ? (
          <li className="bp-members-note" data-bot-home-only="group">
            {t("bots.panel.groupHomeOnly")}
          </li>
        ) : candidates.length > 0 ? (
          <li className="bp-member bp-member-add">
            <button
              type="button"
              className="bp-member-open"
              aria-haspopup="menu"
              aria-expanded={!!adding}
              onClick={(e) => setAdding(adding ? null : e.currentTarget)}
            >
              <span className="bp-member-plus" aria-hidden="true">
                <Icon name="plus" />
              </span>
              <span className="bp-member-name">{t("bots.group.addMember")}</span>
            </button>
          </li>
        ) : (
          <li className="bp-members-note">{t("bots.group.createMoreHint")}</li>
        )}
      </ul>
      {error && (
        <p className="bp-error" role="alert">
          {error}
        </p>
      )}
      {adding && (
        <BotSearchMenu
          anchor={adding}
          bots={candidates}
          onPick={(id) => {
            setAdding(null);
            void change([id], []);
          }}
          onClose={() => setAdding(null)}
        />
      )}
      {removing && (
        <Confirm
          title={t("bots.group.removeConfirmTitle", { name: name(removing) })}
          action={busy ? t("bots.group.removing") : t("bots.group.remove")}
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await change([], [removing.id])) setRemoving(null);
          }}
        />
      )}
    </section>
  );
}

/** "Cerca Bot": a menu with a search field over the Bots that can join. */
function BotSearchMenu({
  anchor,
  bots,
  onPick,
  onClose,
}: {
  anchor: HTMLElement;
  bots: Conversation[];
  onPick(id: string): void;
  onClose(): void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
  const shown = bots.filter((b) => fold(b.bot!.name || b.title).includes(fold(query)));
  const [at, setAt] = useState({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const h = menu.current?.offsetHeight ?? 0;
    setAt({ left: Math.round(r.left), top: Math.round(Math.min(r.bottom + 4, innerHeight - h - 8)) });
  }, [anchor, shown.length]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [anchor, onClose]);
  return createPortal(
    <div ref={menu} className="bp-search-menu" role="menu" aria-label={t("bots.group.searchBots")} style={at}>
      <input
        className="bp-search-input"
        placeholder={t("bots.group.searchBots")}
        aria-label={t("bots.group.searchBots")}
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setActive((i) => Math.min(shown.length - 1, i + 1));
          else if (e.key === "ArrowUp") setActive((i) => Math.max(0, i - 1));
          else if (e.key === "Enter" && shown[active]) onPick(shown[active]!.id);
          else if (e.key === "Escape") onClose();
          else return;
          e.preventDefault();
        }}
      />
      <div className="bp-search-rule" />
      <div className="bp-search-list">
        {shown.length ? (
          shown.map((b, i) => (
            <button
              key={b.id}
              type="button"
              role="menuitem"
              className={`bp-search-item ${i === active ? "is-active" : ""}`}
              onPointerEnter={() => setActive(i)}
              onClick={() => onPick(b.id)}
            >
              <BotMark look={lookOf(b.bot!)} size={30} />
              <span>{b.bot!.name || b.title}</span>
            </button>
          ))
        ) : (
          <div className="bp-search-empty">{t("bots.group.noResults")}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** A yes/no question in Cadrega's dialog: its own module (Confirm.tsx), here for the Bots' imports. */
export { Confirm };

/** The model catalogue is read once the panel shows a Bot. */
export function useModels(client: Client) {
  const store = modelStore(client);
  useEffect(() => void store.load(), [store]);
  return store;
}
