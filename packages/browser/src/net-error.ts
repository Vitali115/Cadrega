/**
 * Cadrega's own page for a page that could not load (docs/browser.md, «Pagina di errore»): what
 * kind of failure Chromium's code is, said in a few Italian words, and the page itself. Pure: the
 * desktop host classifies and writes the page into the failed tab's error document.
 *
 * The page is inert: HTML and CSS only, no script, no image from anywhere, no font from the
 * network. Its two actions are links to `cadrega-error:` addresses, which the host takes itself
 * while its page is the one shown (`will-navigate`) and refuses from any other page.
 */

import { getLocale, t } from "@cadrega/i18n";

export type NetFailureKind =
  | "not-found"
  | "offline"
  | "refused"
  | "timeout"
  | "certificate"
  | "redirects"
  | "invalid"
  | "blocked"
  | "aborted"
  | "other";

export interface NetFailure {
  kind: NetFailureKind;
  /** Chromium's code (`-105`) and name (`ERR_NAME_NOT_RESOLVED`). */
  code: number;
  name: string;
  /** The short title, also said in the row where the hold is said. */
  title: string;
  /** One line of what to do. */
  line: string;
  /** «Riprova» makes sense. */
  retry: boolean;
  /** What was typed looks like a mistyped address or a search: «Cerca "…"». */
  search: boolean;
}

/** Chromium's codes by kind (net/base/net_error_list.h). */
const KINDS: [NetFailureKind, number[]][] = [
  ["not-found", [-105, -137]],
  ["offline", [-106]],
  ["timeout", [-7, -118]],
  ["refused", [-100, -101, -102, -103, -104, -109, -111, -130, -320, -324, -21, -15]],
  ["certificate", [-107, -110, -113, -117, -125, -150, -501]],
  ["redirects", [-303, -310, -311]],
  ["invalid", [-108, -300, -301, -302]],
  ["blocked", [-10, -20, -22, -27, -30, -138, -312]],
  ["aborted", [-3]],
];

/** The kind of a failed load, from Chromium's code and its name (`ERR_…`, in the description). */
export function failureKind(code: number, name = ""): NetFailureKind {
  for (const [kind, codes] of KINDS) if (codes.includes(code)) return kind;
  // Every certificate's error is one of -200 to -299, -2xx in its name too.
  if (code <= -200 && code > -300) return "certificate";
  if (/CERT|SSL/.test(name)) return "certificate";
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION/.test(name)) return "not-found";
  if (/INTERNET_DISCONNECTED/.test(name)) return "offline";
  if (/TIMED_OUT/.test(name)) return "timeout";
  if (/CONNECTION|EMPTY_RESPONSE|ADDRESS_UNREACHABLE/.test(name)) return "refused";
  return "other";
}

/** A host as the page writes it, or the address itself when it has none. */
export function hostOf(url: string) {
  try {
    return new URL(url).host.replace(/^www\./i, "") || url;
  } catch {
    return url;
  }
}

/**
 * What the page says of a failure. `typed`: what the person typed in the field, when the address
 * came from there (a mistyped address or a search is offered as a search).
 */
export function describeFailure(code: number, description: string, url: string, typed?: string): NetFailure {
  const name = /ERR_[A-Z_]+/.exec(description)?.[0] ?? (description || `ERR_${-code}`);
  const kind = failureKind(code, name);
  const host = hostOf(url);
  const [title, line] = failureWords(kind, host, name);
  // A search when the address may be a mistake: a name nobody answers to, or not an address at all.
  const search = (kind === "not-found" || kind === "invalid") && !!(typed?.trim() || host);
  return { kind, code, name, title, line, retry: kind !== "invalid" && kind !== "blocked", search };
}

function failureWords(kind: NetFailureKind, host: string, name: string): [string, string] {
  switch (kind) {
    case "not-found": return [t("core.browser.net.notFound.title"), t("core.browser.net.notFound.line", { host })];
    case "offline": return [t("core.browser.net.offline.title"), t("core.browser.net.offline.line")];
    case "refused": return [t("core.browser.net.refused.title"), t("core.browser.net.refused.line", { host })];
    case "timeout": return [t("core.browser.net.timeout.title"), t("core.browser.net.timeout.line", { host })];
    case "certificate": return [t("core.browser.net.certificate.title"), t("core.browser.net.certificate.line", { host })];
    case "redirects": return [t("core.browser.net.redirects.title"), t("core.browser.net.redirects.line", { host })];
    case "invalid": return [t("core.browser.net.invalid.title"), t("core.browser.net.invalid.line")];
    case "blocked": return [t("core.browser.net.blocked.title"), t("core.browser.net.blocked.line")];
    case "aborted": return [t("core.browser.net.aborted.title"), t("core.browser.net.aborted.line")];
    case "other": return [t("core.browser.net.other.title"), t("core.browser.net.other.line", { host, name })];
  }
}

