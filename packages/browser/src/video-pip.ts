/**
 * «Video in PiP» (docs/browser.md, «Picture-in-Picture delle pagine dell'agente»): the page's
 * video in Chromium's own Picture-in-Picture window. Chromium asks for a user activation, and the
 * person's choice is in the app's window, not in the page: the host gives the activation to one
 * call, in a world of the video's frame the page's scripts cannot reach (CDP
 * `Page.createIsolatedWorld`, then `Runtime.evaluate` with `userGesture` in that context). There
 * the prototypes are the world's own: a page that replaces `requestPictureInPicture`, or
 * anything on the way to it, replaces it in its own world only, and none of its code runs with
 * the activation. The video is kept by its node's identity (`backendNodeId`), read with its
 * state and resolved again in the call's world (`DOM.resolveNode`): a page that reorders its
 * videos meanwhile (a player's update, an inserted ad) cannot send the call to another one, and a
 * video gone meanwhile gets none (`VIDEO_GONE`). Until 16 November 2026 the call ran in the page's own world, so a page that
 * replaced the method had its own code run with the activation (a review proved it: a popup).
 *
 * Only the person's commands reach it: the browser row's ⋮ (native and web) and the card's button
 * on the deck. The agent's browser actions have no such action.
 */

/** What the person is told when the video chosen is no longer there for the call. */
export const VIDEO_GONE = "Il video non c'è più";

/** A video of a document, as read in an isolated world with no activation. */
export interface VideoFound {
  /** Its place in the list read (`VIDEO_LIST`): which of the list's nodes it is, at that moment only. */
  index: number;
  /** Playing: not paused, not ended, with a frame to show (`readyState` ≥ 2). */
  playing: boolean;
  /** It has its dimensions at least (`readyState` ≥ 1): Chromium can float it. */
  ready: boolean;
  /** The page did not forbid it (`disablePictureInPicture`). */
  allowed: boolean;
  /** How much of it the person sees, in its document's CSS pixels. */
  area: number;
}
/** What a document says of its videos: whether one of them floats already, and each. */
export interface DocumentVideos {
  floating: boolean;
  videos: VideoFound[];
}

/** The document's videos as nodes (by reference, not by value), in an isolated world with no activation. */
export const VIDEO_LIST = String.raw`[...document.querySelectorAll("video")]`;

/**
 * Called on that list (`Runtime.callFunctionOn`, by value): whether one of the document's videos
 * floats already, and each video's state, in the list's order. The nodes' identities come from the
 * same list (`Runtime.getProperties`, `DOM.describeNode`), so each state is its own node's.
 */
export const VIDEO_STATES = String.raw`function () {
  const vw = innerWidth, vh = innerHeight;
  const seen = (r) => {
    const left = r.left ?? 0, top = r.top ?? 0, right = r.right ?? left + r.width, bottom = r.bottom ?? top + r.height;
    return Math.max(0, Math.min(right, vw) - Math.max(left, 0)) * Math.max(0, Math.min(bottom, vh) - Math.max(top, 0));
  };
  return {
    floating: !!document.pictureInPictureElement,
    videos: this.map((v, index) => ({
      index,
      playing: !v.paused && !v.ended && v.readyState >= 2,
      ready: v.readyState >= 1,
      allowed: !v.disablePictureInPicture,
      area: seen(v.getBoundingClientRect()),
    })),
  };
}`;

/**
 * The one call made with the activation (`Runtime.callFunctionOn` with `userGesture`), on the chosen
 * node resolved in a fresh isolated world of its frame (`DOM.resolveNode`): if it is still a video
 * there, that world's own, pristine `requestPictureInPicture` on it, and nothing else.
 */
export const PIP_CALL = String.raw`function () {
  if (!(this instanceof HTMLVideoElement)) return "gone";
  return HTMLVideoElement.prototype.requestPictureInPicture.call(this).then(() => "entered");
}`;

/** The floating video comes back: in an isolated world too, no activation needed. */
export const PIP_EXIT = String.raw`Document.prototype.exitPictureInPicture.call(document).then(() => "left")`;

/**
 * The video to float, across every frame of the page: one that plays, the largest the person
 * sees; only when none plays, the largest paused one. A video the page forbids, or with no
 * dimensions yet, is never chosen.
 */
export function pickVideo<T extends VideoFound>(found: readonly T[]): T | undefined {
  const can = found.filter((v) => v.allowed && v.ready);
  const largest = (list: T[]) => list.reduce<T | undefined>((best, v) => (!best || v.area > best.area ? v : best), undefined);
  return largest(can.filter((v) => v.playing)) ?? largest(can);
}
