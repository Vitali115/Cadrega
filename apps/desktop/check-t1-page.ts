import { COMPUTER_ID } from "../../packages/contracts/src/projects";
import { parseRemotePage } from "./computer-media";

/**
 * For the window scenes only: the pages of a chat of another Computer of delivery 1 (contract T1),
 * seen from inside, as `check.p4-media` sees the Media view (check-p4-media-page.ts). With the
 * shield on, `CADREGA_SHELL_CHECK=1` (like every `check.*`) AND `CADREGA_CHECK_T1_PAGES=1`, that
 * Computer's helper answers `check.t1-page {id, label}` with ONE line on its stderr: `t1.page `
 * then `{label, page, kind, stale, rows, lane, cards}` (the shape the conductor passed on:
 * t1-osservazione-pagine.md).
 *
 * A fixed observation of the DOM in the page's isolated world: nothing sent from outside is
 * evaluated (the request carries only the page's name and a label, both checked), nothing is
 * installed in the page, nothing is clicked. It says ids, keys, counts and points: never a title
 * or a text in clear. It reads only the nodes the pages mark for it (`data-row-*`, `data-ask-id`,
 * `data-lane`, `data-remote-said`, and the card's `data-card-chat`, `data-group`,
 * `data-finished-count`, `data-card-subagents`, `data-section-head`): on the composer page, the
 * Riepilogo card's own. A chat under «Per te» is a row (its «Apri» carries the row's marks), once.
 * The arming rule (renderer surfaces/arming.ts, on a page of another Computer: `data-arming` on the
 * body): a row's and a lane's `stop` point is given only while its anchor is armed (`data-armed`), null
 * before, as a press would then be refused; a stop refused because the list changed under it says
 * `moved` in its `said`, like the other keys. Opening, folds and «Apri» are not gated. A card's
 * `finished` also says whether its «N finite» fold is open and its head's point (`open`, `point`),
 * null when the card draws no such fold. Of the Subagenti page, only the view in sight: its list
 * and the lanes it keeps mounted out of sight (in boxes marked `hidden`) are not what it shows.
 */
export const T1_PAGE = `(() => {
  const doc = document;
  const view = [0, 0, globalThis.innerWidth, globalThis.innerHeight];
  const part = (r, box) => {
    const x0 = Math.max(r.x, box[0]), y0 = Math.max(r.y, box[1]);
    const x1 = Math.min(r.x + r.width, box[2]), y1 = Math.min(r.y + r.height, box[3]);
    return r.width > 0 && r.height > 0 && x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  };
  const point = (el) => {
    if (!el || el.disabled) return null;
    const seen = part(el.getBoundingClientRect(), view);
    if (!seen) return null;
    const x = (seen[0] + seen[2]) / 2, y = (seen[1] + seen[3]) / 2;
    const hit = doc.elementFromPoint(x, y);
    return hit && (hit === el || el.contains(hit)) ? [x, y] : null;
  };
  const at = (el, name) => el.getAttribute(name);
  const gated = doc.body?.dataset?.arming === "1";
  // A stop's point only while its anchor is armed (a press then acts).
  const aim = (el) => (!gated || !!el?.closest("[data-arm]")?.hasAttribute("data-armed") ? point(el) : null);
  const own = (row, sel) => [...row.querySelectorAll(sel)].find((el) => el.closest("[data-row-id]") === row) ?? null;
  const agents = doc.querySelector("[data-agents-chat]");
  // The Subagenti page keeps its list and the lanes shown last mounted, one in sight (renderer
  // AgentsView.tsx, its "hidden" boxes): only the one in sight is what the page shows.
  const kept = (el) => !!el.closest("[hidden]");
  // A chat is ONE row whether the page draws it in the tree, under «Per te» (its «Apri», marked
  // as that chat's row too) or both: in the order it first appears; the tree's row gives its
  // open, stop and said, «Per te» its ask.
  const byId = new Map();
  for (const el of agents ? [...agents.querySelectorAll("[data-row-id]")].filter((el) => !kept(el)) : []) {
    const id = at(el, "data-row-id");
    const one = byId.get(id) ?? {};
    if (el.hasAttribute("data-ask-id")) one.ask ??= el;
    else one.row ??= el;
    byId.set(id, one);
  }
  const rows = [...byId].map(([id, { row, ask }]) => {
    const opener = row ? (row.hasAttribute("data-row-open") ? row : own(row, "[data-row-open]")) : null;
    const stop = row ? own(row, "[data-row-stop]") : null;
    const said = row ? own(row, "[data-row-said]") : null;
    return { id, nature: at(row ?? ask, "data-row-nature"), state: at(row ?? ask, "data-row-state"), forYou: !!ask,
      open: opener ? point(opener) : null, ask: ask ? point(ask) : null, stop: stop ? aim(stop) : null, said: said ? at(said, "data-row-said") : null };
  });
  const shown = agents ? ([...agents.querySelectorAll("[data-lane]")].find((el) => !kept(el)) ?? null) : null;
  const laneSaid = shown ? shown.querySelector("[data-row-said]") : null;
  const lane = shown ? { id: at(shown, "data-lane"), back: point(shown.querySelector("button[aria-label='Torna all\\\\'elenco']")),
    stop: aim(shown.querySelector("[data-row-stop]")), said: laneSaid ? at(laneSaid, "data-row-said") : null } : null;
  const cards = [...doc.querySelectorAll("[data-card-chat]")].map((card) => {
    const orchestra = card.querySelector("[data-group='orchestra']");
    const chats = orchestra ? [...orchestra.querySelectorAll("[data-row-nature='chat']")] : [];
    const folds = orchestra ? [...orchestra.querySelectorAll("[data-finished-count]")] : [];
    const sub = card.querySelector("[data-card-subagents]");
    // The section folds and unfolds by its head; its job rows are drawn only unfolded.
    const head = orchestra ? orchestra.querySelector("[data-section-head]") : null;
    return { chat: at(card, "data-card-chat"),
      sections: [...card.querySelectorAll(":scope > [data-group]")].map((g) => at(g, "data-group") || "app"),
      working: chats.filter((r) => r.hasAttribute("data-row-at-work")).map((r) => at(r, "data-row-id")),
      finished: { count: folds.reduce((n, f) => n + Number(at(f, "data-finished-count")), 0),
        ids: chats.filter((r) => r.hasAttribute("data-row-finished")).map((r) => at(r, "data-row-id")),
        // Its «N finite» fold (the first, at the tree's top): open or not, and its head's point; null when none is drawn.
        open: folds[0] ? at(folds[0], "aria-expanded") === "true" : null, point: folds[0] ? point(folds[0]) : null },
      waiting: orchestra ? [...orchestra.querySelectorAll("[data-ask-id]")].map((a) => at(a, "data-ask-id")) : [],
      subagents: sub ? { running: Number(at(sub, "data-running")), finished: Number(at(sub, "data-finished")), point: point(sub) } : null,
      orchestra: head ? { open: at(head, "aria-expanded") === "true", point: point(head) } : null };
  });
  return { stale: !!doc.querySelector("[data-remote-said]"), rows, lane, cards };
})()`;

