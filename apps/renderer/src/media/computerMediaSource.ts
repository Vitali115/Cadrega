import { Cell } from "@cadrega/client";
import type { ChatMedia } from "@cadrega/contracts";
import { mediaReadOutcome, type MediaReadOutcome } from "../../../../packages/contracts/src/computer-media";

/**
 * The ONE client of the Media view of another Computer's chat (docs/media-studio.md), made for the
 * one chat its page was opened for. Through that Computer's door it can ask two things and
 * nothing else:
 * - `media.list` of that chat (`POST /rpc`);
 * - the thumbnail of an image of that chat's last list (`/attachments/<id>/thumb`), as a tile's source.
 * (The view's first form is the grid: no image is enlarged, so no file is ever asked.)
 * It opens no socket: no `/events`, so nothing of that Computer's workspace, catalog, settings or
 * other chats reaches the page, and there is no bootstrap. What it knows of the link it learns from
 * its own reads, by the one rule the helper's opening check follows (`mediaReadOutcome`).
 */
export type MediaViewState = "online" | "offline" | "failed" | "gone";
/**
 * What the page shows: the state of the last read and the chat's images, newest first (null until
 * the first answer). `online`: the last read was answered. `offline`: that Computer did not answer
 * it; what was shown stays. `failed`: that Computer refused this read (an unreadable record, its
 * door), the chat may well be there; what was shown stays. `gone`: that Computer said there is no
 * such chat (contracts `NO_SUCH_CHAT`), and only then: nothing of it stays.
 */
export interface MediaView {
  state: MediaViewState;
  list: ChatMedia[] | null;
}

/** How the client reaches the door: the page's own, or a test's. */
export interface MediaNet {
  /** `media.list` of the chat: the HTTP status and the answer's result or error, or a rejection when nothing answered. */
  list(chat: string, signal: AbortSignal): Promise<{ status: number; result?: unknown; error?: unknown }>;
  /** An image's thumbnail, on the page's origin. */
  thumb(id: string): string;
}

/**
 * How the page holds a thumbnail it has shown: its picture taken from the loaded image itself,
 * asking nothing (the page's own, a canvas on this Mac; a test's).
 */
export interface MediaHold {
  capture(img: HTMLImageElement): Promise<Blob | null>;
}

/**
 * What the page holds at most, for as long as the view is mounted: beyond either, the oldest held
 * goes (asked again while that Computer answers; «non caricata» while it does not).
 */
export const HELD = { count: 240, bytes: 40 * 1024 * 1024 } as const;

export interface ComputerMediaSource {
  readonly chat: string;
  readonly view: Cell<MediaView>;
  /**
   * One read of the chat's list, numbered: only the answer of the latest read asked is taken. A
   * read asked while an older one is on its way supersedes it (the older is cancelled, and its
   * answer, if it comes, is not taken). Nothing once disposed.
   */
  read(): void;
  /**
   * A tile's source to bind now, for an image of the chat's last list: the picture the page holds
   * (a `blob:` of this page: showing it again asks nothing, the link up or down); else, while that
   * Computer answers, its thumbnail's address; else none (the tile says «non caricata»): nothing
   * new is asked while it does not answer.
   */
  source(id: string): string | undefined;
  /** The page loaded that thumbnail (`img`): its picture is held, within `HELD`. */
  loaded(id: string, img: HTMLImageElement): void;
  /** Gone with the page: every held picture let go. */
  dispose(): void;
}

const isMedia = (value: unknown): value is ChatMedia =>
  !!value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";

