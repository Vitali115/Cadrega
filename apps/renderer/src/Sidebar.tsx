import { EmptyGlyph } from "./EmptyState";
import { t, useT } from "./i18n";
import { BrandName } from "./BrandName";
export { BrandMark, BrandName } from "./BrandName";
import { BotSidebar } from "./bots/BotSidebar";
import { ImagineRecent } from "./imagine/ImagineLibrary";
import { UsageButton } from "./UsageMenu";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Client } from "@cadrega/client";
import {
  askedChats,
  currentPullRequest,
  type AppUpdateStatus,
  type Push,
  type Conversation,
  type SidebarView,
} from "@cadrega/contracts";
import { CadregaMcpActivityGlyph } from "./EventIcons";
import { basename, Icon, IconButton, useCell } from "./ui";
import { laterHeld, shownView, sidebarHeld, sidebarStore } from "./sidebarState";
import {
  buildSidebarView,
  chatsAtWork,
  FILTER_LABELS,
  ownStatus,
  rowStatus,
  relativeTime as sharedRelativeTime,
  type RowStatus,
  sidebarDeck,
  sidebarOrchestras,
  familyOf,
  sidebarStatus,
  laterCount,
  laterDue,
  laterGroups,
  sidebarStep,
  sidebarStop,
  stopView,
  type SidebarGroup,
  type SidebarStop,
} from "./sidebarView";
import { sidebarViewMenu } from "./SidebarViewMenu";
import { SidebarGroups } from "./SidebarGroups";
import { ActivityList, ActivityRow, LaterTime, type Mark } from "./SidebarActivity";
import { ChatRow, DeckFamily, familyHeight, type RowHost } from "./SidebarChatRow";
import { BOOKMARK_INK, SideIcon } from "./sidebarIcons";
import { drawnX, EASE, motionVars, reducedMotion, T } from "./sidebarMotion";
import { endVars, type LaterMark } from "./SidebarEnd";
import { wakeAt } from "./activityClock";
import { chromeState } from "./chromeMotion";
import { appearanceStore } from "./appearance";
import { BotLight } from "./bots/BotLight";
import { styleStore } from "./styles/store";
import { hoverCards, menuGlyph, rowMenu, toggleRowMenu } from "./SidebarCards";
import { chatRowMenuItems, loadOpeners, type Opener } from "./ChatMenu";
import { useForkChats } from "./forkChats";
import { keepRunSlots, paintRun, runSlot } from "./runPatterns";
import "./sidebar.css";
import { openOnGitHub } from "./pullRequests";
import { remoteComputer } from "./settings/workWhere";
import { shownPin, showTarget, unifiedBridge, useUnifiedWindow } from "./unifiedWindow";
import { mergedBots, mergedSidebar } from "./mergedSidebar";
import { ComputerHead, MergedComputers, mergedActions } from "./SidebarMerged";

const DRAG_DISTANCE = 6;
/** Sideways travel that switches Projects and Activity: a flick, not a sweep. */
const SWIPE_DISTANCE = 12;
/** A pause this long between wheel events ends a gesture, momentum included. */
const SWIPE_QUIET_MS = 140;
/** A row of Projects (--sb-row). */
const ROW = 37;
/** What the list shows: «Per dopo», or the grouping (Projects, Activity, the menu's others). */
type Shown = SidebarView["groupBy"] | "later";
const shownOf = (view: SidebarView): Shown => (view.later ? "later" : view.groupBy);
const STOP_SHOWS: Record<SidebarStop, Shown> = { projects: "project", activity: "status", later: "later" };
/** «Per dopo» in a window on another Computer: none (version 1 is this Computer's chats; its core takes only pins and archives from afar). */
const NOTHING_SAVED = { saved: 0, due: 0, next: null };
/** What an empty list says when the filter leaves every chat out. */
const emptyFilteredLabel = () => t("sidebar.sidebar.noChatsMatchTheFilter");
/** Left to right, as the switch shows them; the menu's other views follow. */
const VIEW_ORDER: Shown[] = [
  "project",
  "status",
  "later",
  "date",
  "provider",
  "none",
];

/** How long ago (sidebarView.ts `relativeTime`, the shell's `relative_time`), from now unless
 * told: the age the moveset, search and the agents' lists give a chat or a run. */
