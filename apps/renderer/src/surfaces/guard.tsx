/**
 * What keeps a piece of the shell's window (docs/shell.md, "Surfaces") from turning into a
 * slab when its React tree breaks.
 *
 * Seen on 2026-11-04 in the owner's window: the composer's page lies over the whole chat
 * column, clear but for the footers, the native timeline under it. It was clear while
 * ComposerSurface was mounted (its effect put `surface-composer` on the body and took it off
 * as it went), so an error React could not keep, which unmounts the whole tree, took the class
 * with it: the page showed `body`'s ground over the column, the timeline, the composer and
 * the new chat's page gone under a dark rectangle until the app was restarted. The overlay
 * (the whole window), the activity summary, the islands and the previews are clear the same way.
 *
 * - The classes that make a page clear are the page's from before React draws, and stay
 *   (`clearClasses`, main.tsx).
 * - A part that breaks is caught where it is (`SurfaceGuard`: each chat's footer), says why in
 *   the helper's log (its `console-message`, avvio.log), and is mounted again; the others go on.
 * - A tree that breaks whole says why and the page loads again (`surfaceBroke`), at most three
 *   times in two minutes, so a page that breaks as it loads does not load for ever.
 */
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import type { SurfaceQuery } from "@cadrega/contracts";

/** The body classes that make a page of this kind clear, the shell drawing under it. */
export function clearClasses(surface: SurfaceQuery | null): string[] {
  switch (surface?.surface) {
    case "composer":
      return ["surface-composer"];
    case "overlay":
    case "bot-create":
      return ["surface-overlay"];
    case "activity":
      return ["surface-activity"];
    case "notch":
      return ["surface-notch"];
    case "call":
      return ["surface-call"];
    case "preview":
      return ["surface-preview"];
    case "island":
      return surface.kind === "diff" ? ["surface-island", "surface-island-diff"] : surface.kind === "edit" ? ["surface-island", "surface-island-edit"] : ["surface-island"];
    default:
      return [];
  }
}

/** An error as one line and its stack, for the log. */
export function describe(error: unknown): string {
  if (error instanceof Error) return error.stack && error.stack.includes(error.message) ? error.stack : `${error.name}: ${error.message}\n${error.stack ?? ""}`;
  try {
    return typeof error === "string" ? error : JSON.stringify(error);
  } catch {
    return String(error);
  }
}

const RELOADS = "cadrega.surface.reloads";
/** How many loads again a page may take in `RELOAD_WINDOW`. */
const RELOAD_LIMIT = 3;
const RELOAD_WINDOW = 120_000;

/**
 * React let the whole tree go (`onUncaughtError`): the page says why and loads again, unless it
 * already did so `RELOAD_LIMIT` times in the last two minutes. `reload` is the page's own,
 * replaced in the tests.
 */
export function surfaceBroke(
  name: string,
  error: unknown,
  componentStack: string | undefined,
  { storage = sessionStorage, now = Date.now(), reload = () => location.reload() }: { storage?: Pick<Storage, "getItem" | "setItem">; now?: number; reload?: () => void } = {},
): boolean {
  console.error(`Surface ${name} broke and was let go: ${describe(error)}${componentStack ?? ""}`);
  let times: number[] = [];
  try {
    const kept: unknown = JSON.parse(storage.getItem(RELOADS) ?? "[]");
    if (Array.isArray(kept)) times = kept.filter((t): t is number => typeof t === "number" && now - t < RELOAD_WINDOW);
  } catch {
    times = [];
  }
  if (times.length >= RELOAD_LIMIT) {
    console.error(`Surface ${name} not loaded again: it broke ${times.length} times in two minutes`);
    return false;
  }
  times.push(now);
  try {
    storage.setItem(RELOADS, JSON.stringify(times));
  } catch {
    // Without storage the page still loads again; the limit is then the helper's patience.
  }
  setTimeout(reload, 250);
  return true;
}

/** How many times a part is mounted again on its own in `RETRY_WINDOW` before it waits for a press. */
const RETRY_LIMIT = 3;
const RETRY_WINDOW = 60_000;
const RETRY_AFTER = 400;

interface GuardProps {
  /** Which part, for the log. */
  name: string;
  children: ReactNode;
  /** What shows once it stopped trying on its own; `retry` mounts it again. */
  fallback?: (retry: () => void) => ReactNode;
}
interface GuardState {
  failed: boolean;
  round: number;
}

/**
 * A part of a page that breaks alone: what broke goes to the log, the part is mounted again a
 * moment later, at most `RETRY_LIMIT` times a minute, then its fallback waits for a press.
 */
export class SurfaceGuard extends Component<GuardProps, GuardState> {
  state: GuardState = { failed: false, round: 0 };
  private times: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError(): Partial<GuardState> {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const now = Date.now();
    this.times = this.times.filter((t) => now - t < RETRY_WINDOW);
    this.times.push(now);
    const again = this.times.length <= RETRY_LIMIT;
    console.error(`Surface part ${this.props.name} broke${again ? ", mounted again" : ", waiting"}: ${describe(error)}${info.componentStack ?? ""}`);
    clearTimeout(this.timer);
    if (again) this.timer = setTimeout(this.retry, RETRY_AFTER);
  }

  componentWillUnmount() {
    clearTimeout(this.timer);
  }

  retry = () => {
    clearTimeout(this.timer);
    this.setState((state) => ({ failed: false, round: state.round + 1 }));
  };

  render() {
    if (this.state.failed) return this.props.fallback?.(this.retry) ?? null;
    return <Fragment key={this.state.round}>{this.props.children}</Fragment>;
  }
}