/** A label the scene names its sample with: echoed, never evaluated. */
const LABEL = /^[\w-]{1,80}$/;
/** The composer page of another Computer, on the wire (`composer@<pin>#<n>`). */
const COMPOSER = /^composer@([^/#]+)#([1-9][0-9]{0,15})$/;

export type T1PageKind = "agents" | "activity" | "composer";

/**
 * Whether this helper answers `check.t1-page` at all: only with the shield on and
 * `CADREGA_CHECK_T1_PAGES=1` in its own environment (the scene sets it in the window's; the
 * repository's wrapper unsets every `CADREGA_*`). Off, the message is not the checks'.
 */
export function t1PageOn(shielded: boolean, env: { CADREGA_CHECK_T1_PAGES?: string } = process.env): boolean {
  return shielded && env.CADREGA_CHECK_T1_PAGES === "1";
}

/**
 * The request in a `check.t1-page` message, when it is one this helper answers: the name on the
 * wire (its `#<n>` included) of the Subagenti tab, the Riepilogo's popover, or the composer page
 * (whose Riepilogo card is read), and a plain label. Anything else is answered with nothing.
 */
export function t1PageRequest(value: unknown): { id: string; label: string; kind: T1PageKind } | null {
  const m = value as { type?: unknown; id?: unknown; label?: unknown } | null;
  if (m?.type !== "check.t1-page" || typeof m.id !== "string" || typeof m.label !== "string" || !LABEL.test(m.label)) return null;
  const page = parseRemotePage(m.id);
  // The browser viewer (delivery 3) has a reader of its own (check-t3-page.ts).
  if (page) return page.generation === undefined || (page.kind !== "agents" && page.kind !== "activity") ? null : { id: m.id, label: m.label, kind: page.kind };
  const composer = COMPOSER.exec(m.id);
  if (!composer || !COMPUTER_ID.test(composer[1]!) || !Number.isSafeInteger(Number(composer[2]))) return null;
  return { id: m.id, label: m.label, kind: "composer" };
}

/** The one line said for it, its fields in the contract's order, ending with its newline. */
export function t1PageLine(request: { id: string; label: string; kind: T1PageKind }, seen: unknown): string | null {
  const o = seen as { stale?: unknown; rows?: unknown; lane?: unknown; cards?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.rows) || !Array.isArray(o.cards)) return null;
  const line = {
    label: request.label,
    page: request.id,
    kind: request.kind,
    stale: o.stale === true,
    rows: request.kind === "agents" ? o.rows : [],
    lane: request.kind === "agents" ? (o.lane ?? null) : null,
    cards: o.cards,
  };
  return `t1.page ${JSON.stringify(line)}\n`;
}
