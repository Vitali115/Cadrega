import type { Client } from "@cadrega/client";
import { showsOnIsland } from "./shows";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { instanceId, type ModelCatalog } from "@cadrega/contracts";
import { useLocale } from "../i18n";
import { Island, IslandQueue, type IslandShape, type OrbSlot } from "../island";
import { notificationSettingsStore } from "../settings/notificationSettingsStore";
import { useColumnAnchor } from "./anchor";
import { followLimits } from "./limits";
import { notificationDndActive } from "@cadrega/contracts";
import { notificationAllowed } from "./model";
import { modelStore } from "../models";
import { sidebarStore } from "../sidebarState";
import { laterCome } from "../sidebarView";
import { remoteComputer } from "../settings/workWhere";
import { VoiceOrb } from "../voice/VoiceOrb";
import { deliveryPort } from "./delivery";
import { standingIdentity, momentIdentity, NotchBinder, type NotchActions } from "./bind";
import { NotchDeriver, type ElsewhereChat, type ProviderUpdate } from "./derive";
import { providerUpdates } from "./updates";
import { playScene } from "./scenes";
import { wakeAt } from "../activityClock";
import "./notch.css";

const orb: OrbSlot = ({ phase, levels }) => <VoiceOrb mini phase={phase} levels={levels} />;

/**
 * The window's actions as they are at the moment of a press (they change with every render), each
 * with every argument it was given: written once for all of them, so none can drop one (an
 * account's «Apri» once reached Settings without its account).
 */
export function forwardActions(latest: { readonly current: NotchActions }): NotchActions {
  const to =
    <K extends keyof NotchActions>(name: K) =>
    (...args: unknown[]) =>
      (latest.current[name] as ((...a: unknown[]) => unknown) | undefined)?.(...args);
  return {
    open: to("open") as NotchActions["open"],
    deliver: to("deliver") as NotchActions["deliver"],
    resolve: to("resolve") as NotchActions["resolve"],
    more: to("more") as NotchActions["more"],
    allowMore: to("allowMore") as NotchActions["allowMore"],
    openProviders: to("openProviders") as NotchActions["openProviders"],
    stopVoice: to("stopVoice") as NotchActions["stopVoice"],
    takeLater: to("takeLater") as NonNullable<NotchActions["takeLater"]>,
    remind: to("remind") as NonNullable<NotchActions["remind"]>,
    ownCall: ((id: string) => latest.current.ownCall?.(id) ?? null) as NotchActions["ownCall"],
  };
}

/** Each account's name as Settings › Providers shows it, by instance id (the catalog's accounts, then its models'). */
function accountNames(catalog: ModelCatalog): Record<string, string> {
  const names: Record<string, string> = {};
  for (const a of catalog.accounts ?? []) names[a.id] = a.name;
  for (const m of catalog.models) if (m.accountName) names[instanceId(m)] ??= m.accountName;
  return names;
}