export function computerMediaSource(chat: string, net: MediaNet = pageNet(), hold: MediaHold = canvasHold): ComputerMediaSource {
  const view = new Cell<MediaView>({ state: "online", list: null });
  let ids = new Set<string>();
  /** The pictures held, oldest first, and their size. */
  const held = new Map<string, { url: string; size: number }>();
  const taking = new Set<string>();
  let bytes = 0;
  let asking: AbortController | null = null;
  /** The number of the latest read asked. */
  let latest = 0;
  let disposed = false;
  const drop = (id: string) => {
    const entry = held.get(id);
    if (!entry) return;
    held.delete(id);
    bytes -= entry.size;
    URL.revokeObjectURL(entry.url);
  };
  const take = (next: MediaView) => {
    ids = new Set((next.list ?? []).map((m) => m.id));
    // A picture of an image no longer listed is let go.
    for (const id of [...held.keys()]) if (!ids.has(id)) drop(id);
    view.set(next);
  };
  return {
    chat,
    view,
    read() {
      if (disposed) return;
      asking?.abort();
      const number = ++latest;
      const ask = (asking = new AbortController());
      const settle = (outcome: MediaReadOutcome, list?: ChatMedia[]) => {
        // The latest read asked wins: an older one's answer is not taken.
        if (number !== latest || disposed) return;
        asking = null;
        if (outcome === "listed") take({ state: "online", list: [...list!].reverse() });
        else if (outcome === "unlisted") take({ state: "gone", list: null });
        else view.set({ state: outcome === "failed" ? "failed" : "offline", list: view.get().list });
      };
      void net.list(chat, ask.signal).then(
        ({ status, result, error }) => {
          const outcome = mediaReadOutcome(status, error);
          // An answer that is not a list of images is no answer.
          if (outcome === "listed" && !(Array.isArray(result) && result.every(isMedia))) return settle("unreachable");
          settle(outcome, result as ChatMedia[]);
        },
        () => settle("unreachable"),
      );
    },
    source(id) {
      if (!ids.has(id)) return undefined;
      const kept = held.get(id);
      if (kept) return kept.url;
      // That Computer answers (the list, or a refusal of this read): its thumbnails can be asked.
      const answers = view.get().state === "online" || view.get().state === "failed";
      return answers ? net.thumb(id) : undefined;
    },
    loaded(id, img) {
      if (disposed || !ids.has(id) || held.has(id) || taking.has(id)) return;
      taking.add(id);
      const keep = (blob: Blob | null) => {
        taking.delete(id);
        if (!blob || disposed || !ids.has(id) || held.has(id)) return;
        held.set(id, { url: URL.createObjectURL(blob), size: blob.size });
        bytes += blob.size;
        while (held.size > HELD.count || bytes > HELD.bytes) drop(held.keys().next().value!);
        // Held while that Computer does not answer: the grid, already drawn offline, may show this
        // tile with no source («non caricata»), so it is drawn again (the verifier's MV3-A1). Only
        // offline: online the tile already shows its thumbnail, and drawing the grid again there
        // could swap evicted tiles back to their addresses and start loads and captures in a loop.
        if (held.has(id) && view.get().state === "offline") view.set({ ...view.get() });
      };
      void hold.capture(img).then(keep, () => keep(null));
    },
    dispose() {
      disposed = true;
      asking?.abort();
      asking = null;
      for (const id of [...held.keys()]) drop(id);
    },
  };
}

/**
 * The page's way to hold a thumbnail it loaded: drawn on a canvas of this Mac and kept as a JPEG,
 * from the image already decoded (same origin, so the canvas may give it back): nothing is asked.
 */
const canvasHold: MediaHold = {
  capture(img) {
    const width = img.naturalWidth,
      height = img.naturalHeight;
    if (!width || !height) return Promise.resolve(null);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const drawing = canvas.getContext("2d");
    if (!drawing) return Promise.resolve(null);
    drawing.drawImage(img, 0, 0);
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.92));
  },
};

/** How long a read may take before that Computer counts as not answering. */
const READ_DEADLINE = 15_000;

/**
 * The page's own way to the door: its origin and the token it was opened with (the same session
 * key the general client keeps it under, packages/client `httpTransport`).
 */
function pageNet(): MediaNet {
  const key = "cadrega-local-session";
  const token = location.hash.slice(1) || sessionStorage.getItem(key) || "";
  if (location.hash) {
    sessionStorage.setItem(key, token);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return {
    async list(chat, signal) {
      const response = await fetch("/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ method: "media.list", conversationId: chat }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(READ_DEADLINE)]),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
        return { status: response.status, error: data?.error };
      }
      const data = (await response.json().catch(() => null)) as { result?: unknown } | null;
      return { status: response.status, result: data?.result };
    },
    thumb(id) {
      return `/attachments/${encodeURIComponent(id)}/thumb?token=${encodeURIComponent(token)}`;
    },
  };
}
