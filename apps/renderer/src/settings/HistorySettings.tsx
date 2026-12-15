import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject, type MouseEvent } from "react";
import NumericText from "@numeric-text/react";
import { Cell, type Client } from "@cadrega/client";
import {
  HISTORY_NAME,
  SEMANTIC_ENGINES,
  semanticDownloadBytes,
  semanticEngine,
  type HistoryMapState,
  type SemanticEngine,
  type SemanticStatus,
} from "@cadrega/contracts";
import { formatDate, formatNumber, t, tPlural, useT } from "../i18n";
import { Icon, useCell, useCellSelector } from "../ui";
import { historySettingsStore } from "./historyStore";
import { Advanced, Button, Group, ModalHero, Row, SectionTabs, Segmented, SubViewHeader, Switch, useSettingsNav } from "./controls";
import { ArchivedChatsList, useArchivedChats } from "./ArchivedChats";
import { ChatTitles } from "./ChatTitles";
import { ModelLogo } from "./HistoryLogos";
import { HistoryMap, MeasureButton, measuredWhen, share, worth } from "./HistoryMap";
import { HistoryMosaic, useHistoryFrame } from "./HistoryMosaic";
import { chatsTree, contentsTree, diskTree, layoutBoxes, nearest, size, type MapMeasure, type MapBox, type MapNode, type Rect } from "./historyTree";
import { decodeMosaic, layoutMosaic, reached, runAt, tally, type MosaicChat, type MosaicTile } from "./mosaicLayout";
import { CompareModels, ModelSheet, indexSummary } from "./SemanticSettings";
import { HistoryActivity } from "./HistoryActivity";
import { Confirm, downloadModel, showSecrets, turnOffHistory, type Ask } from "./HistoryConfirm";
import { useWhileVisible } from "./useWhileVisible";
import "./history.css";

export { historySettingsStore, indexSummary };

// Importing is a flow of its own, loaded when it is first entered.
const ImportSettingsPanel = lazy(() => import("./ImportSettings").then((m) => ({ default: m.ImportSettingsPanel })));

/** A figure as the language in use writes it, grouped even under ten thousand: 5.644 in Italian. */
const n = (value: number) => formatNumber(value, { useGrouping: "always", maximumFractionDigits: 0 });
const percent = (share: number) => `${Math.floor(share * 100)}%`;
const minutes = (seconds: number) => {
  if (seconds < 90) return `${seconds} s`;
  const digits = seconds < 600 ? 1 : 0;
  return `${formatNumber(seconds / 60, { minimumFractionDigits: digits, maximumFractionDigits: digits })} min`;
};
const short = (engine: SemanticEngine) => engine.name.split(",")[0]!;

