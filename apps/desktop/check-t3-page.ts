import { COMPUTER_ID } from "../../packages/contracts/src/projects";
import type { ViewerMeasures } from "./browser-viewer";
import { parseRemotePage } from "./computer-media";

/**
 * For the window scenes only: delivery 3's pages of another Computer seen from inside, as
 * check-t1-page.ts sees delivery 1's. With the shield on, `CADREGA_SHELL_CHECK=1` (like every
 * `check.*`) AND `CADREGA_CHECK_T3_PAGES=1`, that Computer's helper answers `check.t3-page {id,
 * label}` with ONE line on its stderr: `t3.page ` then `{label, page, kind, viewer, servers,
 * measures}` (the fields: t3-osservazione-pagine.md).
 *
 * A fixed observation of the DOM in the page's isolated world: nothing sent from outside is
 * evaluated (the request carries only the page's name and a label, both checked), nothing is
 * installed in the page, nothing is clicked. It says states, ids, counts, points and a digest: never
 * a title, a name or a text in clear.
 * - `viewer` (the viewer of a tab, `tab@<pin>/<owner>/browser/<row>#<n>`): its state (`watching`,
 *   `controlling`, `paused`, `card`, `none`), the card (`off`, `old`, `saved`, `closed` or null), the
 *   picture's road, the waiting words in place of a picture that has not come (`waiting`: `picture`
 *   after 2 s with no frame drawn in the visit, `none` after 10 s, else null; `retry` and `reload`
 *   their controls as points only while armed), frames presented and the last one's id, the picture's box in the page's CSS
 *   pixels, a DIGEST of a small region of the picture (its centre, 64×64 image pixels at most,
 *   scaled to 8×8, FNV-1a of the pixels) so a scene sees the picture change, whether a hint or a
 *   road's words show, the agent's cursor shown, what the page last told the shell is aimable
 *   (`presented`: the visit's exposure and the frame's reference, null after an interruption or
 *   before any), the file chooser the page opened there said in place (`chooser {multiple}`, null),
 *   and the downloads offered (their «Salva qui…» as a
 *   point only while armed: surfaces/arming.ts).
 * - `servers` (any of these pages that draws the Riepilogo's servers: the composer page's card, the
 *   popover): each row's resource id, its ports, and each port's «Apri» as a point only while its row
 *   is armed (`data-armed`) on a page that gates (`data-arming` on the body); `said` whether a line is
 *   said under it.
 * - `measures` (the viewer only, from this helper's stream, not the page): the road, frames presented,
 *   frames per second over the last two seconds, the envelope→written time p50 and p95 in ms, and
 *   `copy {count, units, afterMs}`: the copies this window accepted from that page (written to this
 *   Mac's clipboard), the last one's length in UTF-16 units, its push's delay after this window's
 *   gesture; null before any. Never the text.
 */
