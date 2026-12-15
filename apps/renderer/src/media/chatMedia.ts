import { useEffect, useRef, useState } from "react";
import type { ChatMedia } from "@cadrega/contracts";
import type { Client } from "@cadrega/client";
import { useCell } from "../ui";
import { useFrontOnly } from "../composerSession";
import { intlLocale, t } from "../i18n";

/** One request per chat and revision, shared by the card, the tab and the viewer. */
type CachedMedia = { revision: string | number; value: Promise<ChatMedia[]> };
const caches = new WeakMap<Client, Map<string, CachedMedia>>();
/** A failed read is never cached; each client retains at most 32 chat lists. */
export function loadChatMedia(client: Client, conversationId: string, revision: string | number) {
  let cache = caches.get(client);
  if (!cache) caches.set(client, cache = new Map());
  const hit = cache.get(conversationId);
  if (hit && hit.revision === revision) {
    cache.delete(conversationId);
    cache.set(conversationId, hit);
    return hit.value;
  }
  const value = client.request<ChatMedia[]>({ method: "media.list", conversationId });
  const entry = { revision, value };
  cache.set(conversationId, entry);
  while (cache.size > 32) cache.delete(cache.keys().next().value!);
  void value.catch(() => { if (cache.get(conversationId) === entry) cache.delete(conversationId); });
  return value;
}

/** The chat's images, newest first; null until the first answer. */
export function useChatMedia(
  client: Client,
  conversationId: string | undefined,
) {
  // The page's media revision moves only for the chat it follows (the timeline's events); a
  // page that shows a chat's images without following it (the Media tab, the activity
  // summary's strip, the native shell's footers) learns of new ones by the `media` push,
  // which every window has, while the run goes on.
  const followed = useCell(client.mediaRevision);
  const pushed = useCell(client.chatMedia)[conversationId ?? ""] ?? 0;
  // A page frozen meanwhile (its window out of sight: the helper freezes every page) runs nothing
  // and hears no push while it is: when it runs again, or is shown again, it reads the list once
  // more, so it never shows less than the chat has (seen 2026-11-26: a Media tab at 0 pictures).
  const woke = useWoken();
  const revision = `${followed}:${pushed}:${woke}`;
  const [media, setMedia] = useState<{ id: string; list: ChatMedia[] } | null>(
    null,
  );
  useEffect(() => {
    if (!conversationId) return;
    let live = true;
    // A burst of images (a run of screenshots) asks once.
    const timer = setTimeout(
      () =>
        void loadChatMedia(client, conversationId, revision).then(
          (list) =>
            live && setMedia({ id: conversationId, list: [...list].reverse() }),
          error => { if (live) client.error.set(String(error)); },
        ),
      media ? 120 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, conversationId, revision]);
  return media && media.id === conversationId ? media.list : null;
}

/**
 * Counts each time the page runs again after a freeze (`resume`, shown or not) or is shown again.
 * In a composer's footer (the activity panel's Media) it follows the front-only rule
 * (composerSession.ts `useFrontOnly`, surfaces/frontOnly.test.ts): a footer parked for another chat
 * listens to nothing and reads nothing; its chat coming in front again is its «shown again», and
 * it reads once then (what it missed while the page was frozen comes with it).
 */
export function useWoken() {
  const [woken, setWoken] = useState(0);
  const front = useFrontOnly(() => {});
  const wasFront = useRef(front);
  useEffect(() => {
    if (front && !wasFront.current) setWoken((n) => n + 1);
    wasFront.current = front;
  }, [front]);
  useEffect(() => {
    if (!front || typeof document === "undefined") return;
    const resumed = () => setWoken((n) => n + 1);
    const shown = () => {
      if (document.visibilityState === "visible") setWoken((n) => n + 1);
    };
    document.addEventListener("resume", resumed);
    document.addEventListener("visibilitychange", shown);
    return () => {
      document.removeEventListener("resume", resumed);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [front]);
  return woken;
}

export const isImage = (type: string) =>
  /^image\/(png|jpeg|gif|webp)$/.test(type);
export const mine = (m: ChatMedia) => m.origin === "user";

/** In a card's meta line: whose it is, or what the agent did. */
export const shortKind = (m: ChatMedia) =>
  m.origin === "user"
    ? t("media.kind.yours")
    : m.action === "read"
      ? t("media.kind.read")
      : m.action === "created"
        ? t("media.kind.screenshot")
        : t("media.kind.generated");
/** Codex's «Fonti» wording, for images. */
export const provenance = (m: ChatMedia) =>
  m.origin === "user"
    ? m.seen
      ? t("media.provenance.attachedAndRead")
      : t("media.provenance.attached")
    : m.action === "read"
      ? t("media.provenance.read")
      : m.action === "created"
        ? t("media.provenance.screenshot")
        : t("media.provenance.generated");

const DAY = 86_400_000;
const startOfDay = (at: number) => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
/** «Oggi», «Ieri», then the date: the grid's headings. */
export function dayLabel(at: number | undefined, now = Date.now()) {
  if (!at) return t("media.day.earlier");
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return t("media.day.today");
  if (days === 1) return t("media.day.yesterday");
  return new Date(at).toLocaleDateString(intlLocale(), {
    day: "numeric",
    month: "long",
    ...(new Date(at).getFullYear() !== new Date(now).getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}
export const timeLabel = (at: number | undefined) =>
  at
    ? new Date(at).toLocaleTimeString(intlLocale(), {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

/**
 * Brings the message or activity of an image into view: the loaded chat first,
 * then older pages until it is there. Its row flashes once.
 */
export async function showInChat(client: Client, media: ChatMedia) {
  const find = () =>
    document.querySelector<HTMLElement>(
      `.message-list [data-item-id="${CSS.escape(media.itemId)}"]`,
    );
  let row = find();
  for (
    let page = 0;
    !row && page < 40 && client.before.get() !== null;
    page++
  ) {
    await client.older();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    row = find();
  }
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.classList.remove("is-located");
  void row.offsetWidth;
  row.classList.add("is-located");
  setTimeout(() => row?.classList.remove("is-located"), 1600);
  return true;
}