/** What an agent reads of the page, first: it is Cadrega's, not the site's. */
export function agentNote(failure: NetFailure, url: string) {
  return `This is Cadrega's own error page, not the site: the navigation to ${url} failed (${failure.title}, ${failure.name}). Navigate or reload to try again.`;
}

// ── The page ───────────────────────────────────────────────────────────────────────────────

/** The style's colours the page is drawn in: the page's ground, the well the mark is pressed into,
 *  the raised material of its buttons, and the text. */
export interface ErrorTheme {
  dark: boolean;
  page: string;
  well: { top: string; bottom: string; light: number; shade: number };
  raised: { top: string; bottom: string; light: number; drop: number; edge?: string };
  text: string;
  muted: string;
}

/** Fumé's, dark and light (apps/shell/src/kit/data/certified-styles.json): the page's ground,
 *  «Incavo» (well) and «Rilievo» (raised). */
export const FUME: Record<"dark" | "light", ErrorTheme> = {
  dark: {
    dark: true,
    page: "#141414",
    well: { top: "#181818", bottom: "#1e1e1e", light: 0.027, shade: 0.53 },
    raised: { top: "#2d2d2d", bottom: "#252525", light: 0.05, drop: 1 },
    text: "#e8e8e8",
    muted: "#8c8c8c",
  },
  light: {
    dark: false,
    page: "#f6f6f6",
    well: { top: "#e6e6e6", bottom: "#eeeeee", light: 0.5, shade: 0.14 },
    raised: { top: "#fafafa", bottom: "#ececec", light: 0.5, drop: 0.3, edge: "#dcdcdc" },
    text: "#1f1f1f",
    muted: "#6e6e6e",
  },
};

/** A material of the style in use, as the style says it (contracts `StyleMaterial`). */
export interface ThemeMaterial {
  fill: { top: string; middle?: string; bottom?: string };
  edge?: { top: string; bottom?: string };
  light: number;
  shade: number;
  drop: number;
}
/** What the app in front says of its theme: light or dark, and the style's materials in that mode. */
export interface AppTheme {
  dark: boolean;
  page: ThemeMaterial;
  well: ThemeMaterial;
  raised: ThemeMaterial;
}
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const hex = (value: string | undefined, fallback: string) => (value && HEX.test(value) ? value.slice(0, 7) : fallback);
const unit = (value: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0);
/** The page's colours from the style in use, Fumé's where it says nothing usable; the words in
 *  the mode's ink. */
export function errorTheme(app: AppTheme): ErrorTheme {
  const base = app.dark ? FUME.dark : FUME.light;
  const top = (m: ThemeMaterial, fallback: string) => hex(m.fill.top, fallback);
  const bottom = (m: ThemeMaterial, fallback: string) => hex(m.fill.bottom ?? m.fill.middle ?? m.fill.top, fallback);
  return {
    ...base,
    page: top(app.page, base.page),
    well: { top: top(app.well, base.well.top), bottom: bottom(app.well, base.well.bottom), light: unit(app.well.light, 0.5), shade: unit(app.well.shade, 1) },
    raised: {
      top: top(app.raised, base.raised.top),
      bottom: bottom(app.raised, base.raised.bottom),
      light: unit(app.raised.light, 0.5),
      drop: unit(app.raised.drop, 1.5),
      ...(app.raised.edge ? { edge: hex(app.raised.edge.top, base.raised.edge ?? "#dcdcdc") } : {}),
    },
  };
}

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const alpha = (a: number) => +Math.max(0, Math.min(1, a)).toFixed(3);

/**
 * Cadrega's mark (▙▚, the system monospace's quadrants: chrome.css `.cc-brand-mark`) pressed into
 * the page: filled with the well, its upper edge in the well's shadow, its lower edge catching
 * the well's light, as «Incavo» is drawn (styles.ts `shadowCss`), tone on tone.
 */
