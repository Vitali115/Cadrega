import { useEffect, useState, useSyncExternalStore } from "react";
import { Cell, type Client } from "@cadrega/client";
import { ARTIFACT_THUMB_STACK, artifactReferenceKey, type ArtifactReference, type ArtifactThumb, type ArtifactThumbPicture } from "@cadrega/contracts";
import { useCell } from "../ui";
import { artifactsHere } from "../artifactDrag";

/**
 * What a chip or a pill draws of an artifact (Artefatti v3, second round): `artifacts.thumb` gives
 * its natural size and, when it exists, its picture as a path on a road the core already serves
 * (contracts' `ArtifactThumb`), the still of a widget in the page's own appearance; `pending` while
 * one is being made: a board's preview is announced by the canvas `preview` push, a widget's still
 * by nothing, so it is asked again after a pause; `stack`, up to ARTIFACT_THUMB_STACK cover boards
 * of a whole canvas.
 *
 * Kept by the reference's key and the appearance, asked only when the tile comes into view, a few
 * at a time: a long transcript asks nothing for what is not on screen. A canvas that changes makes
 * its thumbs (and those of its boards and of the widgets that are boards of it) be asked again: the
 * core names its previews by version and lets the old ones go; a pin, announced at the same
 * revision, changes no picture. A failed ask is not an answer: it is
 * asked again after a pause, a few times, and again once the client is reset (reconnected); asks
 * that are over settle on the tile's quiet frame. A page or a window serving another Computer asks
 * nothing (its core refuses): the tiles draw their frames.
 */
export type { ArtifactThumb, ArtifactThumbPicture };
export type ThumbAppearance = "dark" | "light";

/** At most this many thumbs asked at once; one not answered yet (pending, or failed) asked again after this long, this many times. */
export const THUMB_CONCURRENCY = 3;
export const THUMB_RETRY_MS = 2500;
export const THUMB_RETRIES = 6;

const finite = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0;
function validThumb(raw: unknown): ArtifactThumb | null {
  const t = raw as Partial<ArtifactThumb> | null;
  if (!t || typeof t !== "object" || !finite(t.w) || !finite(t.h)) return null;
  const picture = (p: Partial<ArtifactThumbPicture>): ArtifactThumbPicture => ({ w: p.w!, h: p.h!, ...(typeof p.url === "string" ? { url: p.url } : {}), ...(typeof p.path === "string" ? { path: p.path } : {}) });
  return {
    kind: (t.kind ?? "media") as ArtifactThumb["kind"],
    ...picture(t),
    ...(t.pending === true ? { pending: true as const } : {}),
    ...(t.image === true ? { image: true as const } : {}),
    ...(Array.isArray(t.stack) ? { stack: t.stack.filter((p) => p && finite(p.w) && finite(p.h)).slice(0, ARTIFACT_THUMB_STACK).map(picture) } : {}),
  };
}
/** The canvas a reference's picture comes from: a canvas or a board of it, a widget that is a board of it. */
const canvasOf = (ref: ArtifactReference) => (ref.kind === "canvas" ? ref.id : ref.kind === "widget" && ref.visualKind === "board" ? ref.artifactId : undefined);

export class ArtifactThumbs {
  private cells = new Map<string, Cell<ArtifactThumb | null | undefined>>();
  private refs = new Map<string, { ref: ArtifactReference; appearance: ThumbAppearance }>();
  private tries = new Map<string, number>();
  private asking = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private waiting: string[] = [];
  /** The last revision a canvas push said of each canvas. */
  private revisions = new Map<string, number>();
  private running = 0;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      if (push.type === "reset") {
        // Reconnected: what failed or waited is asked again when in view.
        for (const [key, cell] of this.cells) if (cell.get() === null || cell.get()?.pending) this.forget(key);
        return;
      }
      if (push.type !== "canvas") return;
      if (push.kind === "preview") {
        // A board's preview made: the canvas's thumbs still waiting for one are asked again.
        for (const [key, { ref }] of this.refs) if (canvasOf(ref) === push.artifactId && this.cells.get(key)?.get()?.pending) this.queue(key, true);
        return;
      }
      if (push.kind === "open") return;
      // A pin announces itself at the revision the canvas already was (the core's `updated` push, no
      // content changed): its pictures are the same, nothing is asked again. The first push of a
      // canvas this page has seen no revision of is taken as a change: one more ask, never an old picture.
      const before = this.revisions.get(push.artifactId);
      if (push.kind === "deleted") this.revisions.delete(push.artifactId);
      else this.revisions.set(push.artifactId, push.revision);
      if (push.kind === "updated" && before === push.revision) return;
      // The canvas changed (or went): its old file names may be gone, its thumbs are asked again.
      for (const [key, { ref }] of this.refs) if (canvasOf(ref) === push.artifactId) this.forget(key);
    });
  }
  private keyOf(ref: ArtifactReference, appearance: ThumbAppearance) {
    return `${appearance}|${artifactReferenceKey(ref)}`;
  }
  /** The thumb of a reference in an appearance: undefined until it comes (or asked again), null when there is nothing to draw. */
  cell(ref: ArtifactReference, appearance: ThumbAppearance = "dark") {
    const key = this.keyOf(ref, appearance);
    let cell = this.cells.get(key);
    if (!cell) {
      this.cells.set(key, (cell = new Cell<ArtifactThumb | null | undefined>(undefined)));
      this.refs.set(key, { ref, appearance });
    }
    return cell;
  }
  /** Asked once it is in view: never twice at once; again while pending or failed, a few times. */
  want(ref: ArtifactReference, appearance: ThumbAppearance = "dark") {
    const key = this.keyOf(ref, appearance);
    const cell = this.cell(ref, appearance);
    if (cell.get() !== undefined || this.asking.has(key) || this.waiting.includes(key) || this.timers.has(key)) return;
    if (!artifactsHere()) return void cell.set(null);
    this.queue(key);
  }
  /** Forget what was drawn: asked again when a tile in view wants it (a picture that did not load). */
  forget(keyOrRef: string | ArtifactReference, appearance: ThumbAppearance = "dark") {
    const key = typeof keyOrRef === "string" ? keyOrRef : this.keyOf(keyOrRef, appearance);
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.tries.delete(key);
    this.cells.get(key)?.set(undefined);
  }
  private queue(key: string, again = false) {
    if (this.asking.has(key) || this.waiting.includes(key)) return;
    if (again) {
      clearTimeout(this.timers.get(key));
      this.timers.delete(key);
    }
    this.waiting.push(key);
    this.next();
  }
  private next() {
    while (this.running < THUMB_CONCURRENCY && this.waiting.length) {
      const key = this.waiting.shift()!;
      const asked = this.refs.get(key);
      if (!asked) continue;
      this.running++;
      this.asking.add(key);
      // `appearance`: the still of a widget in the page's own theme (the core's own field).
      const command = { method: "artifacts.thumb" as const, ref: asked.ref, appearance: asked.appearance };
      void this.client
        .request<unknown>(command)
        .then((raw) => {
          const thumb = validThumb(raw);
          this.cells.get(key)!.set(thumb);
          if (thumb?.pending) this.later(key);
          else this.tries.delete(key);
        })
        // A failure is not an answer: asked again after a pause.
        .catch(() => this.later(key))
        .finally(() => {
          this.running--;
          this.asking.delete(key);
          this.next();
        });
    }
  }
  private later(key: string) {
    const tries = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, tries);
    clearTimeout(this.timers.get(key));
    if (tries > THUMB_RETRIES) {
      // The asks are over: the tile settles on its quiet frame, not on «being made».
      this.timers.delete(key);
      const cell = this.cells.get(key)!;
      const now = cell.get();
      if (now) {
        const { pending: _pending, ...settled } = now;
        cell.set(settled);
      } else cell.set(null);
      return;
    }
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.queue(key);
      }, THUMB_RETRY_MS),
    );
  }
}
const stores = new WeakMap<Client, ArtifactThumbs>();
export function artifactThumbs(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new ArtifactThumbs(client)));
  return store;
}

