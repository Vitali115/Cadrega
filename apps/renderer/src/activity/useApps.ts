import { useContext, useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { AppActivitySection } from "@cadrega/contracts";
import { TabParked } from "../tabParked";

/**
 * The installed apps' sections that have something to say (data.rs `apps`), read
 * only while the card is seen (not parked out of sight) and once a minute: rows of data drawn by
 * Cadrega, never a page of theirs. Read here so the card knows, before it lays out its sections,
 * whether «App» has anything to show.
 */
export function useAppSections(client: Client, conversationId: string | undefined): AppActivitySection[] {
  const [sections, setSections] = useState<AppActivitySection[]>([]);
  const parked = useContext(TabParked);
  useEffect(() => {
    if (parked) return;
    let gone = false;
    const read = () => {
      if (document.hidden) return;
      void client.request<AppActivitySection[]>({ method: "apps.activity", ...(conversationId ? { conversationId } : {}) }).then(
        (next) => {
          if (!gone) setSections(Array.isArray(next) ? next : []);
        },
        () => {},
      );
    };
    read();
    const timer = setInterval(read, 60_000);
    // Outside the front-only rule: the page's visibility, no key and no pointer; shown again, it
    // reads the apps' activity again (`apps.activity`, a read), front or not.
    document.addEventListener("visibilitychange", read);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [client, conversationId, parked]);
  return sections.filter((s) => s.rows.length || s.note);
}
