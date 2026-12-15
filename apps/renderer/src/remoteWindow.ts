import { subscribeLocale, t } from "./i18n";
import { createContext, createElement, useContext, type ReactNode } from "react";
import { Cell } from "@cadrega/client";
import type { SurfaceContext } from "@cadrega/contracts";
import { useCell } from "./ui";
import { surfaceContext } from "./surfaces/context";

/**
 * The window facts of a page of another Computer inside this Mac's window (contract T1; the
 * context's `remotePanel` and the composer's `summaryPinned` in packages/contracts/src/shell.ts):
 * what THIS Mac's shell says of the panel the
 * page is drawn in, never what that Computer's own layout says (the owner's rule: the window state
 * of the panels and of the Riepilogo lives per (Computer, chat) on this Mac, and nothing of it is
 * read from or written to that Computer's workspace document).
 *
 * - `panel`: the context's `remotePanel {owner, exposure, executionId}`: the chat whose panel this is
 *   (the mother in front), the exposure the window numbered it with (a new one when the mother, the
 *   tab or the exposure changes, A→B→A included), and for the Subagenti tab the lane shown. null
 *   when the page is not shown (the shell says `remotePanel: null` with `visible: false`).
 * - `summaryPinned(chat)`: whether the Riepilogo of that chat is pinned in THIS window; false when
 *   the shell has not said so.
 * - `source`: on the composer page, the band that hosts the controls (sent with each request).
 *
 * A tab page (Subagenti, the Riepilogo's popover) reads them from its surface's context; the
 * composer page gives them through `RemoteWindowProvider`, from `context.composer`.
 */
export interface RemotePanel {
  owner: string;
  exposure: number;
  executionId: string | null;
}

export interface RemoteWindow {
  panel: RemotePanel | null;
  summaryPinned(conversationId: string): boolean;
  source?: string;
  /** The panel as the shell says it NOW (not as it was when the control was drawn): a request drawn for another is not sent. */
  current?(): RemotePanel | null;
}

/** What a page asks of its panel (contract: `remote.panel`): a chat its mother started, beside the mother; or a lane of Subagenti (null: the list). */
export type PanelOp =
  | { op: "child"; child: string }
  | { op: "agents"; executionId: string | null }
  /** Delivery 3 (T3 §6): show the browser tab `id` that Computer opened for «Apri» request `requestId`. */
  | { op: "browser"; id: string; requestId: string }
  /** Delivery 4 (T4 §4–§5): show the delegated job `delegationId` beside its asking chat (never names a chat id). */
  | { op: "job"; delegationId: string };

/** The request on the wire, with the ids captured on the control that was drawn. */
export type RemotePanelRequest = { action: "remote.panel"; owner: string; exposure: number; source?: string } & PanelOp;

/** A control's capture of the panel it was drawn in: what its request carries, whatever changes before it is pressed. */
export interface Drawn {
  owner: string;
  exposure: number;
  source?: string;
}

/** What became of a request: sent to the shell (which checks it again), or not sent because the panel changed since it was drawn. */
export type PanelAsked = "sent" | "stale";

/** What the page says of a gesture drawn for a panel that is no longer the one shown: never retargeted. */
export let PANEL_STALE = t("chat.remoteWindow.thePanelChangedAsYouClickedTry");
/** What the page is saying of its last gesture that was not sent (`PANEL_STALE`), or null; the next one sent clears it. */
export const panelSaid = new Cell<string | null>(null);

/** The context's `remotePanel`, when it is one; anything else is none. */
export function readPanel(value: unknown): RemotePanel | null {
  const v = value as { owner?: unknown; exposure?: unknown; executionId?: unknown } | null | undefined;
  if (!v || typeof v.owner !== "string" || !v.owner) return null;
  if (typeof v.exposure !== "number" || !Number.isSafeInteger(v.exposure) || v.exposure < 1) return null;
  if (v.executionId !== null && typeof v.executionId !== "string") return null;
  return { owner: v.owner, exposure: v.exposure, executionId: v.executionId };
}

