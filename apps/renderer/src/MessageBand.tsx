import { intlLocale, t, useT } from "./i18n";
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { Client } from "@cadrega/client";
import type { Item } from "@cadrega/contracts";
import { MESSAGE_KIND_LABEL, cardDropped, cardKind, cardText, messageEssence, type TranscriptRow } from "../../../packages/client/src/work-log";
import { appearanceStore } from "./appearance";
import { PeerFaces, peerName } from "./bots/BotPeers";
import { CxMenu, type CxItem } from "./CxMenu";
import { modelStore } from "./models";
import { ChatMark, useOpenSide } from "./orchestraChats";
import {
  CARD_WIDTH,
  FIT,
  FIT_NAME,
  APPEAR_MS,
  SLIDE_MS,
  accountPreset,
  arrivalKeyframes,
  arrivals as arrivalsOf,
  bandFit,
  fitFor,
  headWidths,
  isOrchestraCard,
  splitName,
  textWidth,
  timeText,
  type Arrival,
  type ArrivalBox,
  type Fit,
} from "./orchestraCard";
import { providerEntries, type ProviderEntry } from "./providers";
import { Icon, useCell, useConversationsIn } from "./ui";
import { useDisclosure } from "./WorkLog";
import { MEMORY_WORD, STATE_WORD } from "./orchestraWords";
import { bandLayout, isFreshCard, openWidth, type DisclosureState } from "./workLogRules";
import "./message-cards.css";

const Markdown = lazy(() => import("./MarkdownContent"));

type Band = Extract<TranscriptRow, { type: "messages" }>;
/** What a sent card's right side reads: the latest DELEGATION row of each chat, by peer (§7 v). */
export type LatestSent = ReadonlyMap<string, string>;
/** Where a card's menu opens: under its control, or (a right click) at the pointer. */
type MenuAt = { anchor: HTMLElement; point?: { x: number; y: number } };

/** The 16 px inset on each side of a band (docs/timeline.md, «Carte»). */
const INSET = 16;
const GLIMPSE = 700;

/**
 * A band of messages between chats: cards side by side, received at the left, sent at the
 * right, wrapping when the line is full; an extended card takes a line of its own, in its place.
 * Each card keeps its state under `card:<item id>` in the chat's disclosures.
 *
 * A card with Orchestra's agents is v7's (orchestraCard.ts, «Luce + scritte», «Provider a
 * colori»): the chat's provider mark in its colour with an arrow badge (↗ sent, ↙ received), its
 * name, its state and time. Two targets: the head opens the chat (when it is here), the sheet
 * extends and reduces the card; its menu opens on a right click. A Bot's or a group's card keeps
 * its own head and its «⋯». Cards that have just come enter as v7 brings them (`arrivals`).
 */