/** Where the island is open on the page: the network as the page sees it. */
function useOnline() {
  return useSyncExternalStore(
    (fn) => {
      window.addEventListener("online", fn);
      window.addEventListener("offline", fn);
      return () => {
        window.removeEventListener("online", fn);
        window.removeEventListener("offline", fn);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/**
 * The window's island (docs/notch.md): one queue for the window, fed from what
 * the window already knows (notch/derive.ts), drawn at the top centre in the
 * theme's own colours — the material of the app's menus in the style and mode
 * in use. It never takes the keyboard. At rest nothing is drawn and nothing runs.
 */
export function NotchIsland({
  client,
  sideFront,
  web = false,
  fallback = false,
  front,
  actions,
  away = false,
  onShape,
  top = 6,
  onQueue,
  scene,
  quiet = false,
  elsewhere,
}: {
  sideFront?: string;
  web?: boolean;
  fallback?: boolean;
  client: Client;
  /** The conversation in front ("" for none). */
  front: string;
  actions: NotchActions;
  /** The window is out of sight: time stands still. */
  away?: boolean;
  onShape?: (shape: IslandShape | null) => void;
  /** Distance from the top of the window, in px. */
  top?: number;
  /** The window's queue, for what pushes into it from elsewhere (a session's own call). */
  onQueue?: (queue: IslandQueue, binder: NotchBinder) => void | (() => void);
  /** For pictures and checks only (notch/scenes.ts): a scene played into the queue. */
  scene?: string | null;
  /** A menu or a modal confirmation is open under it: it makes way (island/Island.tsx `quiet`). */
  quiet?: boolean;
  /** P1b: the paired Computers' chats waiting for the person, as the shell says them (derive.ts). */
  elsewhere?: readonly ElsewhereChat[];
}) {
  const locale = useLocale();
  const anchor = useColumnAnchor(web, fallback);
  const queue = useMemo(() => new IslandQueue({ now: () => performance.timeOrigin + performance.now() }), []);
  const latest = useRef(actions);
  latest.current = actions;
  const delivery = useMemo(() => deliveryPort(client), [client]);
  const binder = useMemo(() => {
    const consumer = crypto.randomUUID();
    return new NotchBinder(queue, forwardActions(latest), Date.now,
      true,
      event => client.request({ method: "notifications.group", ...event, consumer }));
  }, [queue, client]);
  const deriver = useMemo(() => new NotchDeriver(), []);
  useEffect(() => onQueue?.(queue, binder), [queue, binder, onQueue]);
  useEffect(() => playScene(queue, scene), [queue, scene]);

  const settings = useMemo(() => notificationSettingsStore(client), [client]);
  const config = useSyncExternalStore(settings.state.subscribe, settings.state.get);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    // The store reads again by itself when another window changes the settings (notificationSettingsStore.ts).
    void settings.load().then(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [client, settings]);
  useEffect(() => {
    if (ready) return followLimits(client, queue, () => accountNames(modelStore(client).catalog.get()), settings.state, id => latest.current.openProviders(id), cycle => settings.update({ mute: { add: [cycle], remove: [] } }), delivery);
  }, [ready, client, queue, settings, delivery]);
  useEffect(() => {
    queue.onClose = a => {
      const row = a.presentation?.usage?.[0];
      if (!row || (a.notificationTopic !== "limit-near" && a.notificationTopic !== "limit-reached")) return;
      void client.request({ method: "notifications.dismiss", cycle: { ...row, stage: a.notificationTopic === "limit-near" ? "near" : "reached" } }).catch(error => client.error.set(String(error)));
    };
    return () => { queue.onClose = undefined; };
  }, [client, queue]);
  const online = useOnline();
  const [updates, setUpdates] = useState<readonly ProviderUpdate[]>([]);
  useEffect(() => providerUpdates(client).subscribe(setUpdates), [client]);

  // Fed on every change of what it reads, coalesced to one pass per task; and once more after the link's grace.
  const frontRef = useRef(front);
  frontRef.current = anchor.side ? sideFront ?? front : front;
  const inputs = useRef({ online, updates, elsewhere });
  inputs.current = { online, updates, elsewhere };
  const [wake, setWake] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    let scheduled = false;
    let stopWake = () => {};
    const models = modelStore(client);
    // «Ricordamelo» reads the sidebar's document: every page is pushed it (a page of its own, the
    // native notch's, reads it once at its start).
    const sidebar = sidebarStore(client),
      remote = !!remoteComputer();
    void sidebar.load();
    const run = () => {
      if (!live) return;
      scheduled = false;
      const config = settings.state.get();
      queue.settings = config;
      const needs = client.accountNeeds.get();
      // An account needs the person: its name is the catalog's, read once when first needed.
      if (Object.keys(needs).length || (client.usage.get()?.accounts.length ?? 0) > 1) void models.load().catch(() => {});
      const answer = deriver.update({
        now: Date.now(),
        front: frontRef.current,
        orchestraFinished: config.orchestraFinished,
        conversations: client.conversations.get(),
        approvals: client.approvals.get(),
        usage: client.usage.get(),
        online: inputs.current.online,
        linked: client.linked.get(),
        updates: inputs.current.updates,
        needs,
        accountNames: accountNames(models.catalog.get()),
        elsewhere: inputs.current.elsewhere,
        // A window on another Computer says none: version 1 is this Computer's chats.
        reminders: remote ? undefined : laterCome(client.conversations.get(), sidebar.state.get(), Date.now()),
      });
      const dnd = notificationDndActive(config, Date.now());
      const allowed = (topic: string) => notificationAllowed(topic, config, Date.now());
      for (const a of queue.snapshot().activities) {
        // A call is never the island's to say (`showsOnIsland`): one left in the queue goes.
        if (!allowed(a.notificationTopic ?? a.kind) || !showsOnIsland(a.kind)) { delivery.suppress(a.receipt); queue.remove(a.id); }
        else if (dnd && a.presentation && a.alert) queue.update(a.id, { alert: false });
      }
      answer.standing = answer.standing.filter(s => {
        const show = showsOnIsland(s.kind) && allowed(s.kind === "notice" ? s.notice.topic : s.kind === "elsewhere" ? "chat-elsewhere" : s.kind);
        if (!show) delivery.suppress(standingIdentity(s));
        return show;
      });
      answer.moments = answer.moments.filter(m => {
        const show = allowed(m.notice.topic);
        if (!show) delivery.suppress(momentIdentity(m));
        return show;
      });
      binder.apply(answer, client.conversations.get());
      // Its one wake (the link's grace, the next reminder), looked at again when the page comes back:
      // a reminder due while the Mac slept is said then, not when the timer catches up.
      stopWake();
      stopWake = wakeAt([deriver.wakeAt(), dnd ? config.dndUntil : null].filter((v): v is number => v !== null).sort((a,b) => a-b)[0] ?? null, () => setWake((n) => n + 1));
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(run);
    };
    const offs = [client.conversations, client.approvals, client.usage, client.linked, client.accountNeeds, models.catalog, sidebar.state, settings.state].map((cell) => cell.subscribe(schedule));
    schedule();
    return () => {
      live = false;
      for (const off of offs) off();
      stopWake();
    };
  }, [client, deriver, binder, front, online, updates, wake, elsewhere, ready, settings, queue, sideFront, anchor.side, locale]);

  return (
    <Island
      delivery={delivery}
      queue={queue}
      look="theme"
      radius={26}
      width={anchor.card}
      takesFocus={false}
      away={away}
      reducedMotion={notificationDndActive(config, Date.now()) || undefined}
      quiet={quiet}
      onShape={onShape}
      orb={orb}
      className="notch"
      style={{ ...(web ? { left: anchor.left, width: anchor.width, right: "auto" } : {}), ["--isl-top" as string]: `${web ? anchor.top : top}px` } as CSSProperties}
    />
  );
}
