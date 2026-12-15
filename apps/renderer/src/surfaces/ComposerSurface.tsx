import { subscribeLocale, t, useT } from "../i18n";
/**
 * The chat's interactive footer alone in its page (`/?surface=composer`): the composer and
 * what sits with it (a Bot at work, voice, approvals and questionnaires, the running turn's
 * changes), or the new chat's page (the Riepilogo has its own page: ActivitySurface.tsx), for a
 * column whose timeline the shell draws natively (docs/shell.md, "The timeline: the composer
 * apart").
 *
 * One page for the window. It keeps each chat's footer mounted (composerPool.ts), so a chat
 * that comes back finds its text, its caret and selection, its uploads and its dictation as
 * it left them; it reads no timeline, only what the footer needs (footerFeed.ts). The shell
 * says which chats are on screen, their columns and which has the keyboard, numbered by a
 * generation (`composer` in the context); the page says, for that generation, where each
 * chat's footer is and how tall (`footer`), and the shell puts that band at the column's
 * bottom and gives the timeline the rest. The page paints no ground: the column's is the
 * shell's, under the timeline and the footer alike.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { ComposerBand, ComposerContext } from "@cadrega/contracts";
import { findConversation, useCell, useConversationsIn } from "../ui";
import type { Cell } from "@cadrega/client";
import { inOtherWindow, madeLine, notLinkedLine, otherComputer } from "../inWindow";
import { keptDraftsNotice, keptDraftUnsaved, onKeptDraftsNotice, UNSAVED_DRAFT_LINE } from "./memory";
import { launcherVisit, newLauncherVisit } from "./launcherVisit";
import type { PlaceBar } from "../ContextBar";
import type { LauncherFolder, ShellRequest } from "@cadrega/contracts";
import {
  ASK_MS,
  PLACE_CHANGED,
  PLACE_LATE,
  chatNewRequest,
  draftDirectory,
  folderOfDirectory,
  placeHeld,
  relationOf,
  sameFolder,
  toldPlace,
  type Ask,
  type ComposerPlace,
  type ToldPlace,
} from "../launcherPlace";
import { ChatFooter } from "../ChatFooter";
import { NewChatBody, projectsIn, useChatFolders } from "../NewChatBody";
import { ImaginePage } from "../imagine/ImaginePage";
import { ArtifactsView } from "../artifacts/ArtifactsView";
import { TabParked } from "../tabParked";
import { RingFilters } from "../bots/CharacterPicker";
import { useHandedReplies } from "../bots/BotReactions";
import { useThreadsElsewhere } from "../bots/threadElsewhere";
import { TooltipLayer } from "../Tooltip";
import { stashStore } from "../stashState";
import { sidebarStore } from "../sidebarState";
import { NEW_CHAT, isDraft, workspaceStore } from "../workspaceState";
import { modelStore } from "../models";
import { commitComposerText, forgetDraft } from "../Composer";
import { domOccluded, trackLayout } from "../chatOverlay";
import { FooterDataContext } from "../footerData";
import { ComposerSessionContext, type ComposerSession } from "../composerSession";
import { SIDE_COMPOSER, fieldRendered, shell, surfaceContext } from "./bridge";
import { listenForDraftCommits } from "./sideDraftInput";
import { ComposerPool, type Entry } from "./composerPool";
import { parkedGate } from "./parkedGate";
import { SurfaceGuard } from "./guard";
import { FooterFeed } from "./footerFeed";
import { useChatKeys, useComposerFills } from "./composerEvents";
import { useViewerInOverlay } from "./viewerInOverlay";
import { useWidgetViewerInOverlay } from "../widgets/overlay";
import { bandOf, isSideBand, keysOf, liveOf, sideOf } from "./bands";
import { readPanel, RemoteWindowProvider, type RemoteWindow } from "../remoteWindow";
import { armAnchor, onArmRefused, useArming } from "./arming";
import {
  scopeWorkspace,
  selectChat,
  useObstacleReport,
  useOccludedReport,
  useScrollerReport,
  useShellShortcuts,
  useSurfaceClient,
  useSurfaceContext,
} from "./hooks";
import { useComposerLook } from "./composerLook";
import "./surfaces.css";
// The new chat's tray and the floating card's one-line composer (floating-chat.css). Loaded with the
// first page anyway (styles/prelude.ts); said here, so this page never depends on App.tsx.
import "../floating-chat.css";

/** How far above its band a footer may paint (the composer's shadows), in CSS pixels. */
const BLEED = 32;