/** Every model at a glance: whose it is, what it finds, what it costs. One click chooses it, «?» says more. */
function ModelPicker({
  current,
  status,
  disabled,
  onChoose,
  onOpen,
}: {
  current: string | null;
  status: SemanticStatus | null;
  /** History is off: the models are there to read, not to choose. */
  disabled: boolean;
  onChoose: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const t = useT();
  const offered = SEMANTIC_ENGINES.filter((one) => one.kind !== "native" || !status?.engines.find((e) => e.id === one.id)?.unavailable);
  return (
    <div className={`hs-picker${disabled ? " is-off" : ""}`} role="radiogroup" aria-label={t("settings.history.vector.model")}>
      {offered.map((one) => {
        const state = status?.engines.find((e) => e.id === one.id);
        const chosen = !disabled && current === one.id;
        const cost = one.kind === "native" ? t("settings.history.picker.included") : state?.installed ? t("settings.history.picker.downloaded") : size(semanticDownloadBytes(one));
        const name = short(one).replace("Multilingual ", "");
        return (
          <div key={one.id} className="hs-pick" data-chosen={chosen}>
            <button
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={disabled || !!state?.unavailable}
              className="hs-pick-main"
              onClick={() => {
                if (!chosen) onChoose(one.id);
              }}
            >
              <span className="hs-pick-head">
                <ModelLogo engine={one} />
                <strong>{name}</strong>
              </span>
              <span>{t("settings.history.picker.finds", { found: one.measured.found, answers: one.measured.answers })}</span>
              <span>{state?.unavailable ?? `${cost} · ${minutes(one.measured.indexSeconds)}`}</span>
              {one.recommended && <em>{t("settings.history.picker.recommended")}</em>}
            </button>
            <button type="button" className="hs-pick-more" aria-label={t("settings.history.picker.about", { name })} title={t("settings.history.picker.about", { name })} onClick={() => onOpen(one.id)}>
              ?
            </button>
          </div>
        );
      })}
    </div>
  );
}
/** What it holds is followed for as long as it is in sight: `work` now and every `everyMs`, nothing out of sight. */
function InSight({ work, everyMs, children }: { work: () => Promise<unknown> | void; everyMs: () => number | null; children: ReactNode }) {
  const here = useRef<HTMLDivElement>(null);
  useWhileVisible([here], work, everyMs);
  return <div ref={here}>{children}</div>;
}
/** What is true of Vector now, in a sentence. */
function vectorSays(engine: SemanticEngine | undefined, status: SemanticStatus | null, next: SemanticEngine, nextReady: boolean) {
  if (!engine) return nextReady ? t("settings.history.vector.offReady", { name: short(next) }) : t("settings.history.vector.offWords");
  const download = status?.engines.find((e) => e.id === engine.id)?.download;
  if (download) return t("settings.history.vector.downloading", { name: short(engine), percent: percent(download.received / download.total) });
  // Just chosen: what is known so far is about the one before.
  if (status && status.engine !== engine.id) return t("settings.history.vector.starting", { name: short(engine) });
  switch (status?.phase) {
    case "indexing":
      return t("settings.history.vector.indexing", { percent: percent(status.share) });
    case "paused":
      return t("settings.history.vector.paused", { percent: percent(status.share) });
    case "failed":
      return status.error ?? t("settings.history.vector.failed");
    case "ready":
      return t("settings.history.vector.ready", { count: n(status.indexed) });
    default:
      return "";
  }
}
/**
 * Chat e memoria: Cadrega History, the CLI every agent reads the chats with, and around it what a
 * chat is called, how it is drawn, and where it goes when it is put away. The hero shows each chat as a tile,
 * lit as Vector reads its messages, with the two switches everything else depends on;
 * under it «Memoria», «Titoli e trascrizione» and «Archivio», and «Importa chat» as a view of its
 * own. What is out of sight does not run.
 */
export function HistorySettingsPanel({ client }: { client: Client }) {
  const t = useT();
  const nav = useSettingsNav();
  // Its tabs are its own for as long as it is there, in the import view too (which draws none):
  // Settings would else draw that view itself, over this panel.
  const { claimTabs } = nav;
  useLayoutEffect(() => claimTabs(), [claimTabs]);
  return (
    <div className="hs-page">
      {nav.subView === "import" ? (
        <Suspense fallback={<SubViewHeader title={t("settings.import.title")} />}>
          <ImportSettingsPanel client={client} onClose={nav.closeSettings} header />
        </Suspense>
      ) : (
        <HistorySection client={client} />
      )}
    </div>
  );
}

function HistorySection({ client }: { client: Client }) {
  const t = useT();
  const nav = useSettingsNav(),
    tab = nav.activeTab || "memoria";
  const store = historySettingsStore(client),
    settings = useCell(store.state),
    // Only subscribe to the count. Read the selected title and date on demand.
    chatCount = useCellSelector(client.conversations, (list) => list.length);
  const { archived } = useArchivedChats(client);
  const [status, setStatus] = useState<SemanticStatus | null>(null);
  const [map, setMap] = useState<HistoryMapState | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const scene = useRef<HTMLDivElement>(null);
  useEffect(() => void store.load(), [store]);
  const readStatus = async () => setStatus(await client.request<SemanticStatus>({ method: "history.semantic.status" }));
  const readMap = async () => setMap(await client.request<HistoryMapState>({ method: "history.map" }));
  const working = status?.phase === "indexing" || status?.phase === "downloading";
  useWhileVisible([scene], readStatus, () => (working ? 1500 : 8000));
  useWhileVisible([scene], readMap, () => (map?.measuring.length ? 2000 : 60_000));
  // Scrolled past the hero, Vector's sentence and its «Pausa» are still in sight under «Memoria»:
  // then they are what follows Vector, at the hero's own pace, and the hero is when it is back.
  const heroSeen = useRef(true),
    readBelow = useRef(0);
  const followBelow = () => {
    if (heroSeen.current || Date.now() - readBelow.current < (working ? 1400 : 7900)) return;
    readBelow.current = Date.now();
    return readStatus();
  };
  useEffect(() => {
    const el = scene.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => (heroSeen.current = !!entry?.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const contents = map?.contents ?? null;
  const semantic = settings.semantic;
  const engine = semanticEngine(semantic.engine);
  const on = settings.enabled;
  // A choice just made shows at once, not at the next beat.
  useEffect(() => {
    if (status) void readStatus().catch(() => {});
  }, [semantic.engine, semantic.paused, on]);
  // Turning it on: a model already here comes back at once, else the one we recommend.
  const here = status?.engines.find((e) => e.installed && e.indexed > 0 && !e.unavailable) ?? status?.engines.find((e) => e.installed && !e.unavailable && semanticEngine(e.id)?.kind === "model");
  const next = semanticEngine(here?.id) ?? SEMANTIC_ENGINES.find((one) => one.recommended)!;
  const cursor = on && engine && status?.engine === engine.id ? (status.cursor ?? (status.share >= 1 ? Number.MAX_SAFE_INTEGER : 0)) : null;
  const total = contents?.chats ?? chatCount;
  const download = engine ? status?.engines.find((e) => e.id === engine.id)?.download : undefined;
  /** Choosing a model: one already here is used at once, one to download asks first. */
  const chooseModel = (id: string) => {
    const chosen = semanticEngine(id);
    if (!chosen) return;
    const use = () => void store.update({ semantic: { engine: id, paused: false } });
    const needsDownload = chosen.kind === "model" && !status?.engines.find((e) => e.id === id)?.installed;
    if (needsDownload) setAsking(downloadModel(chosen, engine, use));
    else use();
  };
  const sheeted = semanticEngine(sheet);
  return (
    <>
      <HistoryHero
        scene={scene}
        client={client}
        map={map}
        status={status}
        readMap={readMap}
        total={total}
        cursor={cursor}
        on={on}
        engine={engine}
        onHistory={(enabled) => {
          if (enabled) void store.update({ enabled: true });
          else setAsking(turnOffHistory(() => void store.update({ enabled: false })));
        }}
        onVector={(enabled) => {
          if (enabled) chooseModel(next.id);
          else void store.update({ semantic: { engine: null, paused: false } });
        }}
      />
      <SectionTabs {...(archived.length ? { counts: { archivio: archived.length } } : {})} />
      {tab === "memoria" && (
        <>
          <Group
            title={t("settings.history.vector.model")}
            description={on ? vectorSays(engine, status, next, !!here) || t("settings.history.vector.withModel") : t("settings.history.requiresHistory")}
            actions={
              <>
                {on && status?.phase === "indexing" && <Button onClick={() => void store.update({ semantic: { ...semantic, paused: true } })}>{t("settings.history.vector.pause")}</Button>}
                {on && status?.phase === "paused" && <Button onClick={() => void store.update({ semantic: { ...semantic, paused: false } })}>{t("settings.history.vector.resume")}</Button>}
                {on && download && engine && (
                  <Button
                    onClick={() => {
                      void client.request({ method: "history.semantic.cancel", engine: engine.id });
                      void store.update({ semantic: { engine: null, paused: false } });
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                )}
                <span className="hs-powered" title={t("settings.history.vector.poweredTitle")}>
                  {t("settings.history.vector.poweredBy")} <i aria-hidden="true">▙▚</i> <b>{HISTORY_NAME}</b>
                </span>
              </>
            }
            plain
          >
            <InSight work={followBelow} everyMs={() => 1500}>
              <ModelPicker current={engine?.id ?? null} status={status} disabled={!on} onChoose={chooseModel} onOpen={setSheet} />
            </InSight>
          </Group>
          <Group title={t("settings.history.reads.title")} description={t("settings.history.reads.description")}>
            <Row
              id="across-chats"
              title={t("settings.history.across.title")}
              disabled={!on}
              description={
                !on
                  ? t("settings.history.requiresHistory")
                  : settings.acrossChats
                    ? t("settings.history.across.on")
                    : t("settings.history.across.off")
              }
              control={<Switch label={t("settings.history.across.switch")} checked={on && settings.acrossChats} disabled={!on} onChange={(acrossChats) => void store.update({ acrossChats })} />}
            />
            <Row
              id="mask-secrets"
              title={t("settings.history.secrets.title")}
              disabled={!on}
              description={
                !on
                  ? t("settings.history.requiresHistory")
                  : settings.maskSecrets
                    ? t("settings.history.secrets.on")
                    : t("settings.history.secrets.off")
              }
              control={
                <Switch
                  label={t("settings.history.secrets.switch")}
                  checked={on && settings.maskSecrets}
                  disabled={!on}
                  onChange={(maskSecrets) => {
                    if (maskSecrets) void store.update({ maskSecrets: true });
                    else setAsking(showSecrets(() => void store.update({ maskSecrets: false })));
                  }}
                />
              }
            />
          </Group>
          <HistoryActivity client={client} contents={contents} />
          <div className="hs-folds">
            <Advanced lazy title={t("settings.history.compare.title")} hint={t("settings.history.compare.hint")}>
              <CompareModels status={status} current={engine?.id ?? null} onOpen={setSheet} />
            </Advanced>
          </div>
        </>
      )}
      {tab === "titoli" && <ChatTitles client={client} />}
      {tab === "archivio" && (
        <>
          <Group>
            <Row
              leading={
                <span className="hs-lead">
                  <Icon name="stDownload" />
                </span>
              }
              title={t("settings.import.title")}
              description={t("settings.history.importRow")}
              onClick={() => nav.setSubView("import")}
              control={<Icon name="stChevronRight" />}
            />
          </Group>
          <ArchivedChatsList client={client} />
        </>
      )}
      {sheeted && (
        <ModelSheet
          engine={sheeted}
          status={status}
          inUse={semantic.engine === sheeted.id}
          paused={semantic.paused}
          onClose={() => setSheet(null)}
          onChoose={() => {
            setSheet(null);
            chooseModel(sheeted.id);
          }}
          onAsk={(ask) => {
            setSheet(null);
            setAsking(ask);
          }}
          onBenchmark={() => client.request({ method: "history.semantic.benchmark" }).catch((error) => client.error.set(String(error))).finally(() => void readStatus())}
          onRebuild={() => void client.request({ method: "history.semantic.rebuild" }).catch((error) => client.error.set(String(error))).finally(() => void readStatus())}
          onForget={() => void client.request({ method: "history.semantic.forget", engine: sheeted.id }).catch((error) => client.error.set(String(error))).finally(() => void readStatus())}
        />
      )}
      {asking && <Confirm ask={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

const views = () =>
  [
    ["messages", t("settings.history.view.messages")],
    ["made", t("settings.history.view.made")],
    ["chats", t("settings.history.view.chats")],
    ["disk", t("settings.history.view.disk")],
  ] as const;
const nameOf = (node: MapNode) => node.label ?? node.name;
const keyOf = (node: MapNode) => node.id ?? node.name;
const messages = (value: number) => tPlural("settings.history.messages", value, { count: n(value) });

interface HeroProps {
  scene: RefObject<HTMLDivElement | null>;
  client: Client;
  map: HistoryMapState | null;
  status: SemanticStatus | null;
  readMap(): Promise<void>;
  total: number;
  cursor: number | null;
  on: boolean;
  engine?: SemanticEngine;
  onHistory(next: boolean): void;
  onVector(next: boolean): void;
}

function HistoryHero({ scene, client, map, status, readMap, total, cursor, on, engine, onHistory, onVector }: HeroProps) {
  const t = useT();
  const [view, setView] = useState<"messages" | "made" | "chats" | "disk">("messages");
  const [measure, setMeasure] = useState<MapMeasure>("size");
  const [copies, setCopies] = useState(true);
  const contents = map?.contents ?? null;
  const chats = useMemo(() => decodeMosaic(contents?.mosaic ?? []), [contents]);
  const root = useMemo(() => {
    if (view === "messages") return null;
    if (view === "disk") return map?.disk ? diskTree(map.disk, status) : null;
    if (!contents) return null;
    return view === "chats" ? chatsTree(contents, { measure, copies }) : contentsTree(contents, { measure, copies });
    // The disk tree follows status only for what it adds; its names follow the language.
  }, [view, map?.disk, contents, measure, copies, view === "disk" ? status : null, t]);
  useEffect(() => {
    if (view === "disk" && map && !map.disk && !map.measuring.includes("disk"))
      void client
        .request({ method: "history.map.measure", what: "disk" })
        .then(readMap)
        .catch((error) => client.error.set(String(error)));
  }, [view, map]);
  const [path, setPath] = useState<string[]>([]);
  const [selection, select] = useState<{ item?: MosaicTile | MapBox; chat?: MosaicChat }>({});
  const [displayed] = useState(() => new Cell(0));
  const { frame, meter } = useHistoryFrame(scene);
  const layer = useRef<HTMLDivElement>(null);
  const from = useRef<Rect | "fade" | null>(null);
  const mapped = view !== "messages",
    asleep = !mapped && !on;
  const what = view === "disk" ? "disk" : "contents";
  const at = view === "disk" ? map?.disk?.at : contents?.at;
  const measuring = !!map?.measuring.includes(what);
  const trail = useMemo(() => {
    const nodes = root ? [root] : [];
    for (const id of path) {
      const next = nodes.at(-1)?.children?.find((child) => keyOf(child) === id);
      if (!next?.children?.length) break;
      nodes.push(next);
    }
    return nodes;
  }, [root, path]);
  const current = trail.at(-1);
  const project = !mapped && on ? path[0] : undefined;
  const mosaic = useMemo(() => (!mapped ? layoutMosaic(chats, frame.w, frame.h, frame.dpr, project, meter) : null), [mapped, chats, frame, project, meter]);
  const boxes = useMemo(
    () => (current && frame.w ? layoutBoxes(current, frame.w, frame.h, { leavesInside: view === "chats" && trail.length === 2, meter }) : []),
    [current, frame, view, trail.length, meter],
  );
  const items = mosaic?.tiles ?? boxes;
  // A resize can reorder projects or fold the selected chat into a group.
  // Keep the identity, even when its old index now points elsewhere.
  const activeIndex = useMemo(() => {
    const { item, chat } = selection;
    if (!item || asleep) return -1;
    if ("node" in item) return boxes.findIndex((box) => box === item || (keyOf(box.node) === keyOf(item.node) && keyOf(box.top) === keyOf(item.top)));
    const id = chat?.id ?? item.chat?.id;
    return (
      mosaic?.tiles.findIndex(
        (tile) => tile === item || (tile.project === item.project && (id ? tile.runs.some((run) => run.chat.id === id) : tile.kind === "group")),
      ) ?? -1
    );
  }, [selection, asleep, boxes, mosaic]);
  const hot = items[activeIndex];
  const chatId = selection.chat?.id ?? (selection.item && "runs" in selection.item ? selection.item.chat?.id : undefined);
  const activeChat = chatId ? mosaic?.tiles[activeIndex]?.runs.find((run) => run.chat.id === chatId)?.chat : undefined;
  const { last, count } = useMemo(
    () =>
      chats.reduce(
        (acc, c) => ({
          last: Math.max(acc.last, c.ords.at(-1) ?? 0),
          count: acc.count + c.ords.length,
        }),
        { last: 0, count: 0 },
      ),
    [chats],
  );
  const clear = () => select((prev) => (prev.item ? {} : prev));
  const point = (index: number, chat?: MosaicChat) => {
    const item = items[index];
    select((prev) => (prev.item === item && prev.chat === chat ? prev : { item, chat }));
  };
  useLayoutEffect(() => {
    if (project && !chats.some((chat) => chat.project === project)) {
      setPath([]);
      clear();
    } else if (asleep || (mapped && path.length > Math.max(0, trail.length - 1))) {
      setPath((now) => (now.length ? now.slice(0, Math.max(0, trail.length - 1)) : now));
      clear();
    }
  }, [asleep, mapped, trail.length, path.length, project, chats]);
  useLayoutEffect(() => {
    const old = layer.current?.querySelector(".hs-box.is-hot");
    old?.classList.remove("is-hot");
    if (mapped && hot) layer.current?.querySelector(`[data-i="${activeIndex}"]`)?.classList.add("is-hot");
  }, [mapped, hot, activeIndex]);
  useLayoutEffect(() => {
    const rect = from.current;
    from.current = null;
    const el = layer.current;
    if (!rect || !el || !frame.w || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.getAnimations().forEach((animation) => animation.cancel());
    const fade = rect === "fade";
    el.animate(
      [
        { transform: fade ? "none" : `translate(${rect.x}px,${rect.y}px) scale(${rect.w / frame.w},${rect.h / frame.h})`, opacity: fade ? 0 : 0.3 },
        { transform: "none", opacity: 1 },
      ],
      { duration: fade ? 220 : 260, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
  }, [view, path]);
  const open = (index: number) => {
    if (asleep) return;
    const tile = mosaic?.tiles[index],
      box = boxes[index];
    if (tile && !path.length) {
      from.current = mosaic?.heads.find((head) => head.name === tile.project) ?? tile;
      setPath([tile.project]);
    } else if (box?.top.children?.length) {
      from.current = boxes.find((b) => b.node === box.top) ?? box;
      setPath([...path, keyOf(box.top)]);
    } else return;
    clear();
    scene.current?.focus({ preventScroll: true });
  };
  const back = () => {
    clear();
    if (path.length) {
      from.current = "fade";
      setPath(path.slice(0, -1));
    }
    scene.current?.focus({ preventScroll: true });
  };
  const hit = (event: MouseEvent<HTMLDivElement>) => {
    if (!mosaic) return { index: Number((event.target as Element).closest<HTMLElement>(".hs-box")?.dataset.i ?? -1) };
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) * frame.w) / bounds.width,
      y = ((event.clientY - bounds.top) * frame.h) / bounds.height;
    const step = mosaic.pitch / mosaic.dpr;
    const index = mosaic.tiles.findIndex((t) => x >= t.x - step / 2 && x < t.x + t.w + step / 2 && y >= t.y - step / 2 && y < t.y + t.h + step / 2);
    const tile = mosaic.tiles[index];
    if (!tile) {
      const head = mosaic.heads.find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
      return { index: head ? mosaic.tiles.findIndex((t) => t.project === head.name) : -1 };
    }
    return { index, chat: tile.chat ?? runAt(tile, step, x, y) };
  };
  const empty = !contents || measuring ? (view === "disk" ? t("settings.history.hero.measuringDisk") : t("settings.history.hero.measuringChats")) : t("settings.history.hero.noData");
  const viewOptions = views();
  const actual = view === "disk" ? "size" : measure;
  const download = status?.engines.find((e) => e.id === engine?.id)?.download;
  return (
    <ModalHero
      banner
      height={364}
      className={`hs-mhero${asleep ? " is-asleep" : ""}`}
      title={t("settings.history.hero.title")}
      description={
        <span className="hs-count">
          <b>
            <NumericText value={n(total)} animated respectMotionPreference />
          </b>{" "}
          {tPlural("settings.history.hero.chatUnit", total)} ·{" "}
          <b>
            <NumericText value={n(count)} animated respectMotionPreference />
          </b>{" "}
          {tPlural("settings.history.hero.messageUnit", count)}
        </span>
      }
      tools={
        <>
          <label data-setting="history-on" className="st-glass st-found-target">
            {t("settings.history.hero.history")} <Switch label={t("settings.history.hero.history")} checked={on} onChange={onHistory} />
          </label>
          <label data-setting="history-vector" className={`st-glass st-found-target${on ? "" : " is-disabled"}`}>
            Vector <Switch label="Vector" checked={on && !!engine} disabled={!on} onChange={onVector} />
          </label>
        </>
      }
      stage={
        <div
          ref={scene}
          className="hs-field"
          tabIndex={asleep ? -1 : 0}
          role="application"
          aria-roledescription={mapped ? t("settings.history.hero.roleMap") : t("settings.history.hero.roleMosaic")}
          aria-label={t("settings.history.hero.fieldLabel", { view: viewOptions.find((v) => v[0] === view)![1] })}
          onFocus={(e) => {
            if (asleep) return;
            const el = e.target as HTMLElement;
            if (el.dataset.i) point(Number(el.dataset.i));
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) clear();
          }}
          onPointerMove={
            asleep
              ? undefined
              : (e) => {
                  const { index, chat } = hit(e);
                  point(index, chat);
                }
          }
          onPointerLeave={clear}
          onClick={
            asleep
              ? undefined
              : (e) => {
                  if (mosaic) scene.current?.focus({ preventScroll: true });
                  open(hit(e).index);
                }
          }
          onKeyDown={(e) => {
            if (asleep || e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key.startsWith("Arrow")) {
              point(nearest(items, activeIndex, e.key));
            } else if (e.key === "Enter" || e.key === " ") open(hot ? activeIndex : 0);
            else if ((e.key === "Escape" || e.key === "Backspace") && (path.length || hot)) back();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <div className="hs-layer" ref={layer}>
            {mosaic ? (
              <>
                <HistoryMosaic
                  layout={mosaic}
                  meter={meter}
                  hot={mosaic.tiles[activeIndex]}
                  chat={activeChat}
                  cursor={cursor}
                  last={last}
                  displayed={displayed}
                  model={on ? engine?.id : undefined}
                  indexing={!!engine && on && status?.phase === "indexing"}
                />
                {!asleep && !chats.length && <div className="hs-map-empty">{empty}</div>}
              </>
            ) : (
              <HistoryMap boxes={boxes} meter={meter} measure={actual} empty={empty} />
            )}
          </div>
          {hot && <div className="hs-hot" style={{ left: hot.x - 2, top: hot.y - 2, width: hot.w + 4, height: hot.h + 4 }} />}
          {asleep && (
            <div className="hs-asleep">
              <strong>{t("settings.history.hero.offTitle")}</strong>
              <p>
                {t("settings.history.hero.offAgents")}
                <br />
                {t("settings.history.hero.offYou")}
              </p>
              <Button variant="primary" onClick={() => onHistory(true)}>
                {t("settings.history.hero.turnOn")}
              </Button>
            </div>
          )}
        </div>
      }
      dock={
        <>
          <Segmented
            label={t("settings.history.hero.show")}
            value={view}
            options={viewOptions}
            onChange={(next) => {
              if (view === next) return;
              clear();
              from.current = "fade";
              setPath([]);
              setView(next);
            }}
          />
          <span className="st-dock-rule" />
          {mapped ? (
            <MapReading
              box={boxes[activeIndex]}
              current={current}
              root={root}
              measure={actual}
              disk={view === "disk"}
              at={at}
              measuring={measuring}
              parent={trail.at(-2)}
              back={back}
              client={client}
            />
          ) : (
            <MosaicReading
              client={client}
              on={on}
              displayed={displayed}
              chats={chats}
              total={total}
              engine={engine}
              tile={mosaic?.tiles[activeIndex]}
              chat={activeChat}
              project={project}
              back={back}
              downloading={download ? percent(download.received / download.total) : undefined}
            />
          )}
          {mapped && (
            <MeasureButton
              disk={view === "disk"}
              measure={measure}
              onChange={(next) => {
                clear();
                setMeasure(next);
              }}
              copies={copies}
              onCopies={(next) => {
                clear();
                setCopies(next);
              }}
              contents={contents}
              at={at}
              measuring={measuring}
              onMeasure={() =>
                void client
                  .request({ method: "history.map.measure", what })
                  .then(readMap)
                  .catch((error) => client.error.set(String(error)))
              }
            />
          )}
        </>
      }
    />
  );
}

type Fact = [text: string, drop?: number];

/** The primary fact always stays. Remove lesser facts whole, in priority order. */
export function factsThatFit(facts: { width: number; drop: number }[], room: number, separator: number) {
  const keep = facts.map(() => true);
  let width = facts.reduce((sum, f) => sum + f.width, 0) + (facts.length - 1) * separator;
  const order = facts.map((fact, i) => ({ ...fact, i })).sort((a, b) => b.drop - a.drop);
  for (const fact of order) {
    if (width <= room || !fact.drop) break;
    keep[fact.i] = false;
    width -= fact.width + separator;
  }
  return keep;
}

function Reading({
  title,
  mark,
  facts,
  parent,
  back,
  legend,
}: {
  title?: string;
  mark?: ReactNode;
  facts: Fact[];
  parent?: string;
  back?: () => void;
  legend?: boolean;
}) {
  const t = useT();
  const line = useRef<HTMLSpanElement>(null);
  const words = JSON.stringify(facts);
  useLayoutEffect(() => {
    const el = line.current!;
    const parts = [...el.querySelectorAll("em")];
    if (parts.length === 1) {
      parts[0]!.hidden = false;
      return;
    }
    const trim = () => {
      for (const part of parts) part.hidden = false;
      const widths = parts.map((part) => ({ width: part.firstElementChild!.getBoundingClientRect().width, drop: Number(part.dataset.drop ?? 0) }));
      const keep = factsThatFit(widths, el.getBoundingClientRect().width, 16);
      parts.forEach((part, i) => {
        part.hidden = !keep[i];
      });
    };
    trim();
    const observer = new ResizeObserver(trim);
    observer.observe(el);
    return () => observer.disconnect();
  }, [words]);
  return (
    <div className="hs-read">
      {parent && (
        <button className="hs-back" type="button" onClick={back} aria-label={t("settings.history.back", { name: parent })}>
          <Icon name="stChevronRight" />
          <span>{parent}</span>
        </button>
      )}
      {mark}
      <div className="hs-read-copy" aria-live="polite" aria-atomic="true">
        {title && <b>{title}</b>}
        {legend && (
          <span className="hs-legend">
            <span className="hs-legend-i">
              <i className="hs-sq" />
              {t("settings.history.inVector")}
            </span>
            <span className="hs-legend-i">
              <i className="hs-sq is-words" />
              {t("settings.history.wordsOnly")}
            </span>
          </span>
        )}
        <span ref={line} className="hs-facts">
          {facts.map(([text, drop], i) => (
            <em key={i} data-drop={drop}>
              <span>{text.split(/(\d[\d.,]*%?)/g).map((part, k) => (k % 2 ? <b key={k}>{part}</b> : part))}</span>
            </em>
          ))}
        </span>
      </div>
    </div>
  );
}

function MosaicReading({
  client,
  on,
  displayed,
  chats,
  total,
  engine,
  downloading,
  project,
  tile,
  chat,
  back,
}: Pick<HeroProps, "client" | "on" | "total" | "engine"> & {
  displayed: Cell<number>;
  chats: MosaicChat[];
  downloading?: string;
  project?: string;
  tile?: MosaicTile;
  chat?: MosaicChat;
  back(): void;
}) {
  const t = useT();
  const cursor = useCell(displayed);
  if (!on) return <Reading facts={[[t("settings.history.reading.off")], [t("settings.history.reading.offKept"), 1]]} />;
  if (tile) {
    const item = tile.chat ?? (chat && tile.runs.find((run) => run.chat.id === chat.id)?.chat);
    const count = item?.ords.length ?? tile.size;
    const read = item ? reached(item.ords, cursor) : tile.runs.reduce((sum, r) => sum + reached(r.chat.ords, cursor), 0);
    const info = read === count ? t("settings.history.inVector") : !read ? t("settings.history.wordsOnly") : t("settings.history.reading.partly", { count: n(read) });
    const facts: Fact[] = [[tile.project, project ? 9 : 2], [messages(count)], [info, 1]];
    const details = item && client.conversations.get().find((c) => c.id === item.id);
    if (details) facts.push([formatDate(details.updatedAt, { day: "numeric", month: "long" }), 3]);
    if (item && tile.kind === "group") facts.push([t("settings.history.reading.oneOf", { count: n(tile.runs.length) }), 5]);
    return (
      <Reading
        title={details?.title || item?.title || t("settings.history.shortChats", { count: n(tile.runs.length) })}
        mark={<i className={`hs-sq${read === count ? "" : read ? " is-half" : " is-words"}`} />}
        facts={facts}
      />
    );
  }
  if (project) {
    const list = chats.filter((chat) => chat.project === project);
    const count = list.reduce((sum, c) => sum + c.ords.length, 0);
    return (
      <Reading
        title={project}
        parent={t("settings.history.reading.all")}
        back={back}
        facts={[
          [tPlural("settings.history.chats", list.length, { count: n(list.length) })],
          [messages(count), 1],
          [t("settings.history.reading.countInVector", { count: n(tally(list, list.length, cursor).vector) }), 2],
        ]}
      />
    );
  }
  const state = !engine
    ? t("settings.history.reading.vectorOff")
    : downloading
      ? t("settings.history.reading.vectorDownloading", { name: short(engine), percent: downloading })
      : t("settings.history.reading.vectorLocal", { count: n(tally(chats, total, cursor).vector), total: n(total) });
  return <Reading legend facts={[[state]]} />;
}

function MapReading({
  box,
  current,
  root,
  parent,
  at,
  measuring,
  measure,
  disk,
  back,
  client,
}: {
  box?: MapBox;
  current?: MapNode;
  root: MapNode | null;
  parent?: MapNode;
  at?: number;
  measuring: boolean;
  measure: MapMeasure;
  disk: boolean;
  back(): void;
  client: Client;
}) {
  const t = useT();
  if (box && current) {
    const { node, top } = box;
    const group = node === top ? current : top;
    const part = share(node.value, group.value);
    const facts: Fact[] = [[worth(node, measure)], [group === root ? t("settings.history.map.shareOfAll", { share: part }) : t("settings.history.map.shareOf", { share: part, name: nameOf(group) }), 2]];
    if (node.messages) facts.push([messages(node.messages), 1]);
    if (measure === "size" && node.records) facts.push([tPlural("settings.history.map.records", node.records, { count: n(node.records) }), 3]);
    if (node.note) facts.push([node.note, 4]);
    const title = node.id && client.conversations.get().find((c) => c.id === node.id)?.title;
    return <Reading title={title || nameOf(node)} mark={<i className="hs-sq is-tint" data-tint={node.tint} />} facts={facts} />;
  }
  if (!current) return <Reading facts={[[t("settings.history.map.measuring")]]} />;
  const value = worth(current, measure);
  const facts: Fact[] = [[disk ? t("settings.history.map.onComputer", { size: value }) : measure === "size" ? t("settings.history.map.ofText", { size: value }) : value]];
  if (measuring || at) facts.push([measuring ? t("settings.history.map.measuringLower") : t("settings.history.map.measured", { when: measuredWhen(at!) }), 1]);
  const title = current.id && client.conversations.get().find((c) => c.id === current.id)?.title;
  return <Reading title={title || nameOf(current)} facts={facts} parent={parent && nameOf(parent)} back={back} />;
}
