import { useCallback, useEffect, useReducer, useRef } from "react";
import type { Client } from "@cadrega/client";
import { laterOf, type SidebarState } from "@cadrega/contracts";
import { SLACK } from "./activityClock";
import { sidebarStore } from "./sidebarState";
import { HELD_REST, laterDue } from "./sidebarView";
import { remoteComputer } from "./settings/workWhere";

/**
 * A reminder taken by bringing its chat to the front (docs/sidebar.md «Per dopo», the web window's
 * exit; the shell has its own): a chat the PERSON brought in front by one of their roads (the
 * sidebar, the moveset's landing, a tab, the search, a card of the pill, a chat's link), and stayed
 * on for `HELD_REST` — as a chat read among Completate settles — is taken if its reminder had come
 * when it was brought, and that same reminder is still come (docs/sidebar.md, «L'uscita "davanti"»).
 * Not a chat that came in front by itself (the window's first, one an agent or another window
 * brought, the one that replaces a chat that left), nor one the moveset only passed through: the
 * front changing before the rest cancels it. Not a reminder that comes while its chat is already in
 * front, nor the window coming back to the person: then the island says it, and the person takes
 * it there («Apri», «Fatto» take at once). Pure: the caller says the instant and arms the one wake.
 */
export class LaterFront {
  /** The chat the person brought in front, when, and the reminder that had come then; null when none waits. */
  private chosen: { id: string; at: number; until: number } | null = null;

  /**
   * The person brought this chat in front, by one of their roads. The take is armed only if its
   * reminder had come at that moment: one that comes while the chat is in front, during the wait
   * or after, is never taken by a road.
   */
  chose(id: string, state: SidebarState, at: number) {
    const saved = id ? laterOf(state, id) : undefined;
    this.chosen = saved && laterDue(saved, at) ? { id, at, until: saved.until! } : null;
  }

  /**
   * One step, with the chat in front: the chat whose reminder to take now, and when to look again.
   * After `HELD_REST` the take goes only if that chat is still in front and that same reminder (the
   * same `until`) is still come.
   */
  step(selected: string, state: SidebarState, now: number): { take: string | null; wake: number | null } {
    const chosen = this.chosen;
    if (!chosen) return { take: null, wake: null };
    // Another chat in front before the rest: the person moved on (or something else took the front).
    if (chosen.id !== selected) {
      this.chosen = null;
      return { take: null, wake: null };
    }
    if (now - chosen.at < HELD_REST) return { take: null, wake: chosen.at + HELD_REST };
    this.chosen = null;
    const saved = laterOf(state, selected);
    return { take: saved && saved.until === chosen.until && laterDue(saved, now) ? selected : null, wake: null };
  }
}

/**
 * The web window's exit: one `LaterFront`, stepped when the chat in front changes and at its one
 * wake. Answers what the person's roads call as they bring a chat in front.
 */
export function useLaterFront(client: Client, selected: string): (id: string) => void {
  const front = useRef<LaterFront | null>(null);
  front.current ??= new LaterFront();
  const [rest, rested] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    // A window on another Computer takes none: its core takes only pins and archives from afar.
    if (remoteComputer()) return;
    const store = sidebarStore(client);
    const { take, wake } = front.current!.step(selected, store.state.get(), Date.now());
    if (take) store.takeLater(take);
    if (wake === null) return;
    const timer = setTimeout(rested, Math.max(0, wake - Date.now()) + SLACK);
    return () => clearTimeout(timer);
  }, [client, selected, rest]);
  return useCallback((id: string) => front.current!.chose(id, sidebarStore(client).state.get(), Date.now()), [client]);
}
