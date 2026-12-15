/**
 * A browser page long unseen gives its renderer back (docs/shell.md, «Pages at rest»; the policy in
 * packages/contracts/src/surface-policy.json). Its tab stays: the WebContents, its history, its
 * title, address and favicon, its name for the agents, its place in the strip; only the renderer
 * process ends (`forcefullyCrashRenderer`), and any use of the tab (the shell shows it, an agent's
 * command, a window on another Computer watches it) loads it again (`reload`) before acting. What
 * decides is here, pure, so a test reads every rule; the browser host gives it the facts.
 *
 * The rule over all of it (the conductor, 2026-11-26, «preservando sempre bozze»): a page is taken
 * only when it is PROVED to have nothing to lose (`keptAlive` says nothing keeps it, then the page
 * itself is asked at that moment, `askPage`, and a page that cannot answer stays), and a use of a
 * taken page goes on only once its main document is really back (`wakeContents`).
 */
import { SURFACE_POLICY, surfaceDelay } from "../../packages/contracts/src/shell";

/**
 * The policy's numbers for the browser, a check's cap applied (`cap`, only in a shielded check), and
 * its switch (`on`, surface-policy.json `browserDiscard`): off, no page is ever discarded.
 */
export function discardTimes(cap?: number) {
  return {
    on: SURFACE_POLICY.browserDiscard.on,
    away: surfaceDelay("browserAway", cap),
    agentTouch: surfaceDelay("agentTouch", cap),
    kept: SURFACE_POLICY.browserKept.count,
  };
}
export type DiscardTimes = ReturnType<typeof discardTimes>;

/** What keeps a page live whatever how long it went unseen. */
export interface LiveFacts {
  /** Its chat has a turn at work (an agent's run holds the chat's pages). */
  driven: boolean;
  /** When an agent's command last touched it (ms since the epoch). */
  agentAt?: number;
  /** The person put it in the picture-in-picture. */
  pinned: boolean;
  /** It has a card in the deck (an agent works on it in its turn). */
  inDeck: boolean;
  /** A window on another Computer watches it. */
  watched: boolean;
  /** It plays sound, or a video (one floating in its own picture-in-picture plays). */
  playing: boolean;
  /** Its DevTools are open. */
  devtools: boolean;
  /** Text was put into it since its last navigation: the person's typing, Cadrega's password fill,
   *  a paste or keys from another Computer, an agent's typing or setting of a field. */
  typed: boolean;
  /** A download it started is not finished. */
  downloading: boolean;
  /** It is loading. */
  loading: boolean;
  /** Its renderer process holds frames of another page too (a popup and its opener, a shared
   *  process): ending it would end them. */
  sharedProcess: boolean;
}

/** Why a page must stay live now, or null. */
export function keptAlive(facts: LiveFacts, now: number, times: Pick<DiscardTimes, "agentTouch">): string | null {
  if (facts.driven) return "its chat has a turn at work";
  if (facts.agentAt !== undefined && now - facts.agentAt < times.agentTouch) return "an agent's command touched it lately";
  if (facts.pinned) return "pinned to the picture-in-picture";
  if (facts.inDeck) return "in the deck";
  if (facts.watched) return "watched from another Computer";
  if (facts.playing) return "playing";
  if (facts.devtools) return "its DevTools are open";
  if (facts.typed) return "typed into since its last navigation";
  if (facts.downloading) return "a download of its is not finished";
  if (facts.loading) return "loading";
  if (facts.sharedProcess) return "its process holds another page's frames";
  return null;
}

/** A page as the decision sees it. */
export interface PageFacts {
  id: string;
  /** A surface of the shell shows it, or keeps it resting: never discarded then. */
  surfaced: boolean;
  /** When a surface last showed it, or when it was made (ms). */
  shownAt: number;
  /** When it last had a surface, or when it was made (ms). */
  surfacedAt: number;
  discarded: boolean;
  /** `keptAlive`'s answer. */
  kept: string | null;
}