/** The page's appearance as its stylesheets read it (`body.synara-light`, appearance.ts), followed as it changes. */
export function pageAppearance(): ThumbAppearance {
  return typeof document !== "undefined" && document.body?.classList.contains("synara-light") ? "light" : "dark";
}
function followAppearance(change: () => void) {
  if (typeof document === "undefined" || !document.body || typeof MutationObserver === "undefined") return () => {};
  const observer = new MutationObserver(change);
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
export const usePageAppearance = () => useSyncExternalStore(followAppearance, pageAppearance, () => "dark" as const);

/** A reference's thumb in the page's appearance, asked once `inView` (and again once forgotten). */
export function useArtifactThumb(client: Client, ref: ArtifactReference, inView: boolean) {
  const store = artifactThumbs(client);
  const appearance = usePageAppearance();
  const cell = store.cell(ref, appearance);
  const value = useCell(cell);
  const key = artifactReferenceKey(ref);
  useEffect(() => {
    if (inView && value === undefined) store.want(ref, appearance);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key, appearance, inView, value]);
  return value;
}

/** Whether an element is on screen (or near it); true where the page cannot tell. */
export function useInView(element: Element | null, margin = "200px") {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { rootMargin: margin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, seen, margin]);
  return seen;
}

/** A canvas's or an attachment's id, a file's name: plain characters, nothing a browser reads as another place. */
const ID = "[A-Za-z0-9][A-Za-z0-9_-]*";
const FILE = "[A-Za-z0-9][A-Za-z0-9._-]*";
const ROADS = {
  preview: new RegExp(`^/canvas/(${ID})/previews/(${FILE})$`),
  poster: new RegExp(`^/canvas/(${ID})/posters/(${FILE})$`),
  widgetPoster: new RegExp(`^/widgets/posters/(${FILE})$`),
  attachment: new RegExp(`^/attachments/(${ID})$`),
};

/**
 * The address of a thumb's picture, read as every other picture of the page is: the core's relative
 * path, matched WHOLE against one of its four roads (`/canvas/<id>/previews/<file>` a board's
 * preview, `/canvas/<id>/posters/<file>` or `/widgets/posters/<file>` a widget's still,
 * `/attachments/<id>` an image), each part plain characters only (no backslash, no control
 * character, no query), then built again by the transport's own builder of that road, which adds the
 * key or the token its own way. Anything else draws nothing: there is no other road.
 */
export function thumbSrc(client: Client, key: string | null, ref: ArtifactReference, url: string | undefined) {
  if (typeof url !== "string") return undefined;
  const t = client.transport;
  const board = ref.kind === "canvas" ? ref.boardId : ref.kind === "widget" ? ref.board : undefined;
  let m = ROADS.attachment.exec(url);
  if (m) return t.attachmentURL?.(m[1]!);
  if (!key) return undefined;
  if ((m = ROADS.preview.exec(url))) return t.canvasPreviewURL?.(m[1]!, m[2]!, key, board);
  if ((m = ROADS.poster.exec(url))) return t.canvasPosterURL?.(m[1]!, m[2]!, key, board);
  if ((m = ROADS.widgetPoster.exec(url))) return t.widgetURL?.(`posters/${m[1]}`, key, ref.kind === "widget" ? ref.sha256 : undefined);
  return undefined;
}
