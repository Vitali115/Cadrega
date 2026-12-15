import { useEffect, useRef, useState } from "react";
import type { BrowserVisit } from "../../../packages/contracts/src/browser";
import { CxMenu } from "./CxMenu";
import { cleanTitle, pagePath, shortDay, viewedSites, visitCount, type ViewedSite } from "./browserSites";
import { tPlural, useLocale, useT } from "./i18n";
import { Icon } from "./ui";

/** Sites on the new tab before "Mostra tutte". */
const SHOWN = 8;
/** "Apri tutte" stops here: a site can hold hundreds of pages. */
const OPEN_AT_ONCE = 8;

/** The × comes a moment after the pointer, so it never catches a click on the way in. */
function useArmed() {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    armed,
    arm: () => setArmed(true),
    hover: {
      onPointerEnter: () => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setArmed(true), 290);
      },
      onPointerLeave: () => {
        clearTimeout(timer.current);
        setArmed(false);
      },
    },
  };
}

function Face({ favicon, name, className }: { favicon?: string; name: string; className: string }) {
  const [broken, setBroken] = useState(false);
  return favicon && !broken ? (
    <span className={className}>
      <img src={favicon} alt="" onError={() => setBroken(true)} />
    </span>
  ) : (
    <span className={`${className} is-letter`}>{name.trim().charAt(0).toUpperCase() || "?"}</span>
  );
}

function When({ at, visits }: { at: number; visits?: number }) {
  useLocale();
  return (
    <span className="viewed-when">
      <Icon name="clock" />
      <span>{shortDay(at)}</span>
      {visits !== undefined && visits > 1 && <span className="viewed-times">{tPlural("browser.mostViewed.visits", visits)}</span>}
    </span>
  );
}

function SiteCard({ site, onPress, onRemove }: { site: ViewedSite; onPress: () => void; onRemove: () => void }) {
  const t = useT();
  const { armed, arm, hover } = useArmed();
  const many = site.pages.length > 1;
  return (
    <div className={`viewed-site ${armed ? "is-armed" : ""}`} {...hover}>
      <button type="button" className="viewed-site-open" title={many ? site.host : site.pages[0]!.url} onClick={onPress} onFocus={arm}>
        <Face favicon={site.favicon} name={site.name} className="viewed-disc" />
        <span className="viewed-site-name">{site.name}</span>
        {site.twin && <span className="viewed-site-host">{site.host}</span>}
        <When at={site.at} />
        {many && (
          <span className="viewed-pill">
            {tPlural("browser.mostViewed.tabs", site.pages.length)}
            <Icon name="chevronRight" />
          </span>
        )}
      </button>
      <button type="button" className="viewed-remove" aria-label={t("browser.history.removeItem", { label: site.name })} tabIndex={armed ? 0 : -1} onClick={onRemove}>
        <Icon name="close" />
      </button>
    </div>
  );
}

function PageCard({ page, site, onOpen, onRemove }: { page: BrowserVisit; site: ViewedSite; onOpen: () => void; onRemove: () => void }) {
  const t = useT();
  const { armed, arm, hover } = useArmed();
  const title = cleanTitle(page.title) || pagePath(page.url);
  return (
    <div className={`viewed-page ${armed ? "is-armed" : ""}`} {...hover}>
      <button type="button" className="viewed-page-open" title={page.url} onClick={onOpen} onFocus={arm}>
        <Face favicon={page.favicon ?? site.favicon} name={site.name} className="viewed-disc is-large" />
        <span className="viewed-page-text">
          <span className="viewed-page-title">{title}</span>
          <span className="viewed-page-path">{pagePath(page.url)}</span>
          <When at={page.visitedAt} visits={visitCount(page)} />
        </span>
      </button>
      <button type="button" className="viewed-remove" aria-label={t("browser.history.removeItem", { label: title })} tabIndex={armed ? 0 : -1} onClick={onRemove}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/**
 * "Più viste" on a new tab: the sites the person keeps coming back to, not just the
 * latest. A site with several pages opens them here, the most seen first; `host` is
 * the one open, held by the view so the tools can make way for it.
 */
export function MostViewed({
  visits,
  host,
  onHost,
  onOpen,
  onOpenAll,
  onForget,
  loading = false,
}: {
  visits: BrowserVisit[];
  host: string | null;
  /** The visits are not read yet: a site kept open (newTabKept.ts) is not judged gone meanwhile. */
  loading?: boolean;
  onHost: (host: string | null) => void;
  onOpen: (url: string) => void;
  onOpenAll: (urls: string[]) => unknown;
  onForget: (urls: string[]) => void;
}) {
  const t = typeof useT === "function" ? useT() : (((key: string) => key) as ReturnType<typeof useT>);
  const sites = viewedSites(visits);
  const [all, setAll] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const site = host ? sites.find((s) => s.host === host) : undefined;
  // The last page of the open site was just removed: back to the sites. Only once the visits are read.
  useEffect(() => {
    if (!loading && host && !site) onHost(null);
  }, [host, site, loading]);
  if (site) {
    const first = site.pages.slice(0, OPEN_AT_ONCE).map((page) => page.url);
    return (
      <section className="viewed-open" aria-label={site.name}>
        <header className="viewed-head">
          <button type="button" className="viewed-back" aria-label={t("browser.mostViewed.backToList")} onClick={() => onHost(null)}>
            <Icon name="chevronRight" />
          </button>
          <h3 className="viewed-title">{site.name}</h3>
          <button type="button" className="viewed-open-all" onClick={() => onOpenAll(first)}>
            {site.pages.length > OPEN_AT_ONCE ? t("browser.mostViewed.openFirst", { count: OPEN_AT_ONCE }) : t("browser.mostViewed.openAll")}
          </button>
          <button type="button" className="viewed-more" aria-label={t("browser.mostViewed.moreAboutSite", { name: site.name })} aria-expanded={!!menu} onClick={(event) => setMenu(menu ? null : event.currentTarget)}>
            <Icon name="more" />
          </button>
        </header>
        <div className="viewed-pages">
          {site.pages.map((page) => (
            <PageCard key={page.url} page={page} site={site} onOpen={() => onOpen(page.url)} onRemove={() => onForget([page.url])} />
          ))}
        </div>
        {menu && (
          <CxMenu
            anchor={menu}
            align="end"
            width={250}
            label={t("browser.mostViewed.moreAboutSite", { name: site.name })}
            items={[{ label: t("browser.mostViewed.removeSiteFromHistory"), icon: "stTrash", onSelect: () => onForget(site.pages.map((page) => page.url)) }]}
            onClose={() => setMenu(null)}
          />
        )}
      </section>
    );
  }
  if (!sites.length) return null;
  return (
    <section className="viewed">
      <div className="viewed-heading">
        <h3 className="newtab-heading">{t("browser.mostViewed.heading")}</h3>
        {sites.length > SHOWN && (
          <button type="button" className="viewed-show" onClick={() => setAll(!all)}>
            {all ? t("browser.mostViewed.showLess") : t("browser.mostViewed.showAll", { count: sites.length })}
          </button>
        )}
      </div>
      <div className="viewed-sites" data-all={all ? "" : undefined}>
        {(all ? sites : sites.slice(0, SHOWN)).map((entry) => (
          <SiteCard
            key={entry.host}
            site={entry}
            onPress={() => (entry.pages.length > 1 ? onHost(entry.host) : onOpen(entry.pages[0]!.url))}
            onRemove={() => onForget(entry.pages.map((page) => page.url))}
          />
        ))}
      </div>
    </section>
  );
}
