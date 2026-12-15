import type { BrowserVisit } from "../../../packages/contracts/src/browser";
import { searchQuery } from "./BrowserAddress";
import { formatDate, t } from "./i18n";

/** A site the person keeps coming back to, with its pages, the most seen first. */
export interface ViewedSite {
  host: string;
  name: string;
  pages: BrowserVisit[];
  /** All the visits to its pages. */
  visits: number;
  /** The latest of them. */
  at: number;
  favicon?: string;
  /** Another site goes by the same name: its address tells them apart. */
  twin?: boolean;
}

export const visitCount = (visit: BrowserVisit) => visit.visits ?? 1;

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};
/** A page's address under its site: what tells apart pages with the same title. */
export function pagePath(url: string) {
  try {
    const { pathname, search } = new URL(url);
    return pathname + search === "/" ? new URL(url).host : pathname + search;
  } catch {
    return url;
  }
}
/** What a tab shows for a moment isn't the page: "(4) Facebook" is Facebook. */
export const cleanTitle = (title: string) => title.replace(/^\(\d[\d.,]*\+?\)\s*/, "").trim();
const parts = (title: string) =>
  cleanTitle(title)
    .split(/\s+[-–—|·•]\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * A site's own name, from its titles: "Posta in arrivo - Gmail" and "Bozze - Gmail"
 * say Gmail. What opens or closes several titles, the closing one if they tie; a
 * single page keeps its whole title, since that is what opens; else the address.
 */
function siteName(host: string, pages: BrowserVisit[]) {
  const titled = pages.filter((page) => page.title.trim());
  if (pages.length === 1) return cleanTitle(titled[0]?.title ?? "") || host.replace(/^www\./, "");
  const seen = new Map<string, number>();
  const count = (part: string | undefined, weight: number) => {
    if (part) seen.set(part, (seen.get(part) ?? 0) + weight);
  };
  for (const page of titled) {
    const list = parts(page.title);
    count(list[list.length - 1], 1.01);
    if (list.length > 1) count(list[0], 1);
  }
  const [best] = [...seen].sort((a, b) => b[1] - a[1])[0] ?? [];
  const times = best ? seen.get(best)! : 0;
  return best && times >= 2 && times >= titled.length * 0.3 ? best : host.replace(/^www\./, "");
}

/**
 * The history by site, the most seen first and the latest among equals. Searches
 * are not places, and a page only an agent has seen is not one the person came to.
 */
export function viewedSites(visits: BrowserVisit[]): ViewedSite[] {
  const byHost = new Map<string, BrowserVisit[]>();
  for (const visit of visits) {
    if (visit.visits === 0 || searchQuery(visit.url) !== null) continue;
    const host = hostOf(visit.url);
    if (!host) continue;
    byHost.set(host, [...(byHost.get(host) ?? []), visit]);
  }
  const sites: ViewedSite[] = [...byHost]
    .map(([host, list]) => {
      const pages = [...list].sort((a, b) => visitCount(b) - visitCount(a) || b.visitedAt - a.visitedAt);
      return {
        host,
        name: siteName(host, pages),
        pages,
        visits: pages.reduce((sum, page) => sum + visitCount(page), 0),
        at: Math.max(...pages.map((page) => page.visitedAt)),
        favicon: pages.find((page) => page.favicon)?.favicon,
      };
    })
    .sort((a, b) => b.visits - a.visits || b.at - a.at);
  const names = new Map<string, number>();
  for (const site of sites) names.set(site.name, (names.get(site.name) ?? 0) + 1);
  return sites.map((site) => (names.get(site.name)! > 1 ? { ...site, twin: true } : site));
}

const DAY = 86_400_000;
/** "Oggi", "Ieri", then the date: a card has no room for the weekday. */
export function shortDay(at: number, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return t("browser.day.today");
  if (at >= start.getTime() - DAY) return t("browser.day.yesterday");
  return formatDate(at, { day: "numeric", month: "short" });
}