export const T3_PAGE = `(() => {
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
  const gated = doc.body?.dataset?.arming === "1";
  const armed = (el) => (!gated || !!el?.closest("[data-arm]")?.hasAttribute("data-armed") ? point(el) : null);
  const at = (el, name) => el.getAttribute(name);
  const digest = (canvas) => {
    if (!canvas || !canvas.width || !canvas.height) return null;
    try {
      const side = Math.min(64, canvas.width, canvas.height);
      const small = doc.createElement("canvas");
      small.width = small.height = 8;
      const c = small.getContext("2d", { willReadFrequently: true });
      c.drawImage(canvas, (canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 0, 8, 8);
      const bytes = c.getImageData(0, 0, 8, 8).data;
      let h = 0x811c9dc5;
      for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193) >>> 0; }
      return h.toString(16).padStart(8, "0");
    } catch { return null; }
  };
  const root = doc.querySelector("[data-browser-viewer]");
  let viewer = null;
  if (root) {
    const box = at(root, "data-box");
    const canvas = root.querySelector("[data-viewer-picture]");
    viewer = {
      row: at(root, "data-browser-viewer"),
      state: at(root, "data-viewer-state"),
      card: at(root, "data-viewer-card") || null,
      road: at(root, "data-viewer-road") || null,
      waiting: at(root, "data-viewer-waiting") || null,
      retry: armed(root.querySelector("[data-viewer-retry]")),
      reload: armed(root.querySelector("[data-viewer-reload]")),
      frames: Number(at(root, "data-frames") ?? 0),
      lastFrame: at(root, "data-last-frame") === null ? null : Number(at(root, "data-last-frame")),
      box: box ? box.split(",").map(Number) : null,
      digest: canvas && !/display: *none/.test(at(canvas, "style") ?? "") ? digest(canvas) : null,
      said: at(root.querySelector("[data-viewer-said]") ?? root, "data-viewer-said") ?? null,
      hint: !!root.querySelector("[data-viewer-hint]"),
      cursor: !!root.querySelector("[data-viewer-cursor]"),
      chooser: (() => {
        const said = root.querySelector("[data-viewer-chooser]");
        return said ? { multiple: at(said, "data-viewer-chooser") === "multiple" } : null;
      })(),
      presented: (() => {
        const told = (at(root, "data-presented") ?? "").split("|");
        return told.length === 5 ? { exposure: Number(told[0]), pageId: told[1], pageLife: Number(told[2]), document: Number(told[3]), geometry: Number(told[4]) } : null;
      })(),
      downloads: [...root.querySelectorAll("[data-download-id]")].map((d) => ({ id: at(d, "data-download-id"), state: at(d, "data-download-state") || null, save: armed(d.querySelector("[data-download-save]")) })),
    };
  }
  const servers = [...doc.querySelectorAll("[data-group='servers']")].flatMap((group) => [...group.querySelectorAll("[data-server-id]")]).map((row) => ({
    id: at(row, "data-server-id"),
    ports: [...row.querySelectorAll("[data-server-port]")].map((b) => ({ port: Number(at(b, "data-server-port")), open: armed(b) })),
    said: !!row.querySelector("[role='status']"),
  }));
  return { viewer, servers };
})()`;

/** A label the scene names its sample with: echoed, never evaluated. */
const LABEL = /^[\w-]{1,80}$/;
/** The composer page of another Computer, on the wire (`composer@<pin>#<n>`). */
const COMPOSER = /^composer@([^/#]+)#([1-9][0-9]{0,15})$/;

export type T3PageKind = "browser" | "activity" | "composer";

/** Whether this helper answers `check.t3-page` at all: the shield on and `CADREGA_CHECK_T3_PAGES=1` in its own environment. */
export function t3PageOn(shielded: boolean, env: { CADREGA_CHECK_T3_PAGES?: string } = process.env): boolean {
  return shielded && env.CADREGA_CHECK_T3_PAGES === "1";
}

/** The request in a `check.t3-page` message, when it is one this helper answers: a viewer, the popover, or the composer page, with its generation. */
export function t3PageRequest(value: unknown): { id: string; label: string; kind: T3PageKind } | null {
  const m = value as { type?: unknown; id?: unknown; label?: unknown } | null;
  if (m?.type !== "check.t3-page" || typeof m.id !== "string" || typeof m.label !== "string" || !LABEL.test(m.label)) return null;
  const page = parseRemotePage(m.id);
  if (page) return page.generation === undefined || (page.kind !== "browser" && page.kind !== "activity") ? null : { id: m.id, label: m.label, kind: page.kind };
  const composer = COMPOSER.exec(m.id);
  if (!composer || !COMPUTER_ID.test(composer[1]!) || !Number.isSafeInteger(Number(composer[2]))) return null;
  return { id: m.id, label: m.label, kind: "composer" };
}

/** The one line said for it, its fields in the contract's order, ending with its newline. */
export function t3PageLine(request: { id: string; label: string; kind: T3PageKind }, seen: unknown, measures: ViewerMeasures | null): string | null {
  const o = seen as { viewer?: unknown; servers?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.servers)) return null;
  const line = {
    label: request.label,
    page: request.id,
    kind: request.kind,
    viewer: request.kind === "browser" ? (o.viewer ?? null) : null,
    servers: o.servers,
    measures: request.kind === "browser" ? measures : null,
  };
  return `t3.page ${JSON.stringify(line)}\n`;
}
