import { intlLocale, useT } from "../../i18n";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { Command, WalletConnection } from "@cadrega/contracts";
import { Icon } from "../../ui";
import type { AppProgress } from "../../settings/appsStore";
import type { StoreApp, StoreCatalog, StoreCategory, StoreMedia, StoreStory } from "./appsCatalog";
import type { CtaState } from "./CtaPill";

/** The Store's pages. `detail` and `search` stack over the others; the rest are the rail's. */
export type StoreView =
  | { name: "home" }
  | { name: "category"; category: StoreCategory }
  | { name: "included" }
  | { name: "mine" }
  | { name: "updates" }
  | { name: "detail"; id: string }
  | { name: "search"; query: string };
export const viewKey = (view: StoreView) => (view.name === "category" ? `category:${view.category}` : view.name === "detail" ? `detail:${view.id}` : view.name);

export type ConnectTarget = { connectionId: string } | { catalogId: string };

/** What every page of the Store reaches: the apps, the navigation, the layers, the actions. */
export type StoreApi = {
  client: Client;
  catalog: StoreCatalog;
  progress: ReadonlyMap<string, AppProgress>;
  /** A `/app-store/…` path as a URL the page may load. */
  asset: (path: string) => string;
  push: (view: StoreView) => void;
  back: () => void;
  canGoBack: boolean;
  /** The bar shows its condensed title (the page has scrolled past its own). */
  scrolled: boolean;
  openStory: (story: StoreStory, source: HTMLElement | null) => void;
  openLightbox: (items: StoreMedia[], index: number) => void;
  openInstall: () => void;
  /** Connect at one card, or at a service of its catalog ready to be added; absent, the deck. */
  openConnect: (to?: ConnectTarget) => void;
  /** Connect's cards as they are now, to tell a service already connected from one to add. */
  connections: readonly WalletConnection[];
  openSection: (section: string) => void;
  toast: (text: string) => void;
  /** What a CTA does in its state; `here` says the person is on the app's page, where what it would widen is shown. */
  run: (app: StoreApp, state: CtaState, here?: boolean) => Promise<void>;
  /** A request whose failure is said in a toast; undefined when it failed. */
  request: <T>(command: Command) => Promise<T | undefined>;
  /** The layer popovers draw in, and the Store's box they are placed against. */
  layer: HTMLElement | null;
  root: HTMLElement | null;
};
export const StoreContext = createContext<StoreApi | null>(null);
export function useStore(): StoreApi {
  const api = useContext(StoreContext);
  if (!api) throw new Error("The Store's pages need AppsScreen.");
  return api;
}

/* ───────── Escape, a step at a time ───────── */

/**
 * The Store's layers, top last. Escape goes to the topmost that takes it (a handler returns false when it
 * has nothing to close), and only when none takes it does it reach Settings, which closes.
 */
const escapes: { fn: { current: () => boolean | void } }[] = [];
function onEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || !escapes.length) return;
  // The Settings search and Settings' own dialogs take it first.
  if (document.querySelector<HTMLInputElement>(".st-search input")?.value || document.querySelector(".st-scrim")) return;
  for (let index = escapes.length - 1; index >= 0; index--) {
    if (escapes[index]!.fn.current() !== false) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
  }
}
export function useEscape(handler: () => boolean | void, active = true) {
  const fn = useRef(handler);
  fn.current = handler;
  useEffect(() => {
    if (!active) return;
    const entry = { fn };
    if (!escapes.length) document.addEventListener("keydown", onEscape, true);
    escapes.push(entry);
    return () => {
      const at = escapes.indexOf(entry);
      if (at >= 0) escapes.splice(at, 1);
      if (!escapes.length) document.removeEventListener("keydown", onEscape, true);
    };
  }, [active]);
}

export const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ───────── Pieces ───────── */

/** A squircle: the package's own icon, else its colour with its glyph. */
export function AppIcon({ app, size, off }: { app: Pick<StoreApp, "color" | "glyph" | "iconUrl" | "iconFramed" | "name">; /** Pixels; absent, the size the CSS gives it. */ size?: number; off?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [app.iconUrl]);
  const image = app.iconUrl && !broken;
  return (
    <span className={`ax-ic${image ? " has-img" : ""}${image && app.iconFramed ? " is-framed" : ""}${off ? " is-off" : ""}`} style={{ ...(size ? { "--s": `${size}px` } : {}), "--c": app.color } as CSSProperties} aria-hidden="true">
      {image ? <img src={app.iconUrl} alt="" draggable={false} onError={() => setBroken(true)} /> : <Icon name={app.glyph} />}
    </span>
  );
}