export const MessageBand = memo(function MessageBand({
  row,
  client,
  disclosures,
  latest,
  onOpen,
}: {
  row: Band;
  client: Client;
  disclosures: DisclosureState;
  latest: LatestSent;
  onOpen?: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(0, el.clientWidth - 2 * INSET));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const layout = bandLayout(width, row.ids.length);
  // The accounts' colours, read once for the band (Settings › Provider).
  const catalog = useCell(modelStore(client).catalog);
  const prefs = useCell(appearanceStore(client).state).providers;
  const accounts = useMemo(() => providerEntries(catalog, prefs), [catalog, prefs]);
  // Each closed Orchestra head's own fit: the band's closed heads take the furthest of them.
  const [fits, setFits] = useState<ReadonlyMap<string, Fit>>(() => new Map());
  const reportFit = useCallback(
    (id: string, fit: Fit | undefined) =>
      setFits((was) => {
        if (was.get(id) === fit) return was;
        const next = new Map(was);
        if (fit === undefined) next.delete(id);
        else next.set(id, fit);
        return next;
      }),
    [],
  );
  const closedFit = bandFit(fits, row.ids);
  // What has just come enters as v7 brings it (orchestraCard.ts `arrivals`), once, among the
  // NEW cards only (§7 x): measured where the band laid them out, before the first paint.
  const seen = useRef<Set<string> | null>(null);
  const last = useRef<Arrival | undefined>(undefined);
  useLayoutEffect(() => {
    const el = box.current;
    seen.current ??= new Set();
    const wall = Date.now();
    const fresh = row.ids.filter((id) => !seen.current!.has(id) && isFreshCard(client.items.get(id)?.get().createdAt, wall));
    for (const id of row.ids) seen.current.add(id);
    if (!el || !fresh.length) return;
    const cards = row.ids.map((id) => el.querySelector<HTMLElement>(`:scope > [data-item-id="${CSS.escape(id)}"]`));
    if (cards.some((c) => !c)) return;
    const left = el.getBoundingClientRect().left + INSET;
    const inner = el.clientWidth - 2 * INSET;
    const tops: number[] = [];
    const boxes: ArrivalBox[] = cards.map((c) => {
      const r = c!.getBoundingClientRect();
      const top = Math.round(r.top);
      if (!tops.includes(top)) tops.push(top);
      return { x: r.left - left, w: r.width, sent: c!.classList.contains("out"), line: tops.indexOf(top) };
    });
    const now = performance.now();
    const before = last.current && last.current.at + APPEAR_MS + SLIDE_MS > now ? last.current : undefined;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const [i, a] of arrivalsOf(boxes, fresh.map((id) => row.ids.indexOf(id)), inner, now, before, reduced)) {
      const { keyframes, duration } = arrivalKeyframes(a.dx, reduced);
      const delay = Math.max(0, a.at - now);
      const card = cards[i]!;
      card.animate?.(keyframes, { duration, delay, fill: "backwards" });
      // Not shown yet: nothing to press, point at or reach by the keyboard where it will be.
      if (delay > 0) {
        card.inert = true;
        window.setTimeout(() => (card.inert = false), delay);
      }
      last.current = a;
    }
  }, [row.ids, client]);
  return (
    <div ref={box} className="message-band" data-direction={row.direction} data-band-id={row.id}>
      {row.ids.map((id, index) => (
        <Card
          key={id}
          id={id}
          index={index}
          count={row.ids.length}
          client={client}
          disclosures={disclosures}
          latest={latest}
          onOpen={onOpen}
          closedWidth={layout.card}
          openWidth={openWidth(width)}
          accounts={accounts}
          closedFit={closedFit}
          reportFit={reportFit}
        />
      ))}
    </div>
  );
});

