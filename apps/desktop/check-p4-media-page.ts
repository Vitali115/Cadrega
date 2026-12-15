import { parseComputerMediaSurface } from "../../packages/contracts/src/computer-media";

/**
 * For the window scenes only: the Media view of another Computer's chat in this window
 * (docs/media-studio.md), seen from inside its page, as `check.p3` sees the composer
 * (check-p3-page.ts). With the shield on AND `CADREGA_CHECK_P4_MEDIA=1` (and the checks' own
 * `CADREGA_SHELL_CHECK=1`, like every `check.*`), the page's helper answers
 * `check.p4-media {id, label}` with ONE line on its stderr: `p4.page ` then
 * `{label, page, chat, filters:[{key, pressed, point}], cells:[{id, point}], viewer, offline, gone, retry}`.
 *
 * A fixed observation of the DOM in the page's isolated world: nothing sent from outside is
 * evaluated (the request carries only the surface's name and a label, both checked), nothing is
 * installed in the page, nothing is clicked. It says ids and coordinates, never a name or a pixel
 * of an image.
 */

/**
 * The observation. Markers the page draws for it (TabSurface.tsx `ComputerMediaSurface`,
 * ImageViewer.tsx): `data-media-chat` on the Media body of the chat it was opened for,
 * `data-media-offline` on what says that Computer did not answer (the page's line, and the same
 * words over the enlarged image), `data-media-gone` on the line saying the chat is no longer there,
 * `.media-retry` on that line's «Riprova», `data-media-id` on the enlarged image of another
 * Computer's Media. The grid's own: the three `.media-filter` buttons of
 * `.media-bar`, in their fixed order Tutti, Miei, Agente (MediaTab.tsx); the tiles `.media-shot`,
 * each with its thumbnail's `data-media-id`.
 * - `chat`: the chat of the mounted Media body, or null when none is mounted.
 * - `filters`: the three filters by key (`all`, `mine`, `agent`), each with whether it is pressed
 *   and the centre (CSS pixels of the page) of its part in the page's view, when a click there
 *   lands on it (the page's own hit test: not covered, not disabled, not outside); empty when
 *   the bar is not those three.
 * - `cells`: the grid's tiles with some part inside both the page's view and the grid's scroller,
 *   in the grid's order, each with its media id and the centre of that part when a click there
 *   lands on the tile (null under the enlarged image, for instance).
 * - `viewer`: the id of the enlarged image (its name only if it carries no id), or null.
 * - `offline`: whether the page is saying that Computer did not answer its last read.
 * - `gone`: whether the page is saying the chat is no longer there (its last read refused).
 * - `retry`: the centre of «Riprova» when a click there lands on it, or null (none shown, covered).
 */
export const P4_MEDIA_PAGE = `(() => {
  const doc = document;
  const view = [0, 0, globalThis.innerWidth, globalThis.innerHeight];
  const part = (r, box) => {
    const x0 = Math.max(r.x, box[0]), y0 = Math.max(r.y, box[1]);
    const x1 = Math.min(r.x + r.width, box[2]), y1 = Math.min(r.y + r.height, box[3]);
    return r.width > 0 && r.height > 0 && x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  };
  const point = (el, box) => {
    const seen = el.disabled ? null : part(el.getBoundingClientRect(), box);
    if (!seen) return null;
    const x = (seen[0] + seen[2]) / 2, y = (seen[1] + seen[3]) / 2;
    const hit = doc.elementFromPoint(x, y);
    return hit && (hit === el || el.contains(hit)) ? [x, y] : null;
  };
  const body = doc.querySelector("[data-media-chat]");
  const keys = ["all", "mine", "agent"];
  const bar = body ? [...body.querySelectorAll(".media-bar .media-filter")] : [];
  const filters = bar.length === keys.length
    ? bar.map((b, i) => ({ key: keys[i], pressed: b.getAttribute("aria-pressed") === "true", point: point(b, view) }))
    : [];
  const scroller = body ? body.querySelector(".media-scroll") : null;
  const area = scroller ? part(scroller.getBoundingClientRect(), view) : null;
  const cells = area ? [...body.querySelectorAll(".media-grid .media-shot")].flatMap(b => {
    const id = b.querySelector("img[data-media-id]")?.getAttribute("data-media-id");
    return id && part(b.getBoundingClientRect(), area) ? [{ id, point: point(b, area) }] : [];
  }) : [];
  const shown = doc.querySelector(".iv[role=dialog]");
  const named = shown?.getAttribute("aria-label")?.replace(/^Visualizzatore: /, "");
  return { chat: body?.getAttribute("data-media-chat") ?? null, filters, cells,
    viewer: shown ? shown.getAttribute("data-media-id") ?? named ?? "" : null,
    offline: !!doc.querySelector("[data-media-offline]"),
    gone: !!doc.querySelector("[data-media-gone]"),
    retry: (() => { const again = doc.querySelector(".media-retry"); return again ? point(again, view) : null; })() };
})()`;

/** A label the scene names its sample with: echoed, never evaluated. */
const LABEL = /^[\w-]{1,80}$/;

/**
 * Whether this helper answers `check.p4-media` at all: only with the shield on and
 * `CADREGA_CHECK_P4_MEDIA=1` in its own environment (the scene sets it in the window's; the
 * repository's wrapper unsets every `CADREGA_*`). Off, the message is not the checks' (shell-host.ts
 * `receive` goes on with it, and its schema does not know it).
 */
export function p4MediaOn(shielded: boolean, env: { CADREGA_CHECK_P4_MEDIA?: string } = process.env): boolean {
  return shielded && env.CADREGA_CHECK_P4_MEDIA === "1";
}

/**
 * The request in a `check.p4-media` message, when it is one this helper answers: the name of a
 * Media view on the wire (its `#<n>` generation included) and a plain label. Anything else is
 * answered with nothing.
 */
export function p4MediaRequest(value: unknown): { id: string; label: string } | null {
  const m = value as { type?: unknown; id?: unknown; label?: unknown } | null;
  if (m?.type !== "check.p4-media") return null;
  if (typeof m.id !== "string" || parseComputerMediaSurface(m.id)?.generation === undefined) return null;
  if (typeof m.label !== "string" || !LABEL.test(m.label)) return null;
  return { id: m.id, label: m.label };
}

/** The one line said for it, its fields in the order of the contract, ending with its newline. */
export function p4MediaLine(request: { id: string; label: string }, seen: unknown): string | null {
  const o = seen as { chat?: unknown; filters?: unknown; cells?: unknown; viewer?: unknown; offline?: unknown; gone?: unknown; retry?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.filters) || !Array.isArray(o.cells)) return null;
  const line = {
    label: request.label,
    page: request.id,
    chat: o.chat ?? null,
    filters: o.filters,
    cells: o.cells,
    viewer: o.viewer ?? null,
    offline: o.offline === true,
    gone: o.gone === true,
    retry: o.retry ?? null,
  };
  return `p4.page ${JSON.stringify(line)}\n`;
}