/** A story's picture: the package's poster, else drawn from its colour and what it is about. */
export function StoryArt({ story, apps }: { story: StoreStory; apps?: readonly StoreApp[] }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [story.artUrl]);
  if (story.artUrl && !broken) return <img src={story.artUrl} alt="" draggable={false} onError={() => setBroken(true)} />;
  return (
    <div className="ax-draw" style={{ "--c": story.color } as CSSProperties} aria-hidden="true">
      {story.id === "incluse" && apps?.length ? (
        <div className="ax-draw-icons">{apps.slice(0, 12).map((app) => <AppIcon key={app.id} app={app} />)}</div>
      ) : story.id === "come-funzionano" ? (
        <div className="ax-draw-chips">{[t("chat.store.parts.aFolder"), t("chat.shared.tools"), t("chat.store.parts.instructions"), t("chat.store.parts.aPage")].map((word) => <span key={word} className="ax-draw-chip"><i />{word}</span>)}</div>
      ) : story.id === "chiavi-in-connect" ? (
        <div className="ax-draw-cards"><i /><i /><i /></div>
      ) : story.id === "interazioni-che-restano" ? (
        <div className="ax-draw-rows"><span /><span /><span /><span /></div>
      ) : story.id === "create-dall-agente" ? (
        <div className="ax-draw-agent"><b>{t("chat.store.parts.createATabThat")}</b><span>{t("chat.store.parts.checks")}</span><span>{t("chat.shared.preview")}</span><span>{t("chat.store.parts.publish")}</span></div>
      ) : apps?.length === 1 ? (
        <div className="ax-draw-app"><AppIcon app={apps[0]!} /></div>
      ) : null}
      <span className="ax-draw-glyph"><Icon name={story.glyph} /></span>
    </div>
  );
}

/** A horizontal carousel with chevrons on hover, paging by what shows. */
export function Carousel({ className, trackClassName, children, label }: { className?: string; trackClassName: string; children: ReactNode; label: string }) {
  const t = useT();
  const track = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const measure = () => {
    const el = track.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  };
  useLayoutEffect(() => {
    measure();
    const el = track.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const page = (direction: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    el.scrollBy({ left: direction * (el.clientWidth - 40), behavior: reducedMotion() ? "auto" : "smooth" });
  };
  return (
    <div className={`ax-car ${className ?? ""}`.trim()} role="region" aria-label={label}>
      <div ref={track} className={`ax-track ${trackClassName}`} onScroll={measure}>
        {children}
      </div>
      <button type="button" className={`ax-chev is-l${edges.start ? " is-hidden" : ""}`} aria-label={t("chat.shared.back")} tabIndex={edges.start ? -1 : 0} onClick={() => page(-1)}>
        <Icon name="back" />
      </button>
      <button type="button" className={`ax-chev is-r${edges.end ? " is-hidden" : ""}`} aria-label={t("chat.store.parts.next")} tabIndex={edges.end ? -1 : 0} onClick={() => page(1)}>
        <Icon name="right" />
      </button>
    </div>
  );
}

/** The page's bar: back on the left, the title once scrolled, actions on the right. */
export function StickyBar({ title, icon, right }: { title?: ReactNode; icon?: ReactNode; right?: ReactNode }) {
  const t = useT();
  const api = useStore();
  return (
    <div className={`ax-bar${api.scrolled ? " is-scrolled" : ""}`}>
      <div className="ax-bar-l">
        {api.canGoBack && (
          <button type="button" className="ax-circ" aria-label={t("chat.shared.back")} onClick={api.back}>
            <Icon name="back" />
          </button>
        )}
      </div>
      <div className="ax-bar-c" aria-hidden={!api.scrolled}>
        {icon}
        {title && <span>{title}</span>}
      </div>
      <div className="ax-bar-r">{right}</div>
    </div>
  );
}

/** The small Connect deck, three tilted cards. */
export function Deck({ colors }: { colors?: readonly string[] }) {
  const fallback = ["linear-gradient(135deg, #6e7681, #30363d)", "linear-gradient(135deg, #4ade80, #0f766e)", "linear-gradient(135deg, #60a5fa, #1d4ed8)"];
  return (
    <span className="ax-deck" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <i key={index} style={{ background: colors?.[index] ? `linear-gradient(135deg, color-mix(in srgb, ${colors[index]} 80%, #fff), ${colors[index]})` : fallback[index] }} />
      ))}
    </span>
  );
}

/** A calendar date, independent of how long ago it was. */
export const dayOf = (at: number | string | undefined) => {
  if (at === undefined) return "";
  const date = typeof at === "number" ? new Date(at) : new Date(at);
  return Number.isNaN(date.getTime()) ? String(at) : date.toLocaleDateString(intlLocale(), { day: "numeric", month: "short", year: "numeric" });
};
