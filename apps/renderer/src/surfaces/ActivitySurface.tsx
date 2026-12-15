import { useT } from "../i18n";
/**
 * Our Riepilogo, alone in its page (`/?surface=activity`): one page for the window, the only place
 * a chat's Riepilogo is drawn in the native shell, in every pose (the composer's page no longer
 * draws one). It draws the chat the shell says (`summary` in the context): the renderer's own
 * ActivityCard in `.menu.activity-popover`, at the width the shell says (Cadrega's 361). The shell
 * decides the rest (apps/shell/src/panel/activity.rs, poses.rs): where it stands for the pose
 * (a drawer of the right edge, or grown from its button in the split), its coming and going,
 * that it takes the pointer only over the card, what a press beside it does. Its height goes to
 * the shell for the opening it was told; Escape asks it closed.
 */
import { useArming } from "./arming";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Client } from "@cadrega/client";
import { CHAT_ID, type Conversation, type SurfaceContext } from "@cadrega/contracts";
import { useConversation } from "../ui";
import { ActivityCard } from "../ActivityPanel";
import { inOtherWindow } from "../inWindow";
import { SURFACE, shell } from "./bridge";
import { scopeWorkspace, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import { useViewerInOverlay } from "./viewerInOverlay";
import { useWidgetViewerInOverlay } from "../widgets/overlay";
import { useFollowedLanes, useWindowLook } from "./computerPage";
import "./surfaces.css";
// The card in its popover: `.menu.activity-popover` takes the menu's own surface away (workspace-panel.css).
// Loaded with the first page anyway (styles/prelude.ts); said here, so this page never depends on App.tsx.
import "../workspace-panel.css";

export function ActivitySurface() {
  // A chat of another Computer, on that Computer's helper (contract T1: `activity@<pin>/<owner>`).
  if (inOtherWindow()) return <ComputerActivitySurface owner={SURFACE?.surface === "activity" ? SURFACE.conversation : undefined} />;
  return <LocalActivitySurface />;
}

/** This Mac's popover, one page for the window, as it always was. */
function LocalActivitySurface() {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  const summary = context.summary ?? null;
  const conversation = useConversation(client, summary?.conversation);
  useSurfaceLook(client, true, context.theme);
  // Its Media's thumbnails open the viewer over the whole window.
  useViewerInOverlay();
  useWidgetViewerInOverlay();
  useEffect(() => {
    if (summary) void scopeWorkspace(client, summary.conversation);
  }, [client, summary?.conversation]);
  return <SummaryPopover client={client} summary={summary} conversation={conversation} />;
}

/**
 * The Riepilogo's popover of a chat of another Computer (contract T1), on that Computer's helper,
 * which made the page only for a chat it serves (`executions.list`): the same card as this Mac's,
 * read-only where that Computer's door refuses, for the chat its query names and nothing else (the
 * body is for the chat it was opened for, and only while the shell's `summary` says that chat).
 * Every window fact is this Mac's shell's: where it shows, when it closes, the opening it is (its
 * height names it); nothing of that Computer's layout is read (no workspace is opened for it). Its
 * client follows the chat for its subagents only. An image or a page of that Computer is not
 * handed to this window's overlay.
 */
function ComputerActivitySurface({ owner }: { owner: string | undefined }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  const openedFor = useRef(owner);
  const summary = context.summary ?? null;
  const shows = !!owner && CHAT_ID.test(owner) && owner === openedFor.current && summary?.conversation === owner;
  useWindowLook(context.theme, context.style, context.appearance);
  // A consequential control acts only on what has been still for a moment (arming.ts).
  useArming(context.visible ?? true);
  useFollowedLanes(client, shows ? owner : "", context.visible ?? true);
  const conversation = useConversation(client, shows ? owner : undefined);
  return <SummaryPopover client={client} summary={shows ? summary : null} conversation={conversation} />;
}

/**
 * The page's report to the shell: its height as laid out, or null to close it, naming the opening
 * it is for, this Mac's page as another Computer's: the shell takes it only for the opening it is
 * showing, so a late one of an earlier opening (the chat before, the pose before) does nothing.
 */
export function activityRequest(height: number | null, summary: SurfaceContext["summary"] | null) {
  return { action: "activity" as const, height, ...(summary ? { opened: summary.opened } : {}) };
}

/** The card's width: the shell's (narrower in a narrow split column), else Cadrega's 361. */
export function summaryWidth(summary: SurfaceContext["summary"] | null): number {
  const width = summary?.width;
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : 361;
}

/**
 * The card in its page: its height to the shell as it is laid out, with the opening it is for;
 * Escape asks it closed.
 */
function SummaryPopover({
  client,
  summary,
  conversation,
}: {
  client: Client;
  summary: SurfaceContext["summary"] | null;
  conversation: Conversation | undefined;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null),
    card = useRef<HTMLElement>(null);
  useEffect(() => {
    document.body.classList.add("surface-activity");
  }, []);
  // Its height to the shell as it is laid out, so the shell gives it the pointer over it alone.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = -1;
    const tell = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      if (height === last) return;
      last = height;
      void shell.request(activityRequest(height, summary)).catch(() => {});
    };
    tell();
    const observer = new ResizeObserver(tell);
    observer.observe(el);
    return () => observer.disconnect();
  }, [conversation?.id, summary?.opened]);
  useEffect(() => {
    if (!summary) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      void shell.request(activityRequest(null, summary)).catch(() => {});
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [summary?.opened]);
  if (!summary || !conversation) return null;
  return (
    <div id="shell" className="surface surface-activity">
      <div
        key={summary.opened}
        ref={box}
        className="menu activity-popover"
        role="dialog"
        aria-label={t("activity.activitySurface.activitySummary")}
        style={{ position: "absolute", left: summary.margin, top: summary.margin, width: summaryWidth(summary) }}
      >
        <ActivityCard client={client} conversation={conversation} cardRef={card} onReady={() => {}} />
      </div>
    </div>
  );
}