export function pressedMark(theme: ErrorTheme, size = 112) {
  // A quadrant of Menlo's cell: 0.301 em wide, 0.582 em tall.
  const w = 24,
    h = 46;
  const cells: [number, number][] = [
    [0, 0],
    [2, 0],
    [0, 1],
    [1, 1],
    [3, 1],
  ];
  const rects = cells.map(([x, y]) => `<rect x="${x * w}" y="${y * h}" width="${w}" height="${h}"/>`).join("");
  const W = 4 * w,
    H = 2 * h;
  // The shadow inside reads stronger on a dark page; a light page's well is mostly its light.
  const shade = alpha(theme.well.shade * (theme.dark ? 1 : 1.6));
  const light = alpha(theme.dark ? Math.max(theme.well.light * 3, 0.06) : theme.well.light * 0.9);
  return `<svg class="mark" role="img" aria-label="Cadrega" width="${size}" height="${Math.round((size * H) / W)}" viewBox="-6 -6 ${W + 12} ${H + 12}">
<defs>
<linearGradient id="well" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${theme.well.top}"/><stop offset="1" stop-color="${theme.well.bottom}"/></linearGradient>
<filter id="press" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">
<feComponentTransfer in="SourceAlpha" result="hole"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>
<feGaussianBlur in="hole" stdDeviation="2.4" result="soft"/>
<feOffset in="soft" dy="2.6" result="down"/>
<feFlood flood-color="#000" flood-opacity="${shade}"/>
<feComposite in2="down" operator="in" result="dark"/>
<feComposite in="dark" in2="SourceAlpha" operator="in" result="inner"/>
<feOffset in="hole" dy="-1.4" result="up"/>
<feFlood flood-color="#fff" flood-opacity="${light}"/>
<feComposite in2="up" operator="in" result="white"/>
<feComposite in="white" in2="SourceAlpha" operator="in" result="rim"/>
<feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="inner"/><feMergeNode in="rim"/></feMerge>
</filter>
</defs>
<g fill="url(#well)" filter="url(#press)">${rects}</g>
</svg>`;
}

export interface ErrorPageOptions {
  failure: NetFailure;
  url: string;
  /** What the person typed, when the address came from the field. */
  typed?: string;
  theme: ErrorTheme;
  /** Where the words go: on the page (title, address, what to do, actions), or only in the row,
   *  the page showing the mark alone. The owner chooses (docs/browser.md). */
  words: "page" | "row";
}

/** The page, whole: a document with no script, written into the failed load's error document. */
export function errorPage(options: ErrorPageOptions) {
  const { failure, url, typed, theme, words } = options;
  const look = theme;
  // Cut by characters, never inside one, and with no lone surrogate left: half an emoji makes
  // encodeURIComponent throw, and the page would not be drawn at all.
  const query = [...(typed?.trim() || hostOf(url))].slice(0, 200).join("").replace(/[\uD800-\uDFFF]/gu, "");
  const actions = [
    failure.retry ? `<a class="button" href="cadrega-error:retry">${t("common.retry")}</a>` : "",
    failure.search ? `<a class="button" href="cadrega-error:search?q=${encodeURIComponent(query)}">${t("core.browser.net.search", { query: escape(query) })}</a>` : "",
  ].join("");
  const raised = look.raised;
  const css = `
:root{color-scheme:${look.dark ? "dark" : "light"}}
*{box-sizing:border-box}
html,body{margin:0;height:100%}
body{background:${look.page};color:${look.text};font:15px/1.45 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;display:flex;align-items:center;justify-content:center;-webkit-user-select:none;user-select:none;cursor:default}
main{display:flex;flex-direction:column;align-items:center;max-width:520px;padding:32px;text-align:center}
.mark{display:block;margin-bottom:${words === "page" ? 30 : 0}px}
h1{font-size:19px;font-weight:600;margin:0 0 6px;letter-spacing:-0.01em}
.host{color:${look.muted};font-size:13px;margin:0 0 14px;word-break:break-all}
p{margin:0 0 22px;color:${look.muted}}
.actions{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}
.button{display:inline-flex;align-items:center;height:32px;padding:0 15px;border-radius:9px;color:${look.text};text-decoration:none;font-size:13.5px;font-weight:500;background:linear-gradient(180deg,${raised.top},${raised.bottom});box-shadow:inset 0 1px 0 rgba(255,255,255,${alpha(raised.light)}),0 1px 1px rgba(0,0,0,${alpha(0.4 * raised.drop)})${raised.edge ? `,0 0 0 1px ${raised.edge}` : ""};cursor:default}
.button:hover{filter:brightness(${look.dark ? 1.12 : 0.97})}`;
  const body =
    words === "page"
      ? `<main>${pressedMark(theme)}<h1>${escape(failure.title)}</h1><div class="host">${escape(hostOf(url))}</div><p>${escape(failure.line)}</p><div class="actions">${actions}</div></main>`
      : `<main>${pressedMark(theme, 128)}</main>`;
  return `<!doctype html><html lang="${getLocale()}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(failure.title)}</title><style>${css}</style></head><body data-cadrega-error="${failure.kind}">${body}</body></html>`;
}

/** An action link of the page: `retry`, or `search` with what to search. */
export function errorAction(url: string): { kind: "retry" } | { kind: "search"; query: string } | null {
  if (url === "cadrega-error:retry") return { kind: "retry" };
  const search = /^cadrega-error:search\?q=(.*)$/.exec(url);
  if (search) {
    try {
      return { kind: "search", query: decodeURIComponent(search[1]!) };
    } catch {
      return null;
    }
  }
  return null;
}