/**
 * The pages to discard now: those with no surface for `away`, beyond the `kept` most recently
 * shown of the live pages with no surface, that nothing keeps live.
 */
export function discardable(pages: readonly PageFacts[], now: number, times: Pick<DiscardTimes, "away" | "kept">): string[] {
  const unseen = pages.filter((p) => !p.surfaced && !p.discarded);
  const recent = new Set([...unseen].sort((a, b) => b.shownAt - a.shownAt).slice(0, times.kept).map((p) => p.id));
  return unseen.filter((p) => !recent.has(p.id) && now - p.surfacedAt >= times.away && !p.kept).map((p) => p.id);
}

/** The few events of a page's contents a wake listens to. */
export interface WakingContents {
  isDestroyed(): boolean;
  reload(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener(event: string, listener: (...args: any[]) => void): unknown;
}

/**
 * A discarded page made again: its renderer started by reloading what it showed (its history is
 * the WebContents' own). Resolves only once its MAIN document has loaded (`did-finish-load`).
 * Rejects, with what happened, when the main document fails to load, the renderer ends, the page
 * is closed, or `within` ms go by: the caller must not act on what is there then (an error page,
 * nothing, a document still loading). A frame's failure is not the page's. `endPending`: the
 * renderer's end that the discard asked for has not been heard yet; when it comes during the wake
 * it is that end, late, not a crash.
 */
export function wakeContents(contents: WakingContents, within = 15_000, endPending = false): Promise<void> {
  if (contents.isDestroyed()) return Promise.reject(new Error("it was closed"));
  return new Promise<void>((resolve, reject) => {
    let lateEnd = endPending;
    const listeners: Record<string, (...args: any[]) => void> = {
      "did-finish-load": () => end(),
      "did-fail-load": (_event: unknown, code: number, description: string, _url: string, main?: boolean) => {
        // A frame's failure, or a load replaced by another (ERR_ABORTED): the main document may still come.
        if (main === false || code === -3) return;
        end(`its address did not load (${description || code})`);
      },
      "render-process-gone": (_event: unknown, details?: { reason?: string }) => {
        if (lateEnd) {
          lateEnd = false;
          return;
        }
        end(`its process ended (${details?.reason ?? "gone"})`);
      },
      destroyed: () => end("it was closed"),
    };
    const end = (failure?: string) => {
      clearTimeout(timer);
      for (const [event, listener] of Object.entries(listeners)) contents.removeListener(event, listener);
      if (failure === undefined) resolve();
      else reject(new Error(failure));
    };
    const timer = setTimeout(() => end(`it did not load within ${Math.round(within / 1000)} s`), within);
    for (const [event, listener] of Object.entries(listeners)) contents.on(event, listener);
    contents.reload();
  });
}

/**
 * The question each document of a page answers at the moment it would be discarded: "" when it
 * holds nothing the person would lose, or why it does. A field whose value is not its default (an
 * input compared with a new one of the same attributes, so a range's or a colour's own default
 * counts as default; a checkbox's or a radio's checkedness; a file chosen; a textarea; a select's
 * choice), an editing host with anything in it (it has no default to compare with), in open
 * shadow roots too; or the document's own `onbeforeunload`. Read only: nothing of the page runs.
 */
export const INPUT_QUESTION = `(() => {
  const skip = new Set(["hidden", "submit", "button", "reset", "image"]);
  const changed = (el) => {
    if (el instanceof HTMLInputElement) {
      if (skip.has(el.type)) return false;
      if (el.type === "file") return !!(el.files && el.files.length);
      const fresh = document.createElement("input");
      for (const a of el.attributes) if (!a.name.startsWith("on")) fresh.setAttribute(a.name, a.value);
      if (el.type === "checkbox" || el.type === "radio") return el.checked !== fresh.checked;
      return el.value !== fresh.value;
    }
    if (el instanceof HTMLTextAreaElement) return el.value !== el.defaultValue;
    if (el instanceof HTMLSelectElement) {
      const options = [...el.options];
      if (el.multiple || el.size > 1) return options.some((o) => o.selected !== o.defaultSelected);
      let first = options.findLastIndex((o) => o.defaultSelected);
      if (first < 0) first = options.findIndex((o) => !o.disabled);
      return el.selectedIndex !== first;
    }
    return el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)
      && (el.textContent.trim() !== "" || !!el.querySelector("img, video, iframe"));
  };
  const look = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (changed(el)) return "a field of its holds input";
      if (el.shadowRoot) { const inner = look(el.shadowRoot); if (inner) return inner; }
    }
    return "";
  };
  if (typeof window.onbeforeunload === "function") return "it asks before it is left (beforeunload)";
  return look(document);
})()`;

/** A frame of the page as the question needs it (Electron's WebFrameMain). */
export interface AskedFrame {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}
/** The page's contents as the question needs them. */
export interface AskedContents {
  isDestroyed(): boolean;
  getOSProcessId(): number;
  mainFrame: { framesInSubtree: AskedFrame[] };
  debugger: { sendCommand(method: string, params?: object): Promise<any> };
}

/**
 * Whether the page's window, or a same-origin frame's, has registered a `beforeunload` listener,
 * whoever added it. Asked in the page's MAIN world (`getEventListeners`, the protocol's command-line
 * API, reading only): the protocol lists only the listeners of the world it is asked from, and a
 * page's own are in its main world (asked from a world of Cadrega's own, they were not seen: the
 * scene's page with such a listener was discarded, 2026-11-26). A frame of another origin is not
 * reachable from there (its own question, `INPUT_QUESTION`, still reads its `onbeforeunload`).
 */
export const UNLOAD_QUESTION = `(() => {
  const walk = (w) => {
    const listeners = getEventListeners(w);
    if (listeners && listeners.beforeunload && listeners.beforeunload.length) return true;
    for (let i = 0; i < w.frames.length; i++) {
      let child;
      try {
        child = w.frames[i];
        void child.document;
      } catch {
        continue;
      }
      if (walk(child)) return true;
    }
    return false;
  };
  return walk(window);
})()`;
async function unloadListener(devtools: AskedContents["debugger"]): Promise<boolean> {
  const answer = await devtools.sendCommand("Runtime.evaluate", { expression: UNLOAD_QUESTION, includeCommandLineAPI: true, returnByValue: true, silent: true });
  if (answer?.exceptionDetails || typeof answer?.result?.value !== "boolean")
    throw new Error(answer?.exceptionDetails?.text ?? "no answer about its beforeunload listeners");
  return answer.result.value;
}

/**
 * The page asked, at the moment of discarding it, whether it has anything to lose: null only when
 * every document answered that it holds nothing and none has a `beforeunload` listener; otherwise
 * why it stays, its not answering within `within` ms included. `devtools` holds the page's
 * protocol for the question's length (and lets it go after).
 */
export async function askPage(
  contents: AskedContents,
  devtools: { hold(): void; release(): void },
  within = 2_000,
): Promise<string | null> {
  if (contents.isDestroyed()) return "it is closed";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((done) => {
    timer = setTimeout(() => done(`it did not answer within ${within} ms`), within);
  });
  const asked = (async (): Promise<string | null> => {
    const frames = contents.mainFrame.framesInSubtree;
    if (!frames.length) return "it has no document to ask";
    const answers = await Promise.all(frames.map((frame) => frame.executeJavaScript(INPUT_QUESTION, false)));
    const held = answers.find((answer) => answer !== "");
    if (held !== undefined) return typeof held === "string" ? held : "a document gave no answer";
    devtools.hold();
    try {
      if (await unloadListener(contents.debugger)) return "it asks before it is left (a beforeunload listener)";
    } finally {
      devtools.release();
    }
    return null;
  })().catch((error: unknown) => `it could not be asked (${String((error as Error)?.message ?? error).slice(0, 120)})`);
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}