const clock = (at: number | undefined) =>
  at === undefined ? "" : new Date(at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
/** A view transition where the page has them and motion is welcome; else the change simply happens. */
function change(update: () => void) {
  const doc = document as Document & { startViewTransition?: (fn: () => void) => { finished: Promise<unknown> } };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  const root = document.documentElement;
  root.dataset.cardMorph = "";
  const transition = doc.startViewTransition(() => flushSync(update));
  void transition.finished.finally(() => delete root.dataset.cardMorph);
}

type CardProps = {
  id: string;
  index: number;
  count: number;
  client: Client;
  disclosures: DisclosureState;
  latest: LatestSent;
  onOpen?: (id: string) => void;
  closedWidth: number;
  openWidth: number;
  accounts: readonly ProviderEntry[];
  /** The band's closed Orchestra heads' fit, and where a card says its own. */
  closedFit: Fit;
  reportFit: (id: string, fit: Fit | undefined) => void;
};

function Card(props: CardProps) {
  const cell = props.client.items.get(props.id);
  return cell ? <CardOf {...props} item={useCell(cell)} /> : null;
}

function CardOf({
  item,
  index,
  count,
  client,
  disclosures,
  latest,
  onOpen,
  closedWidth,
  openWidth: wide,
  accounts,
  closedFit,
  reportFit,
}: CardProps & { item: Item }) {
  const t = useT();
  // The chats the card names, the only ones it looks up (its peers): another chat's change draws nothing.
  const conversations = useConversationsIn(client, item.botMessage!.peers);
  const executions = useCell(client.executions);
  const openSide = useOpenSide(client);
  // ⌘ on the press that opens: the chat in front instead of beside (the menu's events come here too).
  const front = useRef(false);
  const [open, toggle] = useDisclosure(`card:${item.id}`, disclosures, false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [morph, setMorph] = useState(false);
  const self = useRef<HTMLDivElement>(null);
  const m = item.botMessage!;
  const out = m.direction === "out";
  const peers = m.peers;
  const peer = peers[0] ?? "";
  const peerChat = conversations.find((c) => c.id === peer);
  const peerIsBot = !!peerChat?.bot || !!peerChat?.group;
  const orchestra = isOrchestraCard(peers, conversations);
  const who = peers.map((id) => peerName(conversations, id, item.title || t("chat.messageBand.aChat"))).join(", ");
  // What it draws and its last line (§7 p): a sent card its message, a received one the longer when whole.
  const shown = cardText(item);
  const { title, rest } = messageEssence(shown.text);
  const kind = cardKind(item, peerIsBot);
  // A sent card says where the chat stands: its latest DELEGATION row its live state, older ones how
  // their turn ended; a send that is no delegation row says how it went (§7 v).
  let state: { word: string; live: boolean; doing?: string } | null = null;
  if (out && !peerIsBot) {
    const delegation = !!item.activity?.chat;
    const presence = delegation && latest.get(peer) === item.id ? executions.find((e) => e.id === peer)?.chat : undefined;
    const status = item.activity?.agentStatus;
    if (!delegation) state = { word: m.joined ? t("chat.messageBand.inItsTurn") : t("chat.messageBand.sent"), live: false };
    // A fork's memory: the state the chat had at the fork, never at work now.
    else if (presence?.state && presence.elsewhere) state = { word: MEMORY_WORD[presence.state].toLowerCase(), live: false };
    else if (presence?.state) state = { word: STATE_WORD[presence.state].toLowerCase(), live: presence.state === "running", doing: presence.doing };
    else if (status === "running" && latest.get(peer) === item.id) state = { word: t("chat.shared.runningLabel"), live: true };
    else if (status === "waiting" && latest.get(peer) === item.id) state = { word: t("chat.messageBand.queued"), live: false };
    else if (status === "completed") state = { word: t("chat.messageBand.finished"), live: false };
    else if (status === "failed") state = { word: t("chat.shared.failed"), live: false };
    else if (status === "stopped") state = { word: t("chat.messageBand.stopped"), live: false };
    else state = { word: t("chat.messageBand.sent"), live: false };
  }
  // A first delivery that was dropped says so, quietly (§7 t); the one delivered after it is the card.
  const dropped = cardDropped(item);
  const word = dropped ? t("chat.messageBand.undelivered") : (state?.word ?? (!out && kind ? MESSAGE_KIND_LABEL[kind] : ""));
  const time = clock(item.createdAt);
  const right = [word, time].filter(Boolean);

  // ── v7 (Orchestra cards only) ────────────────────────────────────────────
  // The head's fit: what it gives up while the chat's name has no room (orchestraCard.ts).
  const closedBox = closedWidth || CARD_WIDTH;
  const wideBox = wide || 560;
  const widths = orchestra ? headWidths(who, word, time, index, count) : undefined;
  const ownClosed: Fit = widths ? fitFor(widths, closedBox, count) : FIT.whole;
  useLayoutEffect(() => reportFit(item.id, orchestra ? ownClosed : undefined), [reportFit, item.id, orchestra, ownClosed]);
  useEffect(() => () => reportFit(item.id, undefined), [reportFit, item.id]);
  const fit: Fit = !widths ? FIT.whole : open ? fitFor(widths, wideBox, count) : (Math.max(ownClosed, closedFit) as Fit);

  const flip = () => {
    setMorph(true);
    change(toggle);
    window.setTimeout(() => setMorph(false), 520);
  };
  const press = (event: MouseEvent<HTMLDivElement>) => {
    // A press on the menu, on a link, or that ends a text selection is that one's.
    if ((event.target as HTMLElement).closest("a, button, [role=menu]")) return;
    if (getSelection()?.toString()) return;
    flip();
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || opensMenu(event)) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      flip();
    }
  };
  // Beside the chat in front, as the present rows open a started chat; with ⌘ in front.
  const go = (id: string) => {
    const chat = conversations.find((c) => c.id === id);
    if (!chat) return;
    const title = chat.bot?.name || chat.title;
    if (onOpen && front.current) return onOpen(id);
    openSide(item.conversationId, id, title, front.current);
  };
  const destinations = peers.filter((id) => id !== item.conversationId);
  const items: CxItem[] = [
    ...(destinations.length > 1
      ? destinations.map((id) => ({
          key: `go:${id}`,
          label: t("chat.messageBand.goTo", { peerName: peerName(conversations, id, t("chat.messageBand.aChat")) }),
          icon: "cxArrowUpRight",
          disabled: !conversations.some((c) => c.id === id),
          onSelect: () => go(id),
        }))
      : [{ key: "go", label: t("chat.messageBand.goToChat"), icon: "cxArrowUpRight", disabled: !conversations.some((c) => c.id === peer), onSelect: () => go(peer) }]),
    { key: "toggle", label: open ? t("chat.messageBand.collapse") : t("chat.messageBand.expand"), icon: open ? "collapseCorners" : "expandCorners", onSelect: flip },
    { kind: "separator", key: "rule" },
    { key: "copy", label: t("chat.messageBand.copyMessage"), icon: "cxCopy", onSelect: () => void navigator.clipboard?.writeText(shown.text).catch(() => {}) },
  ];
  const name = `card-${item.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const menuSheet = menu && (
    <CxMenu
      anchor={menu.anchor}
      point={menu.point}
      items={items}
      label={t("chat.messageBand.theMessage")}
      align="end"
      side="below"
      focusFirst
      onClose={() => {
        setMenu(null);
        self.current?.focus({ preventScroll: true });
      }}
    />
  );
  const body = (
    <>
      <div className="message-card-title">{title}</div>
      {!!rest && (
        <div className="message-card-md">
          <Suspense fallback={<p>{rest.slice(0, GLIMPSE)}</p>}>
            <Markdown text={open ? rest : rest.slice(0, GLIMPSE)} />
          </Suspense>
        </div>
      )}
    </>
  );
  const restLine = (
    <>
      {open && shown.line === "chat" && (
        <button type="button" className="message-card-rest" onClick={() => go(destinations.find((id) => conversations.some((c) => c.id === id)) ?? peer)}>
          {t("chat.messageBand.readTheRestInTheChat")}
        </button>
      )}
      {open && shown.line === "short" && <div className="message-card-rest quiet">{t("chat.messageBand.shortenedText")}</div>}
    </>
  );
  const base = {
    width: open ? wide : closedWidth || undefined,
    ...(open ? { [out ? "marginLeft" : "marginRight"]: `calc(100% - ${wide}px)` } : {}),
    viewTransitionName: morph ? name : undefined,
  };

  if (orchestra) {
    // Its head opens the chats it names that are here (gone, or another Computer's: none): one
    // directly, several by a choice in the card's menu at the head; with none it is no target.
    const reach = destinations.filter((id) => conversations.some((c) => c.id === id));
    const names = reach.map((id) => peerName(conversations, id, t("chat.messageBand.aChat")));
    const canGo = reach.length > 0;
    const choice = reach.length > 1;
    const execution = executions.find((e) => e.id === peer);
    const provider = peerChat?.provider ?? execution?.chat?.provider ?? execution?.provider;
    const preset = accountPreset(accounts, peerChat ?? (provider ? { provider } : undefined));
    const contextMenu = (event: MouseEvent<HTMLDivElement>) => {
      // A right click inside the menu itself (a portal, its events come here) is the menu's.
      if ((event.target as HTMLElement).closest("[role=menu]")) return;
      event.preventDefault();
      // The menu key has no pointer: the menu opens by the card.
      const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
      setMenu({ anchor: event.currentTarget, point });
    };
    const opening = (event: MouseEvent<HTMLDivElement>) => {
      if (getSelection()?.toString()) return;
      event.stopPropagation();
      if (choice) setMenu({ anchor: event.currentTarget });
      else go(reach[0]!);
    };
    const opensOnEnter = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget || event.key !== "Enter" || opensMenu(event)) return;
      event.preventDefault();
      if (choice) setMenu({ anchor: event.currentTarget });
      else go(reach[0]!);
    };
    // ⇧F10, the Menu key, ⌃Return on its head or its sheet: the card's menu, by the card.
    const menuKey = (event: KeyboardEvent<HTMLDivElement>) => {
      if (!opensMenu(event) || !(event.target as HTMLElement).closest(".message-card-head, .message-card-sheet")) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu({ anchor: event.currentTarget });
    };
    return (
      <div
        ref={self}
        className={`message-card ${out ? "out" : "in"} orchestra${open ? " open" : ""}${menu ? " menu-open" : ""}`}
        style={{
          ...base,
          ...(preset ? { ["--mc-agent" as string]: preset.mark, ["--mc-agent-light" as string]: preset.light.mark } : {}),
        }}
        role="article"
        tabIndex={-1}
        aria-label={`${out ? t("chat.messageBand.sentTo") : t("chat.messageBand.receivedFrom")} ${who}${word ? `, ${[word, time].filter(Boolean).join(" · ")}` : ""}: ${title}`}
        data-item-id={item.id}
        data-dropped={dropped || undefined}
        data-fit={FIT_NAME[fit]}
        onContextMenu={contextMenu}
        onKeyDown={menuKey}
        onPointerDownCapture={(event) => void (front.current = event.metaKey)}
        onKeyDownCapture={(event) => void (front.current = event.metaKey)}
      >
        <OrchestraHead
          out={out}
          name={who}
          provider={provider}
          word={word}
          time={fit >= FIT.noTime ? "" : time}
          live={!!state?.live}
          dropped={dropped}
          short={fit >= FIT.noTime || choice}
          tip={state?.doing}
          counter={
            count > 1 && fit < FIT.noCount ? (
              <span className="message-card-count" title={t("chat.messageBand.arrivedTogether")}>
                {index + 1}/{count}
              </span>
            ) : null
          }
          go={
            canGo
              ? {
                  label: choice ? t("chat.messageBand.chooseAChatToOpen", { joinNames: joinNames(names) }) : t("chat.shared.openChat", { label: names[0] }),
                  title: choice ? t("chat.messageBand.chooseAChatToOpen", { joinNames: joinNames(names) }) : t("chat.messageBand.openBesideThisChatToBringIt", { value: names[0] }),
                  onClick: opening,
                  onKeyDown: opensOnEnter,
                }
              : undefined
          }
        />
        <div
          className="message-card-sheet"
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={open ? t("chat.messageBand.collapseMessage") : t("chat.messageBand.expandMessage")}
          aria-keyshortcuts={MENU_KEYS}
          title={open ? t("chat.messageBand.collapse") : t("chat.messageBand.expand")}
          onClick={press}
          onKeyDown={key}
        >
          <div className="message-card-content">{body}</div>
          {restLine}
          <span className="message-card-veil" aria-hidden="true" />
          <svg className="message-card-chevron" viewBox="0 0 24 24" aria-hidden="true">
            <path d={open ? CHEVRON_UP : CHEVRON_DOWN} />
          </svg>
        </div>
        {menuSheet}
      </div>
    );
  }

  // A Bot's or a group's card: as it was.
  return (
    <div
      ref={self}
      className={`message-card ${out ? "out" : "in"}${open ? " open" : ""}${menu ? " menu-open" : ""}`}
      style={base}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      aria-label={`${out ? t("chat.messageBand.to") : t("chat.messageBand.from")} ${who}: ${title}`}
      title={state?.doing ?? undefined}
      data-item-id={item.id}
      data-dropped={dropped || undefined}
      onClick={press}
      onKeyDown={key}
      onPointerDownCapture={(event) => void (front.current = event.metaKey)}
      onKeyDownCapture={(event) => void (front.current = event.metaKey)}
    >
      <div className="message-card-head">
        <span className="message-card-arrow" aria-hidden="true">{out ? "↗" : "↙"}</span>
        <PeerFaces ids={peers} client={client} self={item.conversationId} />
        <span className="message-card-who">
          {out ? "a" : t("chat.shared.for")} {who}
        </span>
        <span className={`message-card-kind${dropped ? " dropped" : ""}`}>
          {state?.live ? <span className="work-shimmer">{right[0]}</span> : right[0]}
          {right.length > 1 && ` · ${right[1]}`}
        </span>
        {count > 1 && (
          <span className="message-card-count" title={t("chat.messageBand.arrivedTogether")}>
            {index + 1}/{count}
          </span>
        )}
      </div>
      <div className="message-card-sheet">
        {body}
        {restLine}
      </div>
      <button
        type="button"
        className="message-card-more"
        aria-label={t("chat.shared.moreActions")}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => {
          event.stopPropagation();
          setMenu(menu ? null : { anchor: event.currentTarget });
        }}
      >
        <Icon name="dots" />
      </button>
      {menuSheet}
    </div>
  );
}

/** The keys that open a card's menu from its head or its sheet (the native ⌃Return and ⇧F10, and the web's Menu key). */
const MENU_KEYS = "Shift+F10 Control+Enter";
const opensMenu = (event: KeyboardEvent) => event.key === "ContextMenu" || (event.shiftKey && event.key === "F10") || (event.ctrlKey && !event.metaKey && event.key === "Enter");
/** «A, B e C», as the transcript joins names (cadrega-transcript `join_names`). */
const joinNames = (names: readonly string[]) => (names.length < 2 ? (names[0] ?? "") : t("chat.messageBand.and", { slice: names.slice(0, -1).join(", "), detail: names[names.length - 1] }));
/** The head's hover words with their 4 px gap and 12 px arrow (cards.rs `go_width`). */
const goWidth = (words: string) => textWidth(words, 12, 550) + 4 + 12;

/** v7's glyphs, in the stroke of its 24 grid (cards.rs `EXT`, `CHEVRON_*`, `BADGE_*`). */
const EXT = "M7 17 17 7M8.5 7H17v8.5";
const CHEVRON_DOWN = "m6.5 9.5 5.5 5.5 5.5-5.5";
const CHEVRON_UP = "m6.5 14.5 5.5-5.5 5.5 5.5";
const BADGE_SENT = "M7 17 17 7M9.5 7H17v7.5";
const BADGE_RECEIVED = "M17 7 7 17M14.5 17H7V9.5";

/**
 * An Orchestra card's head (v7, header 5, «freccia sul provider»): the chat's provider mark in
 * its colour with the arrow's badge on its corner (↗ sent, ↙ received), the chat's name, the word
 * and the time, the counter. With `go` it is the chat's link: under the pointer it lights, the
 * name takes the title's ink, and «Apri la chat ↗» («Apri ↗» once the time went, `short`) stands
 * where the state was.
 */
function OrchestraHead({
  out,
  name,
  provider,
  word,
  time,
  live,
  dropped,
  short,
  counter,
  go,
  tip,
}: {
  out: boolean;
  name: string;
  provider?: string;
  word: string;
  time: string;
  live: boolean;
  dropped: boolean;
  short: boolean;
  counter: ReactNode;
  go?: { label: string; title: string; onClick: (event: MouseEvent<HTMLDivElement>) => void; onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void };
  /** What a sent card's chat is doing: its tip, on the head whether it opens a chat or not. */
  tip?: string;
}) {
  const t = useT();
  const { area, rest } = splitName(name);
  const after = timeText(word, time);
  const words = short ? t("chat.shared.open") : t("chat.shared.openChatLabel");
  return (
    <div
      className="message-card-head"
      title={tip ?? go?.title}
      // The hover's words' width: the name ends before them while the head is under the pointer.
      style={go ? { ["--mc-go-w" as string]: `${Math.ceil(goWidth(words))}px` } : undefined}
      {...(go ? { role: "link", tabIndex: 0, "aria-label": go.label, "aria-haspopup": "menu" as const, "aria-keyshortcuts": MENU_KEYS, onClick: go.onClick, onKeyDown: go.onKeyDown } : {})}
    >
      <span className="message-card-badged" aria-hidden="true">
        <span className="message-card-mark">
          <ChatMark provider={provider} size={16} />
        </span>
        <span className="message-card-badge" data-direction={out ? "out" : "in"}>
          <svg viewBox="0 0 24 24">
            <path d={out ? BADGE_SENT : BADGE_RECEIVED} />
          </svg>
        </span>
      </span>
      <span className="message-card-who">
        <span className="message-card-area">{area}</span>
        {rest}
      </span>
      {(!!word || !!after) && (
        <span className={`message-card-kind${dropped ? " dropped" : ""}`}>
          {!!word && <span className="message-card-word">{live ? <span className="work-shimmer">{word}</span> : word}</span>}
          {!!after && <span className="message-card-time">{after}</span>}
        </span>
      )}
      {counter}
      {go && (
        <span className="message-card-go" aria-hidden="true">
          <span>{words}</span>
          <svg viewBox="0 0 24 24">
            <path d={EXT} />
          </svg>
        </span>
      )}
    </div>
  );
}