/** A tab page's window facts, from its surface's context. A tab page pins nothing. */
export function surfaceWindow(context: SurfaceContext): RemoteWindow {
  return {
    panel: readPanel((context as { remotePanel?: unknown }).remotePanel),
    summaryPinned: () => false,
    current: () => readPanel((surfaceContext.get() as { remotePanel?: unknown }).remotePanel),
  };
}

const RemoteWindowContext = createContext<RemoteWindow | null>(null);

/**
 * The composer page's window facts, given by the page from `context.composer` (its builder fills it).
 * `null` gives none: what is under it reads the surface's context, as with no provider at all.
 *
 * Always the same element, whatever it gives: the shell says `remotePanel: null` while the
 * Panoramica shows, while a window-wide layer (Usage, ⌘K, a dialog) has the window and while a
 * switch crosses (remote_tab/panel.rs `remote_panel_context`), and a band wrapped in this provider
 * only while a panel was told went from a provider to a fragment and back at each of those: React
 * mounted the whole band again, its footer and its Riepilogo, which came in again from closed
 * (2026-12-02, the owner's video: Usage, a swipe and the Panoramica each cut the Riepilogo).
 */
export function RemoteWindowProvider({ value, children }: { value: RemoteWindow | null; children?: ReactNode }) {
  return createElement(RemoteWindowContext.Provider, { value }, children);
}

/** This page's window facts: the composer page's provider, else the surface's context. */
export function useRemoteWindow(): RemoteWindow {
  const given = useContext(RemoteWindowContext);
  const context = useCell(surfaceContext);
  return given ?? surfaceWindow(context);
}

/** What a control drawn now captures; null when the page is not shown for a panel (the control is not drawn). */
export function drawnOf(window: RemoteWindow): Drawn | null {
  if (!window.panel) return null;
  return { owner: window.panel.owner, exposure: window.panel.exposure, ...(window.source ? { source: window.source } : {}) };
}

const sameDrawn = (drawn: Drawn, now: RemotePanel | null) => !!now && now.owner === drawn.owner && now.exposure === drawn.exposure;

/**
 * Sends `remote.panel` for the panel as drawn. When the page already knows the panel changed
 * since (another mother, tab or exposure), it sends nothing and answers "stale": the gesture is
 * said, never retargeted. Otherwise the shell checks it again (document's life, exposure, the chat
 * served; for a child, that it descends from the mother) and refuses a stale one itself.
 */
export async function askPanel(
  drawn: Drawn,
  op: PanelOp,
  current: (() => RemotePanel | null) | undefined,
  send: (request: RemotePanelRequest) => Promise<unknown> = defaultSend,
): Promise<PanelAsked> {
  if (current && !sameDrawn(drawn, current())) return "stale";
  const request = { action: "remote.panel", owner: drawn.owner, exposure: drawn.exposure, ...(drawn.source ? { source: drawn.source } : {}), ...op } as RemotePanelRequest;
  await send(request);
  return "sent";
}

/** The page's own way to the shell (surfaces/bridge.ts), loaded once, when first asked. */
let bridge: Promise<typeof import("./surfaces/bridge")> | undefined;
const defaultSend = async (request: RemotePanelRequest) => {
  const { shell } = await (bridge ??= import("./surfaces/bridge"));
  // The contract's request (shell.ts `remote.panel`); the bridge checks it against shellRequestSchema.
  return shell.request(request);
};

/** For a control drawn now: its `askPanel`, bound to what it was drawn with; null when no panel is shown. */
export function useAskPanel(): ((op: PanelOp) => Promise<PanelAsked>) | null {
  const window = useRemoteWindow();
  const drawn = drawnOf(window);
  if (!drawn) return null;
  return async (op) => {
    const said = await askPanel(drawn, op, window.current);
    panelSaid.set(said === "stale" ? PANEL_STALE : null);
    return said;
  };
}

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  PANEL_STALE = t("chat.remoteWindow.thePanelChangedAsYouClickedTry");
});