/** Where each chat's caret was when it left the front, and whether its text had the focus. */
const carets = new Map<string, { start: number; end: number; direction: "forward" | "backward" | "none"; scroll: number; focused: boolean }>();
const boxOf = (chat: string) => document.querySelector<HTMLElement>(`[data-composer-chat="${CSS.escape(chat)}"]`);
const textOf = (chat: string) => boxOf(chat)?.querySelector<HTMLTextAreaElement>("textarea.composer-input") ?? null;

function keepCaret(chat: string) {
  const text = textOf(chat);
  if (text)
    carets.set(chat, {
      start: text.selectionStart,
      end: text.selectionEnd,
      direction: text.selectionDirection,
      scroll: text.scrollTop,
      focused: document.activeElement === text,
    });
}
/** The caret back where it was in a chat's text; with `focus`, the text takes the keyboard. */
function giveCaret(chat: string, focus: boolean) {
  const text = textOf(chat);
  if (!text) return false;
  const kept = carets.get(chat);
  if (focus) text.focus({ preventScroll: true });
  if (kept) {
    text.setSelectionRange(Math.min(kept.start, text.value.length), Math.min(kept.end, text.value.length), kept.direction);
    text.scrollTop = kept.scroll;
  } else if (focus) text.setSelectionRange(text.value.length, text.value.length);
  return true;
}

/** Without a shell (the page opened in a browser, for development): the new chat's page, alone. */
const standalone = (): ComposerContext => ({
  generation: 0,
  front: NEW_CHAT,
  chats: [{ conversation: NEW_CHAT, width: innerWidth, height: innerHeight }],
  zoom: 1,
});

/** How long another Computer's page waits on a lost link before it says so (a quick reconnection says nothing). */
const LINK_GRACE_MS = 1_500;

/**
 * P5, «la rete cade»: whether another Computer's page may say its link is there. Down for longer
 * than `LINK_GRACE_MS`: not, and the field says so (inWindow.ts `notLinkedLine`); up again, at
 * once. Down is either of the two the client knows: its last bootstrap not answered (`connected`:
 * the core not answering) or its live socket dropped (`linked`: the first reading of P5's page, a
 * dropped socket left `connected` true until the next refresh). Only seen: nothing is done when it
 * comes back. This Mac's pages: always.
 */
function useLinked(connected: Cell<boolean>, linked: Cell<boolean>) {
  const answered = useCell(connected),
    live = useCell(linked);
  const now = answered && live;
  const [down, setDown] = useState(false);
  useEffect(() => {
    if (!inOtherWindow() || now) {
      setDown(false);
      return;
    }
    const timer = setTimeout(() => setDown(true), LINK_GRACE_MS);
    return () => clearTimeout(timer);
  }, [now]);
  return !down;
}

/** How long the launcher says where a chat it made is (it is in the sidebar). */
const MADE_LINE_MS = 8_000;