export const relativeTime = (at: number, now = Date.now()) => sharedRelativeTime(at, now);
export const homePath = (cwd: string) =>
  cwd.replace(/^(\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/, "~");

/** What the switch's «Per dopo» says beside its name: how many are saved, and how many reminders have come. */
export function laterWords(saved: number, due: number) {
  const chats = saved === 0 ? t("sidebar.sidebar.noSavedChats") : saved === 1 ? t("sidebar.sidebar.1SavedChat") : t("sidebar.sidebar.savedChats", { saved });
  return due === 0 ? chats : `${chats}, ${due === 1 ? t("sidebar.sidebar.1ReminderDue") : t("sidebar.sidebar.remindersDue", { due })}`;
}

/** The header's width from which «Organizza chat» is offered, as the native shell's
 * (`fit_header`): only a wide header, with «Per dopo» in full; everyday widths never show it. */
export const VIEW_BUTTON_MIN_WIDTH = 380;
/** The header's fits, widest first: «Organizza chat» goes before the tabs tighten. */
export const viewHeaderFits = (width: number) =>
  width >= VIEW_BUTTON_MIN_WIDTH
    ? (["wide", "full", "compact", "narrow", "tight", "minimum"] as const)
    : (["full", "compact", "narrow", "tight", "minimum"] as const);

/** Fit the switch into the space left by the actual tools. Measure the rendered
 * text so language, font, style and the number of saved chats all count. */
function fitViewHeader(tabs: HTMLElement) {
  const slot = tabs.parentElement!;
  const header = slot.parentElement!;
  if (!header.clientWidth) return;
  for (const fit of viewHeaderFits(header.clientWidth)) {
    header.dataset.fit = fit;
    if (tabs.getBoundingClientRect().right <= slot.getBoundingClientRect().right) break;
  }
}

/** What a row's state column draws: the shared rule's (sidebarView.ts `rowStatus`). */
export type Status = RowStatus;

/** The run indicator: nine dots in a square, each run lit by its own pattern
 * (runPatterns.ts), different from every other chat running at the time. */
const RUN_DOTS = [0, 1, 2, 3, 4, 5, 6, 7, 8];
function RunIndicator({ runId }: { runId: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const slot = runSlot(runId);
  useLayoutEffect(() => paintRun(ref.current!, slot), [slot]);
  return (
    <span
      ref={ref}
      className="sb-run"
      data-pattern={slot.pattern.id}
      aria-hidden="true"
    >
      {RUN_DOTS.map((i) => (
        <i
          key={i}
          style={{ "--c": i % 3, "--r": Math.floor(i / 3) } as CSSProperties}
        />
      ))}
    </span>
  );
}
/** How a run ended, on the run indicator's square standing still: a failure is
 * its X in red; a stopped run, the whole square, dim, as the stop button; a chat
 * among Completate, its middle row in grey, gone once the chat leaves them. */
const STILL_DOTS = { failed: [0, 2, 4, 6, 8], stopped: [0, 1, 2, 3, 4, 5, 6, 7, 8], done: [3, 4, 5] } as const;
function StillIndicator({ kind, tone }: { kind: keyof typeof STILL_DOTS; tone: string }) {
  return (
    <span className={`sb-run sb-still is-${kind} tone-${tone}`} aria-hidden="true">
      {STILL_DOTS[kind].map((i) => (
        <i
          key={i}
          style={{ "--c": i % 3, "--r": Math.floor(i / 3) } as CSSProperties}
        />
      ))}
    </span>
  );
}
/** A chat's state as the sidebar's rows lead with it (also the Panoramica's names). */
export function StatusGlyph({ status }: { status: Status }) {
  return status.runId ? (
    <RunIndicator runId={status.runId} />
  ) : status.still ? (
    <StillIndicator kind={status.still} tone={status.tone} />
  ) : (
    <span className={`sb-status-dot tone-${status.tone}`} aria-hidden="true" />
  );
}

/** The light behind the Bots, when the person turned it on and there are Bots. */
function SidebarBotLight({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  const on = useCell(styleStore(client).botLight),
    mode = useCell(appearanceStore(client).theme),
    bots = conversations.filter((c) => c.bot && !c.botDeletedAt);
  if (!on || !bots.length) return null;
  return <BotLight bots={bots} all={conversations} mode={mode} />;
}

function SidebarUpdate({ client }: { client: Client }) {
  const t = useT();
  const [update, setUpdate] = useState<AppUpdateStatus | null>(null);
  const desktop = typeof window === "undefined" ? undefined : window.cadrega?.appUpdate ?? window.cadregaDesktop?.appUpdate;
  const [mode, setMode] = useState<"external" | "self" | "installer">("external");
  const [installing, setInstalling] = useState(false);
  const asset = update?.assetName;
  useEffect(() => {
    let live = true;
    setMode("external");
    if (desktop && asset) void desktop.capabilities().then(({ mode }) => {
      if (live) setMode(mode);
    }).catch(() => {});
    return () => { live = false; };
  }, [desktop, asset]);
  const revision = useRef(0);
  useEffect(() => {
    // A push or a dismissal supersedes any earlier status request.
    const read = () => {
      const request = ++revision.current;
      void client.request<AppUpdateStatus>({ method: "app.update.status", check: false }).then((status) => {
        if (revision.current === request) setUpdate(status);
      }).catch(() => {});
    };
    const receive = (push: Push) => {
      if (push.type === "reset" && !push.error) read();
      if (push.type === "app.update") {
        revision.current++;
        setUpdate(push.update);
      }
    };
    client.pushes.add(receive);
    read();
    return () => {
      revision.current++;
      client.pushes.delete(receive);
    };
  }, [client]);

  const latest = update?.latestVersion, url = update?.releaseUrl;
  if (!update?.available || !latest || !url?.startsWith("https://github.com/Vitali115/Cadrega/releases/")) return null;
  const version = "v" + latest;
  const supported = mode !== "external" && !!update.assetUrl && !!update.sha256Url && !!asset && !/\.zip$/i.test(asset);
  const phase = installing ? "installing" : update.phase;
  const downloading = phase === "downloading";
  const busy = downloading || phase === "verifying" || phase === "installing";
  const ready = phase === "ready" && supported;
  let icon = "updateDownload";
  let label = t("common.update.button", { version });
  let title = supported ? t("common.update.downloadTooltip", { version }) : t("common.update.tooltip", { version });
  if (downloading) {
    icon = "updateTransfer";
    label = update.progress == null
      ? t("common.update.downloadingUnknown", { version })
      : t("common.update.downloading", { progress: update.progress });
  } else if (phase === "verifying") {
    icon = "shield";
    label = t("common.update.verifying", { version });
  } else if (phase === "installing") {
    icon = "clock";
    label = t("common.update.installing", { version });
  } else if (ready) {
    icon = mode === "installer" ? "updatePackage" : "refresh";
    label = mode === "installer" ? t("common.update.openInstaller", { version }) : t("common.update.restart", { version });
    title = mode === "installer" ? t("common.update.installerTooltip", { version }) : t("common.update.restartTooltip", { version });
  } else if (phase === "error") {
    icon = "alert";
    label = t("common.update.retry", { version });
    title = t("common.update.errorTooltip", { error: update.error || t("common.update.checkFailed") });
  }

  const run = async (method: "app.update.download" | "app.update.cancel" | "apply") => {
    const request = ++revision.current;
    try {
      if (method === "apply" && desktop && update.stagedPath && update.stagedVersion) {
        setInstalling(true);
        await desktop.apply(update.stagedPath, update.stagedVersion);
      } else {
        const status = await client.request<AppUpdateStatus>({ method: method === "apply" ? "app.update.download" : method });
        if (revision.current === request) setUpdate(status);
      }
    } catch (error) {
      if (revision.current === request) setUpdate({ ...update, phase: "error", error: String(error) });
    } finally {
      if (method === "apply") setInstalling(false);
    }
  };
  const dismiss = () => {
    if (downloading) return void run("app.update.cancel");
    revision.current++;
    setUpdate(null);
    void client.request({ method: "app.update.dismiss", version: latest }).catch(() => {});
  };
  const secondary = downloading ? t("common.update.cancel") : t("common.update.dismiss");
  return (
    <div className="sb-update" data-phase={phase === "ready" && !ready ? "available" : phase}
      style={downloading ? { "--update-progress": (update.progress ?? 0) + "%" } as CSSProperties : undefined}>
      <button type="button" disabled={busy} title={busy ? label : title}
        onClick={() => supported ? void run(ready ? "apply" : "app.update.download") : openOnGitHub(client, url)}>
        <Icon name={icon} />
        <span aria-live="polite">{label}</span>
      </button>
      {(!busy || downloading) && <button type="button" aria-label={secondary} title={secondary} onClick={dismiss}>
        <Icon name="close" />
      </button>}
    </div>
  );
}

export function Sidebar({
  client,
  conversations,
  selected,
  open,
  directory,
  connected,
  onSelect,
  onNewChat,
  onNewBot,
  onBotSettings,
  creatingBot,
  onToggle,
  onNewRecent,
  usageOpen,
  onUsage,
  onAddProject,
  onSettings,
  onConnect,
  onSearch,
  imagine = false,
  onImagine,
  artifacts = false,
}: {
  client: Client;
  conversations: Conversation[];
  selected: string;
  open: boolean;
  directory: string;
  connected: boolean;
  onSelect: (id: string) => void;
  onNewChat: (cwd?: string) => void;
  /** A new chat without a project, which goes to Recents. */
  onNewRecent: () => void;
  onNewBot: () => void;
  onBotSettings: (id: string) => void;
  creatingBot: boolean;
  onToggle: () => void;
  /** The usage menu: whether it is open, and its toggle from this row's button. */
  usageOpen?: boolean;
  onUsage?: (anchor: HTMLElement) => void;
  onAddProject: () => void;
  onSettings: () => void;
  /** The store and the Wallet. */
  onConnect?: () => void;
  onSearch: () => void;
  /** The Immagini page is in front: New Chat is not. */
  imagine?: boolean;
  onImagine?: () => void;
  /** Artefatti is in front (Artefatti v3): New Chat is not. Reached from the header, ⌘K and ⌥⌘A. */
  artifacts?: boolean;
}) {
  const t = useT();
  const store = sidebarStore(client),
    arrangement = useCell(store.state);
  useEffect(() => void store.load(), [store]);
  const chrome = useCell(chromeState);
  // A window on another Computer (workWhere.ts): «Aggiungi progetto» says why it does nothing there.
  const remote = remoteComputer();
  // The standalone one window (Windows and Linux): the paired Computers' chats and Bots beside this
  // machine's (mergedSidebar.ts). Null everywhere else (macOS, the web build, a window on one
  // Computer): nothing below changes then.
  const unified = useUnifiedWindow();
  const merged = useMemo(() => mergedSidebar(unified, shownView(arrangement.view)), [t, unified, arrangement.view]);
  const remoteBots = useMemo(() => (merged.on ? mergedBots([], unified).remote : []), [merged.on, unified]);
  const mergedDo = useMemo(() => mergedActions(unifiedBridge(), (target) => void showTarget(target), toggleRowMenu), []);
  // Another Computer shown in place of this machine's pages: no local row is the one in front.
  const away = shownPin(unified) !== null;
  const front = away ? "" : selected;
  const pullRequests = useCell(client.pullRequests);
  const [pages, setPages] = useState<Record<string, number>>({});
  // A run that has ended gives its spinner back to the ones that start next.
  useEffect(() => keepRunSlots(conversations), [conversations]);

  const approvals = useCell(client.approvals);
  const attention = useMemo(
    () => new Set(approvals.map((a) => a.conversationId)),
    [approvals],
  );
  // Each chat's own open approvals, by the oldest: since when it waits, and Richiede input's order.
  const asked = useMemo(() => askedChats(approvals), [approvals]);
  // The chats whose started chats are at work: In corso once they have nothing of their own to say.
  const atWork = useMemo(() => chatsAtWork(conversations), [conversations]);
  const [day, setDay] = useState(() => Date.now());
  // Date sections roll over at local midnight. Other views have no timer.
  useEffect(() => {
    if (arrangement.view.groupBy !== "date") return;
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    const timer = setTimeout(
      () => setDay(Date.now()),
      next.getTime() - Date.now() + 20,
    );
    return () => clearTimeout(timer);
  }, [arrangement.view.groupBy, day]);
  // The chats held among Completate (docs/sidebar.md «Activity»): one machine for the client,
  // shared with the moveset's order (sidebarState.ts `sidebarHeld`), stepped in the very render
  // that changes the open chat or the chats, so neither the chat opened nor the one left leaves
  // Completate for a frame. The step is the same however often it runs on the same data.
  const held = sidebarHeld(client);
  const wake = held.step(conversations, selected, Date.now());
  const heldKey = held.ids().join(",");
  // «Per dopo» keeps a chat taken up while the person is on it (`LaterHeld`), by the same rule:
  // stepped in the same render, gone at the same rest.
  const keeping = laterHeld(client);
  const keepWake = keeping.step(arrangement, conversations, selected, Date.now());
  const kept = keeping.kept();
  const keptKey = kept.map((k) => k.id).join(",");
  const settles = wake === null ? keepWake : keepWake === null ? wake : Math.min(wake, keepWake);
  // Its one wake: a step and a render when the chats left are to go down, together.
  const [, rested] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (settles === null) return;
    const timer = setTimeout(rested, Math.max(0, settles - Date.now()));
    return () => clearTimeout(timer);
  }, [settles]);
  // «Per dopo»'s one timer (docs/sidebar.md «Per dopo»): the switch's number and dot, the rows'
  // bookmarks and the third view's groups change only when a reminder comes, so the sidebar wakes
  // once, at the next one to come, and never with none to come.
  const [laterNow, setLaterNow] = useState(() => Date.now());
  // `laterNow` says when a reminder came; each reading takes the time it is made at.
  /* eslint-disable react-hooks/exhaustive-deps */
  const count = useMemo(() => (remote ? NOTHING_SAVED : laterCount(conversations, arrangement, Date.now())), [conversations, arrangement, laterNow]);
  const laterMarks = useMemo(() => {
    const now = Date.now();
    return new Map<string, LaterMark>(remote ? [] : arrangement.later.map((l) => [l.id, laterDue(l, now) ? "due" : "saved"]));
  }, [arrangement.later, laterNow]);
  /* eslint-enable react-hooks/exhaustive-deps */
  // At the next reminder, or as soon as the page comes back after it (a sleep stops the timer's clock).
  useEffect(() => wakeAt(count.next, () => setLaterNow(Date.now())), [count.next, laterNow]);
  const shown = shownOf(shownView(arrangement.view));
  const stop = sidebarStop(shownView(arrangement.view));
  const laterSaid = useId();
  const { pinned, groups, hasActive } = useMemo(
    () =>
      buildSidebarView(
        conversations,
        arrangement,
        directory,
        attention,
        pullRequests,
        Date.now(),
        held,
        asked,
      ),
    // `heldKey` says when the held set changed; `held` is the one machine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      t,
      conversations,
      arrangement,
      directory,
      attention,
      pullRequests,
      day,
      heldKey,
      asked,
    ],
  );
  // «Per dopo»: its three groups (`laterGroups`), drawn by Activity's list with their own rows.
  const laterView = useMemo(
    () => {
      if (stop !== "later") return null;
      const listed = laterGroups(conversations, arrangement, attention, pullRequests, Date.now(), held, kept);
      return {
        groups: listed.map((g): SidebarGroup => ({ id: g.id, label: g.label, chats: g.rows.map((r) => r.chat), forks: {} })),
        rows: new Map(listed.flatMap((g) => g.rows.map((r) => [r.chat.id, r] as const))),
      };
    },
    // `laterNow` moves a reminder come into «Ora»; `heldKey` and `keptKey` say when the held changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, stop, conversations, arrangement, attention, pullRequests, laterNow, heldKey, keptKey],
  );
  const projects = useMemo(
    () => groups.filter((g) => g.cwd).map((g) => ({ ...g, cwd: g.cwd! })),
    [groups],
  );
  const pinnedSet = useMemo(
    () => new Set(arrangement.pinned),
    [arrangement.pinned],
  );
  const [showAllFor, setShowAllFor] = useState("");
  const showAll =
    showAllFor === `${shown}:${arrangement.view.filter}`;
  // A view/filter change restores the bounded five-row previews.
  useEffect(() => {
    setPages({});
    hoverCards.remove();
  }, [shown, arrangement.view.filter]);
  const expandAll = () => {
    store.expandGroups();
    setShowAllFor(`${shown}:all`);
  };

  // Scroll fades appear only on the side that actually has more to show.
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => {
      // The curve's ramp (36px) at most, as the native sidebar's (apps/shell/src/poses.rs `RAMP`).
      el.style.setProperty("--sb-fade-top", `${Math.min(36, el.scrollTop)}px`);
      el.style.setProperty(
        "--sb-fade-bottom",
        `${Math.min(36, el.scrollHeight - el.scrollTop - el.clientHeight)}px`,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  // Project reordering: the header is the handle, six pixels arm the drag.
  const list = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    cwd: string;
    dy: number;
    over: number;
    from: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const beginDrag = (event: React.PointerEvent, cwd: string) => {
    if (event.button !== 0) return;
    const startY = event.clientY;
    const items = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-project]") ?? []),
    ];
    const rects = items.map((el) => el.getBoundingClientRect());
    const from = projects.findIndex((p) => p.cwd === cwd);
    if (from < 0 || !rects[from]) return;
    let active = false;
    const move = (e: PointerEvent) => {
      const dy = e.clientY - startY;
      if (!active && Math.abs(dy) < DRAG_DISTANCE) return;
      active = true;
      hoverCards.remove();
      const min = rects[0]!.top - rects[from]!.top,
        max = rects.at(-1)!.bottom - rects[from]!.bottom,
        clamped = Math.max(min, Math.min(max, dy)),
        centre = rects[from]!.top + rects[from]!.height / 2 + clamped;
      // The landing index is the number of other folders above the dragged centre.
      const over = rects.filter(
        (r, i) => i !== from && centre > r.top + r.height / 2,
      ).length;
      setDrag({ cwd, dy: clamped, over, from });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!active) return;
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false));
      setDrag((d) => {
        if (d && d.over !== d.from) {
          const order = projects.map((p) => p.cwd);
          order.splice(d.over, 0, ...order.splice(d.from, 1));
          store.setProjectOrder(order);
        }
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  // Only the folder in hand moves; the others hold still and a line marks the slot.
  const dropEdge = (index: number) =>
    !drag || drag.over === drag.from || drag.over !== index
      ? null
      : drag.over > drag.from
        ? "after"
        : "before";

  // Changing view slides the lists sideways: a copy of the old one leaves on one
  // side while the new one comes in from the other, in the switch's order. A switch
  // during a switch starts from where things are drawn: the new copy leaves from where
  // the live list was; back to the view the old copy shows, the live list comes from
  // where that copy was; to a third view, it comes in from its own side while the old
  // copy goes on leaving.
  const slide = useRef<{
    ghost: HTMLElement;
    /** The view the copy shows. */
    view: Shown;
    dir: number;
    animations: Animation[];
    /** Where the copy and the live list start, when a switch took over another (live: null, from its side). */
    from: { ghost: number; live: number | null } | null;
  } | null>(null);
  /** Shows one of the switch's stops (Projects, Activity, «Per dopo»), sliding. */
  const switchView = (to: SidebarStop) => {
    const current = shownOf(shownView(store.state.get().view)),
      target = STOP_SHOWS[to];
    if (current === target) return;
    const from = list.current,
      scroll = scroller.current;
    const prev = slide.current;
    const back = prev?.view === target;
    const midway = prev?.animations.length && from ? { ghost: drawnX(from), live: back ? drawnX(prev.ghost) : null } : null;
    if (prev && midway && !back) {
      // The old copy shows neither list now: it goes on leaving and leaves by itself.
      prev.animations[1]?.cancel();
    } else {
      prev?.animations.forEach((a) => a.cancel());
      prev?.ghost.remove();
    }
    slide.current = null;
    if (from && scroll && !reducedMotion()) {
      const ghost = document.createElement("div");
      ghost.className = "sb-view-ghost";
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      ghost.append(...[...from.children].map((n) => n.cloneNode(true)));
      // Only the visible part travels: it keeps the scroll height still.
      const top = from.offsetTop;
      Object.assign(ghost.style, {
        top: `${top}px`,
        left: `${from.offsetLeft}px`,
        width: `${from.offsetWidth}px`,
        height: `${Math.max(0, Math.min(from.offsetHeight, scroll.scrollTop + scroll.clientHeight - top))}px`,
      });
      slide.current = {
        ghost,
        view: current,
        dir: VIEW_ORDER.indexOf(target) > VIEW_ORDER.indexOf(current) ? 1 : -1,
        animations: [],
        from: midway,
      };
    }
    if (viewSwitch.current) viewSwitch.current.dataset.slide = "1";
    store.setView(stopView(to));
  };
  useLayoutEffect(() => {
    const s = slide.current,
      to = list.current,
      scroll = scroller.current;
    if (!s || !to || !scroll || s.animations.length) return;
    to.before(s.ghost);
    const travel = scroll.clientWidth,
      timing = { duration: T.slide, easing: EASE };
    s.animations = [
      s.ghost.animate(
        [
          { transform: `translate3d(${s.from?.ghost ?? 0}px,0,0)` },
          { transform: `translate3d(${-s.dir * travel}px,0,0)` },
        ],
        timing,
      ),
      to.animate(
        [
          { transform: `translate3d(${s.from?.live ?? s.dir * travel}px,0,0)` },
          { transform: "translate3d(0,0,0)" },
        ],
        timing,
      ),
    ];
    void s.animations[0]!.finished.then(
      () => {
        s.ghost.remove();
        if (slide.current === s) slide.current = null;
      },
      () => {},
    );
  }, [shown]);
  useEffect(
    () => () => {
      slide.current?.animations.forEach((a) => a.cancel());
      slide.current?.ghost.remove();
    },
    [],
  );
  const switchViewRef = useRef(switchView);
  switchViewRef.current = switchView;
  const dragging = useRef(false);
  dragging.current = !!drag;
  // Two fingers sideways over the chat list: one stop to the right (Projects ›
  // Activity › «Per dopo») or to the left. The first few pixels decide; the rest
  // of that gesture and its momentum stay on that axis.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let x = 0, y = 0, quiet = 0, switched = 0;
    let horizontal: boolean | undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      clearTimeout(quiet);
      quiet = window.setTimeout(() => {
        x = y = switched = 0;
        horizontal = undefined;
      }, SWIPE_QUIET_MS);
      // The DOM has no touch phases. A clear reversal can start a new gesture immediately.
      if (switched && e.deltaX * switched <= -SWIPE_DISTANCE && Math.abs(e.deltaX) > 2 * Math.abs(e.deltaY)) {
        x = y = switched = 0;
        horizontal = undefined;
      }
      if (horizontal === false) return;
      if (dragging.current || (e.target as Element | null)?.closest?.(".cc-bots-wrap, .sb-pinned")) {
        horizontal = false;
        return;
      }
      x += e.deltaX;
      y += e.deltaY;
      const sideways = Math.abs(x) > 2 * Math.abs(y);
      if (horizontal === undefined && Math.abs(x) + Math.abs(y) >= 10) horizontal = sideways;
      if ((horizontal ?? sideways) && e.cancelable) e.preventDefault();
      if (!horizontal || switched || Math.abs(x) < SWIPE_DISTANCE) return;
      switched = Math.sign(x);
      // One stop a gesture, in the switch's order, none past its ends (`sidebarStep`).
      const to = sidebarStep(shownView(store.state.get().view), x > 0 ? 1 : -1);
      if (to && (to !== "later" || !remoteComputer())) switchViewRef.current(to);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      clearTimeout(quiet);
    };
  }, []);
  // The switch's highlight slides with the lists; it jumps when the view comes
  // from elsewhere (the saved one at launch, the menu).
  const viewSwitch = useRef<HTMLDivElement>(null);
  const placePill = (animate: boolean) => {
    const el = viewSwitch.current,
      pill = el?.querySelector<HTMLElement>(".sb-view-pill");
    if (!el || !pill) return;
    const on = el.querySelector<HTMLElement>('button[aria-pressed="true"]');
    if (!animate) pill.style.transition = "none";
    el.style.setProperty("--sb-pill-x", `${on?.offsetLeft ?? 0}px`);
    el.style.setProperty("--sb-pill-w", `${on?.offsetWidth ?? 0}px`);
    el.dataset.pill = on ? "on" : "off";
    if (!animate) {
      void pill.offsetWidth;
      pill.style.transition = "";
    }
  };
  // Measure before placing the pill, including when switching to Projects adds a tool.
  useLayoutEffect(() => {
    const tabs = viewSwitch.current;
    if (!tabs) return;
    fitViewHeader(tabs);
    placePill(tabs.dataset.slide === "1");
    delete tabs.dataset.slide;
  }, [shown, count.saved, count.due, t]);
  useLayoutEffect(() => {
    const tabs = viewSwitch.current;
    if (!tabs || typeof ResizeObserver === "undefined") return;
    const resize = () => {
      if (!tabs.isConnected) return;
      fitViewHeader(tabs);
      placePill(false);
    };
    void document.fonts?.ready.then(resize);
    const ro = new ResizeObserver(resize);
    ro.observe(tabs.closest(".sb-view-header")!);
    ro.observe(tabs);
    return () => ro.disconnect();
  }, []);

  // A project's "⋯" (the board's): Nuova chat, Fissa, Modifica (not in Cadrega
  // yet, dimmed as Codex dims what it cannot do), Mostra nel Finder; Rimuovi.
  const projectMenu = (cwd: string) => {
    const pinnedProject = arrangement.pinnedProjects.includes(cwd);
    return [
      {
        label: t("chat.shared.newChat"),
        glyph: menuGlyph("newThread"),
        onSelect: () => onNewChat(cwd),
      },
      {
        label: pinnedProject ? t("chat.shared.unpin") : t("chat.shared.pinProject"),
        glyph: menuGlyph(pinnedProject ? "pinFilled" : "pin"),
        onSelect: () => store.togglePinProject(cwd),
      },
      {
        label: t("chat.shared.editProject"),
        glyph: menuGlyph("settings"),
        disabled: true,
      },
      {
        label: t("sidebar.sidebar.showInFinder"),
        glyph: menuGlyph("folderOpen"),
        disabled: !window.cadregaDesktop?.openWith,
        onSelect: () =>
          void window.cadregaDesktop
            ?.openWith?.("finder", cwd)
            .catch((error) =>
              client.error.set(
                String(error).replace(
                  /^Error: (Error invoking remote method '[^']+': )?(Error: )?/,
                  "",
                ),
              ),
            ),
      },
      { kind: "separator" as const },
      {
        label: t("sidebar.sidebar.removeProject"),
        onSelect: () => {
          store.hideProject(cwd);
          if (conversations.some((c) => c.id === selected && c.cwd === cwd))
            onNewChat();
        },
      },
    ];
  };
  // What every chat's row needs from here (SidebarChatRow.tsx): its menu (ChatMenu.tsx), with the
  // applications that open a folder and the fork's way for started chats, read as a menu opens.
  const [apps, setApps] = useState<Opener[]>([]);
  useEffect(() => {
    let live = true;
    void loadOpeners().then((list) => live && setApps(list));
    return () => void (live = false);
  }, []);
  const forkChats = useForkChats(client, !!useCell(rowMenu));
  const host: RowHost = {
    selected: front,
    dragging: !!drag,
    onSelect,
    menuFor: (c, archives) =>
      chatRowMenuItems({
        client,
        conversation: c,
        apps,
        forkChats,
        pinned: pinnedSet.has(c.id),
        archives,
        archive: (ids) => {
          store.archive(ids);
          // Codex leaves an archived chat for a new one.
          if (ids.includes(selected)) onNewChat();
        },
        onSelect,
      }),
  };
  /** What a row's state column leads with: its own state (`ownStatus`). */
  const statusFor = (c: Conversation): Status | null => {
    return rowStatus(c, ownStatus(c, attention, held, atWork));
  };
  const leadOf = (c: Conversation) => {
    const status = statusFor(c);
    return status ? <StatusGlyph status={status} /> : null;
  };
  const prOf = (id: string) => currentPullRequest(pullRequests[id])?.pullRequest;
  // The chats each chat's agent started, at the end of its row: once for the whole list.
  const orchestras = useMemo(() => sidebarOrchestras(conversations), [conversations]);
  /** A chat alone: Pinned keeps no state column when there is no state; Projects always keeps it. */
  const chatRow = (c: Conversation, variant: "pinned" | "project") => {
    const lead = leadOf(c);
    return (
      <ChatRow
        key={c.id}
        c={c}
        host={host}
        lead={variant === "pinned" && !lead ? false : lead}
        level="solo"
        later={laterMarks.get(c.id)}
        pr={prOf(c.id)}
        orchestra={orchestras.get(c.id)}
        suffix={variant === "pinned" && !c.projectless && arrangement.view.metadata ? basename(c.cwd) : undefined}
      />
    );
  };
  const deckOf = (head: Conversation, forks: Conversation[], open: boolean) => sidebarDeck(head, forks, open, selected, attention, held, atWork);
  /** A fork family as a deck. Of the forks still in it, the one that wants the person most lends
   * its state to the original when the original's own wants less. */
  const familyRow = (head: Conversation, forks: Conversation[], open: boolean) => {
    const deck = deckOf(head, forks, open);
    const lender = deck.lends ? forks.find((f) => f.id === deck.lends) : undefined;
    const now = Date.now();
    return (
      <DeckFamily
        key={head.id}
        head={head}
        forks={forks}
        deck={deck}
        open={open}
        onToggle={() => store.toggleFamily(familyOf(head))}
        card={(c, level, tail, rest) => (
          <ChatRow
            c={c}
            host={host}
            lead={leadOf(level === "originale" && lender ? lender : c)}
            level={level}
            later={laterMarks.get(c.id)}
            pr={prOf(c.id)}
            orchestra={orchestras.get(c.id)}
            // A fork's tail is its age, on the right thread: the forks' ages make one column.
            tail={level === "fork" ? <span className="fr-age">{relativeTime(c.updatedAt, now)}</span> : tail}
            tailRest={rest}
            // Folded, the original's Archivia takes the whole family, as the shell's does.
            archives={level === "originale" && !open ? [head.id, ...forks.map((f) => f.id)] : undefined}
          />
        )}
      />
    );
  };
  const markOf = (c: Conversation): Mark | null => {
    const status = statusFor(c);
    return status ? { key: status.runId ? `run:${status.runId}` : `${status.tone}:${status.still ?? ""}`, label: status.label, glyph: <StatusGlyph status={status} /> } : null;
  };

  return (
    <aside
      id="sidebar"
      aria-label={t("sidebar.sidebar.mainNavigation")}
      aria-hidden={!open}
      inert={!open}
      style={{ ...motionVars, ...endVars }}
      onPointerDown={() => hoverCards.remove()}
    >
      {open && chrome.mode !== "rail" && <SidebarBotLight client={client} conversations={conversations} />}
      <div
        className={`sidebar-top ${window.cadregaDesktop ? "native-titlebar" : ""}`}
      >
        <span className="traffic-lights" aria-hidden="true">
          <span className="tl-red" />
          <span className="tl-yellow" />
          <span className="tl-green" />
        </span>
        <BrandName />
        <span className="sidebar-top-tools">
          {onUsage && (
            <UsageButton
              className="icon-button"
              open={!!usageOpen}
              onToggle={onUsage}
            />
          )}
          <IconButton
            name="sidebar"
            label={t("sidebar.sidebar.toggleSidebarB")}
            onClick={onToggle}
          />
        </span>
      </div>
      <nav className="sb-nav">
        <div className="sb-new-chat">
          <button
            type="button"
            className={`sb-row sb-primary ${!front && !imagine && !artifacts && !away ? "is-active" : ""}`}
            onClick={() => onNewChat()}
          >
            <span className="sb-leading">
              <SideIcon name="newThread" size={18} />
            </span>
            <span className="sb-label">{t("sidebar.navigation.newChat")}</span>
            <span className="sb-kbd-group">
              <kbd>⌘</kbd>
              <kbd>N</kbd>
            </span>
          </button>
        </div>
      </nav>
      <div
        className="sb-scroll"
        ref={scroller}
        onScroll={() => hoverCards.remove()}
      >
        <div className="sb-scroll-content">
          {/* In the rail layout the section folds away: the Bots are on the left. */}
          <div
            className="cc-bots-wrap"
            inert={chrome.mode === "rail" || !open}
            aria-hidden={chrome.mode === "rail" || !open}
          >
            <div className="cc-bots-inner">
              <BotSidebar
                client={client}
                conversations={conversations}
                selected={front}
                pinned={arrangement.pinned}
                creating={creatingBot}
                onSelect={onSelect}
                onNewBot={onNewBot}
                onTogglePin={(id) => store.togglePin(id)}
                onBotSettings={onBotSettings}
                remote={remoteBots}
                onRemote={(bot) => mergedDo.select({ kind: "computer", pin: bot.pin, botId: bot.id, action: "bot" })}
              />
            </div>
          </div>
          {pinned.length > 0 && (
            <div className="sb-pinned">
              <div className="sb-section-label is-plain">
                <span>{t("sidebar.sidebar.pinned")}</span>
              </div>
              <div className="sb-list">
                {pinned.map((c) => chatRow(c, "pinned"))}
              </div>
            </div>
          )}
          <div className="sb-section-header sb-view-header">
            <div className="sb-section-label">
              <div
                ref={viewSwitch}
                className="sb-view-switch"
                role="group"
                aria-label={t("sidebar.sidebar.quickChatView")}
              >
                <span className="sb-view-pill" aria-hidden="true" />
                {(
                  [
                    ["projects", t("chat.shared.projects")],
                    ["activity", t("sidebar.sidebar.activity")],
                  ] as const
                ).map(([to, label]) => (
                  <button
                    key={to}
                    type="button"
                    aria-pressed={stop === to}
                    onClick={() => switchView(to)}
                  >
                    {label}
                  </button>
                ))}
                {/* «Later» by default (word alone, no count); falls back to compact bookmark + count
                    when the sidebar is narrow; the amber dot shows while a reminder has come. */}
                {!remote && <button
                  type="button"
                  className="sb-view-later"
                  aria-pressed={stop === "later"}
                  aria-label={t("chat.shared.later")}
                  aria-describedby={laterSaid}
                  data-tip={t("chat.shared.later")}
                  data-tip-style="cc"
                  onClick={() => switchView("later")}
                >
                  <span className="sb-view-later-label">{t("sidebar.sidebar.later")}</span>
                  <span className="sb-view-later-compact">
                    <SideIcon name="later" ink={BOOKMARK_INK} />
                    {count.saved > 0 && <span className="sb-view-later-n">{count.saved}</span>}
                  </span>
                  {count.due > 0 && <span className="sb-view-later-dot" />}
                  <span id={laterSaid} hidden>
                    {laterWords(count.saved, count.due)}
                  </span>
                </button>}
              </div>
            </div>
            <div className="sb-view-end">
              <button
                type="button"
                className="sb-icon-button sb-view-button"
                aria-label={t("sidebar.sidebar.organizeChats")}
                aria-haspopup="menu"
                data-tip={t("sidebar.sidebar.organizeChats")}
                data-tip-style="cc"
                onClick={(e) =>
                  toggleRowMenu({
                    anchor: e.currentTarget,
                    label: t("sidebar.sidebar.organizeChats"),
                    items: sidebarViewMenu(store, expandAll, merged.on ? !!arrangement.view.byComputer : undefined),
                  })
                }
              >
                <SideIcon name="filter" size={18} />
              </button>
              {stop === "projects" && (
                <button
                  type="button"
                  className="sb-icon-button"
                  aria-label={t("sidebar.sidebar.addProject")}
                  // A window on another Computer: a folder chosen here means nothing there (docs/connect.md).
                  data-tip={remote ? t("chat.shared.addProjectsOnInItsCadregaWindow", { remote }) : t("sidebar.sidebar.addProject")}
                  data-tip-style="cc"
                  aria-disabled={remote ? true : undefined}
                  onClick={remote ? undefined : onAddProject}
                >
                  <SideIcon name="plus" size={18} />
                </button>
              )}
              <button
                type="button"
                className="sb-icon-button"
                aria-label={t("sidebar.navigation.search")}
                data-tip={t("chat.shared.search")}
                data-tip-keys="⌘K"
                data-tip-style="cc"
                onClick={onSearch}
              >
                <SideIcon name="search" size={18} />
              </button>
            </div>
          </div>
          {arrangement.view.filter !== "all" && (
            <button
              type="button"
              className="sb-filter-chip"
              aria-label={t("sidebar.sidebar.removeFilter", { value: FILTER_LABELS[arrangement.view.filter] })}
              onClick={() => store.setView({ filter: "all" })}
            >
              <span>{FILTER_LABELS[arrangement.view.filter]}</span>
              <span aria-hidden="true">×</span>
            </button>
          )}
          {merged.byComputer && <ComputerHead computer={{ here: true, name: t("sidebar.sidebar.thisComputer") }} />}
          <div className="sb-projects" ref={list}>
            {laterView ? (
              laterView.groups.length ? (
                <ActivityList
                  key="later"
                  groups={laterView.groups}
                  state={arrangement}
                  store={store}
                  host={host}
                  hasActive={false}
                  asked={asked}
                  pullRequest={prOf}
                  orchestras={orchestras}
                  markOf={markOf}
                  statusOf={(c) => sidebarStatus(c, attention, held, atWork)}
                  pages={pages}
                  setPage={(id, page) => setPages((p) => ({ ...p, [id]: page }))}
                  // The list is whole: no «Show more».
                  showAll
                  scrollElement={scroller}
                  root={list}
                  row={(c) => {
                    const r = laterView.rows.get(c.id)!;
                    return (
                      <ActivityRow
                        key={c.id}
                        c={c}
                        status={sidebarStatus(c, attention, held, atWork)}
                        mark={markOf(c)}
                        asked={asked.get(c.id)}
                        pr={prOf(c.id)}
                        orchestra={orchestras.get(c.id)}
                        line={{ note: r.later.note, time: <LaterTime row={r} /> }}
                        host={host}
                      />
                    );
                  }}
                />
              ) : count.saved === 0 ? (
                <p className="sb-later-empty">
                  <EmptyGlyph kind="later" size={42} />
                  <span>{t("sidebar.sidebar.nothingForLater")}</span>
                  <small>{t("sidebar.sidebar.fromAChatsMenu")}</small>
                </p>
              ) : (
                // Saved chats, and the filter leaves out every one: the filter's sentence, Pinned or not.
                <p className="sb-empty">{emptyFilteredLabel()}</p>
              )
            ) : arrangement.view.groupBy === "project" ? (
            <SidebarGroups
              groups={groups}
              state={arrangement}
              store={store}
              selected={selected}
              pages={pages}
              setPage={(id, page) => setPages((p) => ({ ...p, [id]: page }))}
              showAll={showAll}
              dragging={drag}
              dropEdge={dropEdge}
              beginDrag={beginDrag}
              suppressClick={() => suppressClick.current}
              projectMenu={projectMenu}
              onNewChat={onNewChat}
              onNewRecent={onNewRecent}
              chat={(c) => chatRow(c, "project")}
              family={familyRow}
              familySize={(head, forks, isOpen) => familyHeight(ROW, deckOf(head, forks, isOpen))}
              renderRun={(runId) => <RunIndicator runId={runId} />}
              scrollElement={scroller}
            />
            ) : (
              <ActivityList
                key="groupings"
                groups={groups}
                state={arrangement}
                store={store}
                host={host}
                hasActive={hasActive}
                asked={asked}
                pullRequest={prOf}
                orchestras={orchestras}
                markOf={markOf}
                statusOf={(c) => sidebarStatus(c, attention, held, atWork)}
                pages={pages}
                setPage={(id, page) => setPages((p) => ({ ...p, [id]: page }))}
                showAll={showAll}
                scrollElement={scroller}
                root={list}
                laterOf={(id) => laterMarks.get(id)}
              />
            )}
          </div>
          {!laterView && !groups.length && !pinned.length && !(merged.on && !merged.byComputer && merged.groups.length) && (
            arrangement.view.filter !== "all" ? (
              <p className="sb-empty">{emptyFilteredLabel()}</p>
            ) : arrangement.view.groupBy === "project" ? (
              <div className="sb-empty-state">
                <EmptyGlyph kind="projects" size={42} />
                <span>{t("sidebar.sidebar.noProjectsYet")}</span>
                <small>{t("sidebar.sidebar.chooseAFolderToStart")}</small>
              </div>
            ) : (
              <div className="sb-empty-state">
                <EmptyGlyph kind="activity" size={42} />
                <span>{t("sidebar.sidebar.noChatsYet")}</span>
                <small>{t("sidebar.sidebar.yourConversationsWillAppearHere")}</small>
              </div>
            )
          )}
          {/* The paired Computers, after this machine's list (the one window only). */}
          {!laterView && <MergedComputers merged={merged} actions={mergedDo} />}
        </div>
      </div>
      {/* Its own block, not the footer's: in the rail layout the footer leaves. */}
      {imagine && (
        <div className="sb-imagine">
          <ImagineRecent client={client} />
        </div>
      )}
      {!remote && connected && chrome.mode !== "rail" && <SidebarUpdate client={client} />}
      <div className="sb-footer">
        <button
          type="button"
          className="sb-row sb-primary"
          onClick={onSettings}
        >
          <span className="sb-leading">
            <SideIcon name="settings" size={18} />
          </span>
          <span className="sb-label">{t("sidebar.navigation.settings")}</span>
          {!connected && <span className="sb-footer-note">{t("sidebar.sidebar.connecting")}</span>}
        </button>
        {/* Between Settings and Connect, as the native sidebar has it (apps/shell sidebar `footer`). */}
        {onImagine && (
          <button
            type="button"
            className={`sb-new-images ${imagine ? "is-on" : ""}`}
            aria-label={t("chat.shared.images")}
            aria-current={imagine ? "page" : undefined}
            data-tip={t("chat.shared.images")}
            data-tip-keys="⌘I"
            data-tip-style="cc"
            onClick={onImagine}
          >
            <SideIcon name="imagine" size={18} />
          </button>
        )}
        {onConnect && (
          <button type="button" className="sb-connect" onClick={onConnect}>
            <CadregaMcpActivityGlyph size={15} />
            <span>Connect</span>
          </button>
        )}
      </div>
    </aside>
  );
}