export function ComposerSurface() {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true;
  useLayoutEffect(() => {
    if (SIDE_COMPOSER) return listenForDraftCommits((chat, text, mark) =>
      commitComposerText(chat, text, () => modelStore(client).defaultSelection(), mark));
  }, [client]);
  const [pool] = useState(() => new ComposerPool());
  const [feed] = useState(() => new FooterFeed(client));
  useEffect(() => () => feed.dispose(), [feed]);
  // What the page lays out: the shell's latest, applied at once as it comes (below).
  const [layout, setLayout] = useState<ComposerContext>(() => surfaceContext.get().composer ?? standalone());
  const [, kept] = useState(0);
  const boot = useCell(client.bootstrap),
    // The chats' folders, for a new chat's projects: not every change of every chat.
    folders = useChatFolders(client),
    arrangement = useCell(sidebarStore(client).state),
    error = useCell(client.error);
  const linked = useLinked(client.connected, client.linked);
  // The first read of this page's models (models.ts `readState`), for the page's check reader
  // (check-p3-page.ts `models`): a scene waits for «read» before its first Return.
  const modelsRead = useCell(modelStore(client).readState);
  useEffect(() => {
    document.body.dataset.models = modelsRead;
  }, [modelsRead]);
  // Another Computer's page: what loading its drafts kept on this Mac has to say, once (memory.ts),
  // and a draft not saved there, said in its field until a save of it goes (drawn again here).
  const [, heardDrafts] = useState(0);
  useEffect(() => {
    const say = () => {
      const said = keptDraftsNotice(otherComputer());
      if (said) client.error.set(said);
      heardDrafts((n) => n + 1);
    };
    say();
    onKeptDraftsNotice(say);
    return () => onKeptDraftsNotice(undefined);
  }, [client]);
  // This Mac's look on another Computer's page too (composerLook.ts); this Mac's pages as before.
  useComposerLook(client, visible, context.theme, context.style, context.appearance);
  // Another Computer's page: a consequential control acts only on what has been still for a moment (arming.ts).
  useArming(visible);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  useObstacleReport();
  useViewerInOverlay();
  useWidgetViewerInOverlay(context);
  useComposerFills();
  // bot-remoto: «Rispondi» on a paired Bot chat's timeline page, for this page's composer of that chat.
  useHandedReplies(client);
  // bot-remoto: a paired Bot chat's read-only exchange, open in its timeline page, keeps this page's composer out of reach.
  useThreadsElsewhere();
  const keysNow = keysOf(layout);
  useChatKeys(client, keysNow === null || isDraft(keysNow) ? undefined : keysNow);
  useEffect(() => {
    document.body.classList.add("surface-composer");
    void sidebarStore(client).load();
  }, [client]);
  useEffect(() => {
    if (visible) void stashStore(client).reload();
  }, [client, visible]);
  // The shell's context, applied in its listener rather than at React's next render: the
  // keyboard goes to the chat now in front before any key that follows the switch.
  const waiting = useRef<string | null>(null);
  useEffect(() => {
    // The band with the keys (bands.ts): the chat in front, or on another Computer's page with a
    // chat shown beside it, the band the shell names (`keyboard`, null: none).
    let applied = -1,
      keys = keysOf(layout);
    const apply = () => {
      const next = surfaceContext.get().composer;
      if (!next || next.generation === applied) return;
      applied = next.generation;
      const nextKeys = keysOf(next);
      if (nextKeys !== keys) {
        const had = keys !== null && !!textOf(keys) && document.activeElement === textOf(keys);
        if (keys !== null) keepCaret(keys);
        // The shell says the switch as it is asked for, before the keys that follow it: the chat
        // coming is laid out in its slot now rather than at React's next render (mounted if it was
        // let go, shown if it was kept out of sight: a hidden field takes no focus), so those keys
        // find its field and not the field of the chat that goes. The same when the keys go to the
        // chat beside, or back to the chat in front.
        pool.show(next.chats);
        flushSync(() => setLayout(next));
        // The band coming takes the keyboard now.
        if (nextKeys !== null) boxOf(nextKeys)?.removeAttribute("inert");
        if (had && nextKeys !== null) {
          giveCaret(nextKeys, true);
          if (document.activeElement !== textOf(nextKeys)) {
            waiting.current = nextKeys;
            // Never into the band that goes: its field lets go of the keyboard meanwhile.
            if (keys !== null && document.activeElement === textOf(keys)) (document.activeElement as HTMLElement).blur();
          }
        } else if (had && keys !== null && document.activeElement === textOf(keys)) (document.activeElement as HTMLElement).blur();
        keys = nextKeys;
      }
      // What the helper asks before it gives the keys that follow (shell-host.ts `FRONT`): the
      // band with the keys now, its keyboard moved there above ("" for none); and the band
      // generation it is for, when the shell numbers bands (shell-input.ts, return-guard.ts).
      document.body.dataset.composerFront = nextKeys ?? "";
      // The chat in front of the page (the parent), whoever has the keys: what the checks read a page
      // by (check-p3-page.ts).
      document.body.dataset.composerInFront = next.front;
      const band = bandOf(next);
      if (band === undefined) delete document.body.dataset.composerBand;
      else document.body.dataset.composerBand = String(band);
      // Its composer not meant to show (a card the person minimised): no text, no Return for it
      // (shell-input.ts `hidden`, return-guard.ts).
      document.body.dataset.composerHidden = next.hidden ? "1" : "";
      pool.show(next.chats);
      feed.keepOnly(pool.list().map((e) => e.conversation));
      void feed.follow(next.front).catch(() => {});
      // The chat beside: its footer's record read once it is shown (its run, its queue and its
      // requests come to every page; its turn's own events only to the chat followed).
      const side = sideOf(next);
      if (side && side !== next.front) void feed.read(side).catch(() => {});
      void scopeWorkspace(client, next.front);
      setLayout(next);
    };
    apply();
    // The helper's word that this page (mounted again) has a composer whose front it must ask
    // again; and that a chat's field lost the focus (shell-host.ts `composerWord`): Return and
    // text for a chat the page had said it has in front with its field focused wait for it to
    // say so again.
    shell.composer?.({ kind: "mounted" });
    const blur = (event: FocusEvent) => {
      const field = event.target as HTMLElement | null;
      if (!field?.matches?.("textarea.composer-input")) return;
      const chat = field.closest("[data-composer-chat]")?.getAttribute("data-composer-chat");
      if (chat) shell.composer?.({ kind: "blur", chat });
    };
    const focused = (event: FocusEvent) => {
      const field = event.target as HTMLElement | null;
      const chat = field?.matches?.("textarea.composer-input") && field.closest("[data-composer-chat]")?.getAttribute("data-composer-chat");
      if (chat && (SIDE_COMPOSER || surfaceContext.get().focusComposer === chat)) shell.composer?.({ kind: "focused", chat });
    };
    document.addEventListener("focusin", focused, true);
    document.addEventListener("focusout", blur, true);
    const unsubscribe = surfaceContext.subscribe(apply);
    return () => {
      unsubscribe();
      document.removeEventListener("focusin", focused, true);
      document.removeEventListener("focusout", blur, true);
    };
  }, []);
  // Without a shell, one chat is laid out as the page.
  useEffect(() => {
    if (shell.present) return;
    pool.show(layout.chats);
    kept((n) => n + 1);
  }, []);
  useLayoutEffect(() => {
    const chat = waiting.current;
    if (chat && giveCaret(chat, true)) waiting.current = null;
  });

  // Something alive in a chat's footer pins it; a pin let go may let the least recent go.
  const alive = useRef(new Map<string, Set<string>>());
  const sessions = useMemo(() => {
    const made = new Map<string, ComposerSession>();
    return (chat: string, active: boolean, keys: boolean, height: number) => {
      const id = `${chat}:${active}:${keys}:${height}`;
      let session = made.get(id);
      if (!session) {
        session = {
          active,
          keys,
          height,
          alive(key, on) {
            const keys = alive.current.get(chat) ?? new Set<string>();
            if (on) keys.add(key);
            else keys.delete(key);
            alive.current.set(chat, keys);
            if (pool.pin(chat, keys.size > 0).length) kept((n) => n + 1);
          },
        };
        made.set(id, session);
      }
      return session;
    };
  }, [pool]);

  // Each new chat's project: the shell's ("new" the sidebar's folder, one of "+" the folder it
  // was made in), until one is chosen here.
  const [chosen, setChosen] = useState<Record<string, string>>({});
  useEffect(() => setChosen(({ [NEW_CHAT]: _, ...rest }) => rest), [context.directory]);
  // Delivery 2 (launcherPlace.ts): where the shell TELLS a draft's place, it owns it: the folder is the
  // context's, a choice here is a request (`launcher.folder`, `chat.new` with the draft and the visit
  // shown), and a Return is held until the shell answers (a new visit), `ASK_MS` at most. The page
  // keeps no copy of the folder (a choice made before the shell told it goes).
  const launcherNow = useRef(context.launcher);
  launcherNow.current = context.launcher;
  const toldFor = (draft: string) => toldPlace(context.launcher, draft);
  const [ask, setAsk] = useState<Ask | null>(null);
  const askNow = useRef<Ask | null>(null);
  const settle = (next: Ask | null) => {
    askNow.current = next;
    setAsk(next);
  };
  useEffect(() => {
    const told = context.launcher?.draft;
    if (told && toldFor(told)) setChosen((was) => (told in was ? (({ [told]: _, ...rest }) => rest)(was) : was));
    if (!ask) return;
    const place = toldFor(ask.draft);
    // Answered: another visit (or no place told any more: the launcher left this page).
    if (!place || place.visit !== ask.visit) {
      if (visible && place && ask.folder && !place.reason && !sameFolder(place.folder, ask.folder)) client.error.set(PLACE_CHANGED);
      settle(null);
      return;
    }
    if (!visible) return settle(null);
    const timer = setTimeout(() => {
      settle(null);
      client.error.set(PLACE_LATE);
    }, Math.max(0, ask.at + ASK_MS - performance.now()));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, context.launcher, visible]);
  const askShell = (place: ToldPlace, request: ShellRequest, what: Pick<Ask, "folder" | "computer">) => {
    settle({ draft: place.draft, visit: place.visit, at: performance.now(), ...what });
    void shell.request(request).catch(() => {});
  };
  const askFolder = (place: ToldPlace, folder: LauncherFolder) =>
    askShell(place, { action: "launcher.folder", draft: place.draft, visit: place.visit, folder }, { folder });
  const placeBar = (draft: string, takes: boolean): PlaceBar | null => {
    const place = toldFor(draft);
    if (!place) return null;
    const several = relationOf(place)?.kind === "several" && place.folder === null;
    return {
      place,
      asking: ask?.draft === draft && ask.visit === place.visit,
      onFolder: (folder) => askFolder(place, folder),
      // Several related checkouts and none picked: the list opens with them first, once per visit.
      ...(several && takes && visible ? { open: place.visit } : {}),
    };
  };
  const composerPlace = (draft: string): ComposerPlace | undefined =>
    toldFor(draft)
      ? {
          held: () => placeHeld(toldPlace(launcherNow.current, draft), askNow.current?.draft === draft ? askNow.current : null, performance.now()),
          visit: () => toldPlace(launcherNow.current, draft)?.visit,
        }
      : undefined;
  const directoryOf = (draft: string) =>
    draftDirectory(draft, { chosen, launcher: context.launcher, drafts: context.drafts, directory: context.directory, defaultCwd: boot?.defaultCwd }, NEW_CHAT);
  const choose = (draft: string, path: string) => {
    const told = toldFor(draft);
    if (told) return askFolder(told, folderOfDirectory(path));
    setChosen((was) => ({ ...was, [draft]: path }));
  };
  const chooseDirectory = async (draft: string) => {
    const path = await window.cadregaDesktop?.chooseDirectory();
    if (!path) return;
    sidebarStore(client).showProject(path);
    choose(draft, path);
  };
  // A new chat of "+" the shell no longer has (closed, or a chat started in it): what was
  // typed there goes.
  const drafts = useRef<string[]>([]);
  useEffect(() => {
    if (!context.drafts) return;
    const now = Object.keys(context.drafts);
    for (const gone of drafts.current.filter((d) => !now.includes(d))) {
      forgetDraft(gone);
      setChosen(({ [gone]: _, ...rest }) => rest);
    }
    drafts.current = now;
  }, [context.drafts]);
  // A new chat's first message started a chat: its tabs go with it, and the shell brings it in
  // front if that page still is (a late answer does not take the person away).
  // Another Computer's launcher: a chat it made, said on the launcher in case the shell does not
  // bring it in front (its catalog not listing it yet when the send answered): it is in the
  // sidebar. A short line: for MADE_LINE_MS, or until the chat in front of this page changes.
  const [made, setMade] = useState<string | null>(null);
  useEffect(() => setMade(null), [layout.front]);
  // Each time a launcher comes in front is a new visit of it (surfaces/launcherVisit.ts).
  const frontNow = useRef(layout.front);
  if (frontNow.current !== layout.front) {
    if (isDraft(layout.front)) newLauncherVisit();
    frontNow.current = layout.front;
  }
  useEffect(() => {
    if (!made) return;
    const timer = setTimeout(() => setMade(null), MADE_LINE_MS);
    return () => clearTimeout(timer);
  }, [made]);
  const created = (draft: string) => async (id: string, visit?: number, placeVisit?: number) => {
    // That Computer's layout is not written from here (its door refuses `workspace.apply`).
    if (inOtherWindow()) setMade(id);
    else workspaceStore(client).adoptDraft(id, draft);
    // Stage 3: a launcher's late success opens its chat only for the launcher visit that made the
    // gesture, still in front; otherwise it is said («Chat creata su …») and nothing moves.
    if (visit !== undefined && (visit !== launcherVisit() || frontNow.current !== draft)) return;
    // Delivery 2: with the shell's visit of the place as it stood at the send.
    await shell.request({ action: "conversation.created", conversationId: id, draft, ...(placeVisit !== undefined ? { visit: placeVisit } : {}) }).catch(() => {});
  };
  // The launcher's «Lavora in» (the switch on): a new chat on this Mac or on a paired Computer; where
  // the shell tells this draft's place, with the draft and the visit shown, a request it answers.
  const launch = (draft: string, computer?: string) => {
    const place = toldFor(draft);
    const request: ShellRequest = chatNewRequest(draft, context.launcher, computer);
    if (place) askShell(place, request, { computer: computer ?? null });
    else void shell.request(request).catch(() => {});
  };

  useFooterReport(layout);
  const on = new Map(layout.chats.map((c) => [c.conversation, c]));
  const entries = pool.list();
  // The records of the chats this page holds a band of, and the one with the keys: what it reads of
  // them (a Bot's band, a chat still there). Another chat at work draws nothing here.
  const conversations = useConversationsIn(client, [...entries.map((entry) => entry.conversation), keysNow]);
  // The field ready for the keyboard: the band with the keys, rendered.
  const live = liveOf(layout);
  const rendered = keysNow !== null && entries.some(entry => entry.conversation === keysNow && entry.slot !== null)
    && on.has(keysNow) && live.has(keysNow) && (isDraft(keysNow) || !!findConversation(conversations, keysNow)) ? keysNow : null;
  // Another Computer's page (delivery 1): the window facts of this Mac's shell for each band
  // (remoteWindow.ts): the panel shown (the context's `remotePanel`), each chat's Riepilogo pinned
  // in THIS window (`summaryPinned`, never that Computer's layout), and the band hosting a control.
  const remote = inOtherWindow();
  const panel = readPanel((context as { remotePanel?: unknown }).remotePanel);
  const pinned = new Map(layout.chats.map((chat) => [chat.conversation, !!chat.summaryPinned]));
  const windowOf = (source: string): RemoteWindow => ({
    panel,
    summaryPinned: (chat) => pinned.get(chat) ?? false,
    source,
    current: () => readPanel((surfaceContext.get() as { remotePanel?: unknown }).remotePanel),
  });
  // The page's one line (client.error) is said in the band with the keys, or in front.
  const sayingIn = keysNow !== null && live.has(keysNow) && on.has(keysNow) ? keysNow : layout.front;
  useLayoutEffect(() => {
    fieldRendered(rendered);
    return () => fieldRendered(null);
  }, [rendered]);
  return (
    <div id="shell" className="surface surface-composer">
      <main id="workspace" aria-label="Composer">
        <section id="agents" className="agent-area full">
          <div className="split-root">
            {entries.map((entry) => {
              // `front`: the chat in front; `takes`: a band that takes the person's gestures (the
              // chat in front, or the chat shown beside it: bands.ts), its field, its card, its
              // controls; `keys`: the band with the keyboard. On this Mac's pages all three are the
              // chat in front.
              const shown = on.has(entry.conversation) && entry.slot !== null,
                front = entry.conversation === layout.front && shown,
                takes = shown && live.has(entry.conversation),
                keys = shown && entry.conversation === keysNow;
              const conversation = findConversation(conversations, entry.conversation);
              const sideBand = shown && isSideBand(layout, entry.conversation);
              return (
                <ChatBox key={entry.conversation} entry={entry} shown={shown} front={takes} side={sideBand} keys={keys} bot={!!conversation?.bot}>
                  {/* One chat's footer that breaks is that chat's alone (guard.tsx). */}
                  <SurfaceGuard name={`composer ${entry.conversation}`} fallback={(retry) => <Broken retry={retry} />}>
                  {/* RemoteWindowProvider is also provided on this Mac's composer when the shell tells
                      `remotePanel`, so a local asking chat's Riepilogo sends `remote.panel { op: "job", source }`
                      with its drawn band (activityWindow.ts stays on workspaceStore because inOtherWindow() is false).
                      Always there, giving null when nothing is told: `remotePanel` goes null in the Panoramica,
                      under Usage and through a switch, and a wrapper that came and went with it mounted the band
                      again each time (remoteWindow.ts `RemoteWindowProvider`). */}
                  <RemoteWindowProvider value={remote || panel ? windowOf(entry.conversation) : null}>
                  <TabParked.Provider value={!shown}>
                  <ComposerSessionContext.Provider value={sessions(entry.conversation, takes, keys, entry.height)}>
                    <FooterDataContext.Provider value={feed.data(entry.conversation)}>
                      {takes && !linked && (
                        <div className="error-banner link-banner" role="status">
                          <span>{notLinkedLine(otherComputer())}</span>
                        </div>
                      )}
                      {front && made && isDraft(entry.conversation) && (
                        <div className="error-banner link-banner" role="status">
                          <span>{madeLine(otherComputer())}</span>
                        </div>
                      )}
                      {takes && keptDraftUnsaved(entry.conversation) && (
                        <div className="error-banner link-banner" role="status">
                          <span>{UNSAVED_DRAFT_LINE}</span>
                        </div>
                      )}
                      {shown && entry.conversation === sayingIn && error && (
                        <div className="error-banner" role="alert">
                          <span>{error}</span>
                          <button onClick={() => client.error.set(null)}>{t("chat.shared.close")}</button>
                        </div>
                      )}
                      {isDraft(entry.conversation) ? (
                        entry.conversation === NEW_CHAT && context.imagine ? (
                          <ImaginePage client={client} />
                        ) : entry.conversation === NEW_CHAT && context.artifacts ? (
                          <div className="artifacts-page">
                            <ArtifactsView client={client} mode="global" onOpenChat={selectChat} />
                          </div>
                        ) : (
                          <NewChatBody
                            client={client}
                            draft={entry.conversation === NEW_CHAT ? undefined : entry.conversation}
                            focusInput={takes && context.focusComposer === entry.conversation}
                            covered={false}
                            directory={directoryOf(entry.conversation)}
                            projects={projectsIn(directoryOf(entry.conversation), folders, arrangement.hiddenProjects)}
                            onDirectory={(path) => choose(entry.conversation, path)}
                            onNewProject={() => void chooseDirectory(entry.conversation)}
                            onCreated={created(entry.conversation)}
                            floating={entry.card}
                            launcher={context.launcher}
                            onLauncher={(computer) => launch(entry.conversation, computer)}
                            place={placeBar(entry.conversation, takes)}
                            composerPlace={composerPlace(entry.conversation)}
                          />
                        )
                      ) : conversation ? (
                        <>
                          <div className="chat-body">
                            <div className="cs-room" />
                            <ChatFooter draftShown={takes && visible && !(front && layout.hidden)} client={client} conversation={conversation} onSelect={selectChat} floating={entry.card} focusInput={takes && context.focusComposer === entry.conversation} />
                          </div>
                        </>
                      ) : null}
                    </FooterDataContext.Provider>
                  </ComposerSessionContext.Provider>
                  </TabParked.Provider>
                  </RemoteWindowProvider>
                  </SurfaceGuard>
                </ChatBox>
              );
            })}
          </div>
        </section>
      </main>
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

/** A chat's footer that broke and stopped coming back on its own: a line where it was, and a way to try again. */
function Broken({ retry }: { retry: () => void }) {
  const t = useT();
  return (
    <div className="chat-body">
      <div className="cs-room" />
      <div className="followup-wrap">
        <div className="cs-broken" role="alert">
          <span>{t("composer.composerSurface.thisChatsComposerStoppedWorking")}</span>
          <button type="button" onClick={retry}>
            {t("chat.shared.retry")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** How long a band says a press it refused because it changed under it (arming.ts). */
const MOVED_MS = 4_000;
/** A press refused because the band showed something else a moment before (arming.ts): nothing was sent. */
export let BAND_MOVED = t("composer.composerSurface.itChangedAsYouClickedTryAgain");

/** A chat's column in the page: in its slot while on screen, kept laid out out of sight otherwise. */
function ChatBox({ entry, shown, front, side, keys, bot, children }: { entry: Entry; shown: boolean; front: boolean; side: boolean; keys: boolean; bot: boolean; children: ReactNode }) {
  // Mounted again after it was let go: the caret where it was left, and the helper told (its field is a new one).
  useLayoutEffect(() => {
    giveCaret(entry.conversation, false);
    shell.composer?.({ kind: "mounted", chat: entry.conversation });
  }, [entry.conversation]);
  // Another Computer's page: the band is the anchor of its own buttons (the run's Stop, Send, the
  // recovery row, a queued message's), its subject the chat its slot shows, never who has the keys
  // (arming.ts). A press refused because it changed under it is said above its field for a few seconds;
  // `data-arm-moved` counts them for the window scenes' reader (check-p3-page.ts `moved`).
  const box = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState({ count: 0, at: 0 });
  useEffect(() => onArmRefused(box.current, () => setMoved((was) => ({ count: was.count + 1, at: Date.now() }))), []);
  const [saying, setSaying] = useState(false);
  useEffect(() => {
    if (!moved.count) return;
    setSaying(true);
    const timer = setTimeout(() => setSaying(false), MOVED_MS);
    return () => clearTimeout(timer);
  }, [moved]);
  return (
    <div
      ref={box}
      className={`cs-box ${entry.card ? "is-floating" : ""}`}
      data-composer-chat={entry.conversation}
      data-composer-side={side ? "1" : undefined}
      data-composer-keys={keys ? "1" : undefined}
      {...armAnchor(`band:${entry.conversation}`)}
      data-arm-moved={moved.count || undefined}
      data-slot={shown ? entry.slot : "none"}
      // What of the page shows: menus and popovers find their room in it (menuBounds.ts).
      data-menu-bounds={shown ? (front ? "front" : "") : undefined}
      inert={!front || undefined}
      aria-hidden={!shown || undefined}
      style={{ width: entry.width, height: entry.height }}
      // Out of front, no new gesture starts here, nor in what this chat draws over the page
      // (parkedGate.ts); in front, nothing.
      {...parkedGate(front)}
    >
      <section className={`leaf only-pane ${bot ? "bot-chat" : ""}`}>
        {saying && (
          <div className="error-banner link-banner" role="status" data-arm-said="moved">
            <span>{BAND_MOVED}</span>
          </div>
        )}
        {children}
      </section>
    </div>
  );
}

/**
 * Says where each chat's footer is, for the generation laid out: once the page has drawn
 * it (two frames after a new generation), and whenever it changes after (text that grows a
 * line, an approval, a menu that opens). Measured on what the page shows, never on a
 * generation it has not drawn yet.
 */
function useFooterReport(layout: ComposerContext) {
  const drawn = useRef<ComposerContext>(layout);
  const send = useRef<() => void>(() => {});
  useEffect(() => {
    let sent = "";
    send.current = () => {
      const now = drawn.current,
        chats: ComposerBand[] = [];
      const live = liveOf(now);
      for (const chat of now.chats) {
        const box = boxOf(chat.conversation);
        if (!box || box.dataset.slot === "none") continue;
        chats.push(band(chat.conversation, box, live.has(chat.conversation)));
      }
      const report = { action: "footer" as const, generation: now.generation, chats };
      const key = JSON.stringify(report);
      if (key === sent) return;
      sent = key;
      void shell.request(report).catch(() => {});
    };
    return trackLayout([], () => send.current());
  }, []);
  useLayoutEffect(() => {
    drawn.current = layout;
    let second = 0;
    const first = requestAnimationFrame(() => (second = requestAnimationFrame(() => send.current())));
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [layout]);
}

/** A chat's band, as its box in the page and its footer's top. */
function band(conversation: string, box: HTMLElement, front: boolean): ComposerBand {
  // A new chat's page is its whole box; on the floating card, its composer (`.new-agent-wrap`,
  // at the box's bottom there), as a chat's page floating says it (hooks.ts
  // useFloatingReport): what the card shows at rest, never the box the card is laid out in.
  // There the card itself is only the composer: the project bar stands above it, as
  // FloatingChat's tray.
  const floating = box.classList.contains("is-floating"),
    r = box.getBoundingClientRect(),
    wrap = box.querySelector(floating ? ".followup-wrap, .new-agent-wrap" : ".followup-wrap")?.getBoundingClientRect(),
    whole = isDraft(conversation) && !(floating && wrap),
    form = floating && isDraft(conversation) ? box.querySelector(".new-agent-wrap .composer-form")?.getBoundingClientRect() : undefined,
    banner = front ? box.querySelector(".error-banner")?.getBoundingClientRect() : undefined;
  const footer = whole ? r.height : wrap ? Math.max(0, Math.ceil(r.bottom - wrap.top)) : 0;
  const open = front && domOccluded();
  // Our Riepilogo is no longer drawn here: it has its own surface in every pose, placed by the
  // shell over the column (ActivitySurface.tsx, apps/shell/src/panel/activity.rs). Nothing is
  // drawn over the column's corner, the column neither moves nor narrows for it.
  return {
    conversation,
    box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
    footer,
    bleed: Math.max(0, Math.min(BLEED, r.height - footer)),
    top: banner ? Math.ceil(banner.bottom - r.top) : 0,
    over: [],
    shift: 0,
    afloat: open || (front && !!document.querySelector(".tip")),
    open,
    ...(form ? { card: Math.max(0, Math.ceil(r.bottom - form.top)) } : {}),
  };
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  BAND_MOVED = t("composer.composerSurface.itChangedAsYouClickedTryAgain");
});
